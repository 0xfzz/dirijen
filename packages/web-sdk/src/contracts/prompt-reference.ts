/**
 * Portable prompt-reference model for mentioning files, line ranges, git diff
 * selections, and prior sessions inside the web composer.
 */

import { createDirijenBlockPrompt, createDirijenCustomBlock } from '@dirijen/protocol';

export interface MentionLineRange {
  readonly start: number;
  readonly end: number;
}

export const MENTION_LABEL_ATTRIBUTE = 'data-mention-label';
export const MENTION_CONTEXT_ATTRIBUTE = 'data-mention-context';
export const MENTION_OWN_ATTRIBUTE = 'data-mention-own';

export interface MentionTarget {
  /** Workspace-relative or full path. */
  readonly label: string;
  /** Optional 1-based inclusive line range. */
  readonly range?: MentionLineRange | undefined;
  /** Optional context such as `commit abc1234`. */
  readonly context?: string | undefined;
  /** Selected verbatim lines, if any. */
  readonly text?: string | undefined;
}

export type AgentCostTier = 'free' | 'economy' | 'standard' | 'frontier';

export type PromptReferenceKind =
  | 'file'
  | 'directory'
  | 'selection'
  | 'git-diff'
  | 'session'
  | 'agent-session'
  | 'agent-profile';

export interface AgentAttachOptions {
  readonly role?: string;
  readonly name?: string;
  readonly autoSettle?: 'on_turn_end' | 'explicit_only';
}

export interface AgentSpawnOptions {
  readonly role?: string;
  readonly name?: string;
  readonly workspaceMode?: 'shared' | 'isolated' | 'readonly';
  readonly baseRef?: string;
  readonly fromParticipantId?: string;
  readonly dependsOn?: readonly string[];
  readonly includeDirty?: boolean;
  readonly effort?: string;
  readonly permissionMode?: string;
  readonly maxCostTier?: AgentCostTier;
  readonly autoSettle?: 'on_turn_end' | 'explicit_only';
}

export type AgentTargetOptions = AgentAttachOptions | AgentSpawnOptions;

export interface PromptReference {
  readonly id: string;
  readonly kind: PromptReferenceKind;
  /** Short badge label, e.g. `shell.tsx:42-58`. */
  readonly name: string;
  /** Full header detail, e.g. `/repo/src/shell.tsx:42-58 in commit abc1234`. */
  readonly detail: string;
  /** Inline `@token` written into the draft. */
  readonly token: string;
  /** File path associated with this mention. */
  readonly path: string;
  /** Optional line range. */
  readonly range?: MentionLineRange | undefined;
  /** Optional context label (e.g. `commit abc1234`). */
  readonly context?: string | undefined;
  /** Formatted text block sent with the prompt. */
  readonly serialized: string;
  /** Raw snippet body (without header/fences) for previewing in the composer. */
  readonly snippet?: string | undefined;
  /** Session mentions and agent-session targets: the referenced session id. */
  readonly sessionId?: string | undefined;
  /** Session mentions and agent targets: the referenced session's adapter id, when known. */
  readonly adapterId?: string | undefined;
  /** Session mentions only: a short recall excerpt attached to the mention. */
  readonly excerpt?: string | undefined;
  /** Agent profile targets only: the catalog profile id. */
  readonly profileId?: string | undefined;
  /** Agent profile targets only: the bound model id, or null for fixed-model adapters. */
  readonly model?: string | null | undefined;
  /** Agent profile targets only: the profile's cost tier. */
  readonly costTier?: AgentCostTier | undefined;
  /** Agent delegation targets only: per-target attach/spawn configuration. */
  readonly agentOptions?: AgentTargetOptions | undefined;
}

export interface AgentSessionTargetReference extends PromptReference {
  readonly kind: 'agent-session';
  readonly sessionId: string;
  readonly agentOptions?: AgentAttachOptions | undefined;
}

export interface AgentProfileTargetReference extends PromptReference {
  readonly kind: 'agent-profile';
  readonly profileId: string;
  readonly adapterId: string;
  readonly model: string | null;
  readonly costTier: AgentCostTier;
  readonly agentOptions?: AgentSpawnOptions | undefined;
}

export interface PromptReferenceInput extends Partial<Omit<MentionTarget, 'label'>> {
  readonly kind: PromptReferenceKind;
  readonly name?: string | undefined;
  readonly label: string;
  readonly token?: string | undefined;
  readonly id?: string | undefined;
  /** Session mentions and agent-session targets: required for those kinds. */
  readonly sessionId?: string | undefined;
  /** Session mentions and agent targets: adapter that owns the referenced session. */
  readonly adapterId?: string | undefined;
  /** Session mentions only: recall excerpt to embed in the serialized block. */
  readonly excerpt?: string | undefined;
  /** Agent profile targets only: catalog profile id. */
  readonly profileId?: string | undefined;
  /** Agent profile targets only: bound model id (or null for fixed-model adapters). */
  readonly model?: string | null | undefined;
  /** Agent profile targets only: profile cost tier. */
  readonly costTier?: AgentCostTier | undefined;
  /** Agent targets only: attach/spawn options. */
  readonly agentOptions?: AgentTargetOptions | undefined;
}

function fingerprint(value: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

export function referencePath(root: string, path: string): string {
  const target = path.trim();
  if (target === '') return '';
  if (target.startsWith('/') || /^[A-Za-z]:[\\/]/.test(target)) return target;
  const base = root.trim().replace(/[\\/]+$/, '');
  if (base === '') return target;
  return `${base}/${target.replace(/^\.\//, '')}`;
}

export function mentionRange(startLine: number, endLine: number): MentionLineRange | null {
  if (!Number.isFinite(startLine) || !Number.isFinite(endLine)) return null;
  const first = Math.trunc(Math.min(startLine, endLine));
  const last = Math.trunc(Math.max(startLine, endLine));
  if (first < 1 || last < 1) return null;
  return { start: first, end: last };
}

function rangeSuffix(range: MentionLineRange | undefined): string {
  if (range === undefined) return '';
  return range.start === range.end ? `:${range.start}` : `:${range.start}-${range.end}`;
}

export function mentionHeader(target: MentionTarget): string {
  const label = target.label.trim();
  if (label === '') return '';
  const context = target.context?.trim() ?? '';
  return `${label}${rangeSuffix(target.range)}${context === '' ? '' : ` in ${context}`}`;
}

function fenceFor(text: string): string {
  let longest = 0;
  let run = 0;
  for (const char of text) {
    if (char === '`') run += 1;
    else run = 0;
    longest = Math.max(longest, run);
  }
  return '`'.repeat(Math.max(3, longest + 1));
}

export function mentionReference(target: MentionTarget): string {
  const header = mentionHeader(target);
  if (header === '') return '';
  const text = target.text;
  if (text === undefined || text === '') return header;
  const fence = fenceFor(text);
  return `${header}\n${fence}\n${text}\n${fence}`;
}

function fileNameFromLabel(label: string): string {
  const trimmed = label.trim();
  const trailingSlash = /[\\/]$/.test(trimmed);
  const parts = trimmed.split(/[\\/]/).filter((part) => part !== '');
  if (parts.length === 0) return label;
  return `${parts[parts.length - 1] ?? label}${trailingSlash ? '/' : ''}`;
}

/**
 * Session mentions mirror the file token shape with a kind prefix
 * (`@session:<label>`, cf. `@app.ts:10-12` for files) so `composePromptWithReferences`
 * can treat every kind uniformly: the token in prose is replaced by `name`, and
 * the serialized block (label + recall excerpt) is appended for the agent.
 * `path` stays the label, as for every other kind; the machine-readable pointer
 * lives in `sessionId`/`adapterId` and in the serialized header.
 */
function buildSessionPromptReference(input: PromptReferenceInput, label: string): PromptReference | null {
  const sessionId = input.sessionId?.trim() ?? '';
  if (sessionId === '') return null;
  const adapterId = input.adapterId?.trim();
  const excerpt = input.excerpt !== undefined && input.excerpt !== '' ? input.excerpt : input.text;
  const name = input.name?.trim() || label;
  const rawToken = input.token?.trim() || `@session:${label}`;
  const token = rawToken.startsWith('@') ? rawToken : `@${rawToken}`;
  const header = `${label} (session ${sessionId}${adapterId ? `, ${adapterId}` : ''})`;
  const serialized =
    excerpt !== undefined && excerpt !== ''
      ? `${header}\n${fenceFor(excerpt)}\n${excerpt}\n${fenceFor(excerpt)}`
      : header;
  return {
    id: input.id?.trim() || fingerprint(`${input.kind}|${serialized}`),
    kind: 'session',
    name,
    detail: header,
    token,
    path: label,
    serialized,
    sessionId,
    ...(adapterId ? { adapterId } : {}),
    ...(excerpt !== undefined && excerpt !== '' ? { excerpt, snippet: excerpt } : {}),
  };
}

function normalizeToken(raw: string | undefined, fallback: string): string {
  const value = raw?.trim() || fallback;
  return value.startsWith('@') ? value : `@${value}`;
}

function tokenSlug(label: string): string {
  const collapsed = label
    .trim()
    .replace(/\s+/g, '-')
    .replace(/[^A-Za-z0-9._~/-]/g, '');
  return collapsed === '' ? 'agent' : collapsed;
}

function sanitizeAttachOptions(options: AgentAttachOptions | undefined): AgentAttachOptions | undefined {
  if (options === undefined) return undefined;
  const role = options.role?.trim();
  const name = options.name?.trim();
  const autoSettle = options.autoSettle;
  if (
    (role === undefined || role === '') &&
    (name === undefined || name === '') &&
    autoSettle === undefined
  ) {
    return undefined;
  }
  return {
    ...(role !== undefined && role !== '' ? { role } : {}),
    ...(name !== undefined && name !== '' ? { name } : {}),
    ...(autoSettle !== undefined ? { autoSettle } : {}),
  };
}

function sanitizeSpawnOptions(options: AgentSpawnOptions | undefined): AgentSpawnOptions | undefined {
  if (options === undefined) return undefined;
  const role = options.role?.trim();
  const name = options.name?.trim();
  const baseRef = options.baseRef?.trim();
  const fromParticipantId = options.fromParticipantId?.trim();
  const dependsOn = options.dependsOn
    ?.map((dep) => dep.trim())
    .filter((dep, index, arr) => dep !== '' && arr.indexOf(dep) === index);
  const effort = options.effort?.trim();
  const permissionMode = options.permissionMode?.trim();
  const cleaned: AgentSpawnOptions = {
    ...(role !== undefined && role !== '' ? { role } : {}),
    ...(name !== undefined && name !== '' ? { name } : {}),
    ...(options.workspaceMode !== undefined ? { workspaceMode: options.workspaceMode } : {}),
    ...(baseRef !== undefined && baseRef !== '' ? { baseRef } : {}),
    ...(fromParticipantId !== undefined && fromParticipantId !== '' ? { fromParticipantId } : {}),
    ...(dependsOn !== undefined && dependsOn.length > 0 ? { dependsOn } : {}),
    ...(options.includeDirty !== undefined ? { includeDirty: options.includeDirty } : {}),
    ...(effort !== undefined && effort !== '' ? { effort } : {}),
    ...(permissionMode !== undefined && permissionMode !== '' ? { permissionMode } : {}),
    ...(options.maxCostTier !== undefined ? { maxCostTier: options.maxCostTier } : {}),
    ...(options.autoSettle !== undefined ? { autoSettle: options.autoSettle } : {}),
  };
  return Object.keys(cleaned).length === 0 ? undefined : cleaned;
}

/** Build an existing-session delegation target (`@agent:<label>`). */
export function buildAgentSessionTargetReference(
  input: PromptReferenceInput,
): AgentSessionTargetReference | null {
  const label = input.label.trim();
  const sessionId = input.sessionId?.trim() ?? '';
  if (label === '' || sessionId === '') return null;
  const adapterId = input.adapterId?.trim();
  const name = input.name?.trim() || label;
  const token = normalizeToken(input.token, `@agent:${tokenSlug(label)}`);
  const header = `${label} (session ${sessionId}${adapterId ? `, ${adapterId}` : ''})`;
  const agentOptions = sanitizeAttachOptions(input.agentOptions as AgentAttachOptions | undefined);
  return {
    id: input.id?.trim() || fingerprint(`agent-session|${sessionId}|${header}`),
    kind: 'agent-session',
    name,
    detail: header,
    token,
    path: sessionId,
    serialized: header,
    sessionId,
    ...(adapterId ? { adapterId } : {}),
    ...(agentOptions !== undefined ? { agentOptions } : {}),
  };
}

/** Build a catalog-agent spawn target (`@spawn:<profileId>`). */
export function buildAgentProfileTargetReference(
  input: PromptReferenceInput,
): AgentProfileTargetReference | null {
  const profileId = input.profileId?.trim() ?? '';
  const label = input.label.trim() || profileId;
  if (profileId === '' || label === '') return null;
  const adapterId = input.adapterId?.trim() ?? '';
  const model = input.model ?? null;
  const costTier: AgentCostTier = input.costTier ?? 'standard';
  const name = input.name?.trim() || label;
  const token = normalizeToken(input.token, `@spawn:${profileId}`);
  const modelLabel = adapterId !== '' ? `${adapterId}:${model ?? 'fixed'}` : (model ?? 'fixed');
  const header = `${label} (profile ${profileId}, ${modelLabel}, ${costTier})`;
  const agentOptions = sanitizeSpawnOptions(input.agentOptions as AgentSpawnOptions | undefined);
  return {
    id: input.id?.trim() || fingerprint(`agent-profile|${profileId}|${header}`),
    kind: 'agent-profile',
    name,
    detail: header,
    token,
    path: profileId,
    serialized: header,
    profileId,
    adapterId,
    model,
    costTier,
    ...(agentOptions !== undefined ? { agentOptions } : {}),
  };
}

/** True for delegation targets (`agent-session`, `agent-profile`), never recall/file references. */
export function isCoordinationTargetReference(ref: Pick<PromptReference, 'kind'>): boolean {
  return ref.kind === 'agent-session' || ref.kind === 'agent-profile';
}

export function buildPromptReference(input: PromptReferenceInput): PromptReference | null {
  const label = input.label.trim();
  if (label === '') return null;
  if (input.kind === 'session') return buildSessionPromptReference(input, label);
  if (input.kind === 'agent-session') return buildAgentSessionTargetReference(input);
  if (input.kind === 'agent-profile') return buildAgentProfileTargetReference(input);
  const context = input.context?.trim();
  const header = mentionHeader({
    label,
    ...(input.range !== undefined ? { range: input.range } : {}),
    ...(context !== undefined && context !== '' ? { context } : {}),
  });
  if (header === '') return null;
  const serialized = mentionReference({
    label,
    ...(input.range !== undefined ? { range: input.range } : {}),
    ...(context !== undefined && context !== '' ? { context } : {}),
    ...(input.text !== undefined ? { text: input.text } : {}),
  });
  const baseName = input.name?.trim() || `${fileNameFromLabel(label)}${rangeSuffix(input.range)}`;
  const rawToken = input.token?.trim() || `@${fileNameFromLabel(label)}${rangeSuffix(input.range)}`;
  const token = rawToken.startsWith('@') ? rawToken : `@${rawToken}`;
  return {
    id: input.id?.trim() || fingerprint(`${input.kind}|${serialized}`),
    kind: input.kind,
    name: baseName,
    detail: header,
    token,
    path: label,
    ...(input.range !== undefined ? { range: input.range } : {}),
    ...(context !== undefined && context !== '' ? { context } : {}),
    serialized,
    ...(input.text !== undefined && input.text !== '' ? { snippet: input.text } : {}),
  };
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function tokenPattern(token: string): RegExp {
  return new RegExp(`(?<![\\w@])(${escapeRegex(token)})(?![\\w:-])`, 'g');
}

export function uniqueReference(
  current: readonly PromptReference[],
  incoming: PromptReference,
): PromptReference {
  let token = incoming.token;
  let id = incoming.id;
  let suffix = 2;
  while (current.some((ref) => ref.token === token)) {
    token = `${incoming.token}#${suffix}`;
    id = `${incoming.id}-${suffix}`;
    suffix += 1;
  }
  return token === incoming.token ? incoming : { ...incoming, id, token };
}

export function insertReferenceToken(
  text: string,
  reference: PromptReference,
  caret: number,
): { text: string; caret: number } {
  const safeCaret = Math.max(0, Math.min(caret, text.length));
  const before = text.slice(0, safeCaret);
  const after = text.slice(safeCaret);
  const lead = before === '' || /\s$/.test(before) ? '' : ' ';
  const trail = /^\s/.test(after) ? '' : ' ';
  return {
    text: `${before}${lead}${reference.token}${trail}${after}`,
    caret: safeCaret + lead.length + reference.token.length + trail.length,
  };
}

export function removeReferenceToken(text: string, reference: PromptReference): string {
  return text
    .replace(tokenPattern(reference.token), '')
    .replace(/[ \t]{2,}/g, ' ')
    .trimStart();
}

/**
 * Find the first character offset of `reference.token` in `text`, or `-1` when
 * the token is not inline in the prose.
 */
export function findReferenceTokenIndex(text: string, token: string): number {
  const pattern = tokenPattern(token);
  const match = pattern.exec(text);
  return match?.index ?? -1;
}

export type PromptTextSegment =
  | { readonly kind: 'text'; readonly text: string; readonly start: number; readonly end: number }
  | {
      readonly kind: 'reference';
      readonly reference: PromptReference;
      readonly rawToken: string;
      readonly start: number;
      readonly end: number;
    };

/**
 * Split `text` into alternating plain-text and inline-reference segments using
 * the active `references` list. Non-overlapping earliest (longest-tiebreak)
 * matches win so chips render reliably in exact inline order.
 */
export function segmentPromptText(text: string, references: readonly PromptReference[]): PromptTextSegment[] {
  if (text === '') return [];
  if (references.length === 0) return [{ kind: 'text', text, start: 0, end: text.length }];

  const candidates: Array<{ start: number; end: number; rawToken: string; reference: PromptReference }> = [];
  for (const reference of references) {
    if (reference.token.trim() === '') continue;
    const pattern = tokenPattern(reference.token);
    let match = pattern.exec(text);
    while (match !== null) {
      const start = match.index;
      const rawToken = match[1] ?? match[0];
      candidates.push({ start, end: start + rawToken.length, rawToken, reference });
      if (match[0].length === 0) pattern.lastIndex += 1;
      match = pattern.exec(text);
    }
  }
  if (candidates.length === 0) return [{ kind: 'text', text, start: 0, end: text.length }];

  candidates.sort((a, b) => (a.start !== b.start ? a.start - b.start : b.end - a.end));
  const segments: PromptTextSegment[] = [];
  let cursor = 0;
  for (const candidate of candidates) {
    if (candidate.start < cursor) continue;
    if (candidate.start > cursor) {
      segments.push({
        kind: 'text',
        text: text.slice(cursor, candidate.start),
        start: cursor,
        end: candidate.start,
      });
    }
    segments.push({
      kind: 'reference',
      reference: candidate.reference,
      rawToken: candidate.rawToken,
      start: candidate.start,
      end: candidate.end,
    });
    cursor = candidate.end;
  }
  if (cursor < text.length) {
    segments.push({ kind: 'text', text: text.slice(cursor), start: cursor, end: text.length });
  }
  return segments;
}

/**
 * Move an existing inline `@token` to `caret`, or insert it there if absent,
 * avoiding duplicate tokens and keeping the surrounding whitespace tidy.
 */
export function moveReferenceToken(
  text: string,
  reference: PromptReference,
  caret: number,
): { text: string; caret: number } {
  const safeCaret = Math.max(0, Math.min(caret, text.length));
  const pattern = tokenPattern(reference.token);
  const match = pattern.exec(text);
  if (match === null) {
    return insertReferenceToken(text, reference, safeCaret);
  }
  const start = match.index;
  const end = start + match[0].length;
  let cutStart = start;
  let cutEnd = end;
  // Consume at most one neighboring horizontal space so removing the token
  // doesn't leave doubled spaces behind.
  if (end < text.length && text[end] === ' ') {
    cutEnd += 1;
  } else if (start > 0 && text[start - 1] === ' ') {
    cutStart -= 1;
  }
  const stripped = `${text.slice(0, cutStart)}${text.slice(cutEnd)}`;
  const removedLen = cutEnd - cutStart;
  const adjustedCaret =
    safeCaret <= cutStart ? safeCaret : safeCaret >= cutEnd ? safeCaret - removedLen : cutStart;
  return insertReferenceToken(stripped, reference, adjustedCaret);
}

/**
 * Order references consistently with how they appear in the composer: inline
 * references first (ordered by their position in `text`), followed by any
 * tray-only references in their bar order.
 */
export function orderPromptReferences<T extends Pick<PromptReference, 'token'>>(
  text: string,
  references: readonly T[],
): T[] {
  if (references.length <= 1) return [...references];
  return references
    .map((ref, index) => ({
      ref,
      index,
      offset: ref.token ? findReferenceTokenIndex(text, ref.token) : -1,
    }))
    .sort((a, b) => {
      const aInline = a.offset >= 0;
      const bInline = b.offset >= 0;
      if (aInline && bInline && a.offset !== b.offset) return a.offset - b.offset;
      if (aInline !== bInline) return aInline ? -1 : 1;
      return a.index - b.index;
    })
    .map((entry) => entry.ref);
}

/** Normalize a workspace path relative to `cwd` when inside it. */
export function relativeReferencePath(path: string, cwd?: string | undefined): string {
  const target = path.trim();
  if (target === '' || !cwd) return target;
  const normalizedTarget = target.replace(/\\/g, '/');
  const trailingSlash = /\/+$/.test(normalizedTarget);
  const trimmedTarget = normalizedTarget.replace(/\/+$/, '');
  const normalizedCwd = cwd.trim().replace(/\\/g, '/').replace(/\/+$/, '');
  if (normalizedCwd === '') return hasTrailingSlash(target) ? `${trimmedTarget}/` : trimmedTarget;
  if (trimmedTarget === normalizedCwd) {
    const leaf = fileNameFromLabel(target);
    return trailingSlash && !leaf.endsWith('/') ? `${leaf}/` : leaf;
  }
  if (trimmedTarget.startsWith(`${normalizedCwd}/`)) {
    const rel = trimmedTarget.slice(normalizedCwd.length + 1);
    return trailingSlash && !rel.endsWith('/') ? `${rel}/` : rel;
  }
  return trailingSlash ? `${trimmedTarget}/` : trimmedTarget;
}

function hasTrailingSlash(value: string): boolean {
  return /[\\/]$/.test(value.trim());
}

const REFERENCE_KIND_LABELS: Record<'file' | 'directory' | 'selection' | 'git-diff', string> = {
  file: 'File',
  directory: 'Directory',
  selection: 'Code selection',
  'git-diff': 'Git diff',
};

const REFERENCED_CONTEXT_NOTE =
  'User-referenced files, folders, code selections, and diffs. Paths are relative to the session workspace unless absolute.';

/** Keep untrusted reference text from closing or spoofing the surrounding prompt block. */
function neutralizePromptBlockTags(text: string): string {
  return text.replace(
    /<(\/?)\s*(dirijen_referenced_context|reference)\b/gi,
    (_match, slash: string, tag: string) => `‹${slash}${tag}`,
  );
}

/**
 * Format non-session prompt references (`file`, `directory`, `selection`, `git-diff`) into a
 * clean, unambiguous `<dirijen_referenced_context>` block for the harness without
 * mutating the user's visible prompt prose. Each item is a custom inner tag.
 */
export function formatPromptReferencesContext(
  references: readonly Pick<
    PromptReference,
    'kind' | 'name' | 'detail' | 'path' | 'range' | 'context' | 'snippet' | 'excerpt'
  >[],
  opts?: { readonly cwd?: string | undefined },
): string | undefined {
  const items = references.filter(
    (
      ref,
    ): ref is typeof ref & {
      kind: 'file' | 'directory' | 'selection' | 'git-diff';
    } =>
      ref.kind === 'file' || ref.kind === 'directory' || ref.kind === 'selection' || ref.kind === 'git-diff',
  );
  if (items.length === 0) return undefined;
  const block = createDirijenBlockPrompt('referenced_context', {
    note: REFERENCED_CONTEXT_NOTE,
  });
  for (const [idx, ref] of items.entries()) {
    const kindLabel = REFERENCE_KIND_LABELS[ref.kind];
    const rawName = ref.name.trim();
    const rel = relativeReferencePath(ref.path, opts?.cwd);
    const suffix = rangeSuffix(ref.range);
    const displayTarget = neutralizePromptBlockTags(`${rel || rawName}${suffix}`);
    const metaParts: string[] = [];
    if (ref.path && rel !== ref.path) metaParts.push(`path: ${neutralizePromptBlockTags(ref.path)}`);
    if (ref.context) metaParts.push(neutralizePromptBlockTags(ref.context));
    const meta = metaParts.length > 0 ? ` (${metaParts.join(', ')})` : '';
    const header = `[${idx + 1}] ${kindLabel}: ${displayTarget}${meta}`;
    const attrs: Record<string, string | number> = {
      index: idx + 1,
      kind: ref.kind,
    };
    if (rawName !== '') attrs['name'] = rawName;
    const targetPath = rel || rawName;
    if (targetPath !== '') attrs['path'] = targetPath;
    if (ref.path && rel !== ref.path) attrs['absolute-path'] = ref.path;
    if (ref.range) {
      attrs['start'] = ref.range.start;
      attrs['end'] = ref.range.end;
    }
    if (ref.context !== undefined && ref.context.trim() !== '') {
      attrs['context'] = ref.context.trim();
    }
    const body = neutralizePromptBlockTags((ref.snippet ?? ref.excerpt ?? '').trim());
    const fence = body === '' ? undefined : fenceFor(body);
    const renderedBody = fence === undefined ? header : `${header}\n${fence}\n${body}\n${fence}`;
    createDirijenCustomBlock(block, 'reference', { attributes: attrs, body: renderedBody });
  }
  return block.render();
}

/**
 * Keep only references whose `@token` is still present in `text` (when tokens are
 * used), or keep all explicitly attached references. Kind-agnostic by design:
 * a session token (`@session:<label>`) follows the same replace-token-with-name
 * plus append-serialized-block path as file and git-diff tokens.
 */
export function composePromptWithReferences(draft: string, references: readonly PromptReference[]): string {
  const blocks: string[] = [];
  let prose = draft;
  const used: PromptReference[] = [];

  for (const ref of references) {
    if (tokenPattern(ref.token).test(prose)) {
      used.push(ref);
      // Strip bare standalone tokens if prose has other words, or replace inline token with readable name
      prose = prose.replace(tokenPattern(ref.token), ref.name);
    } else {
      used.push(ref);
    }
  }

  const trimmedProse = prose.replace(/[ \t]{2,}/g, ' ').trim();
  const singleBareToken = used.length === 1 && used[0] !== undefined && trimmedProse === used[0].name;

  if (trimmedProse !== '' && !singleBareToken) {
    blocks.push(trimmedProse);
  }
  for (const ref of used) {
    // Delegation targets compile through the skill-mediated mention block
    // server-side; their placeholder serialized text must never leak here.
    if (isCoordinationTargetReference(ref)) continue;
    if (ref.serialized.trim() !== '') {
      blocks.push(ref.serialized.trim());
    }
  }
  return blocks.join('\n\n');
}

/**
 * Plain prose for a draft with each reference token replaced by its readable
 * label, without appending the serialized blocks sent to the agent. Used for
 * UI metadata such as the auto-derived session title so a mention token never
 * leaks into the sidebar/header title.
 */
export function composePromptTitle(draft: string, references: readonly PromptReference[]): string {
  let prose = draft;
  for (const ref of references) {
    const pattern = tokenPattern(ref.token);
    if (pattern.test(prose)) {
      prose = prose.replace(pattern, ref.name);
    }
  }
  const trimmed = prose.replace(/[ \t]{2,}/g, ' ').trim();
  if (trimmed !== '') return trimmed;
  return references
    .map((ref) => ref.name.trim())
    .filter((name) => name !== '')
    .join(', ');
}
