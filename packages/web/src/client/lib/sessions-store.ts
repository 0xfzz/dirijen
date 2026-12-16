import type { Session } from '@dirijen/web-sdk';
import { useSyncExternalStore } from 'react';

/**
 * Normalized session collection behind a small port.
 *
 * Replaces the old `useState<Session[]>` + clone-the-whole-array-on-every-SSE-
 * frame flow: the store owns a `Map<id, Session>` plus the ordered id list the
 * server handed over, and patching one session is O(1) (no list clone).
 *
 * Listener channels, deliberately distinct:
 * - `subscribe(listener)` — list/membership listeners. Fired when setAll /
 *   insert / remove happens, or when a patch changes a list-ordering key
 *   (`updatedAt` / `createdAt`) or the live/archived partition (`archived`).
 *   A pure `usage`/`quota` patch changes none of those, so list listeners are
 *   NOT fired for it.
 * - `subscribeSession(id, listener)` — fired only when that one session is
 *   patched, inserted, or removed.
 * - `subscribeAnySession(listener)` — fired on any session content change.
 *   This is the bridge the root `useSessions` hook still needs while shell,
 *   sidebar, and header consume whole derived arrays; per-row consumers
 *   should prefer `subscribeSession` (see `useSession`) so a meter tick
 *   re-renders one row instead of the tree.
 *
 * Snapshot semantics for `useSyncExternalStore`:
 * - `getSession(id)` returns the stored object ref (stable until that session
 *   is patched / replaced / removed).
 * - `getIdsSnapshot()` / `getSnapshot()` / `getPartitionsSnapshot()` return
 *   cached refs. A mutation only marks the caches dirty; the new array is
 *   built lazily on the next read and then cached again, so N patches before
 *   a read coalesce into one rebuild and repeated reads are ref-stable.
 *   (Cached arrays are never mutated in place.)
 */
export interface SessionsPartitions {
  readonly sessions: readonly Session[];
  readonly archivedSessions: readonly Session[];
}

const EMPTY_PARTITIONS: SessionsPartitions = { sessions: [], archivedSessions: [] };

/** Newest-updated first; the order the old derived arrays in `use-sessions` used. */
export function compareSessionsByNewest(a: Session, b: Session): number {
  return (b.updatedAt ?? b.createdAt ?? 0) - (a.updatedAt ?? a.createdAt ?? 0);
}

function orderAffectingChange(prev: Session, next: Session): boolean {
  return (
    prev.archived !== next.archived || prev.updatedAt !== next.updatedAt || prev.createdAt !== next.createdAt
  );
}

type Listener = () => void;

export class SessionsStore {
  readonly #byId = new Map<string, Session>();
  #orderedIds: string[] = [];
  readonly #versions = new Map<string, number>();
  readonly #listListeners = new Set<Listener>();
  readonly #anyListeners = new Set<Listener>();
  readonly #sessionListeners = new Map<string, Set<Listener>>();

  #idsSnapshot: readonly string[] | null = null;
  #listSnapshot: readonly Session[] | null = null;
  #partitionsSnapshot: SessionsPartitions | null = null;

  #batchDepth = 0;
  #pendingList = false;
  #pendingAny = false;
  #pendingSessionIds = new Set<string>();

  /** Number of sessions held (live + archived). */
  get size(): number {
    return this.#byId.size;
  }

  has(id: string): boolean {
    return this.#byId.has(id);
  }

  get(id: string): Session | undefined {
    return this.#byId.get(id);
  }

  /** Monotonic per-session change counter (0 when absent). */
  getVersion(id: string): number {
    return this.#versions.get(id) ?? 0;
  }

  /** Ordered ids in server/insertion order; ref-stable until membership changes. */
  getIdsSnapshot(): readonly string[] {
    if (this.#idsSnapshot === null) {
      this.#idsSnapshot = this.#orderedIds.slice();
    }
    return this.#idsSnapshot;
  }

  /** All sessions in server/insertion order; cached until the next mutation. */
  getSnapshot(): readonly Session[] {
    if (this.#listSnapshot === null) {
      this.#listSnapshot = this.#orderedIds.map((id) => this.#byId.get(id) as Session);
    }
    return this.#listSnapshot;
  }

  /** Alias matching the naming of the other snapshot getters. */
  getListSnapshot(): readonly Session[] {
    return this.getSnapshot();
  }

  /** Live/archived partitions, each sorted newest-first; cached until dirty. */
  getPartitionsSnapshot(): SessionsPartitions {
    if (this.#partitionsSnapshot === null) {
      if (this.#byId.size === 0) {
        this.#partitionsSnapshot = EMPTY_PARTITIONS;
      } else {
        const live: Session[] = [];
        const archived: Session[] = [];
        for (const id of this.#orderedIds) {
          const session = this.#byId.get(id) as Session;
          if (session.archived === true) archived.push(session);
          else live.push(session);
        }
        live.sort(compareSessionsByNewest);
        archived.sort(compareSessionsByNewest);
        this.#partitionsSnapshot = { sessions: live, archivedSessions: archived };
      }
    }
    return this.#partitionsSnapshot;
  }

  getLiveSnapshot(): readonly Session[] {
    return this.getPartitionsSnapshot().sessions;
  }

  getArchivedSnapshot(): readonly Session[] {
    return this.getPartitionsSnapshot().archivedSessions;
  }

  /**
   * Replace the whole collection (initial load / lagged-stream reload).
   * Duplicate ids keep their first position; per-session versions carry over
   * for ids whose ref also carried over.
   */
  setAll(sessions: readonly Session[]): void {
    const changedIds: string[] = [];
    const nextById = new Map<string, Session>();
    const nextIds: string[] = [];
    for (const session of sessions) {
      if (nextById.has(session.id)) continue;
      nextById.set(session.id, session);
      nextIds.push(session.id);
      if (this.#byId.get(session.id) !== session) changedIds.push(session.id);
    }
    for (const id of this.#orderedIds) {
      if (!nextById.has(id)) changedIds.push(id);
    }

    this.#byId.clear();
    for (const [id, session] of nextById) this.#byId.set(id, session);
    this.#orderedIds = nextIds;
    for (const id of [...this.#versions.keys()]) {
      if (!nextById.has(id)) this.#versions.delete(id);
    }
    for (const id of changedIds) this.#bumpVersion(id);

    this.#invalidateMembership();
    this.#notifyList();
    this.#notifyAny();
    for (const id of changedIds) this.#notifySession(id);
  }

  /**
   * Insert a new session (prepended, matching the old `upsertSession`) or
   * replace an existing one in place. With `guardStale` (the default, and the
   * old hook's rule for direct mutation responses) a snapshot older than the
   * held one is dropped so a create-then-prompt response cannot regress a
   * live patch that already landed. Returns whether anything changed.
   */
  upsert(session: Session, opts?: { readonly guardStale?: boolean }): boolean {
    const prev = this.#byId.get(session.id);
    if (prev === session) return false;
    if (
      prev !== undefined &&
      (opts?.guardStale ?? true) &&
      (prev.updatedAt ?? 0) > (session.updatedAt ?? 0)
    ) {
      return false;
    }
    const isNew = prev === undefined;
    if (isNew) {
      this.#orderedIds.unshift(session.id);
      this.#invalidateMembership();
    }
    this.#byId.set(session.id, session);
    this.#listSnapshot = null;
    this.#partitionsSnapshot = null;
    this.#bumpVersion(session.id);
    this.#notifySession(session.id);
    this.#notifyAny();
    if (isNew || prev === undefined || orderAffectingChange(prev, session)) {
      this.#notifyList();
    }
    return true;
  }

  /**
   * Replace one held session with a patched copy (typically the pure
   * `patchSessionFromEvent` result). No-op — no version bump, no listener —
   * when the id is unknown or the ref is unchanged.
   *
   * A content-only patch (e.g. `usage`/`quota`: `updatedAt` and `archived`
   * untouched) notifies only that session's listeners plus the any-session
   * bridge, and clones nothing: snapshot caches are merely marked dirty and
   * rebuilt lazily on next read. An order/partition-affecting patch also
   * notifies list listeners.
   */
  patch(id: string, patched: Session): boolean {
    const prev = this.#byId.get(id);
    if (prev === undefined || prev === patched) return false;

    if (patched.id !== id) {
      // Defensive: a patched copy carrying a different id re-keys the slot.
      const slot = this.#orderedIds.indexOf(id);
      this.#byId.delete(id);
      this.#versions.delete(id);
      if (this.#byId.has(patched.id)) {
        this.#orderedIds = this.#orderedIds.filter((existing) => existing !== id);
      } else if (slot >= 0) {
        this.#orderedIds[slot] = patched.id;
      }
      this.#byId.set(patched.id, patched);
      this.#invalidateMembership();
      this.#listSnapshot = null;
      this.#partitionsSnapshot = null;
      this.#bumpVersion(patched.id);
      this.#notifySession(id);
      this.#notifySession(patched.id);
      this.#notifyAny();
      this.#notifyList();
      return true;
    }

    this.#byId.set(id, patched);
    this.#listSnapshot = null;
    this.#partitionsSnapshot = null;
    this.#bumpVersion(id);
    this.#notifySession(id);
    this.#notifyAny();
    if (orderAffectingChange(prev, patched)) this.#notifyList();
    return true;
  }

  /** Remove one session entirely (archiving is a patch, not a removal). */
  remove(id: string): boolean {
    if (!this.#byId.has(id)) return false;
    this.#byId.delete(id);
    this.#versions.delete(id);
    this.#orderedIds = this.#orderedIds.filter((existing) => existing !== id);
    this.#invalidateMembership();
    this.#notifySession(id);
    this.#notifyAny();
    this.#notifyList();
    return true;
  }

  /** Remove every session matching `predicate`, notifying list listeners once. */
  removeWhere(predicate: (session: Session) => boolean): number {
    const removed: string[] = [];
    for (const id of this.#orderedIds) {
      const session = this.#byId.get(id) as Session;
      if (predicate(session)) removed.push(id);
    }
    if (removed.length === 0) return 0;
    const removedSet = new Set(removed);
    for (const id of removed) {
      this.#byId.delete(id);
      this.#versions.delete(id);
    }
    this.#orderedIds = this.#orderedIds.filter((id) => !removedSet.has(id));
    this.#invalidateMembership();
    for (const id of removed) this.#notifySession(id);
    this.#notifyAny();
    this.#notifyList();
    return removed.length;
  }

  /** List/membership listeners: setAll, insert, remove, order/partition change. */
  subscribe(listener: Listener): () => void {
    this.#listListeners.add(listener);
    return () => {
      this.#listListeners.delete(listener);
    };
  }

  /** Any-content bridge: every session change. For the root hook; prefer per-id. */
  subscribeAnySession(listener: Listener): () => void {
    this.#anyListeners.add(listener);
    return () => {
      this.#anyListeners.delete(listener);
    };
  }

  /** Per-session listeners: only this id's patch / insert / remove fires them. */
  subscribeSession(id: string, listener: Listener): () => void {
    let set = this.#sessionListeners.get(id);
    if (set === undefined) {
      set = new Set();
      this.#sessionListeners.set(id, set);
    }
    set.add(listener);
    return () => {
      set?.delete(listener);
      if (set?.size === 0) this.#sessionListeners.delete(id);
    };
  }

  #invalidateMembership(): void {
    this.#idsSnapshot = null;
    this.#listSnapshot = null;
    this.#partitionsSnapshot = null;
  }

  #bumpVersion(id: string): void {
    this.#versions.set(id, (this.#versions.get(id) ?? 0) + 1);
  }

  /**
   * Coalesce a burst of mutations (e.g. `setAll` + replaying buffered SSE
   * frames after a reload) into one notification round per channel when the
   * outermost batch ends. Reads inside the batch already see fresh state;
   * only listener delivery is deferred.
   */
  batch<T>(fn: () => T): T {
    this.#batchDepth += 1;
    try {
      return fn();
    } finally {
      this.#batchDepth -= 1;
      if (this.#batchDepth === 0) this.#flushPending();
    }
  }

  #flushPending(): void {
    const list = this.#pendingList;
    const any = this.#pendingAny;
    const sessionIds = [...this.#pendingSessionIds];
    this.#pendingList = false;
    this.#pendingAny = false;
    this.#pendingSessionIds.clear();
    if (list) {
      for (const listener of [...this.#listListeners]) listener();
    }
    if (any) {
      for (const listener of [...this.#anyListeners]) listener();
    }
    for (const id of sessionIds) {
      const set = this.#sessionListeners.get(id);
      if (set === undefined) continue;
      for (const listener of [...set]) listener();
    }
  }

  #notifyList(): void {
    if (this.#batchDepth > 0) {
      this.#pendingList = true;
      return;
    }
    for (const listener of [...this.#listListeners]) listener();
  }

  #notifyAny(): void {
    if (this.#batchDepth > 0) {
      this.#pendingAny = true;
      return;
    }
    for (const listener of [...this.#anyListeners]) listener();
  }

  #notifySession(id: string): void {
    if (this.#batchDepth > 0) {
      this.#pendingSessionIds.add(id);
      return;
    }
    const set = this.#sessionListeners.get(id);
    if (set === undefined) return;
    for (const listener of [...set]) listener();
  }
}

/**
 * One session, re-rendering only when that session changes — the selector
 * sidebar rows / header / meter should adopt so a `usage` tick for session B
 * never re-renders session A's row.
 */
export function useSession(store: SessionsStore, id: string | undefined): Session | undefined {
  return useSyncExternalStore(
    (listener) => (id === undefined ? () => {} : store.subscribeSession(id, listener)),
    () => (id === undefined ? undefined : store.get(id)),
    () => undefined,
  );
}

/** The full ordered list, always fresh (any content change re-renders). */
export function useSessionList(store: SessionsStore): readonly Session[] {
  return useSyncExternalStore(
    (listener) => store.subscribeAnySession(listener),
    () => store.getSnapshot(),
    () => store.getSnapshot(),
  );
}

/** Membership only: fires on insert/remove/setAll, not on content patches. */
export function useSessionIds(store: SessionsStore): readonly string[] {
  return useSyncExternalStore(
    (listener) => store.subscribe(listener),
    () => store.getIdsSnapshot(),
    () => store.getIdsSnapshot(),
  );
}
