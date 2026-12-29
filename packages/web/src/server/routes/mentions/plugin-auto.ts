/**
 * Auto mode glue for the prompt pipeline: turns saved plugin modes and the live plugin list into
 * the grants and card index for one prompt. The rules live in `@dirijen/web-sdk` (`plugin-auto`).
 */

import {
  type AutoPluginInput,
  type AutoResolution,
  type PluginAutoMode,
  renderPluginIndexBlock,
  resolveAutoGrants,
} from '@dirijen/web-sdk';
import type {
  PluginAgentToolDispatcher,
  PluginGuideSummary,
} from '../../agent-tools/plugin-dispatch-types.ts';

export interface AutoForPrompt {
  readonly grants: AutoResolution['grants'];
  /** The `<dirijen_plugin_index>` block to prepend, or undefined when nothing changed or applies. */
  readonly indexBlock: string | undefined;
  /** Put the session's "index sent" memory back, so a rejected prompt does not hide the index. */
  restore(): void;
}

const NONE: AutoForPrompt = { grants: [], indexBlock: undefined, restore: () => undefined };

/** Short stable fingerprint of the rendered index (FNV-1a), not a security digest. */
function fingerprint(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16);
}

/** Resolver inputs from the live plugin list and the saved modes. */
export function autoInputsFrom(
  plugins: readonly PluginGuideSummary[],
  modes: ReadonlyMap<string, PluginAutoMode>,
): AutoPluginInput[] {
  return plugins.map((summary) => ({
    id: summary.id,
    mode: modes.get(summary.id) ?? 'mention',
    claims: summary.agent?.claims ?? [],
    useWhen: summary.agent?.useWhen,
    avoidWhen: summary.agent?.avoidWhen,
    tools: summary.tools.map((tool) => ({
      name: tool.name,
      readOnly: tool.readOnly,
      destructive: tool.destructive,
    })),
  }));
}

export async function resolveAutoForPrompt(
  dispatcher: PluginAgentToolDispatcher | undefined,
  sessionId: string,
  mentionedIds: readonly string[],
): Promise<AutoForPrompt> {
  const store = dispatcher?.autoModes;
  if (dispatcher === undefined || store === undefined || store.all().size === 0) return NONE;
  const guided = await dispatcher.guide({});
  if (!guided.ok || !('plugins' in guided)) return NONE;
  const inputs = autoInputsFrom(guided.plugins, store.all());
  const resolved = resolveAutoGrants(inputs, mentionedIds);
  const rendered = renderPluginIndexBlock(resolved.cards);
  const digest = rendered === '' ? undefined : fingerprint(rendered);
  const previous = store.indexSent(sessionId);
  const changed = digest !== previous;
  if (changed) store.markIndexSent(sessionId, digest);
  return {
    grants: resolved.grants,
    indexBlock: changed && rendered !== '' ? rendered : undefined,
    restore: () => store.markIndexSent(sessionId, previous),
  };
}
