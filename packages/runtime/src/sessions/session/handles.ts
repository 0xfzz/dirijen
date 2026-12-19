/**
 * Long-lived harness handle pool — opens, reuses, updates, and reaps `AgentSession` handles.
 */

import type { AdapterCtx, AgentAdapter, AgentSession, Session, SessionLaunch } from '@dirijen/protocol';
import { DirijenError } from '@dirijen/protocol';
import { DEFAULT_IDLE_HANDLE_TTL_MS, DEFAULT_MAX_OPEN_HANDLES } from '../../defaults.ts';

/** An open long-lived session, with the launch facts it was opened with. */
export interface HandleEntry {
  handle: AgentSession;
  model?: string;
  mode?: string;
  effort?: string;
  /** Clock time of the last open/use of this handle; drives TTL and LRU eviction. */
  lastUsedAt: number;
}

export interface HandlePoolOptions {
  /** Maximum simultaneously open handles. Default {@link DEFAULT_MAX_OPEN_HANDLES}. */
  maxOpenHandles?: number;
  /**
   * How long a handle may idle before `open()` sweeps it, in ms.
   * Default {@link DEFAULT_IDLE_HANDLE_TTL_MS}; a non-positive value disables sweeping.
   */
  idleHandleTtlMs?: number;
  /** Handles that must never be evicted (a running turn, blocking attention, …). */
  isPinned?: (sessionId: string) => boolean;
  /** Per-session in-memory launch overrides (`env` / `addDirs`). */
  launchOverrides?: (sessionId: string) => SessionLaunchOverride | undefined;
}

export type LiveHandleField = 'model' | 'mode' | 'effort';

const HANDLE_FIELD_OPS = {
  model: {
    read: (entry: HandleEntry) => entry.model,
    write: (entry: HandleEntry, value: string) => {
      entry.model = value;
    },
    setter: (handle: AgentSession) => handle.setModel,
  },
  mode: {
    read: (entry: HandleEntry) => entry.mode,
    write: (entry: HandleEntry, value: string) => {
      entry.mode = value;
    },
    setter: (handle: AgentSession) => handle.setMode,
  },
  effort: {
    read: (entry: HandleEntry) => entry.effort,
    write: (entry: HandleEntry, value: string) => {
      entry.effort = value;
    },
    setter: (handle: AgentSession) => handle.setEffort,
  },
} as const;

async function syncHandleField(
  entry: HandleEntry,
  field: LiveHandleField,
  next: string | undefined,
): Promise<boolean> {
  const ops = HANDLE_FIELD_OPS[field];
  if (ops.read(entry) === next) return true;
  if (next === undefined) return false;
  const apply = ops.setter(entry.handle);
  if (!apply) return false;
  await apply.call(entry.handle, next);
  ops.write(entry, next);
  return true;
}

/** Per-session launch overrides kept in memory (never persisted with the session row). */
export interface SessionLaunchOverride {
  readonly env?: Readonly<Record<string, string>>;
  readonly addDirs?: readonly string[];
}

/** Merge the runtime-wide env with one session's in-memory override (override wins). */
export function mergeLaunchEnv(
  base: Record<string, string> | undefined,
  override: Readonly<Record<string, string>> | undefined,
): Record<string, string> | undefined {
  if (base === undefined && override === undefined) return undefined;
  return { ...(base ?? {}), ...(override ?? {}) };
}

/** The launch facts of a session, as a long-lived handle is opened with them. */
export function launchFor(
  session: Session,
  env: Record<string, string> | undefined,
  addDirs?: readonly string[],
): SessionLaunch {
  return {
    sessionId: session.id,
    cwd: session.cwd,
    ...(session.model !== undefined ? { model: session.model } : {}),
    ...(session.permissionMode !== undefined ? { permissionMode: session.permissionMode } : {}),
    ...(session.effort !== undefined ? { effort: session.effort } : {}),
    ...(session.nativeId !== null ? { resume: session.nativeId } : {}),
    ...(session.forkFrom !== null ? { fork: session.forkFrom } : {}),
    ...(session.mcpServers !== undefined ? { mcpServers: session.mcpServers } : {}),
    ...(addDirs !== undefined ? { addDirs: [...addDirs] } : {}),
    ...(env !== undefined ? { env } : {}),
  };
}

/** Build a session launch with its in-memory env/addDirs overrides applied. */
export function effectiveLaunch(
  session: Session,
  env: Record<string, string> | undefined,
  override: SessionLaunchOverride | undefined,
): SessionLaunch {
  return launchFor(session, mergeLaunchEnv(env, override?.env), override?.addDirs);
}

export interface HandlePool {
  get(sessionId: string): AgentSession | undefined;
  open(session: Session, adapter: AgentAdapter, launch: SessionLaunch): Promise<HandleEntry>;
  resolveForTurn(session: Session, adapter: AgentAdapter, launch: SessionLaunch): Promise<AgentSession>;
  ensure(session: Session, adapter: AgentAdapter): Promise<AgentSession>;
  forRollback(session: Session, adapter: AgentAdapter): Promise<AgentSession | undefined>;
  applyLive(sessionId: string, field: LiveHandleField, value: string): Promise<void>;
  scheduleGraceClose(sessionId: string, graceMs: number): void;
  clearGraceTimer(sessionId: string): void;
  close(sessionId: string): Promise<void>;
  closeAll(): Promise<void>;
}

export function createHandlePool(
  ctx: AdapterCtx,
  env: Record<string, string> | undefined,
  opts: HandlePoolOptions = {},
): HandlePool {
  interface InFlightOpen {
    promise: Promise<HandleEntry>;
    cancel(): void;
  }

  const handles = new Map<string, HandleEntry>();
  const inFlight = new Map<string, InFlightOpen>();
  const graceTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const maxOpenHandles = Math.max(1, Math.floor(opts.maxOpenHandles ?? DEFAULT_MAX_OPEN_HANDLES));
  const idleHandleTtlMs = opts.idleHandleTtlMs ?? DEFAULT_IDLE_HANDLE_TTL_MS;
  const isPinned = (sessionId: string): boolean => opts.isPinned?.(sessionId) ?? false;
  const launchOverrideFor = (sessionId: string): SessionLaunchOverride | undefined =>
    opts.launchOverrides?.(sessionId);

  const touch = (entry: HandleEntry): void => {
    entry.lastUsedAt = ctx.clock.now();
  };

  const clearGraceTimer = (sessionId: string): void => {
    const timer = graceTimers.get(sessionId);
    if (!timer) return;
    clearTimeout(timer);
    graceTimers.delete(sessionId);
  };

  const close = async (sessionId: string): Promise<void> => {
    clearGraceTimer(sessionId);
    const pending = inFlight.get(sessionId);
    if (pending) {
      pending.cancel();
      await pending.promise.catch(() => {});
    }
    const entry = handles.get(sessionId);
    if (!entry) return;
    handles.delete(sessionId);
    try {
      await entry.handle.close();
    } catch (error) {
      ctx.log.error({ msg: 'closing a live session failed', sessionId, error: String(error) });
    }
  };

  /** Close every unpinned handle idle longer than the TTL. Runs on `open()`, never on a timer. */
  const sweepExpired = async (): Promise<void> => {
    if (idleHandleTtlMs <= 0) return;
    const now = ctx.clock.now();
    for (const [sessionId, entry] of [...handles]) {
      if (now - entry.lastUsedAt >= idleHandleTtlMs && !isPinned(sessionId)) await close(sessionId);
    }
  };

  /** Close least-recently-used unpinned handles until a slot is free for one more. */
  const evictOverflow = async (excludeSessionId: string): Promise<void> => {
    while (handles.size >= maxOpenHandles) {
      let lruId: string | undefined;
      let lruUsedAt = Number.POSITIVE_INFINITY;
      for (const [sessionId, entry] of handles) {
        if (sessionId === excludeSessionId || isPinned(sessionId)) continue;
        if (entry.lastUsedAt < lruUsedAt) {
          lruId = sessionId;
          lruUsedAt = entry.lastUsedAt;
        }
      }
      // Every handle is pinned (or the only one is the excluded current session):
      // exceeding the cap is preferable to evicting a live turn.
      if (lruId === undefined) return;
      await close(lruId);
    }
  };

  const open = async (
    session: Session,
    adapter: AgentAdapter,
    launch: SessionLaunch,
  ): Promise<HandleEntry> => {
    const openSession = adapter.openSession;
    if (!openSession) {
      throw new DirijenError('INVALID_STATE', `adapter '${adapter.id}' has no long-lived session`);
    }
    // Reopening a session that already has a harness id continues it, which needs resume.
    if (session.nativeId && !adapter.capabilities.resume) {
      throw new DirijenError(
        'INVALID_STATE',
        `adapter '${adapter.id}' cannot resume, so its live session cannot be reopened`,
        'capabilities.resume is false; start a new session instead.',
      );
    }
    // Concurrent warmup + turn open must share one in-flight open so two
    // subprocesses never race and overwrite `handles` / `session.nativeId`.
    const existingOpen = inFlight.get(session.id);
    if (existingOpen) {
      return existingOpen.promise;
    }

    const state = { cancelled: false };
    const promise = (async (): Promise<HandleEntry> => {
      if (!handles.has(session.id)) {
        await sweepExpired();
        await evictOverflow(session.id);
      }
      const handle = await openSession(launch);
      if (state.cancelled) {
        await handle.close().catch(() => {});
        throw new DirijenError('INVALID_STATE', `session '${session.id}' handle closed while opening`);
      }
      const entry: HandleEntry = {
        handle,
        ...(launch.model !== undefined ? { model: launch.model } : {}),
        ...(launch.permissionMode !== undefined ? { mode: launch.permissionMode } : {}),
        ...(launch.effort !== undefined ? { effort: launch.effort } : {}),
        lastUsedAt: ctx.clock.now(),
      };
      handles.set(session.id, entry);
      // A new harness conversation: its id is known now if the harness says so, else
      // on its first event (the reducer records it then).
      if (!session.nativeId && handle.nativeId) {
        session.nativeId = handle.nativeId;
        session.forkFrom = null;
      }
      return entry;
    })();
    const record: InFlightOpen = {
      promise,
      cancel: () => {
        state.cancelled = true;
      },
    };

    inFlight.set(session.id, record);
    try {
      return await record.promise;
    } finally {
      if (inFlight.get(session.id) === record) {
        inFlight.delete(session.id);
      }
    }
  };

  return {
    get: (sessionId) => {
      const entry = handles.get(sessionId);
      if (!entry) return undefined;
      touch(entry);
      return entry.handle;
    },
    open,
    clearGraceTimer,
    close,

    scheduleGraceClose(sessionId, graceMs) {
      clearGraceTimer(sessionId);
      // Not unref'd: the turn must settle, so the process stays up for the grace period.
      graceTimers.set(
        sessionId,
        setTimeout(() => void close(sessionId), graceMs),
      );
    },

    async resolveForTurn(session, adapter, launch) {
      const pending = inFlight.get(session.id);
      if (!handles.has(session.id) && pending) {
        await pending.promise.catch(() => {});
      }
      let entry = handles.get(session.id);
      if (entry) {
        const modelCanApply =
          entry.model === launch.model || (launch.model !== undefined && entry.handle.setModel !== undefined);
        const modeCanApply =
          entry.mode === launch.permissionMode ||
          (launch.permissionMode !== undefined &&
            entry.handle.setMode !== undefined &&
            entry.handle.canSetMode?.(launch.permissionMode) !== false);
        const effortCanApply =
          entry.effort === launch.effort ||
          (launch.effort !== undefined && entry.handle.setEffort !== undefined);
        if (modelCanApply && modeCanApply && effortCanApply) {
          const modelChanged = entry.model !== launch.model;
          await syncHandleField(entry, 'model', launch.model);
          // A model switch resets what the harness is thinking at: the level
          // applied under the previous model is gone on the new one, so drop
          // the cached effort and let the sync below re-apply (or validate)
          // the selection against the new model. Without a live setter the
          // pre-check above already decided reopening was unnecessary.
          if (modelChanged && entry.handle.setEffort) delete entry.effort;
          await syncHandleField(entry, 'mode', launch.permissionMode);
          await syncHandleField(entry, 'effort', launch.effort);
        } else {
          await close(session.id);
          entry = undefined;
        }
      }
      if (!entry) entry = await open(session, adapter, launch);
      touch(entry);
      return entry.handle;
    },

    async ensure(session, adapter) {
      const entry =
        handles.get(session.id) ??
        (await open(session, adapter, effectiveLaunch(session, env, launchOverrideFor(session.id))));
      touch(entry);
      return entry.handle;
    },

    async forRollback(session, adapter) {
      const pending = inFlight.get(session.id);
      if (!handles.has(session.id) && pending) {
        await pending.promise.catch(() => {});
      }
      const existing = handles.get(session.id);
      if (existing) {
        touch(existing);
        return existing.handle;
      }
      if (!session.nativeId) return undefined;
      return (await open(session, adapter, effectiveLaunch(session, env, launchOverrideFor(session.id))))
        .handle;
    },

    async applyLive(sessionId, field, value) {
      const entry = handles.get(sessionId);
      if (!entry) return;
      touch(entry);
      if (field === 'mode' && entry.handle.canSetMode?.(value) === false) {
        // The live process cannot apply this mode change in-band (for example,
        // a mode backed by a CLI launch flag); close it so the next turn reopens cleanly.
        await close(sessionId);
        return;
      }
      const before = HANDLE_FIELD_OPS[field].read(entry);
      await syncHandleField(entry, field, value);
      // Switching the model live resets the harness's thinking level with it:
      // forget what was applied so the next turn re-applies the selection
      // (the adapter validates it against the new model) instead of
      // believing the cached level is still in effect.
      if (field === 'model' && before !== value && entry.handle.setEffort) delete entry.effort;
    },

    async closeAll() {
      for (const sessionId of [...handles.keys()]) await close(sessionId);
    },
  };
}
