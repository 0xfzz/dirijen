/**
 * Composer plugin mention compilation for the prompt/steer pipeline.
 *
 * Validates `@plugin:<id>` composer references against active `agent:tools`
 * plugins and their exposed tools, renders the canonical
 * `<dirijen_plugin_mentions>` block, rewrites inline tokens to readable labels,
 * and stages fail-closed grants in the host `PluginExecutionGrantStore`.
 */

import { escapeRegex } from '@dirijen/protocol';
import {
  type PluginExecutionGrant,
  type PluginMentionEntry,
  type PluginMentionMode,
  type PluginMentionScope,
  parsePluginMentionData,
  parsePromptReferenceWire,
  renderPluginMentionsBlock,
} from '@dirijen/web-sdk';
import type { PluginAgentToolDispatcher } from '../../agent-tools/plugin-dispatch-types.ts';
import type {
  PluginExecutionGrantStore,
  PluginGrantRollback,
} from '../../agent-tools/plugin-execution-grants.ts';
import { HttpError } from '../../http.ts';
import { resolveAutoForPrompt } from './plugin-auto.ts';

export type PluginGrantPlacement =
  | { readonly kind: 'stage' }
  | { readonly kind: 'queue'; readonly requestId: string }
  | { readonly kind: 'merge' };

export interface CompilePluginMentionsInput {
  readonly sessionId: string;
  readonly references: readonly Record<string, unknown>[] | undefined;
  readonly proseText: string;
  readonly dispatcher?: PluginAgentToolDispatcher | undefined;
  readonly grantStore?: PluginExecutionGrantStore | undefined;
  readonly placement?: PluginGrantPlacement | undefined;
}

export interface CompiledPluginMentions {
  readonly mentions: readonly PluginMentionEntry[];
  readonly grants: readonly PluginExecutionGrant[];
  readonly mentionBlock: string | undefined;
  readonly text: string;
  readonly syntheticText: boolean;
  readonly rollback?: PluginGrantRollback | undefined;
}

interface MergedMention {
  readonly id: string;
  scope: PluginMentionScope;
  mode: PluginMentionMode;
  readonly tools: Set<string>;
  readonly label: string;
  readonly tokens: Set<string>;
}

function mergeMention(
  map: Map<string, MergedMention>,
  entry: {
    readonly id: string;
    readonly scope: PluginMentionScope;
    readonly mode: PluginMentionMode;
    readonly tools: readonly string[];
    readonly label: string;
    readonly token: string;
  },
): void {
  const existing = map.get(entry.id);
  if (existing === undefined) {
    map.set(entry.id, {
      id: entry.id,
      scope: entry.scope,
      mode: entry.mode,
      tools: new Set(entry.tools),
      label: entry.label,
      tokens: new Set([entry.token]),
    });
    return;
  }
  existing.scope = existing.scope === 'session' || entry.scope === 'session' ? 'session' : 'turn';
  existing.mode = existing.mode === 'read-write' && entry.mode === 'read-write' ? 'read-write' : 'read-only';
  for (const tool of entry.tools) existing.tools.add(tool);
  existing.tokens.add(entry.token);
}

function tokenRegex(token: string): RegExp {
  return new RegExp(`(?<![\\w@])(?:${escapeRegex(token)})(?![\\w:-])`, 'g');
}

function replaceTokens(
  text: string,
  mentions: readonly MergedMention[],
): { readonly text: string; readonly synthetic: boolean } {
  let prose = text;
  for (const mention of mentions) {
    const label = mention.label;
    for (const token of mention.tokens) {
      if (token.trim() === '') continue;
      prose = prose.replace(tokenRegex(token), label);
    }
  }
  let withoutTokens = text;
  for (const mention of mentions) {
    for (const token of mention.tokens) {
      if (token.trim() === '') continue;
      withoutTokens = withoutTokens.replace(tokenRegex(token), '');
    }
  }
  const synthetic = withoutTokens.replace(/[\s,.;:!?-]+/g, '') === '';
  const cleaned = prose.replace(/[ \t]{2,}/g, ' ').trim();
  return {
    text: synthetic ? 'See plugin mentions.' : cleaned,
    synthetic,
  };
}

const NOOP_ROLLBACK: PluginGrantRollback = { rollback: () => undefined };

function composeRollback(
  ...handles: readonly (PluginGrantRollback | undefined)[]
): PluginGrantRollback | undefined {
  const defined = handles.filter((handle): handle is PluginGrantRollback => handle !== undefined);
  if (defined.length === 0) return undefined;
  let rolledBack = false;
  return {
    rollback() {
      if (rolledBack) return;
      rolledBack = true;
      for (const handle of defined) handle.rollback();
    },
  };
}

function stageGrants(
  grantStore: PluginExecutionGrantStore,
  sessionId: string,
  grants: readonly PluginExecutionGrant[],
  mentions: readonly PluginMentionEntry[],
  placement: PluginGrantPlacement,
): PluginGrantRollback {
  const pins = mentions.filter((entry) => entry.scope === 'session');
  const queuedPins = pins
    .map((entry) => grants.find((candidate) => candidate.pluginId === entry.id))
    .filter((grant): grant is PluginExecutionGrant => grant !== undefined);
  if (placement.kind === 'queue') {
    // Pins travel with the queued turn; they must not authorize the running turn.
    return grantStore.enqueueTurn(sessionId, placement.requestId, grants, queuedPins);
  }
  const unpins = mentions.filter((entry) => entry.scope === 'turn').map((entry) => entry.id);
  const pinSnapshot =
    queuedPins.length > 0 || unpins.length > 0 ? grantStore.snapshotSessionPins(sessionId) : undefined;
  let turnRollback: PluginGrantRollback;
  if (placement.kind === 'merge') {
    turnRollback = grantStore.snapshotActiveTurn(sessionId);
    grantStore.mergeIntoActiveTurn(sessionId, grants);
  } else {
    turnRollback = grantStore.stageTurn(sessionId, grants);
  }
  for (const pluginId of unpins) grantStore.unpinForSession(sessionId, pluginId);
  for (const grant of queuedPins) grantStore.pinForSession(sessionId, grant);
  return composeRollback(turnRollback, pinSnapshot) ?? NOOP_ROLLBACK;
}

export async function compilePluginMentions(
  input: CompilePluginMentionsInput,
): Promise<CompiledPluginMentions> {
  const { sessionId, references, proseText } = input;
  const dispatcher = input.dispatcher;
  const grantStore = input.grantStore ?? dispatcher?.grantStore;
  const placement = input.placement ?? { kind: 'stage' as const };
  const pluginReferences = (references ?? []).filter((raw) => raw['kind'] === 'plugin');
  if (pluginReferences.length === 0) {
    // A steer joins a turn that already holds its Auto grants, so only new turns resolve Auto.
    const auto =
      placement.kind === 'merge' ? undefined : await resolveAutoForPrompt(dispatcher, sessionId, []);
    return {
      mentions: [],
      grants: [],
      mentionBlock: auto?.indexBlock,
      text: proseText,
      syntheticText: false,
      ...(grantStore !== undefined && placement.kind !== 'merge'
        ? {
            rollback:
              composeRollback(
                stageGrants(grantStore, sessionId, auto?.grants ?? [], [], placement),
                auto === undefined ? undefined : { rollback: auto.restore },
              ) ?? NOOP_ROLLBACK,
          }
        : {}),
    };
  }
  if (dispatcher === undefined || grantStore === undefined) {
    throw new HttpError(503, 'INVALID_STATE', 'plugin mentions are unavailable in this host');
  }
  const guided = await dispatcher.guide({});
  if (!guided.ok || !('plugins' in guided)) {
    throw new HttpError(503, 'INVALID_STATE', 'plugin discovery is unavailable in this host');
  }
  const summaryById = new Map(guided.plugins.map((plugin) => [plugin.id, plugin]));
  const merged = new Map<string, MergedMention>();

  for (const raw of pluginReferences) {
    const reference = parsePromptReferenceWire(raw);
    const parsed = parsePluginMentionData(raw['data'], raw);
    if (reference === null || parsed === undefined) {
      throw new HttpError(400, 'INVALID_BODY', 'invalid plugin mention reference');
    }
    const summary = summaryById.get(parsed.pluginId);
    if (summary === undefined) {
      throw new HttpError(
        404,
        'PLUGIN_NOT_FOUND',
        `plugin '${parsed.pluginId}' is not an active agent:tools plugin`,
      );
    }
    const availableTools = new Set(summary.toolNames);
    const tools = parsed.tools.length > 0 ? [...parsed.tools] : [...summary.toolNames];
    for (const tool of tools) {
      if (!availableTools.has(tool)) {
        throw new HttpError(
          400,
          'INVALID_BODY',
          `plugin '${parsed.pluginId}' does not expose agent tool '${tool}'`,
        );
      }
    }
    mergeMention(merged, {
      id: parsed.pluginId,
      scope: parsed.scope,
      mode: parsed.mode,
      tools,
      label: summary.displayName.trim() || parsed.pluginId,
      token: reference.token.trim() || `@plugin:${parsed.pluginId}`,
    });
  }

  const mentions: PluginMentionEntry[] = [];
  const grants: PluginExecutionGrant[] = [];
  const ordered = [...merged.values()];
  for (const mention of ordered) {
    const tools = [...mention.tools];
    mentions.push({
      id: mention.id,
      scope: mention.scope,
      mode: mention.mode,
      ...(tools.length > 0 ? { tools } : {}),
      ref: `plugin:${mention.id}`,
    });
    grants.push({ pluginId: mention.id, tools, mode: mention.mode });
  }
  const mentionBlock = renderPluginMentionsBlock(mentions);
  const rewritten = replaceTokens(proseText, ordered);
  const auto =
    placement.kind === 'merge'
      ? undefined
      : await resolveAutoForPrompt(
          dispatcher,
          sessionId,
          ordered.map((mention) => mention.id),
        );
  const rollback =
    composeRollback(
      stageGrants(grantStore, sessionId, [...grants, ...(auto?.grants ?? [])], mentions, placement),
      auto === undefined ? undefined : { rollback: auto.restore },
    ) ?? NOOP_ROLLBACK;
  const blocks = [mentionBlock, auto?.indexBlock ?? ''].filter((block) => block !== '');
  return {
    mentions,
    grants,
    mentionBlock: blocks.length === 0 ? undefined : blocks.join('\n\n'),
    text: rewritten.text,
    syntheticText: rewritten.synthetic,
    rollback,
  };
}
