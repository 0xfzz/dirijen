/**
 * Shared facade helpers for the Sessions implementation.
 */
import type { AgentAdapter, AgentEvent, Message, MessageOpts, Session } from '@dirijen/protocol';
import { type AttentionRouter, expirePendingAttention } from '../../attention.ts';
import type { Bus } from '../../bus.ts';
import type { Store } from '../../store.ts';
import type { CapabilityGate } from './config.ts';
import { normalise } from './config.ts';
import type { SessionEventJournal } from './event-journal.ts';
import { requireCapability, requireDeclared } from './guards.ts';
import type { LiveHandleField } from './handles.ts';
import type { createLifecycle } from './lifecycle.ts';
import type { createModelCatalog } from './models.ts';
import type { createTurnRunner } from './turn.ts';

export interface FacadeHelperDeps {
  readonly store: Store;
  readonly bus: Bus;
  readonly router: AttentionRouter;
  readonly lifecycle: ReturnType<typeof createLifecycle>;
  readonly registry: { get(id: string): AgentAdapter };
  readonly models: ReturnType<typeof createModelCatalog>;
  readonly journal: Pick<SessionEventJournal, 'publishAgent'>;
  readonly turns: ReturnType<typeof createTurnRunner>;
  readonly projectedMessages: (id: string, opts: MessageOpts) => Message[];
}

export function createFacadeHelpers(deps: FacadeHelperDeps) {
  const { store, bus, router, lifecycle, registry, models, journal, turns, projectedMessages } = deps;

  /** Is `taskId` still `running` in this session's projected transcript? */
  const hasRunningTask = (id: string, taskId: string): boolean =>
    projectedMessages(id, {}).some((message) =>
      message.blocks.some(
        (block) => block.type === 'task' && block.taskId === taskId && block.status === 'running',
      ),
    );

  /** Load a session and its adapter, optionally enforcing a capability gate. */
  const resolve = (id: string, gate?: CapabilityGate): { session: Session; adapter: AgentAdapter } => {
    const session = lifecycle.require(id);
    const adapter = registry.get(session.adapterId);
    if (gate?.kind === 'capability') requireCapability(adapter, gate.flag, gate.feature);
    if (gate?.kind === 'declared') requireDeclared(adapter, gate.flag, gate.feature);
    return { session, adapter };
  };

  /** Shared flow for changing a persistent session setting (`model`, `permissionMode` or `effort`). */
  const updateSetting = async (input: {
    id: string;
    rawValue: string | null;
    gate?: CapabilityGate;
    field: 'model' | 'permissionMode' | 'effort';
    /** What the harness reported on an EARLIER turn about this same setting. */
    reportedField: 'activeModel' | 'modeCurrent' | 'activeEffort';
    /** Telemetry derived from the old setting, also invalidated by the change. */
    clearUsageFields?: readonly (keyof NonNullable<Session['usage']>)[];
    /** Runs when the value actually changes: facts learned about the OLD value stop being true. */
    invalidate?: (session: Session) => void;
    liveField: LiveHandleField;
    validate: (adapter: AgentAdapter, session: Session, value: string) => Promise<void> | void;
    publish: (sessionId: string, next: string | null) => void;
  }): Promise<Session> => {
    const { session, adapter } = resolve(input.id, input.gate);
    const next = normalise(input.rawValue);
    if (next !== null) await input.validate(adapter, session, next);
    let liveEvents: AgentEvent[] = [];
    if ((session[input.field] ?? null) !== next) {
      if (next !== null) liveEvents = await turns.applyLive(session.id, input.liveField, next);
      if (next === null) delete session[input.field];
      else session[input.field] = next;
      input.invalidate?.(session);
    }
    delete session[input.reportedField];
    if (input.clearUsageFields && session.usage !== undefined) {
      for (const field of input.clearUsageFields) delete session.usage[field];
      if (Object.keys(session.usage).length === 0) delete session.usage;
    }
    // Fold and publish what the live switch itself reported AFTER dropping the
    // old value's facts: a refreshed effort list or the new window is fresh
    // truth, not stale state from the previous model.
    for (const event of liveEvents) {
      journal.publishAgent({ session, adapterId: session.adapterId, event });
    }
    input.publish(session.id, next);
    lifecycle.touch(session);
    return session;
  };

  /** Clear a session's outstanding questions; the process that raised them is gone. */
  const expirePending = (session: Session, reason: string): void => {
    expirePendingAttention(router, session, reason);
  };

  /** The window a turn on the same model already reported, newest session first. */
  const reportedWindow = (adapterId: string, model: string): number | undefined =>
    store
      .allSessions()
      .filter((other) => other.adapterId === adapterId && (other.activeModel ?? other.model) === model)
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map((other) => other.usage?.contextWindow)
      .find((window) => window !== undefined && window > 0);

  /**
   * Seed `session.usage.contextWindow` from the adapter's model catalogue, else
   * from an earlier session on the same model (some harnesses only report the
   * size during a turn).
   */
  const seedModelContextWindow = async (session: Session): Promise<void> => {
    if (session.usage?.contextWindow !== undefined) return;
    const known = await models.list(session.adapterId);
    const targetId = session.activeModel ?? session.model;
    const matched = targetId
      ? known.find((m) => m.id === targetId)
      : (known.find((m) => m.default) ?? (known.length === 1 ? known[0] : undefined));
    const listed = matched?.contextWindow;
    const model = targetId ?? matched?.id;
    const contextWindow =
      listed !== undefined && listed > 0
        ? listed
        : model
          ? reportedWindow(session.adapterId, model)
          : undefined;
    if (contextWindow === undefined) return;
    // Publish the seeded window as a real `usage` event so every connected
    // client receives it over SSE, not only the caller reading the response.
    journal.publishAgent({
      session,
      adapterId: session.adapterId,
      event: { type: 'usage', contextWindow },
    });
    // Saved without bumping `updatedAt`: opening an old session is not activity.
    store.touchSession(session);
  };

  /** Publish a new session, once it is stored. Shared by `create` and `importNative`. */
  const register = (session: Session): Session => {
    store.putSession(session);
    bus.publishRuntime(
      {
        type: 'session.created',
        sessionId: session.id,
        adapterId: session.adapterId,
        parentSessionId: session.parentSessionId,
        cwd: session.cwd,
      },
      session.id,
    );
    // No probe here: creating a session must work offline and instantly.
    lifecycle.setState(session, 'idle');
    return session;
  };

  return { hasRunningTask, resolve, updateSetting, expirePending, seedModelContextWindow, register };
}
