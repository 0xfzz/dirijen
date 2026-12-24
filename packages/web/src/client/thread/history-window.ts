/**
 * Pure bounded-window helpers for the transcript's native-history paging and
 * truncated-snapshot prefix preservation. Extracted from `use-thread.ts` so
 * the paging/merge rules can be modeled directly.
 */
import type { Message } from '@dirijen/web-sdk';

/** Newest native-history pages retained in memory; older pages are truncated. */
export const MAX_OLDER_PAGES = 50;
/** Hard bound on retained native-history messages across all `older` pages. */
export const MAX_OLDER_MESSAGES = 2_000;

export interface OlderWindowLimits {
  /** Maximum retained native-history pages. */
  readonly maxPages: number;
  /** Maximum retained native-history messages across those pages. */
  readonly maxMessages: number;
}

const DEFAULT_LIMITS: OlderWindowLimits = {
  maxPages: MAX_OLDER_PAGES,
  maxMessages: MAX_OLDER_MESSAGES,
};

/**
 * Prepend one fetched native-history page to the retained `older` window,
 * truncating the oldest end so the window never exceeds the page/message
 * caps. `pageSizes` tracks how many retained messages each already-kept page
 * contributed, so page-granular truncation drops whole pages from the oldest
 * end first. Messages truncated here are genuinely dropped from the client
 * window — they can be re-fetched by paging, at the cost of the oldest turns
 * no longer being resident.
 */
export function mergeOlderPage(
  current: readonly Message[],
  page: readonly Message[],
  reset: boolean,
  pageSizes: readonly number[],
  limits: OlderWindowLimits = DEFAULT_LIMITS,
): { messages: Message[]; pageSizes: number[] } {
  const maxPages = Math.max(0, Math.trunc(limits.maxPages));
  const maxMessages = Math.max(0, Math.trunc(limits.maxMessages));
  const sizes = reset ? [page.length] : [...pageSizes, page.length];
  const messages = reset ? page.slice() : [...page, ...current];

  // `sizes` is in fetch order (newest page first); the oldest messages sit
  // at the FRONT of `messages`, so truncation consumes `sizes` from its end.
  let drop = 0;
  while (sizes.length > maxPages) {
    drop += sizes.pop() ?? 0;
  }
  while (messages.length - drop > maxMessages && sizes.length > 0) {
    const excess = messages.length - drop - maxMessages;
    const oldestSize = sizes[sizes.length - 1] ?? 0;
    const take = Math.min(excess, oldestSize);
    drop += take;
    if (take >= oldestSize) sizes.pop();
    else sizes[sizes.length - 1] = oldestSize - take;
  }
  return { messages: drop > 0 ? messages.slice(drop) : messages, pageSizes: sizes };
}

/**
 * Keep the readable prefix already folded locally when a truncated server
 * snapshot drops the session's start. Local optimistic bubbles and messages
 * at/after the snapshot's first sequence are excluded so the boundary turn is
 * not duplicated.
 */
export function selectTruncatedPrefix(previous: readonly Message[], base: readonly Message[]): Message[] {
  const firstSeq = base[0]?.seq;
  return previous.filter(
    (message) =>
      !message.id.startsWith('local_') &&
      message.seq > 0 &&
      (firstSeq === undefined || message.seq < firstSeq),
  );
}

export interface SnapshotAssembly {
  /** Messages the folder is seeded with (preserved prefix + snapshot tail). */
  readonly messages: Message[];
  /** The preserved local prefix (empty when not truncated or nothing applies). */
  readonly prefix: Message[];
}

/** Assemble a snapshot seed, preserving locally-folded older history when truncated. */
export function assembleSnapshotMessages(
  previous: readonly Message[],
  base: readonly Message[],
  truncated: boolean,
): SnapshotAssembly {
  const prefix = truncated ? selectTruncatedPrefix(previous, base) : [];
  return {
    messages: prefix.length > 0 ? [...prefix, ...base] : (base as Message[]),
    prefix,
  };
}
