/**
 * Pure anchoring of review comments to diff lines: capture what was commented
 * on, then find those rows again after the diff changes, or call them stale.
 */

import {
  clipReviewText,
  fnv1a32Hex,
  REVIEW_LIMITS,
  type ReviewComment,
  type ReviewQuoteRow,
  type ReviewSide,
} from '@dirijen/web-sdk';
import type { GitDiffRow, ParsedPatchFile } from '../patch-parser.ts';

/** Unchanged neighbours kept on each side to tell repeated lines apart. */
const CONTEXT_LINES = 2;
/** A lone match without context must quote at least this much text to be trusted. */
const DISTINCT_CHARS = 8;

export interface ReviewAnchor {
  readonly before: readonly string[];
  readonly after: readonly string[];
  /** Fingerprint of the file's diff when the comment was written. */
  readonly digest: string;
}

export interface CapturedSelection extends Omit<ReviewAnchor, 'digest'> {
  readonly side: ReviewSide;
  readonly startLine: number;
  readonly endLine: number;
  readonly quote: readonly ReviewQuoteRow[];
}

export type DraftReviewComment = Omit<ReviewComment, 'stale'> & {
  readonly anchor: ReviewAnchor;
  readonly createdAt: number;
};

/** `unchecked`: the current diff is not available, so nothing is claimed. */
export type AnchorState = 'anchored' | 'moved' | 'stale' | 'unchecked';

export interface AnchorLocation {
  readonly state: AnchorState;
  readonly startLine: number;
  readonly endLine: number;
}

function lineOn(row: GitDiffRow, side: ReviewSide): number | null {
  return side === 'new' ? row.newLine : row.oldLine;
}

function sideLines(rows: readonly GitDiffRow[], side: ReviewSide): Map<number, string> {
  const lines = new Map<number, string>();
  for (const row of rows) {
    const line = lineOn(row, side);
    if (line !== null) lines.set(line, clipReviewText(row.text, REVIEW_LIMITS.rowChars));
  }
  return lines;
}

function neighbours(lines: ReadonlyMap<number, string>, from: number, count: number): string[] {
  const out: string[] = [];
  for (let line = from; line < from + count; line += 1) {
    const text = lines.get(line);
    if (text !== undefined) out.push(text);
  }
  return out;
}

const QUOTE_MARKERS = { '+': '+', '−': '-', ' ': ' ' } as const;

function quoteRow(row: GitDiffRow): ReviewQuoteRow {
  return { marker: QUOTE_MARKERS[row.marker], text: clipReviewText(row.text, REVIEW_LIMITS.rowChars) };
}

/**
 * Turn selected diff rows into a comment target: the span from the first to the
 * last selected row, cut where line numbers stop being consecutive.
 */
export function captureSelection(
  rows: readonly GitDiffRow[],
  selected: ReadonlySet<string>,
): CapturedSelection | null {
  const first = rows.findIndex((row) => selected.has(row.key));
  if (first < 0) return null;
  const last = rows.reduce((found, row, index) => (selected.has(row.key) ? index : found), first);
  const span = rows.slice(first, Math.min(last + 1, first + REVIEW_LIMITS.quoteRows));
  const side: ReviewSide = span.some((row) => row.newLine !== null) ? 'new' : 'old';
  let startLine: number | null = null;
  let endLine = 0;
  let length = 0;
  for (const row of span) {
    const line = lineOn(row, side);
    if (line !== null && startLine !== null && line !== endLine + 1) break;
    if (line !== null) {
      startLine ??= line;
      endLine = line;
    }
    length += 1;
  }
  if (startLine === null) return null;
  const lines = sideLines(rows, side);
  return {
    side,
    startLine,
    endLine,
    quote: span.slice(0, length).map(quoteRow),
    before: neighbours(lines, startLine - CONTEXT_LINES, CONTEXT_LINES),
    after: neighbours(lines, endLine + 1, CONTEXT_LINES),
  };
}

function patchRows(patch: ParsedPatchFile): GitDiffRow[] {
  return patch.hunks.flatMap((hunk) => hunk.rows);
}

export function patchDigest(patch: ParsedPatchFile | undefined): string {
  if (patch === undefined) return '';
  return fnv1a32Hex(
    patchRows(patch)
      .map((row) => `${row.oldLine ?? ''}:${row.newLine ?? ''}:${row.marker}${row.text}`)
      .join('\n'),
  );
}

function matching(expected: readonly string[], actual: readonly string[]): number {
  return expected.filter((text, index) => actual[index] === text).length;
}

/** Find the commented lines among `rows`. Ambiguity reads as stale, never as a guess. */
export function locateAnchor(comment: DraftReviewComment, rows: readonly GitDiffRow[]): AnchorLocation {
  const lines = sideLines(rows, comment.side);
  const opposite = comment.side === 'new' ? '-' : '+';
  const wanted = comment.quote.filter((row) => row.marker !== opposite).map((row) => row.text);
  const { before, after } = comment.anchor;
  const stale: AnchorLocation = { state: 'stale', startLine: comment.startLine, endLine: comment.endLine };
  if (wanted.length === 0) return stale;

  const candidates: { readonly start: number; readonly score: number }[] = [];
  for (const start of lines.keys()) {
    if (!wanted.every((text, offset) => lines.get(start + offset) === text)) continue;
    const preceding = neighbours(lines, start - before.length, before.length);
    const following = neighbours(lines, start + wanted.length, after.length);
    candidates.push({ start, score: matching(before, preceding) + matching(after, following) });
  }
  const best = Math.max(0, ...candidates.map((candidate) => candidate.score));
  const top = candidates.filter((candidate) => candidate.score === best);
  const inPlace = top.find((candidate) => candidate.start === comment.startLine);
  const chosen = inPlace ?? (top.length === 1 ? top[0] : undefined);
  const trusted = best > 0 || wanted.join('').trim().length >= DISTINCT_CHARS;
  if (chosen === undefined || !trusted) return stale;
  return {
    state: chosen.start === comment.startLine ? 'anchored' : 'moved',
    startLine: chosen.start,
    endLine: chosen.start + wanted.length - 1,
  };
}

export interface FileDiff {
  readonly patch: ParsedPatchFile | undefined;
  /** False while loading, truncated, or unreadable: absence then proves nothing. */
  readonly complete: boolean;
}

/** Current standing of a comment against its file's diff. */
export function resolveAnchor(comment: DraftReviewComment, diff: FileDiff): AnchorLocation {
  const recorded = { startLine: comment.startLine, endLine: comment.endLine };
  // A commit's diff never changes.
  if (comment.commit !== undefined) return { state: 'anchored', ...recorded };
  const { patch, complete } = diff;
  if (patch !== undefined && patchDigest(patch) === comment.anchor.digest) {
    return { state: 'anchored', ...recorded };
  }
  const found: AnchorLocation =
    patch === undefined ? { state: 'stale', ...recorded } : locateAnchor(comment, patchRows(patch));
  return found.state === 'stale' && !complete ? { state: 'unchecked', ...recorded } : found;
}

export interface PlacedComment {
  readonly comment: DraftReviewComment;
  readonly location: AnchorLocation;
}

export interface CommentPlacement {
  readonly byRowKey: ReadonlyMap<string, readonly PlacedComment[]>;
  /** Stale comments, and ones whose line is outside the rows on screen. */
  readonly unplaced: readonly PlacedComment[];
}

/** Put one file's comments under the last row each of them covers. */
export function placeComments(
  comments: readonly DraftReviewComment[],
  diff: FileDiff,
  visibleRows: readonly GitDiffRow[],
): CommentPlacement {
  const byRowKey = new Map<string, PlacedComment[]>();
  const unplaced: PlacedComment[] = [];
  for (const comment of comments) {
    const placed = { comment, location: resolveAnchor(comment, diff) };
    const row =
      placed.location.state === 'stale'
        ? undefined
        : visibleRows.find((candidate) => lineOn(candidate, comment.side) === placed.location.endLine);
    if (row === undefined) unplaced.push(placed);
    else byRowKey.set(row.key, [...(byRowKey.get(row.key) ?? []), placed]);
  }
  return { byRowKey, unplaced };
}
