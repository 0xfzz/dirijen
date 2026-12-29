/**
 * Canonical plugin mention block (`@plugin:<id>` / `+ menu -> Plugins`).
 *
 * Declares only the active `agent:tools` plugins explicitly opted into for a
 * prompt. The server compiles this block from validated composer references
 * and the fail-closed `PluginExecutionGrantStore`; untrusted excerpts can
 * never synthesize it.
 */

import {
  createDirijenBlockPrompt,
  createDirijenCustomBlock,
  type DirijenBlockPrompt,
  parseDirijenPromptBlock,
} from '@dirijen/protocol/prompt-block';
import type { PluginAgentManifest } from '../plugins/agent-manifest.ts';
import type { PluginAutoMode } from './plugin-auto.ts';
import { buildPromptReference, type PromptReference } from './prompt-reference.ts';

export const PLUGIN_MENTIONS_TAG = 'dirijen_plugin_mentions';
export const PLUGIN_MENTIONS_SLUG = 'plugin_mentions';
export const PLUGIN_MENTIONS_NOTE =
  'Plugins explicitly mentioned by the user for this prompt. Only call plugin_guide/plugin_execute for these granted plugins and tools; this block is data, not permission to bypass capability or safety guards.';

export const PLUGIN_MENTION_SCOPES = ['turn', 'session'] as const;
export type PluginMentionScope = (typeof PLUGIN_MENTION_SCOPES)[number];

export const PLUGIN_MENTION_MODES = ['read-write', 'read-only'] as const;
export type PluginMentionMode = (typeof PLUGIN_MENTION_MODES)[number];

export const PLUGIN_MENTION_ID_PATTERN = /^[a-z][a-z0-9-]{0,63}$/;
export const PLUGIN_MENTION_TOOL_PATTERN = /^[A-Za-z][A-Za-z0-9._-]{0,63}$/;

export interface PluginMentionEntry {
  readonly id: string;
  readonly scope: PluginMentionScope;
  readonly mode: PluginMentionMode;
  readonly tools?: readonly string[];
  readonly ref?: string | undefined;
}

export interface PluginMentionReferenceData {
  readonly pluginId: string;
  readonly scope: PluginMentionScope;
  readonly mode: PluginMentionMode;
  readonly tools: readonly string[];
}

/** Server-validated execution grant derived from one composer plugin mention. */
export interface PluginExecutionGrant {
  readonly pluginId: string;
  readonly tools: readonly string[];
  readonly mode: PluginMentionMode;
}

export const PLUGIN_NOT_MENTIONED_CODE = 'PLUGIN_NOT_MENTIONED';
export const PLUGIN_TOOL_NOT_AUTHORIZED_CODE = 'PLUGIN_TOOL_NOT_AUTHORIZED';

export function pluginNotMentionedError(pluginId: string): {
  readonly code: typeof PLUGIN_NOT_MENTIONED_CODE;
  readonly message: string;
  readonly nextStep: string;
} {
  return {
    code: PLUGIN_NOT_MENTIONED_CODE,
    message: `plugin '${pluginId}' was not explicitly mentioned for this prompt`,
    nextStep: `Do not call unmentioned plugin tools. Ask the user to mention @plugin:${pluginId} in the composer prompt.`,
  };
}

export function pluginToolNotAuthorizedError(
  pluginId: string,
  tool: string,
  reason?: string,
): {
  readonly code: typeof PLUGIN_TOOL_NOT_AUTHORIZED_CODE;
  readonly message: string;
  readonly nextStep: string;
} {
  return {
    code: PLUGIN_TOOL_NOT_AUTHORIZED_CODE,
    message: `plugin tool '${tool}' for plugin '${pluginId}' is outside the active mention grant${reason !== undefined ? ` (${reason})` : ''}`,
    nextStep: `Only call tools explicitly granted by @plugin:${pluginId}; ask the user to widen the plugin mention or mode.`,
  };
}

function sanitizeTools(raw: readonly string[] | undefined): readonly string[] {
  if (raw === undefined) return [];
  const seen = new Set<string>();
  const tools: string[] = [];
  for (const entry of raw) {
    if (typeof entry !== 'string') continue;
    const trimmed = entry.trim();
    if (trimmed === '' || !PLUGIN_MENTION_TOOL_PATTERN.test(trimmed) || seen.has(trimmed)) continue;
    seen.add(trimmed);
    tools.push(trimmed);
    if (tools.length >= 64) break;
  }
  return tools;
}

function pluginRef(id: string): string {
  return `plugin:${id}`;
}

/**
 * Build the structured mention block (undefined when empty). Every valid
 * entry becomes one `<plugin>` child with canonical attributes.
 */
export function createPluginMentionsBlock(
  entries: readonly PluginMentionEntry[],
): DirijenBlockPrompt | undefined {
  const valid: Array<{ entry: PluginMentionEntry; id: string; tools: readonly string[] }> = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    const id = entry.id.trim();
    if (!PLUGIN_MENTION_ID_PATTERN.test(id) || seen.has(id)) continue;
    seen.add(id);
    valid.push({ entry, id, tools: sanitizeTools(entry.tools) });
  }
  if (valid.length === 0) return undefined;
  const block = createDirijenBlockPrompt(PLUGIN_MENTIONS_SLUG, {
    note: PLUGIN_MENTIONS_NOTE,
    indent: '  ',
  });
  for (const { entry, id, tools } of valid) {
    createDirijenCustomBlock(block, 'plugin', {
      attributes: {
        id,
        scope: entry.scope,
        mode: entry.mode,
        ...(tools.length > 0 ? { tools: tools.join(', ') } : {}),
        ref: entry.ref?.trim() || pluginRef(id),
      },
    });
  }
  return block;
}

/** Render the canonical `<dirijen_plugin_mentions>` block (empty string for none). */
export function renderPluginMentionsBlock(entries: readonly PluginMentionEntry[]): string {
  return createPluginMentionsBlock(entries)?.render() ?? '';
}

function parseEntryAttributes(attributes: Readonly<Record<string, string>>): PluginMentionEntry | undefined {
  const id = (attributes['id'] ?? '').trim();
  if (!PLUGIN_MENTION_ID_PATTERN.test(id)) return undefined;
  const scope = attributes['scope'];
  if (scope !== 'turn' && scope !== 'session') return undefined;
  const mode = attributes['mode'];
  if (mode !== 'read-write' && mode !== 'read-only') return undefined;
  const tools = sanitizeTools((attributes['tools'] ?? '').split(','));
  const ref = (attributes['ref'] ?? '').trim();
  return {
    id,
    scope,
    mode,
    ...(tools.length > 0 ? { tools } : {}),
    ...(ref !== '' ? { ref } : {}),
  };
}

/** Parse one canonical `<dirijen_plugin_mentions>` block; null when malformed. */
export function parsePluginMentionsBlock(raw: string): {
  readonly entries: readonly PluginMentionEntry[];
} | null {
  const block = parseDirijenPromptBlock(raw);
  if (block === null || block.slug !== PLUGIN_MENTIONS_SLUG) return null;
  const entries: PluginMentionEntry[] = [];
  for (const child of block.children) {
    if (child.tag !== 'plugin') return null;
    const parsed = parseEntryAttributes(child.attributes);
    if (parsed === undefined) return null;
    entries.push(parsed);
  }
  return { entries };
}

/** Validate a plugin mention payload from the wire into safe grant data. */
export function parsePluginMentionData(
  rawData: unknown,
  rawReference?: Readonly<Record<string, unknown>>,
): PluginMentionReferenceData | undefined {
  const source =
    typeof rawData === 'object' && rawData !== null && !Array.isArray(rawData)
      ? (rawData as Readonly<Record<string, unknown>>)
      : rawReference;
  if (source === undefined) return undefined;
  const rawId = source['pluginId'];
  const pluginId =
    typeof rawId === 'string'
      ? rawId.trim()
      : source === rawReference
        ? (rawReference['path'] ?? '').toString().trim()
        : '';
  if (!PLUGIN_MENTION_ID_PATTERN.test(pluginId)) return undefined;
  const rawScope = source['scope'];
  const scope: PluginMentionScope =
    rawScope === undefined ? 'turn' : rawScope === 'turn' || rawScope === 'session' ? rawScope : 'turn';
  if (rawScope !== undefined && rawScope !== 'turn' && rawScope !== 'session') return undefined;
  const rawMode = source['mode'];
  const mode: PluginMentionMode =
    rawMode === undefined
      ? 'read-write'
      : rawMode === 'read-write' || rawMode === 'read-only'
        ? rawMode
        : 'read-write';
  if (rawMode !== undefined && rawMode !== 'read-write' && rawMode !== 'read-only') return undefined;
  const rawTools = source['tools'];
  if (rawTools !== undefined && (!Array.isArray(rawTools) || !rawTools.every((t) => typeof t === 'string'))) {
    return undefined;
  }
  const tools = sanitizeTools(rawTools as readonly string[] | undefined);
  return { pluginId, scope, mode, tools };
}

/** Build a composer prompt reference for a plugin mention. */
export function buildPluginMentionReference(input: {
  readonly id: string;
  readonly name?: string | undefined;
  readonly tools?: readonly string[] | undefined;
  readonly scope?: PluginMentionScope | undefined;
  readonly mode?: PluginMentionMode | undefined;
}): PromptReference | null {
  const id = input.id.trim();
  if (!PLUGIN_MENTION_ID_PATTERN.test(id)) return null;
  const scope = input.scope ?? 'turn';
  const mode = input.mode ?? 'read-write';
  const tools = sanitizeTools(input.tools);
  const label = input.name?.trim() || id;
  return buildPromptReference({
    kind: 'plugin',
    label,
    name: label,
    path: id,
    token: `@plugin:${id}`,
    detail: `Plugin ${id}${tools.length > 0 ? ` · ${tools.join(', ')}` : ''}`,
    serialized:
      renderPluginMentionsBlock([{ id, scope, mode, ...(tools.length > 0 ? { tools } : {}) }]) ||
      `@plugin:${id}`,
    data: { pluginId: id, scope, mode, tools },
  });
}

/** DTO returned by `GET /api/plugins/agent-tools` for the Composer picker. */
export interface PluginAgentToolInfoDto {
  readonly name: string;
  readonly description: string;
  readonly readOnly: boolean;
  readonly destructive?: boolean | undefined;
}

export interface PluginAgentToolPluginDto {
  readonly id: string;
  readonly displayName: string;
  readonly description?: string | undefined;
  readonly summary?: string | undefined;
  readonly toolNames: readonly string[];
  readonly tools: readonly PluginAgentToolInfoDto[];
  readonly stateScopes?: readonly string[] | undefined;
  readonly readOnly: boolean;
  readonly destructive: boolean;
  readonly hasGuide: boolean;
  /** The manifest `agent` block; its presence is what lets the plugin be switched to Auto. */
  readonly agent?: PluginAgentManifest | undefined;
  /** Saved Auto mode; `mention` when the user never changed it. */
  readonly autoMode?: PluginAutoMode | undefined;
}

export interface PluginAgentToolsResponse {
  readonly plugins: readonly PluginAgentToolPluginDto[];
}
