/**
 * One grammar for composer `@` mentions: tokenization at the caret, session
 * trigger classification, token formatting, and range/trigger insertion.
 *
 * Palette, completion providers, and trigger helpers all consume this module so
 * `@` parsing and edit insertion cannot drift between entry points.
 */
import type { PromptReference } from '@dirijen/web-sdk';

export type MentionPrefix = 'plain' | 'spawn' | 'agent' | 'session';

export interface MentionTokenSpan {
  readonly start: number;
  readonly end: number;
  readonly query: string;
}

export interface MentionMatch extends MentionTokenSpan {
  readonly prefix: MentionPrefix;
  readonly term: string;
}

/** Characters that allow an `@` to start a mention (word boundary rule). */
const MENTION_LEAD_BOUNDARY_RE = /[\s([{'"`,]/;
const MENTION_LEAD_BOUNDARY_END_RE = /[\s([{'"`,]$/;

export interface MentionReplacement {
  readonly text: string;
  readonly caret: number;
}

export interface MentionReplacementOptions {
  /**
   * Append a separating space after a finalized mention token unless the
   * following text already starts with whitespace. Directory drill-in keeps
   * the caret inside the token and opts out.
   */
  readonly trailingSpace?: boolean | undefined;
}

/**
 * Parse the whitespace-delimited token ending at `cursor` and locate its last
 * `@`. Returns null when there is no `@`, the cursor is out of range, or the
 * `@` is not at a word boundary (so emails never trigger).
 */
export function parseMentionTokenAt(text: string, cursor: number): MentionTokenSpan | null {
  if (cursor < 1 || cursor > text.length) return null;
  let tokenStart = cursor;
  while (tokenStart > 0 && !/\s/.test(text[tokenStart - 1] as string)) {
    tokenStart -= 1;
  }
  const token = text.slice(tokenStart, cursor);
  const atOffset = token.lastIndexOf('@');
  if (atOffset < 0) return null;
  const atIndex = tokenStart + atOffset;
  const prevChar = atIndex > 0 ? (text[atIndex - 1] as string) : '';
  if (prevChar !== '' && !MENTION_LEAD_BOUNDARY_RE.test(prevChar)) return null;
  return { start: atIndex, end: cursor, query: text.slice(atIndex + 1, cursor) };
}

/** Parse the plain workspace-file `@` query at the cursor. */
export function findMentionPaletteMatch(
  text: string,
  cursor: number,
  references: readonly Pick<PromptReference, 'token'>[] = [],
): MentionMatch | null {
  const raw = parseMentionTokenAt(text, cursor);
  if (raw === null) return null;
  if (isInlineMentionQuery(raw.query)) return null;
  // The `@` of a chip already names something: with the caret against it there is
  // nothing to search for, and an open palette would swallow Enter.
  const chip = references.some(
    ({ token }) => text.startsWith(token, raw.start) && raw.end <= raw.start + token.length,
  );
  if (chip) return null;
  return { ...raw, prefix: 'plain', term: raw.query };
}

/** Inline `@plugin:<id>` / `@recipe:<id>` queries never open the workspace file palette. */
export function isInlineMentionQuery(query: string): boolean {
  const lowered = query.toLowerCase();
  return lowered.startsWith('plugin:') || lowered.startsWith('recipe:');
}

export type InlineMentionPrefix = 'plugin' | 'recipe';

export interface InlineMentionToken {
  /** Index of the `@`. */
  readonly start: number;
  /** Index one past the last token character. */
  readonly end: number;
  readonly raw: string;
  readonly prefix: InlineMentionPrefix;
  readonly id: string;
}

const INLINE_MENTION_RE = /(^|[\s([{'"`,])@(plugin|recipe):([a-z][a-z0-9-]{1,47})(?![a-z0-9-])/g;

/** Canonical inline token for a plugin mention. */
export function pluginMentionToken(id: string): string {
  return `@plugin:${id}`;
}

/** Canonical inline token for a recipe mention. */
export function recipeMentionToken(id: string): string {
  return `@recipe:${id}`;
}

/** Every inline `@plugin:<id>` / `@recipe:<id>` token in text, in source order. */
export function findInlineMentionTokens(text: string): InlineMentionToken[] {
  INLINE_MENTION_RE.lastIndex = 0;
  const tokens: InlineMentionToken[] = [];
  let match = INLINE_MENTION_RE.exec(text);
  while (match !== null) {
    const prefix = match[1] ?? '';
    const kind = match[2] === 'plugin' ? 'plugin' : 'recipe';
    const id = match[3] ?? '';
    if (id !== '') {
      const tokenLength = 1 + kind.length + 1 + id.length;
      const start = match.index + prefix.length;
      tokens.push({
        start,
        end: start + tokenLength,
        raw: text.slice(start, start + tokenLength),
        prefix: kind,
        id,
      });
    }
    match = INLINE_MENTION_RE.exec(text);
  }
  return tokens;
}

/**
 * Whether an `@query` is a session-mention trigger (`@session:...` or a bare
 * `@ses_...` id prefix) rather than a workspace-file query.
 */
export function isSessionMentionQuery(query: string): boolean {
  const lowered = query.toLowerCase();
  return lowered.startsWith('session:') || lowered.startsWith('ses_');
}

/** The search term behind a session-mention query (`session:fix` -> `fix`). */
export function sessionSearchTerm(query: string): string {
  const lowered = query.toLowerCase();
  return lowered.startsWith('session:') ? query.slice('session:'.length) : query;
}

/** File-mention match excluding session triggers and inline `@plugin:` / `@recipe:` queries. */
export function findFileMentionMatch(text: string, cursor: number): MentionTokenSpan | null {
  const match = parseMentionTokenAt(text, cursor);
  if (match === null || isSessionMentionQuery(match.query) || isInlineMentionQuery(match.query)) {
    return null;
  }
  return match;
}

/** Session-mention match for `@session:<term>` and `@ses_<id-prefix>` only. */
export function findSessionMentionMatch(text: string, cursor: number): MentionTokenSpan | null {
  const match = parseMentionTokenAt(text, cursor);
  if (match === null || !isSessionMentionQuery(match.query)) return null;
  return match;
}

function clampCaret(text: string, caret: number): number {
  if (!Number.isFinite(caret)) return text.length;
  return Math.max(0, Math.min(Math.trunc(caret), text.length));
}

/**
 * Replace a mention trigger span with its resolved token. Finalized tokens get
 * a trailing space unless the following text already begins with whitespace;
 * callers that keep editing the token (directory drill-in) opt out.
 */
export function replaceMentionRange(
  text: string,
  start: number,
  end: number,
  token: string,
  options: MentionReplacementOptions = {},
): MentionReplacement {
  const safeStart = clampCaret(text, start);
  const safeEnd = Math.max(safeStart, clampCaret(text, end));
  const before = text.slice(0, safeStart);
  const after = text.slice(safeEnd);
  const includeTrailingSpace = options.trailingSpace !== false;
  const insertion = includeTrailingSpace && (after === '' || !/^\s/.test(after)) ? `${token} ` : token;
  return {
    text: `${before}${insertion}${after}`,
    caret: before.length + insertion.length,
  };
}

/**
 * Insert an `@` (or other) trigger at the caret, adding a leading space when
 * the preceding character is not a mention boundary / whitespace.
 */
export function insertMentionTrigger(text: string, caret: number, trigger = '@'): MentionReplacement {
  const safeCaret = clampCaret(text, caret);
  const before = text.slice(0, safeCaret);
  const after = text.slice(safeCaret);
  const needsLeadingSpace = before !== '' && !MENTION_LEAD_BOUNDARY_END_RE.test(before);
  const insertion = `${needsLeadingSpace ? ' ' : ''}${trigger}`;
  return {
    text: `${before}${insertion}${after}`,
    caret: before.length + insertion.length,
  };
}

function trimMentionPath(mentionPath: string): string {
  return mentionPath.replace(/[\\/]+$/, '');
}

/** Canonical inline token for a file mention path. */
export function fileMentionToken(mentionPath: string): string {
  return `@${trimMentionPath(mentionPath)}`;
}

/** Canonical inline token for a directory mention path (keeps trailing slash). */
export function directoryMentionToken(mentionPath: string): string {
  return `@${trimMentionPath(mentionPath)}/`;
}

/** `@session:<label>` with the label collapsed to one whitespace-free token. */
export function sessionMentionToken(label: string): string {
  const collapsed = label
    .trim()
    .replace(/\s+/g, '-')
    .replace(/[^A-Za-z0-9._~/-]/g, '');
  return `@session:${collapsed === '' ? 'session' : collapsed}`;
}

export interface SessionMentionToken {
  /** Index of the `@`. */
  readonly start: number;
  /** Index one past the last token character. */
  readonly end: number;
  readonly raw: string;
  /** Label after `@session:` (or the bare `@ses_…` text). */
  readonly label: string;
  /** Session id when the label itself is an id (e.g. `@session:ses_42`), else null. */
  readonly sessionId: string | null;
}

const SESSION_MENTION_RE =
  /(^|[\s([{'"`,])@session:([A-Za-z0-9._~/-]+)|(^|[\s([{'"`,])@(ses_[A-Za-z0-9_-]+)/g;

/** The session id a token label denotes, when it is id-shaped (`ses_…`). */
export function sessionMentionSessionId(label: string): string | null {
  return /^ses_[A-Za-z0-9_-]+$/.test(label) ? label : null;
}

/**
 * Every `@session:` / bare `@ses_…` token in `text`, tolerant of label
 * characters (`@session:Fix-auth.ts`) and of trailing sentence punctuation.
 */
export function findSessionMentionTokens(text: string): SessionMentionToken[] {
  SESSION_MENTION_RE.lastIndex = 0;
  const tokens: SessionMentionToken[] = [];
  let match = SESSION_MENTION_RE.exec(text);
  while (match !== null) {
    // A sentence-final `@session:ses_42.` keeps its period out of the token.
    const label = (match[2] ?? match[4] ?? '').replace(/\.+$/, '');
    const prefix = match[2] !== undefined ? (match[1] ?? '') : (match[3] ?? '');
    const start = match.index + prefix.length;
    if (label !== '') {
      const tokenLength = 1 + (match[2] !== undefined ? 'session:'.length : 0) + label.length;
      tokens.push({
        start,
        end: start + tokenLength,
        raw: text.slice(start, start + tokenLength),
        label,
        sessionId: sessionMentionSessionId(label),
      });
    }
    match = SESSION_MENTION_RE.exec(text);
  }
  return tokens;
}
