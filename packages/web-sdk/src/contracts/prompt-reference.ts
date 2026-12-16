/**
 * Portable prompt-reference model for mentioning files, line ranges, git diff
 * selections, and prior sessions inside the web composer.
 */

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

export type PromptReferenceKind = 'file' | 'selection' | 'git-diff' | 'session';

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
  /** Session mentions only (`kind: 'session'`): the referenced session id. */
  readonly sessionId?: string | undefined;
  /** Session mentions only: the referenced session's adapter id, when known. */
  readonly adapterId?: string | undefined;
  /** Session mentions only: a short recall excerpt attached to the mention. */
  readonly excerpt?: string | undefined;
}

export interface PromptReferenceInput extends Partial<Omit<MentionTarget, 'label'>> {
  readonly kind: PromptReferenceKind;
  readonly name?: string | undefined;
  readonly label: string;
  readonly token?: string | undefined;
  readonly id?: string | undefined;
  /** Session mentions only: required for `kind: 'session'`. */
  readonly sessionId?: string | undefined;
  /** Session mentions only: adapter that owns the referenced session. */
  readonly adapterId?: string | undefined;
  /** Session mentions only: recall excerpt to embed in the serialized block. */
  readonly excerpt?: string | undefined;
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
  const parts = label.split(/[\\/]/).filter((part) => part !== '');
  return parts.length === 0 ? label : (parts[parts.length - 1] ?? label);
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

export function buildPromptReference(input: PromptReferenceInput): PromptReference | null {
  const label = input.label.trim();
  if (label === '') return null;
  if (input.kind === 'session') return buildSessionPromptReference(input, label);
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
    if (ref.serialized.trim() !== '') {
      blocks.push(ref.serialized.trim());
    }
  }
  return blocks.join('\n\n');
}
