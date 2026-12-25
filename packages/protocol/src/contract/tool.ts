/**
 * Harness-neutral tool activity model.
 *
 * Adapters map their own native tool calls onto these shapes once at the
 * boundary; clients render one vocabulary and never parse vendor payloads.
 * The persisted form (`ToolActivity`) carries media *references* only — inline
 * bytes live on the transient event-side `ToolActivityInput` until the runtime
 * ingests and compresses them into its media store.
 */

import type { FileChangeKind } from './primitives.ts';

export type ToolOperation =
  | 'read'
  | 'write'
  | 'edit'
  | 'delete'
  | 'move'
  | 'list'
  | 'search'
  | 'shell'
  | 'fetch'
  | 'web_search'
  | 'plan'
  | 'question'
  | 'agent'
  | 'media'
  | 'mcp'
  | 'other';

export const TOOL_OPERATIONS = [
  'read',
  'write',
  'edit',
  'delete',
  'move',
  'list',
  'search',
  'shell',
  'fetch',
  'web_search',
  'plan',
  'question',
  'agent',
  'media',
  'mcp',
  'other',
] as const satisfies readonly ToolOperation[];

export type ToolSubject =
  | { type: 'file'; path: string; line?: number; endLine?: number }
  | { type: 'files'; paths: string[] }
  | { type: 'command'; command: string; cwd?: string }
  | { type: 'search'; query: string; path?: string; glob?: string }
  | { type: 'url'; url: string }
  | { type: 'question'; question: string }
  | { type: 'agent'; agentId?: string; title?: string }
  | { type: 'text'; text: string }
  | { type: 'none' };

export interface ToolFileChange {
  path: string;
  previousPath?: string;
  change: FileChangeKind;
  unified?: string;
  addedLines?: number;
  removedLines?: number;
}

export interface ToolFact {
  label: string;
  value: string;
  mono?: boolean;
}

/** Persisted media reference: bytes live in the runtime media store, never inline. */
export interface ToolMediaRef {
  mediaId: string;
  mediaType: string;
  name?: string;
  width?: number;
  height?: number;
  bytes?: number;
}

/** Persisted/displayable content. Never contains inline base64. */
export type ToolContent =
  | { type: 'text'; text: string }
  | { type: 'diff'; change: ToolFileChange }
  | ({ type: 'media' } & ToolMediaRef);

export interface ToolActivity {
  operation: ToolOperation;
  /** Optional human action label when the generic label is insufficient. */
  label?: string;
  subject?: ToolSubject;
  facts?: ToolFact[];
  changes?: ToolFileChange[];
  content?: ToolContent[];
  error?: string;
  /** Original harness tool id/name, retained for MCP/custom display and plugins. */
  nativeName?: string;
}

/** Transient event-side media payload: stripped/replaced before persistence. */
export interface ToolMediaInput {
  mediaType: string;
  name?: string;
  /** Base64 or data URL. */
  data: string;
}

export type ToolContentInput = ToolContent | { type: 'media'; media: ToolMediaInput };

/** Event-side variant of ToolActivity: media content uses transient input. */
export interface ToolActivityInput {
  operation?: ToolOperation;
  label?: string;
  subject?: ToolSubject;
  facts?: ToolFact[];
  changes?: ToolFileChange[];
  content?: ToolContentInput[];
  error?: string;
  nativeName?: string;
}

export interface McpToolNameParts {
  readonly server: string;
  readonly tool: string;
}

/** True for raw identifiers carrying the `mcp__<server>__<tool>` / `mcp:<server>:<tool>` prefixes. */
export function isMcpToolName(name: string): boolean {
  const lower = name.trim().toLowerCase();
  return lower.startsWith('mcp__') || lower.startsWith('mcp:');
}

/** Split `mcp__<server>__<tool>` / `mcp:<server>:<tool>`; undefined when malformed or ordinary. */
export function parseMcpToolName(name: string): McpToolNameParts | undefined {
  const trimmed = name.trim();
  const lower = trimmed.toLowerCase();
  const double = lower.startsWith('mcp__');
  if (!double && !lower.startsWith('mcp:')) return undefined;
  const parts = trimmed
    .slice(double ? 5 : 4)
    .split(double ? '__' : ':')
    .filter(Boolean);
  if (parts.length < 2) return undefined;
  const server = parts[0];
  const tool = parts.slice(1).join(double ? '_' : ':');
  return server !== undefined && server !== '' && tool !== '' ? { server, tool } : undefined;
}

/** Human-readable `server / tool` label derived from a raw MCP tool identifier. */
export function formatMcpToolName(name: string): string | undefined {
  const parts = parseMcpToolName(name);
  return parts === undefined ? undefined : `${parts.server} / ${parts.tool}`;
}

function sameChange(a: ToolFileChange, b: ToolFileChange): boolean {
  return a.path === b.path && a.previousPath === b.previousPath && a.change === b.change;
}

function sameContent(a: ToolContent, b: ToolContent): boolean {
  if (a.type !== b.type) return false;
  if (a.type === 'text' && b.type === 'text') return a.text === b.text;
  if (a.type === 'diff' && b.type === 'diff') return sameChange(a.change, b.change);
  if (a.type === 'media' && b.type === 'media') return a.mediaId === b.mediaId;
  return false;
}

/**
 * Merge a partial activity patch onto existing persisted activity. Earlier
 * facts/changes/content survive; a repeated fact/change/media supersedes the
 * previous one in place, so replayed or partial frames stay stable.
 */
export function mergeToolActivity(
  existing: ToolActivity | undefined,
  patch: ToolActivityInput | undefined,
): ToolActivity | undefined {
  if (patch === undefined) return existing;
  const operation =
    existing?.operation !== undefined && existing.operation !== 'other' && patch.operation === 'other'
      ? existing.operation
      : (patch.operation ?? existing?.operation ?? 'other');
  const out: ToolActivity = { operation };
  const label = patch.label ?? existing?.label;
  if (label !== undefined) out.label = label;
  const subject = patch.subject ?? existing?.subject;
  if (subject !== undefined) out.subject = subject;
  const error = patch.error ?? existing?.error;
  if (error !== undefined) out.error = error;
  const nativeName = patch.nativeName ?? existing?.nativeName;
  if (nativeName !== undefined) out.nativeName = nativeName;
  if (existing?.facts || patch.facts) {
    const facts = [...(existing?.facts ?? [])];
    for (const fact of patch.facts ?? []) {
      const index = facts.findIndex((item) => item.label === fact.label);
      if (index >= 0) facts[index] = fact;
      else facts.push(fact);
    }
    if (facts.length > 0) out.facts = facts;
  }
  if (existing?.changes || patch.changes) {
    const changes = [...(existing?.changes ?? [])];
    for (const change of patch.changes ?? []) {
      const index = changes.findIndex((item) => sameChange(item, change));
      if (index >= 0) changes[index] = change;
      else changes.push(change);
    }
    if (changes.length > 0) out.changes = changes;
  }
  if (existing?.content || patch.content) {
    const content: ToolContent[] = [...(existing?.content ?? [])];
    for (const item of patch.content ?? []) {
      if (item.type === 'media' && 'media' in item) continue;
      const index = content.findIndex((candidate) => sameContent(candidate, item));
      if (index >= 0) content[index] = item;
      else content.push(item);
    }
    if (content.length > 0) out.content = content;
  }
  return out;
}
