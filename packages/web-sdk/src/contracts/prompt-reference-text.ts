/**
 * The `@token` of a prompt reference as it sits in draft text: finding, inserting,
 * moving and removing it without disturbing anything else the user wrote.
 */
import { type PromptReference, tokenPattern } from './prompt-reference.ts';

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

/**
 * Remove every inline `@token` of `reference` with the space that followed it. Nothing
 * else in the draft changes: indentation, double spaces and blank lines are the
 * user's. `caret` follows the text it was in.
 */
export function cutReferenceToken(
  text: string,
  reference: PromptReference,
  caret: number = text.length,
): { text: string; caret: number } {
  let out = text;
  let nextCaret = Math.max(0, Math.min(caret, text.length));
  for (const match of [...text.matchAll(tokenPattern(reference.token))].reverse()) {
    const start = match.index;
    const rest = out.slice(start + match[0].length).replace(/^[ \t]+/, '');
    const removed = out.length - start - rest.length;
    out = `${out.slice(0, start)}${rest}`;
    if (nextCaret > start) nextCaret = Math.max(start, nextCaret - removed);
  }
  return { text: out, caret: nextCaret };
}

export function removeReferenceToken(text: string, reference: PromptReference): string {
  return cutReferenceToken(text, reference).text;
}

/**
 * Find the first character offset of `reference.token` in `text`, or `-1` when
 * the token is not inline in the prose.
 */
export function findReferenceTokenIndex(text: string, token: string): number {
  if (token.trim() === '') return -1;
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
