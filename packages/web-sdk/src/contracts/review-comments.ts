/**
 * Diff review comments and the `review` prompt-reference kind that batches them
 * into one `<dirijen_review>` block. Comment text is user data, so every field is
 * bounded here, once, for the diff view, the server, and transcript previews.
 */

import { createDirijenBlockPrompt, neutralizeDirijenTags } from '@dirijen/protocol/prompt-block';
import { fnv1a32Hex, isRecord } from '../shared/primitives.ts';
import { isCommitSha, isRepoPath } from './git-types.ts';
import { buildPromptReference, type PromptReference } from './prompt-reference.ts';
import type { PromptReferenceKindSpec } from './prompt-reference-kinds.ts';

export const REVIEW_KIND = 'review';

export const REVIEW_LIMITS = {
  comments: 50,
  bodyChars: 4000,
  quoteRows: 40,
  rowChars: 300,
  pathChars: 1024,
  /** Paths, quoted rows, and bodies of one batch together. */
  totalChars: 64_000,
  lineNumber: 10_000_000,
} as const;

export type ReviewSide = 'old' | 'new';
export type ReviewMarker = '+' | '-' | ' ';

export interface ReviewQuoteRow {
  readonly marker: ReviewMarker;
  readonly text: string;
}

export interface ReviewComment {
  readonly id: string;
  /** Repository-relative file path. */
  readonly path: string;
  /** Which file version `startLine`/`endLine` number: before or after the change. */
  readonly side: ReviewSide;
  readonly startLine: number;
  readonly endLine: number;
  /** The diff rows the reviewer commented on. */
  readonly quote: readonly ReviewQuoteRow[];
  readonly body: string;
  /** Set when the comment was written on a commit's diff instead of the working tree. */
  readonly commit?: string | undefined;
  /** The quoted rows could no longer be located in the diff when the batch was sent. */
  readonly stale?: boolean | undefined;
}

export interface ReviewBatch {
  readonly comments: readonly ReviewComment[];
  /** Entries left out because they were malformed or over the batch limits. */
  readonly omitted: number;
}

/** Cut to `max` UTF-16 units without splitting a surrogate pair. */
export function clipReviewText(value: string, max: number): string {
  if (value.length <= max) return value;
  const cut = value.slice(0, max);
  return /[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut;
}

export function normalizeReviewBody(value: string): string {
  return clipReviewText(value.replace(/\r\n?/g, '\n').trim(), REVIEW_LIMITS.bodyChars).trim();
}

function parseLine(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isInteger(value)) return undefined;
  return value >= 1 && value <= REVIEW_LIMITS.lineNumber ? value : undefined;
}

function parseQuoteRow(raw: unknown): ReviewQuoteRow[] {
  if (!isRecord(raw) || typeof raw['text'] !== 'string') return [];
  const marker = raw['marker'];
  if (marker !== '+' && marker !== '-' && marker !== ' ') return [];
  return [{ marker, text: clipReviewText(raw['text'], REVIEW_LIMITS.rowChars) }];
}

/** Validate and bound one untrusted comment; `undefined` when unusable. */
export function parseReviewComment(raw: unknown): ReviewComment | undefined {
  if (!isRecord(raw)) return undefined;
  const { id, path, side, commit, quote } = raw;
  if (typeof id !== 'string' || id === '' || id.length > 128) return undefined;
  if (typeof path !== 'string' || path.length > REVIEW_LIMITS.pathChars || !isRepoPath(path)) {
    return undefined;
  }
  if (side !== 'old' && side !== 'new') return undefined;
  const startLine = parseLine(raw['startLine']);
  const endLine = parseLine(raw['endLine']);
  if (startLine === undefined || endLine === undefined || endLine < startLine) return undefined;
  const body = typeof raw['body'] === 'string' ? normalizeReviewBody(raw['body']) : '';
  if (body === '' || !Array.isArray(quote)) return undefined;
  return {
    id,
    path,
    side,
    startLine,
    endLine,
    quote: quote.slice(0, REVIEW_LIMITS.quoteRows).flatMap(parseQuoteRow),
    body,
    ...(typeof commit === 'string' && isCommitSha(commit) ? { commit } : {}),
    ...(raw['stale'] === true ? { stale: true } : {}),
  };
}

function commentChars(comment: ReviewComment): number {
  const quoted = comment.quote.reduce((sum, row) => sum + row.text.length, 0);
  return comment.path.length + comment.body.length + quoted;
}

/** Keep the leading comments that fit the batch limits. */
export function parseReviewBatch(raw: unknown): ReviewBatch {
  const source = isRecord(raw) ? raw : {};
  const entries = Array.isArray(source['comments']) ? source['comments'] : [];
  const declared = source['omitted'];
  let omitted = typeof declared === 'number' && Number.isInteger(declared) && declared > 0 ? declared : 0;
  const comments: ReviewComment[] = [];
  let chars = 0;
  for (const entry of entries) {
    const comment = parseReviewComment(entry);
    const size = comment === undefined ? 0 : commentChars(comment);
    const fits = comments.length < REVIEW_LIMITS.comments && chars + size <= REVIEW_LIMITS.totalChars;
    if (comment === undefined || !fits) {
      omitted += 1;
      continue;
    }
    chars += size;
    comments.push(comment);
  }
  return { comments, omitted };
}

export function formatReviewLines(comment: Pick<ReviewComment, 'startLine' | 'endLine'>): string {
  return comment.startLine === comment.endLine
    ? `${comment.startLine}`
    : `${comment.startLine}-${comment.endLine}`;
}

const REVIEW_NOTE =
  'Review comments from the user on your changes. Address every comment. Line numbers and quoted rows come from the diff the user reviewed; side=old numbers lines before the change. A comment marked stale no longer matches the current diff, so find the code before changing it.';

const CHILD_TAG = 'comment';

function fenceFor(text: string): string {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  return '`'.repeat(Math.max(3, longest + 1));
}

function commentBody(comment: ReviewComment): string {
  const quote = comment.quote.map((row) => `${row.marker}${row.text}`).join('\n');
  const fence = fenceFor(quote);
  const quoted = quote === '' ? '' : `${fence}diff\n${quote}\n${fence}\n`;
  return neutralizeDirijenTags(`${quoted}${comment.body}`, [CHILD_TAG]);
}

/** Render one batch as the block the agent reads. */
export function formatReviewBlock(batch: ReviewBatch): string {
  const omitted = batch.omitted > 0 ? batch.omitted : undefined;
  const block = createDirijenBlockPrompt(REVIEW_KIND, {
    note: REVIEW_NOTE,
    attributes: { count: batch.comments.length, omitted },
  });
  for (const [index, comment] of batch.comments.entries()) {
    block.custom(CHILD_TAG, {
      attributes: {
        index: index + 1,
        file: comment.path,
        lines: formatReviewLines(comment),
        side: comment.side,
        commit: comment.commit,
        stale: comment.stale === true ? true : undefined,
      },
      body: commentBody(comment),
    });
  }
  return block.render();
}

function batchData(batch: ReviewBatch): Readonly<Record<string, unknown>> {
  return { comments: batch.comments, ...(batch.omitted > 0 ? { omitted: batch.omitted } : {}) };
}

/** Batch comments into one prompt reference; `null` when none is usable. */
export function buildReviewReference(comments: readonly ReviewComment[]): PromptReference | null {
  const batch = parseReviewBatch({ comments });
  const first = batch.comments[0];
  if (first === undefined) return null;
  const count = batch.comments.length;
  const files = new Set(batch.comments.map((comment) => comment.path)).size;
  const name = count === 1 ? '1 review comment' : `${count} review comments`;
  const serialized = formatReviewBlock(batch);
  return buildPromptReference({
    kind: REVIEW_KIND,
    id: fnv1a32Hex(serialized),
    label: name,
    name,
    detail: `${name} on ${files === 1 ? first.path : `${files} files`}`,
    path: first.path,
    token: '@review',
    serialized,
    data: batchData(batch),
  });
}

/** Registered next to the built-ins by `prompt-reference-kinds.ts`. */
export const reviewPromptReferenceKind: PromptReferenceKindSpec = {
  kind: REVIEW_KIND,
  label: 'Review comments',
  blockSlug: REVIEW_KIND,
  normalizePath: (path) => (isRepoPath(path) ? path : null),
  parseData: (rawData) => {
    const batch = parseReviewBatch(rawData);
    return batch.comments.length === 0 ? undefined : batchData(batch);
  },
  context: {
    group: REVIEW_KIND,
    // Rendered from the sanitized payload: the client's `serialized` text is never forwarded.
    format: (references) =>
      references.map((reference) => formatReviewBlock(parseReviewBatch(reference.data))).join('\n\n'),
  },
};
