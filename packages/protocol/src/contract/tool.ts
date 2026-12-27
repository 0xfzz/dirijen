/**
 * Harness-neutral tool activity model.
 *
 * Adapters map their own native tool calls onto these shapes once at the
 * boundary; clients render one vocabulary and never parse vendor payloads.
 * The persisted form (`ToolActivity`) carries media *references* only — inline
 * bytes live on the transient event-side `ToolActivityInput` until the runtime
 * ingests and compresses them into its media store.
 */

import { isRecord } from '../pure.ts';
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

export type ToolChecklistStatus = 'pending' | 'in_progress' | 'done' | 'failed' | 'skipped';

export interface ToolChecklistItem {
  label: string;
  status: ToolChecklistStatus;
  detail?: string;
}

/** Persisted/displayable content. Never contains inline base64. */
export type ToolContent =
  | { type: 'text'; text: string; label?: string }
  | { type: 'markdown'; markdown: string; label?: string }
  | { type: 'code'; code: string; language?: string; filename?: string; label?: string }
  | { type: 'checklist'; items: ToolChecklistItem[]; label?: string }
  | { type: 'table'; columns: string[]; rows: string[][]; label?: string }
  | { type: 'diff'; change: ToolFileChange }
  | ({ type: 'media' } & ToolMediaRef);

export interface ToolActivity {
  operation: ToolOperation;
  /** Optional human action label when the generic label is insufficient. */
  label?: string;
  subject?: ToolSubject;
  /** Sanitized, adapter-unwrapped input parameters (never inline binary). */
  input?: unknown;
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
  input?: unknown;
  facts?: ToolFact[];
  changes?: ToolFileChange[];
  content?: ToolContentInput[];
  error?: string;
  nativeName?: string;
}

/** Structural subset of a `tool_call` transcript block accepted by shared helpers. */
export interface ToolCallBlockLike {
  type: 'tool_call';
  id: string;
  name: string;
  input?: unknown;
  status: 'pending' | 'in_progress' | 'ok' | 'failed' | 'declined';
  result?: unknown;
  title?: string;
  kind?: 'read' | 'edit' | 'delete' | 'move' | 'search' | 'execute' | 'think' | 'fetch' | 'other';
  locations?: Array<{ path: string; line?: number }>;
  activity?: ToolActivity;
  briefHidden?: boolean;
  output?: string;
}

export interface ToolDiffLike {
  toolId?: string;
  path: string;
  change?: FileChangeKind;
  unified?: string;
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

/** Whether a tool input/value carries anything beyond undefined or an empty object/array. */
export function isMeaningfulToolValue(
  value: unknown,
  options?: { readonly emptyArrayIsMeaningful?: boolean },
): boolean {
  if (value === undefined) return false;
  if (isRecord(value)) return Object.keys(value).length > 0;
  if (Array.isArray(value)) return options?.emptyArrayIsMeaningful === true ? true : value.length > 0;
  return true;
}

function sameChange(a: ToolFileChange, b: ToolFileChange): boolean {
  return a.path === b.path && a.previousPath === b.previousPath && a.change === b.change;
}

function sameChecklist(a: readonly ToolChecklistItem[], b: readonly ToolChecklistItem[]): boolean {
  if (a.length !== b.length) return false;
  return a.every(
    (item, idx) =>
      item.label === b[idx]?.label && item.status === b[idx]?.status && item.detail === b[idx]?.detail,
  );
}

function sameTable(
  a: { readonly columns: readonly string[]; readonly rows: readonly (readonly string[])[] },
  b: { readonly columns: readonly string[]; readonly rows: readonly (readonly string[])[] },
): boolean {
  if (a.columns.length !== b.columns.length || a.rows.length !== b.rows.length) return false;
  if (!a.columns.every((col, idx) => col === b.columns[idx])) return false;
  return a.rows.every((row, rIdx) => {
    const other = b.rows[rIdx];
    return (
      other !== undefined && row.length === other.length && row.every((cell, cIdx) => cell === other[cIdx])
    );
  });
}

function sameContent(a: ToolContent, b: ToolContent): boolean {
  if (a.type !== b.type) return false;
  if (a.type === 'text' && b.type === 'text') return a.label === b.label && a.text === b.text;
  if (a.type === 'markdown' && b.type === 'markdown') {
    return a.label === b.label && a.markdown === b.markdown;
  }
  if (a.type === 'code' && b.type === 'code') {
    return a.label === b.label && a.filename === b.filename && a.language === b.language && a.code === b.code;
  }
  if (a.type === 'checklist' && b.type === 'checklist') {
    return a.label === b.label && sameChecklist(a.items, b.items);
  }
  if (a.type === 'table' && b.type === 'table') {
    return a.label === b.label && sameTable(a, b);
  }
  if (a.type === 'diff' && b.type === 'diff') return sameChange(a.change, b.change);
  if (a.type === 'media' && b.type === 'media') return a.mediaId === b.mediaId;
  return false;
}

function hasMeaningfulSubject(subject: ToolSubject | undefined): subject is ToolSubject {
  return subject !== undefined && subject.type !== 'none';
}

function mergeOperation(existing: ToolActivity | undefined, patch: ToolActivityInput): ToolOperation {
  const prev = existing?.operation;
  const next = patch.operation;
  if (prev === undefined || prev === 'other') return next ?? prev ?? 'other';
  if (next === undefined || next === 'other') return prev;
  // A `shell` fallback carrying no `command` subject must not replace a more
  // specific operation already declared by the wrapper (e.g. `mcp`, `agent`).
  if (next === 'shell' && prev !== 'shell' && patch.subject?.type !== 'command') {
    return prev;
  }
  return next;
}

function mergeLabel(existing: ToolActivity | undefined, patch: ToolActivityInput): string | undefined {
  const prev = existing?.label !== undefined && existing.label !== '' ? existing.label : undefined;
  const next = patch.label !== undefined && patch.label !== '' ? patch.label : undefined;
  if (next === undefined) return prev;
  if (prev === undefined) return next;
  if (
    existing?.operation !== undefined &&
    existing.operation !== 'other' &&
    (patch.operation === undefined || patch.operation === 'other')
  ) {
    return prev;
  }
  return next;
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
  const operation = mergeOperation(existing, patch);
  const out: ToolActivity = { operation };
  const label = mergeLabel(existing, patch);
  if (label !== undefined) out.label = label;
  const subject = hasMeaningfulSubject(patch.subject)
    ? patch.subject
    : hasMeaningfulSubject(existing?.subject)
      ? existing.subject
      : undefined;
  if (subject !== undefined) out.subject = subject;
  const input =
    patch.input !== undefined &&
    (existing?.input === undefined || isMeaningfulToolValue(patch.input, { emptyArrayIsMeaningful: true }))
      ? patch.input
      : existing?.input;
  if (input !== undefined) out.input = input;
  const error =
    patch.error !== undefined && patch.error !== ''
      ? patch.error
      : existing?.error !== undefined && existing.error !== ''
        ? existing.error
        : undefined;
  if (error !== undefined) out.error = error;
  const nativeName =
    patch.nativeName !== undefined && patch.nativeName !== ''
      ? patch.nativeName
      : existing?.nativeName !== undefined && existing.nativeName !== ''
        ? existing.nativeName
        : undefined;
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

const KIND_TO_OPERATION: Readonly<Record<NonNullable<ToolCallBlockLike['kind']>, ToolOperation>> = {
  read: 'read',
  edit: 'edit',
  delete: 'delete',
  move: 'move',
  search: 'search',
  execute: 'other',
  think: 'plan',
  fetch: 'fetch',
  other: 'other',
};

function subjectFromLocations(locations: ToolCallBlockLike['locations']): ToolSubject | undefined {
  if (!locations || locations.length === 0) return undefined;
  if (locations.length === 1) {
    const loc = locations[0];
    if (!loc?.path) return undefined;
    return loc.line !== undefined
      ? { type: 'file', path: loc.path, line: loc.line }
      : { type: 'file', path: loc.path };
  }
  const paths = locations.map((loc) => loc.path).filter((path) => path !== '');
  return paths.length > 0 ? { type: 'files', paths } : undefined;
}

function normalizeErrorText(text: string): string {
  return text.trim().replace(/\r\n/g, '\n');
}

function countDiffLines(unified: string | undefined): { addedLines?: number; removedLines?: number } {
  if (unified === undefined || unified === '') return {};
  let addedLines = 0;
  let removedLines = 0;
  for (const line of unified.replace(/\r\n/g, '\n').split('\n')) {
    if (line.startsWith('+') && !line.startsWith('+++')) addedLines += 1;
    else if (line.startsWith('-') && !line.startsWith('---')) removedLines += 1;
  }
  return { addedLines, removedLines };
}

/**
 * Guarantee a canonical `ToolActivity` envelope for any `tool_call` block.
 *
 * Strictly harness-agnostic: this only preserves wrapper-supplied `activity`,
 * parses standard MCP identifier prefixes, maps unambiguous protocol `kind`
 * values, and lifts structural `locations`/`input`. Vendor tool names and
 * payload field aliases MUST be mapped in each adapter wrapper instead.
 */
export function ensureToolActivity(block: ToolCallBlockLike): ToolActivity {
  const existing = block.activity;
  const rawNative =
    existing?.nativeName !== undefined && existing.nativeName !== ''
      ? existing.nativeName
      : block.name !== ''
        ? block.name
        : undefined;
  const baseOperation = existing?.operation;
  const mcpDetected = rawNative !== undefined && isMcpToolName(rawNative);
  const kindOp = block.kind !== undefined ? KIND_TO_OPERATION[block.kind] : undefined;
  const operation: ToolOperation =
    baseOperation !== undefined && baseOperation !== 'other'
      ? baseOperation
      : mcpDetected
        ? 'mcp'
        : existing?.subject?.type === 'command'
          ? 'shell'
          : (kindOp ?? 'other');
  const label =
    existing?.label !== undefined && existing.label !== ''
      ? existing.label
      : operation === 'mcp' && rawNative !== undefined
        ? (formatMcpToolName(rawNative) ?? rawNative)
        : undefined;
  const subject = hasMeaningfulSubject(existing?.subject)
    ? existing.subject
    : subjectFromLocations(block.locations);
  const input =
    existing?.input !== undefined && isMeaningfulToolValue(existing.input, { emptyArrayIsMeaningful: true })
      ? existing.input
      : isMeaningfulToolValue(block.input)
        ? block.input
        : undefined;
  const error =
    existing?.error !== undefined && existing.error !== ''
      ? existing.error
      : block.status === 'failed' && typeof block.result === 'string' && block.result.trim() !== ''
        ? block.result
        : undefined;

  const out: ToolActivity = { operation };
  if (label !== undefined) out.label = label;
  if (subject !== undefined) out.subject = subject;
  if (input !== undefined) out.input = input;
  if (existing?.facts && existing.facts.length > 0) out.facts = [...existing.facts];
  if (existing?.changes && existing.changes.length > 0) out.changes = [...existing.changes];
  if (existing?.content && existing.content.length > 0) out.content = [...existing.content];
  if (error !== undefined && error !== '') out.error = error;
  if (rawNative !== undefined && rawNative !== '') out.nativeName = rawNative;
  return out;
}

/**
 * Reconcile a `tool_call` block's `activity` into its final, idempotent API
 * shape: guaranteed `activity`, streamed `output` folded into `content` without
 * duplication, and duplicate error text suppressed from neutral `content`.
 */
export function finalizeToolBlockActivity(block: ToolCallBlockLike): ToolActivity {
  const base = ensureToolActivity(block);
  const content: ToolContent[] = [...(base.content ?? [])];
  const streamed = block.output;

  if (streamed !== undefined && streamed !== '') {
    const textIndices: number[] = [];
    for (let i = 0; i < content.length; i += 1) {
      const entry = content[i];
      if (entry?.type === 'text' && entry.label === undefined) textIndices.push(i);
    }
    const existingJoined = textIndices
      .map((idx) => {
        const entry = content[idx];
        return entry?.type === 'text' ? entry.text : '';
      })
      .filter((text) => text !== '')
      .join('\n');
    if (textIndices.length === 0) {
      content.push({ type: 'text', text: streamed });
    } else if (
      existingJoined === streamed ||
      existingJoined.startsWith(streamed) ||
      existingJoined.includes(streamed)
    ) {
      // Already represented inside structured text content.
    } else if (
      streamed.startsWith(existingJoined) &&
      textIndices.length === 1 &&
      textIndices[0] !== undefined
    ) {
      content[textIndices[0]] = { type: 'text', text: streamed };
    } else if (
      !content.some((item) => item.type === 'text' && item.label === undefined && item.text === streamed)
    ) {
      content.push({ type: 'text', text: streamed });
    }
  }

  let finalContent = content;
  if (base.error !== undefined && base.error.trim() !== '') {
    const normalizedErr = normalizeErrorText(base.error);
    finalContent = content.filter(
      (item) => item.type !== 'text' || normalizeErrorText(item.text) !== normalizedErr,
    );
  }

  const out: ToolActivity = { ...base };
  if (finalContent.length > 0) out.content = finalContent;
  else delete out.content;
  return out;
}

/** Merge a tool event patch onto an existing `tool_call` block and finalize its `activity`. */
export function mergeToolCallBlock(
  existing: ToolCallBlockLike,
  patch: {
    name?: string | undefined;
    input?: unknown;
    title?: string | undefined;
    kind?: ToolCallBlockLike['kind'] | undefined;
    locations?: ToolCallBlockLike['locations'] | undefined;
    activity?: ToolActivityInput | undefined;
    status?: ToolCallBlockLike['status'] | undefined;
    result?: unknown;
  },
): void {
  if (patch.name !== undefined && patch.name !== '') existing.name = patch.name;
  if (
    patch.input !== undefined &&
    (existing.input === undefined || isMeaningfulToolValue(patch.input, { emptyArrayIsMeaningful: true }))
  ) {
    existing.input = patch.input;
  }
  if (patch.title !== undefined && patch.title !== '') existing.title = patch.title;
  if (patch.kind !== undefined) existing.kind = patch.kind;
  if (patch.locations !== undefined && patch.locations.length > 0) existing.locations = patch.locations;
  if (patch.status !== undefined) existing.status = patch.status;
  if (patch.result !== undefined) existing.result = patch.result;
  if (patch.activity !== undefined) {
    const merged = mergeToolActivity(existing.activity, patch.activity);
    if (merged !== undefined) existing.activity = merged;
  }
  existing.activity = finalizeToolBlockActivity(existing);
}

/** Fold a sibling `diff` event/block into its owning `tool_call` block's `activity.changes`. */
export function foldDiffIntoToolBlock(toolBlock: ToolCallBlockLike, diff: ToolDiffLike): void {
  const counts = countDiffLines(diff.unified);
  const incoming: ToolFileChange = {
    path: diff.path,
    change: diff.change ?? 'edit',
    ...(diff.unified !== undefined ? { unified: diff.unified } : {}),
    ...counts,
  };
  const base = ensureToolActivity(toolBlock);
  const changes = [...(base.changes ?? [])];
  const index = changes.findIndex((item) => sameChange(item, incoming));
  if (index >= 0) {
    const current = changes[index];
    if (current !== undefined) {
      changes[index] = {
        ...current,
        ...incoming,
        ...(incoming.unified === undefined && current.unified !== undefined
          ? { unified: current.unified }
          : {}),
        ...(incoming.addedLines === undefined && current.addedLines !== undefined
          ? { addedLines: current.addedLines }
          : {}),
        ...(incoming.removedLines === undefined && current.removedLines !== undefined
          ? { removedLines: current.removedLines }
          : {}),
      };
    }
  } else {
    changes.push(incoming);
  }
  toolBlock.activity = finalizeToolBlockActivity({
    ...toolBlock,
    activity: { ...base, changes },
  });
}
