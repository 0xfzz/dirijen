/**
 * Long-lived harness handle pool — opens, reuses, updates, and reaps `AgentSession` handles.
 */

import type { AgentAdapter, AgentSession, SessionLaunch } from '../../contract/adapter.ts';
import type { Session } from '../../contract/api.ts';
import type { CoreCtx } from '../ctx.ts';
import { DirijenError } from '../errors.ts';

/** An open long-lived session, with the launch facts it was opened with. */
export interface HandleEntry {
  handle: AgentSession;
  model?: string;
  mode?: string;
  effort?: string;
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

/** The launch facts of a session, as a long-lived handle is opened with them. */
export function launchFor(session: Session, env: Record<string, string> | undefined): SessionLaunch {
  return {
    sessionId: session.id,
    cwd: session.cwd,
    model: session.model,
    permissionMode: session.permissionMode,
    effort: session.effort,
    addDirs: undefined,
    resume: session.nativeId ?? undefined,
    fork: session.forkFrom ?? undefined,
    mcpServers: session.mcpServers,
    env,
  };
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

export function createHandlePool(ctx: CoreCtx, env: Record<string, string> | undefined): HandlePool {
  const handles = new Map<string, HandleEntry>();
  const graceTimers = new Map<string, ReturnType<typeof setTimeout>>();

  const clearGraceTimer = (sessionId: string): void => {
    const timer = graceTimers.get(sessionId);
    if (!timer) return;
    clearTimeout(timer);
    graceTimers.delete(sessionId);
  };

  const close = async (sessionId: string): Promise<void> => {
    clearGraceTimer(sessionId);
    const entry = handles.get(sessionId);
    if (!entry) return;
    handles.delete(sessionId);
    try {
      await entry.handle.close();
    } catch (error) {
      ctx.log.error({ msg: 'closing a live session failed', sessionId, error: String(error) });
    }
  };

  const open = async (
    session: Session,
    adapter: AgentAdapter,
    launch: SessionLaunch,
  ): Promise<HandleEntry> => {
    if (!adapter.openSession) {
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
    const handle = await adapter.openSession(launch);
    const entry: HandleEntry = {
      handle,
      model: launch.model,
      mode: launch.permissionMode,
      effort: launch.effort,
    };
    handles.set(session.id, entry);
    // A new harness conversation: its id is known now if the harness says so, else
    // on its first event (the reducer records it then).
    if (!session.nativeId && handle.nativeId) {
      session.nativeId = handle.nativeId;
      session.forkFrom = null;
    }
    return entry;
  };

  return {
    get: (sessionId) => handles.get(sessionId)?.handle,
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
          if (modelChanged && entry.handle.setEffort) entry.effort = undefined;
          await syncHandleField(entry, 'mode', launch.permissionMode);
          await syncHandleField(entry, 'effort', launch.effort);
        } else {
          await close(session.id);
          entry = undefined;
        }
      }
      if (!entry) entry = await open(session, adapter, launch);
      return entry.handle;
    },

    async ensure(session, adapter) {
      const entry = handles.get(session.id) ?? (await open(session, adapter, launchFor(session, env)));
      return entry.handle;
    },

    async forRollback(session, adapter) {
      const existing = handles.get(session.id);
      if (existing) return existing.handle;
      if (!session.nativeId) return undefined;
      return (await open(session, adapter, launchFor(session, env))).handle;
    },

    async applyLive(sessionId, field, value) {
      const entry = handles.get(sessionId);
      if (!entry) return;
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
      if (field === 'model' && before !== value && entry.handle.setEffort) entry.effort = undefined;
    },

    async closeAll() {
      for (const sessionId of [...handles.keys()]) await close(sessionId);
    },
  };
}
