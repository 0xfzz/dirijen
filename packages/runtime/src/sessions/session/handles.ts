/**
 * Long-lived harness handle pool — opens, reuses, updates, and reaps `AgentSession` handles.
 */

import type {
  AdapterCtx,
  AgentAdapter,
  AgentEvent,
  AgentSession,
  McpServerSpec,
  Session,
  SessionLaunch,
} from '@dirijen/protocol';
import { DirijenError } from '@dirijen/protocol';
import * as Cause from 'effect/Cause';
import * as Clock from 'effect/Clock';
import * as Context from 'effect/Context';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Fiber from 'effect/Fiber';
import * as FiberMap from 'effect/FiberMap';
import * as Option from 'effect/Option';
import * as Scope from 'effect/Scope';
import {
  DEFAULT_HANDLE_OPEN_TIMEOUT_MS,
  DEFAULT_IDLE_HANDLE_TTL_MS,
  DEFAULT_MAX_OPEN_HANDLES,
} from '../../defaults.ts';
import { type AgentGate, gateLaunch } from '../gate/agent-gate.ts';
import { mergeSessionMcpServers } from './mcp-surface.ts';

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
  /** Maximum time to wait for `adapter.openSession`, in ms. Non-positive disables the bound. */
  openTimeoutMs?: number;
  /** Optional Effect clock (tests inject TestClock; production uses the live clock). */
  clock?: Clock.Clock;
  /** Handles that must never be evicted (a running turn, blocking attention, …). */
  isPinned?: (sessionId: string) => boolean;
  /** Per-session in-memory launch overrides (`env` / `addDirs`). */
  launchOverrides?: (sessionId: string, session?: Session) => SessionLaunchOverride | undefined;
  /** Host-injected MCP specs for this session (memory-only, capability-gated). */
  sessionMcpServers?: (session: Session, adapter: AgentAdapter) => readonly McpServerSpec[] | undefined;
  /** Host gate consulted once per real harness open (a shared in-flight open is not re-gated). */
  agentGate?: AgentGate;
}

export type SessionMcpServersProvider = (
  session: Session,
  adapter: AgentAdapter,
) => readonly McpServerSpec[] | undefined;

export { DEFAULT_HANDLE_OPEN_TIMEOUT_MS };

export type LiveHandleField = 'model' | 'mode' | 'effort';

const HANDLE_FIELD_OPS = {
  model: {
    read: (entry: HandleEntry) => entry.model,
    write: (entry: HandleEntry, value: string) => {
      entry.model = value;
    },
    setter: (handle: AgentSession) => {
      const setModel = handle.setModel;
      if (setModel !== undefined) {
        return async (model: string) => (await setModel.call(handle, model)) ?? [];
      }
      const setMode = handle.setMode;
      if (setMode !== undefined) {
        return async (model: string) => {
          await setMode.call(handle, model);
          return [];
        };
      }
      return undefined;
    },
  },
  mode: {
    read: (entry: HandleEntry) => entry.mode,
    write: (entry: HandleEntry, value: string) => {
      entry.mode = value;
    },
    setter: (handle: AgentSession) => {
      const setMode = handle.setMode;
      if (setMode !== undefined) {
        return async (mode: string) => {
          await setMode.call(handle, mode);
          return [];
        };
      }
      const setModel = handle.setModel;
      if (setModel !== undefined) {
        return async (mode: string) => (await setModel.call(handle, mode)) ?? [];
      }
      return undefined;
    },
  },
  effort: {
    read: (entry: HandleEntry) => entry.effort,
    write: (entry: HandleEntry, value: string) => {
      entry.effort = value;
    },
    setter: (handle: AgentSession) => {
      const setEffort = handle.setEffort;
      if (setEffort !== undefined) {
        return async (effort: string) => {
          await setEffort.call(handle, effort);
          return [];
        };
      }
      const setModel = handle.setModel;
      if (setModel !== undefined) {
        return async (effort: string) => (await setModel.call(handle, effort)) ?? [];
      }
      return undefined;
    },
  },
} as const;

async function syncHandleField(
  entry: HandleEntry,
  field: LiveHandleField,
  next: string | undefined,
): Promise<AgentEvent[]> {
  const ops = HANDLE_FIELD_OPS[field];
  if (ops.read(entry) === next) return [];
  if (next === undefined) return [];
  const apply = ops.setter(entry.handle);
  if (!apply) return [];
  const events = await apply.call(entry.handle, next);
  ops.write(entry, next);
  return Array.isArray(events) ? events : [];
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
  options: {
    readonly adapter?: Pick<AgentAdapter, 'capabilities'> | undefined;
    readonly hostMcpServers?: readonly McpServerSpec[] | undefined;
  } = {},
): SessionLaunch {
  const hostSpecs = options.hostMcpServers;
  let mcpServers: readonly McpServerSpec[] | undefined = session.mcpServers;
  if (hostSpecs !== undefined && hostSpecs.length > 0) {
    if (options.adapter !== undefined) {
      mcpServers = mergeSessionMcpServers({
        adapter: options.adapter,
        ...(session.mcpServers !== undefined ? { persisted: session.mcpServers } : {}),
        host: hostSpecs,
      }).servers;
    } else {
      mcpServers = [...(session.mcpServers ?? []), ...hostSpecs];
    }
  }
  return {
    sessionId: session.id,
    cwd: session.cwd,
    ...(session.model !== undefined ? { model: session.model } : {}),
    ...(session.permissionMode !== undefined ? { permissionMode: session.permissionMode } : {}),
    ...(session.effort !== undefined ? { effort: session.effort } : {}),
    ...(session.nativeId !== null ? { resume: session.nativeId } : {}),
    ...(session.forkFrom !== null ? { fork: session.forkFrom } : {}),
    ...(mcpServers !== undefined && mcpServers.length > 0 ? { mcpServers: [...mcpServers] } : {}),
    ...(addDirs !== undefined ? { addDirs: [...addDirs] } : {}),
    ...(env !== undefined ? { env } : {}),
  };
}

/** Build a session launch with its in-memory env/addDirs/MCP overrides applied. */
export function effectiveLaunch(
  session: Session,
  env: Record<string, string> | undefined,
  override: SessionLaunchOverride | undefined,
  options: {
    readonly adapter?: Pick<AgentAdapter, 'capabilities'> | undefined;
    readonly hostMcpServers?: readonly McpServerSpec[] | undefined;
  } = {},
): SessionLaunch {
  return launchFor(session, mergeLaunchEnv(env, override?.env), override?.addDirs, options);
}

export interface HandlePool {
  get(sessionId: string): AgentSession | undefined;
  open(session: Session, adapter: AgentAdapter, launch: SessionLaunch): Promise<HandleEntry>;
  resolveForTurn(session: Session, adapter: AgentAdapter, launch: SessionLaunch): Promise<AgentSession>;
  /** Resolve the turn's handle and the live events a field sync produced. */
  syncForTurn(
    session: Session,
    adapter: AgentAdapter,
    launch: SessionLaunch,
  ): Promise<{ handle: AgentSession; events: AgentEvent[] }>;
  ensure(session: Session, adapter: AgentAdapter): Promise<AgentSession>;
  forRollback(session: Session, adapter: AgentAdapter): Promise<AgentSession | undefined>;
  applyLive(sessionId: string, field: LiveHandleField, value: string): Promise<AgentEvent[]>;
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
    interrupt(): Promise<void>;
  }

  const poolScope = Scope.makeUnsafe();
  const handles = new Map<string, HandleEntry>();
  const inFlight = new Map<string, InFlightOpen>();
  const graceTimers = Effect.runSync(FiberMap.make<string, void>().pipe(Scope.provide(poolScope)));
  const effectContext = opts.clock === undefined ? undefined : Context.make(Clock.Clock, opts.clock);
  const runFork = <A, E>(effect: Effect.Effect<A, E>): Fiber.Fiber<A, E> =>
    effectContext === undefined ? Effect.runFork(effect) : Effect.runForkWith(effectContext)(effect);
  const runPromise = <A, E>(effect: Effect.Effect<A, E>): Promise<A> =>
    effectContext === undefined ? Effect.runPromise(effect) : Effect.runPromiseWith(effectContext)(effect);
  let poolClosed = false;
  const maxOpenHandles = Math.max(1, Math.floor(opts.maxOpenHandles ?? DEFAULT_MAX_OPEN_HANDLES));
  const idleHandleTtlMs = opts.idleHandleTtlMs ?? DEFAULT_IDLE_HANDLE_TTL_MS;
  const openTimeoutMs = opts.openTimeoutMs ?? DEFAULT_HANDLE_OPEN_TIMEOUT_MS;
  const isPinned = (sessionId: string): boolean => opts.isPinned?.(sessionId) ?? false;
  const launchOverrideFor = (session: Session): SessionLaunchOverride | undefined =>
    opts.launchOverrides?.(session.id, session);
  const hostMcpFor = (session: Session, adapter: AgentAdapter): readonly McpServerSpec[] | undefined =>
    opts.sessionMcpServers?.(session, adapter);

  const touch = (entry: HandleEntry): void => {
    entry.lastUsedAt = ctx.clock.now();
  };

  const closeHandleQuietly = async (handle: AgentSession, sessionId: string): Promise<void> => {
    try {
      await handle.close();
    } catch (error) {
      ctx.log.error({ msg: 'closing a live session failed', sessionId, error: String(error) });
    }
  };

  const clearGraceTimer = (sessionId: string): void => {
    if (Option.isNone(FiberMap.getUnsafe(graceTimers, sessionId))) return;
    Effect.runSync(FiberMap.remove(graceTimers, sessionId));
  };

  const closeInternal = async (sessionId: string, clearTimer: boolean): Promise<void> => {
    if (clearTimer) clearGraceTimer(sessionId);
    const pending = inFlight.get(sessionId);
    if (pending) {
      pending.cancel();
      await pending.interrupt().catch(() => undefined);
      await pending.promise.catch(() => undefined);
    }
    const entry = handles.get(sessionId);
    if (!entry) return;
    handles.delete(sessionId);
    await closeHandleQuietly(entry.handle, sessionId);
  };
  const close = (sessionId: string): Promise<void> => closeInternal(sessionId, true);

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
    const openProgram = Effect.gen(function* () {
      // Inside the shared in-flight open, so concurrent callers still share one gate check and one open.
      // With no gate there is no extra await: a launch must not gain a scheduling hop it never had.
      if (opts.agentGate?.beforeLaunch !== undefined) {
        yield* Effect.tryPromise({
          try: () =>
            gateLaunch(opts.agentGate, {
              sessionId: session.id,
              adapterId: adapter.id,
              cwd: session.cwd,
              ...(typeof session.model === 'string' ? { model: session.model } : {}),
            }),
          catch: (error) => error,
        });
      }
      if (!handles.has(session.id)) {
        yield* Effect.promise(() => sweepExpired());
        yield* Effect.promise(() => evictOverflow(session.id));
      }
      const acquireHandle = Effect.callback<AgentSession, unknown>((resume, signal) => {
        let settled = false;
        const resolve = (effect: Effect.Effect<AgentSession, unknown>): void => {
          if (settled) return;
          settled = true;
          if (signal.aborted) return;
          resume(effect);
        };
        try {
          void openSession(launch).then(
            (handle) => {
              if (signal.aborted) {
                void closeHandleQuietly(handle, session.id);
                return;
              }
              resolve(Effect.succeed(handle));
            },
            (error: unknown) => resolve(Effect.fail(error)),
          );
        } catch (error) {
          resolve(Effect.fail(error));
        }
        return Effect.void;
      });
      const handle =
        openTimeoutMs > 0
          ? yield* acquireHandle.pipe(
              Effect.timeoutOrElse({
                duration: Duration.millis(openTimeoutMs),
                orElse: () =>
                  Effect.fail(
                    new DirijenError(
                      'INVALID_STATE',
                      `session '${session.id}' handle open timed out after ${openTimeoutMs}ms`,
                    ),
                  ),
              }),
            )
          : yield* acquireHandle;
      if (state.cancelled) {
        yield* Effect.promise(() => closeHandleQuietly(handle, session.id));
        return yield* Effect.fail(
          new DirijenError('INVALID_STATE', `session '${session.id}' handle closed while opening`),
        );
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
    });
    const fiber = runFork(openProgram);
    const promise = runPromise(Fiber.join(fiber)).catch((error: unknown) => {
      if (state.cancelled) {
        throw new DirijenError('INVALID_STATE', `session '${session.id}' handle closed while opening`);
      }
      throw error;
    });
    const record: InFlightOpen = {
      promise,
      cancel: () => {
        state.cancelled = true;
      },
      interrupt: () => Effect.runPromise(Fiber.interrupt(fiber)),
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

  const pool: HandlePool = {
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
      const fiber = runFork(
        Effect.sleep(Duration.millis(Math.max(0, graceMs))).pipe(
          Effect.andThen(Effect.promise(() => closeInternal(sessionId, false))),
          Effect.catchCause((cause) => {
            if (!Cause.hasInterruptsOnly(cause)) {
              ctx.log.error({ msg: 'grace close failed', sessionId, error: String(Cause.squash(cause)) });
            }
            return Effect.void;
          }),
        ),
      );
      FiberMap.setUnsafe(graceTimers, sessionId, fiber);
    },

    async syncForTurn(session, adapter, launch) {
      const pending = inFlight.get(session.id);
      if (!handles.has(session.id) && pending) {
        await pending.promise.catch(() => {});
      }
      let entry = handles.get(session.id);
      const events: AgentEvent[] = [];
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
          events.push(...(await syncHandleField(entry, 'model', launch.model)));
          // A model switch resets what the harness is thinking at: the level
          // applied under the previous model is gone on the new one, so drop
          // the cached effort and let the sync below re-apply (or validate)
          // the selection against the new model. Without a live setter the
          // pre-check above already decided reopening was unnecessary.
          if (modelChanged && entry.handle.setEffort) delete entry.effort;
          events.push(...(await syncHandleField(entry, 'mode', launch.permissionMode)));
          events.push(...(await syncHandleField(entry, 'effort', launch.effort)));
        } else {
          await close(session.id);
          entry = undefined;
        }
      }
      if (!entry) entry = await open(session, adapter, launch);
      touch(entry);
      return { handle: entry.handle, events };
    },

    async resolveForTurn(session, adapter, launch) {
      return (await pool.syncForTurn(session, adapter, launch)).handle;
    },

    async ensure(session, adapter) {
      const entry =
        handles.get(session.id) ??
        (await open(
          session,
          adapter,
          effectiveLaunch(session, env, launchOverrideFor(session), {
            adapter,
            ...(hostMcpFor(session, adapter) !== undefined
              ? { hostMcpServers: hostMcpFor(session, adapter) }
              : {}),
          }),
        ));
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
      return (
        await open(
          session,
          adapter,
          effectiveLaunch(session, env, launchOverrideFor(session), {
            adapter,
            ...(hostMcpFor(session, adapter) !== undefined
              ? { hostMcpServers: hostMcpFor(session, adapter) }
              : {}),
          }),
        )
      ).handle;
    },

    async applyLive(sessionId, field, value) {
      const entry = handles.get(sessionId);
      if (!entry) return [];
      touch(entry);
      if (field === 'mode' && entry.handle.canSetMode?.(value) === false) {
        // The live process cannot apply this mode change in-band (for example,
        // a mode backed by a CLI launch flag); close it so the next turn reopens cleanly.
        await close(sessionId);
        return [];
      }
      const before = HANDLE_FIELD_OPS[field].read(entry);
      const events = await syncHandleField(entry, field, value);
      // Switching the model live resets the harness's thinking level with it:
      // forget what was applied so the next turn re-applies the selection
      // (the adapter validates it against the new model) instead of
      // believing the cached level is still in effect.
      if (field === 'model' && before !== value && entry.handle.setEffort) delete entry.effort;
      return events;
    },

    async closeAll() {
      for (const pending of [...inFlight.values()]) {
        pending.cancel();
        await pending.interrupt().catch(() => undefined);
        await pending.promise.catch(() => undefined);
      }
      if (!poolClosed) {
        poolClosed = true;
        await Effect.runPromise(Scope.close(poolScope, Exit.void)).catch((error: unknown) => {
          ctx.log.error({
            msg: 'closing handle pool scope failed',
            error: String(error),
          });
        });
      }
      for (const sessionId of [...handles.keys()]) await close(sessionId);
    },
  };
  return pool;
}
