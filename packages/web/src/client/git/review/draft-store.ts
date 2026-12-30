/**
 * Per-session draft review comments, persisted through the `KeyValueStorage`
 * port so they survive a reload.
 */

import { isRecord, parseReviewComment, REVIEW_LIMITS } from '@dirijen/web-sdk';
import {
  createBrowserStorage,
  type KeyValueStorage,
  readJsonStorage,
  writeJsonStorage,
} from '@dirijen/web-sdk/client';
import { REVIEW_DRAFTS_STORAGE_KEY } from '../../lib/storage-keys.ts';
import { stringList } from '../../lib/string-list.ts';
import type { DraftReviewComment, ReviewAnchor } from './anchor.ts';

const MAX_SESSIONS = 50;
const NONE: readonly DraftReviewComment[] = [];

type Drafts = ReadonlyMap<string, readonly DraftReviewComment[]>;

function parseAnchor(raw: unknown): ReviewAnchor {
  const source = isRecord(raw) ? raw : {};
  return {
    before: stringList(source['before']),
    after: stringList(source['after']),
    digest: typeof source['digest'] === 'string' ? source['digest'] : '',
  };
}

function parseDraft(raw: unknown): DraftReviewComment[] {
  const comment = parseReviewComment(raw);
  if (comment === undefined || !isRecord(raw)) return [];
  const { stale: _stale, ...stored } = comment;
  const createdAt = typeof raw['createdAt'] === 'number' ? raw['createdAt'] : 0;
  return [{ ...stored, anchor: parseAnchor(raw['anchor']), createdAt }];
}

/** Decode persisted drafts, dropping anything malformed. */
function decodeReviewDrafts(raw: unknown): Map<string, readonly DraftReviewComment[]> {
  const drafts = new Map<string, readonly DraftReviewComment[]>();
  if (!isRecord(raw)) return drafts;
  for (const [sessionId, entries] of Object.entries(raw)) {
    if (!Array.isArray(entries)) continue;
    const comments = entries.flatMap(parseDraft).slice(0, REVIEW_LIMITS.comments);
    if (comments.length > 0) drafts.set(sessionId, comments);
  }
  return drafts;
}

/** Keep the sessions commented on most recently. */
function encodeReviewDrafts(drafts: Drafts): Record<string, readonly DraftReviewComment[]> {
  const newest = (comments: readonly DraftReviewComment[]): number =>
    Math.max(0, ...comments.map((comment) => comment.createdAt));
  return Object.fromEntries(
    [...drafts.entries()].sort((a, b) => newest(b[1]) - newest(a[1])).slice(0, MAX_SESSIONS),
  );
}

export interface ReviewDraftStore {
  /** Stable reference until that session's drafts change. */
  read(sessionId: string): readonly DraftReviewComment[];
  subscribe(listener: () => void): () => void;
  /** `false` when the session already holds the maximum number of comments. */
  add(sessionId: string, comment: DraftReviewComment): boolean;
  setBody(sessionId: string, id: string, body: string): void;
  remove(sessionId: string, ids: readonly string[]): void;
  /** Re-read storage after another window wrote to it. */
  reload(): void;
}

export function createReviewDraftStore(storage: KeyValueStorage): ReviewDraftStore {
  const load = (): Drafts => decodeReviewDrafts(readJsonStorage(storage, REVIEW_DRAFTS_STORAGE_KEY));
  let drafts = load();
  const listeners = new Set<() => void>();
  const notify = (): void => {
    for (const listener of listeners) listener();
  };

  const write = (sessionId: string, next: readonly DraftReviewComment[]): void => {
    const updated = new Map(drafts);
    if (next.length === 0) updated.delete(sessionId);
    else updated.set(sessionId, next);
    drafts = updated;
    writeJsonStorage(storage, REVIEW_DRAFTS_STORAGE_KEY, encodeReviewDrafts(drafts));
    notify();
  };

  const read = (sessionId: string): readonly DraftReviewComment[] => drafts.get(sessionId) ?? NONE;

  return {
    read,
    reload() {
      drafts = load();
      notify();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    add(sessionId, comment) {
      const current = read(sessionId);
      if (current.length >= REVIEW_LIMITS.comments) return false;
      write(sessionId, [...current, comment]);
      return true;
    },
    setBody(sessionId, id, body) {
      write(
        sessionId,
        read(sessionId).map((comment) => (comment.id === id ? { ...comment, body } : comment)),
      );
    },
    remove(sessionId, ids) {
      write(
        sessionId,
        read(sessionId).filter((comment) => !ids.includes(comment.id)),
      );
    },
  };
}

let shared: ReviewDraftStore | undefined;

export function reviewDraftStore(): ReviewDraftStore {
  if (shared !== undefined) return shared;
  const store = createReviewDraftStore(createBrowserStorage());
  // Without this, a second window would overwrite drafts it never saw.
  globalThis.window?.addEventListener('storage', (event) => {
    if (event.key === REVIEW_DRAFTS_STORAGE_KEY) store.reload();
  });
  shared = store;
  return store;
}
