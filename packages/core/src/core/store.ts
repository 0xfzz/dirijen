/**
 * The session store: sessions, workspaces, attention, and the event log.
 *
 * All mutable state lives here and is *passed in* — there is no module-level
 * mutable state anywhere in core (ch. 7 §8.11).
 *
 * The event log is the durable record. The transcript is rebuilt by replaying it
 * through the projector, so the two can never disagree (FR-9).
 */

import type { Session, Workspace } from '../contract/api.ts';
import type { PendingAttention } from '../contract/attention.ts';
import type { StreamItem } from '../contract/events.ts';
import type { CoreCtx } from './ctx.ts';
import { StateLockedError } from './errors.ts';

export interface Store {
  putSession(session: Session): void;
  getSession(id: string): Session | undefined;
  allSessions(): Session[];
  deleteSession(id: string): void;

  putWorkspace(workspace: Workspace): void;
  getWorkspace(id: string): Workspace | undefined;
  allWorkspaces(): Workspace[];

  putRequest(record: PendingAttention): void;
  getRequest(id: string): PendingAttention | undefined;
  sessionRequests(sessionId: string): PendingAttention[];

  /** Append to the durable log. Fire-and-forget; ordered. */
  append(item: StreamItem): void;
  /**
   * Read the log back — how a transcript is rebuilt. Streams the file and keeps
   * only the newest `retain` items, so memory is bounded however large it grows.
   */
  readLog(): Promise<StreamItem[]>;

  load(): Promise<void>;
  flush(): Promise<void>;
  close(): Promise<void>;
}

export interface StoreOptions {
  dir: string;
  flushDelayMs?: number;
  /** Newest log items kept in memory and on compaction. Default 20 000. */
  retain?: number;
  /** Compact the log at startup once it exceeds this. Default 64 MiB. */
  maxLogBytes?: number;
  /** Skip the stateDir lock (tests that deliberately share a dir). */
  unlocked?: boolean;
}

const SESSIONS = 'sessions.json';
const WORKSPACES = 'workspaces.json';
const ATTENTION = 'attention.json';
const LOG = 'events.ndjson';
const LOCK = 'dirijen.lock';

/**
 * State dirs locked by THIS process. The pid in a lock file cannot distinguish
 * two runtimes in one process, so same-pid ownership is checked here instead.
 * (The single module-level state in core, and deliberately so: a lock is a
 * process-wide fact.)
 */
const HELD = new Set<string>();

const pidAlive = (pid: number): boolean => {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: it exists, it is just not ours to signal.
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
};

export function createStore(ctx: CoreCtx, opts: StoreOptions): Store {
  const { dir } = opts;
  const file = (name: string): string => `${dir}/${name}`;

  const sessions = new Map<string, Session>();
  const workspaces = new Map<string, Workspace>();
  const requests = new Map<string, PendingAttention>();

  let logHandle: Promise<void> = Promise.resolve();
  let flushChain: Promise<void> = Promise.resolve();
  let dirty = false;
  let flushTimer: ReturnType<typeof setTimeout> | null = null;
  let closed = false;
  let locked = false;
  const retain = opts.retain ?? 20_000;
  const maxLogBytes = opts.maxLogBytes ?? 64 * 1024 * 1024;

  /**
   * One runtime per stateDir. A lock left by a dead process is stale and taken
   * over; a live holder is a typed refusal, never silent interleaving.
   */
  const acquireLock = async (): Promise<void> => {
    const path = file(LOCK);
    const mine = JSON.stringify({ pid: process.pid, at: ctx.clock.now() });
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (await ctx.fs.createExclusive(path, mine)) {
        locked = true;
        HELD.add(path);
        return;
      }
      let holder = 0;
      try {
        holder = Number((JSON.parse(await ctx.fs.read(path)) as { pid?: number }).pid);
      } catch {
        /* torn or empty lock: treat as stale */
      }
      if (holder === process.pid && HELD.has(path)) throw new StateLockedError(dir, holder);
      if (holder === process.pid || !pidAlive(holder)) {
        ctx.log.warn({ msg: 'removing stale state lock', holder });
        await ctx.fs.remove(path);
        continue;
      }
      throw new StateLockedError(dir, holder);
    }
    throw new StateLockedError(dir, -1);
  };

  const releaseLock = async (): Promise<void> => {
    if (!locked) return;
    locked = false;
    HELD.delete(file(LOCK));
    await ctx.fs.remove(file(LOCK)).catch(() => undefined);
  };

  const streamLog = async (): Promise<{ items: StreamItem[]; total: number }> => {
    const path = file(LOG);
    if (!(await ctx.fs.exists(path))) return { items: [], total: 0 };
    // A ring of the newest `retain` items: O(retain) memory for any log size.
    const ring: StreamItem[] = [];
    let total = 0;
    for await (const line of ctx.fs.readLines(path)) {
      if (!line.trim()) continue;
      try {
        ring.push(JSON.parse(line) as StreamItem);
        total += 1;
        if (ring.length > retain) ring.shift();
      } catch {
        ctx.log.warn({ msg: 'skipping malformed log line', length: line.length });
      }
    }
    return { items: ring, total };
  };

  const readJson = async <T>(name: string, fallback: T): Promise<T> => {
    const path = file(name);
    if (!(await ctx.fs.exists(path))) return fallback;
    try {
      return JSON.parse(await ctx.fs.read(path)) as T;
    } catch (error) {
      ctx.log.warn({ msg: `could not read ${name}`, error: String(error) });
      return fallback;
    }
  };

  const snapshot = (): void => {
    dirty = true;
    if (flushTimer || closed) return;
    flushTimer = setTimeout(() => {
      flushTimer = null;
      store.flush().catch(() => undefined); // logged in flush()
    }, opts.flushDelayMs ?? 25);
  };

  const store: Store = {
    putSession(session) {
      sessions.set(session.id, session);
      snapshot();
    },
    getSession: (id) => sessions.get(id),
    allSessions: () => [...sessions.values()],
    deleteSession(id) {
      sessions.delete(id);
      snapshot();
    },

    putWorkspace(workspace) {
      workspaces.set(workspace.id, workspace);
      snapshot();
    },
    getWorkspace: (id) => workspaces.get(id),
    allWorkspaces: () => [...workspaces.values()],

    putRequest(record) {
      requests.set(record.request.id, record);
      snapshot();
    },
    getRequest: (id) => requests.get(id),
    sessionRequests: (sessionId) => [...requests.values()].filter((r) => r.request.sessionId === sessionId),

    append(item) {
      const line = `${JSON.stringify(item)}\n`;
      // Serialise appends so a burst of events cannot interleave mid-line.
      logHandle = logHandle
        .then(() => ctx.fs.append(file(LOG), line))
        .catch((error) => {
          ctx.log.error({ msg: 'event log append failed', error: String(error) });
        });
    },

    async readLog() {
      await logHandle;
      return (await streamLog()).items;
    },

    async load() {
      await ctx.fs.mkdir(dir);
      if (!opts.unlocked) await acquireLock();
      // Compact an oversized log down to what we would retain anyway. Atomic, so
      // a crash mid-compaction leaves the old log intact.
      if ((await ctx.fs.size(file(LOG))) > maxLogBytes) {
        const { items, total } = await streamLog();
        await ctx.fs.write(file(LOG), items.map((item) => `${JSON.stringify(item)}\n`).join(''));
        ctx.log.info({ msg: 'compacted event log', kept: items.length, dropped: total - items.length });
      }
      for (const s of await readJson<Session[]>(SESSIONS, [])) {
        // Fields added after these sessions were written. Normalised once here so
        // every consumer can read them without a `??` at each access.
        sessions.set(s.id, { ...s, commands: s.commands ?? [], forkFrom: s.forkFrom ?? null });
      }
      for (const w of await readJson<Workspace[]>(WORKSPACES, [])) workspaces.set(w.id, w);
      for (const r of await readJson<PendingAttention[]>(ATTENTION, [])) {
        requests.set(r.request.id, r);
      }
    },

    flush() {
      // Serialised: two overlapping flushes could otherwise finish out of order
      // and leave an OLDER snapshot on disk. Each waits for the previous one.
      const run = flushChain.then(async () => {
        // Appends are serialised behind `logHandle`; a caller that flushes
        // expects the log to be complete, so drain it before writing snapshots.
        await logHandle;
        if (!dirty) return;
        dirty = false;
        await Promise.all([
          ctx.fs.write(file(SESSIONS), JSON.stringify([...sessions.values()], null, 2)),
          ctx.fs.write(file(WORKSPACES), JSON.stringify([...workspaces.values()], null, 2)),
          ctx.fs.write(file(ATTENTION), JSON.stringify([...requests.values()], null, 2)),
        ]);
      });
      flushChain = run.catch((error) => {
        dirty = true; // retry on the next flush rather than losing the state
        ctx.log.error({ msg: 'snapshot flush failed', error: String(error) });
      });
      return run;
    },

    async close() {
      closed = true;
      if (flushTimer) {
        clearTimeout(flushTimer);
        flushTimer = null;
      }
      await logHandle;
      dirty = true;
      try {
        await store.flush();
      } finally {
        await releaseLock();
      }
    },
  };

  return store;
}
