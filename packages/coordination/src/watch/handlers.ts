/**
 * Stream reconciliation handlers extracted from `watch.ts`.
 */

import type { AttentionOutcome, AttentionRequest, Dirijen, StreamItem } from '@dirijen/protocol';
import { errorMessage } from '@dirijen/protocol';
import type { Effect as EffectValue } from 'effect';
import { Cause, Duration, Effect, type FiberMap, FiberSet } from 'effect';
import type { JournalService } from '../journal.ts';
import { isRootCoordinator, isTerminalParticipantState, transitionParticipant } from '../participant-fsm.ts';
import { type SettlementDeps, settleParticipant } from '../settlement.ts';
import type { CoordStore } from '../store.ts';
import { DEFAULT_COORD_CAPS, type Participant, type ParticipantId } from '../types.ts';
import type { WatchLimits } from './contracts.ts';

export interface WatchServicesPort {
  readonly store: CoordStore;
  readonly journal: JournalService;
  readonly runtime?: Dirijen;
  readonly settlement: SettlementDeps;
  readonly callbacks: {
    readonly isClosed: () => boolean;
    readonly onSlotFreed?: (rootId: ParticipantId) => Promise<void>;
    readonly onAttentionRequested?: (participant: Participant, request: AttentionRequest) => Promise<void>;
  };
}

export interface WatchStreamStatePort {
  readonly watchedIds: Set<ParticipantId>;
  readonly textBuffers: Map<string, string>;
  readonly queuedCounts: Map<string, number>;
}

export interface WatchSubscriptionPort {
  running: boolean;
  lagReconcileInFlight: Promise<void> | null;
  lagTimerArmed: boolean;
}

export interface WatchTimePort {
  readonly now: () => number;
  readonly settleDelayMs: number;
  readonly limits: WatchLimits;
}

export interface WatchSchedulerPort {
  readonly settleTimers: FiberMap.FiberMap<ParticipantId>;
  readonly tasks: FiberSet.FiberSet<unknown>;
  readonly fork: <A, E>(effect: EffectValue.Effect<A, E>) => ReturnType<typeof EffectValue.runFork>;
  readonly runTask: (label: string, body: () => Promise<unknown>) => void;
  readonly scheduleTimer: (
    timers: FiberMap.FiberMap<ParticipantId>,
    participantId: ParticipantId,
    delayMs: number,
    label: string,
    body: () => Promise<unknown>,
  ) => void;
}

export interface WatchParticipantControlPort {
  readonly clearSettleTimer: (id: ParticipantId) => void;
  readonly clearTimeoutTimer: (id: ParticipantId) => void;
  readonly pauseTimeout: (participantId: ParticipantId) => void;
  readonly resumeTimeout: (participantId: ParticipantId) => void;
  readonly markFailed: (
    participantId: ParticipantId,
    message: string,
    reason?: string,
  ) => Promise<Participant | null>;
  readonly armTimeout: (participantId: ParticipantId, timeoutMs: number) => void;
  readonly hasPendingAsks: (participant: Participant) => boolean;
  readonly scheduleImplicitSettle: (participantId: ParticipantId) => void;
  readonly reconcileRuntimeAttention: (
    participant: Participant,
    requestId: string,
    event: { readonly type: 'answered'; readonly outcome: AttentionOutcome } | { readonly type: 'expired' },
  ) => Promise<void>;
  readonly hasRemainingPendingEscalations: (participant: Participant) => boolean;
}

export interface WatchHandlerPorts {
  readonly services: WatchServicesPort;
  readonly state: WatchStreamStatePort;
  readonly subscription: WatchSubscriptionPort;
  readonly time: WatchTimePort;
  readonly scheduler: WatchSchedulerPort;
  readonly participants: WatchParticipantControlPort;
}

export function createWatchHandlers(ports: WatchHandlerPorts) {
  const { services, state, subscription, time, scheduler, participants } = ports;
  const { store, journal, runtime: dirijen, settlement } = services;
  const { isClosed, onSlotFreed, onAttentionRequested } = services.callbacks;
  const { watchedIds, textBuffers, queuedCounts } = state;
  const { now, settleDelayMs, limits } = time;
  const { settleTimers, tasks, fork, runTask, scheduleTimer } = scheduler;
  const {
    clearSettleTimer,
    clearTimeoutTimer,
    pauseTimeout,
    resumeTimeout,
    markFailed,
    armTimeout,
    hasPendingAsks,
    scheduleImplicitSettle,
    reconcileRuntimeAttention,
    hasRemainingPendingEscalations,
  } = participants;

  const handleStreamItem = async (item: StreamItem): Promise<void> => {
    if (isClosed()) return;
    if (item.stream === 'runtime' && item.event.type === 'stream.lagged') {
      scheduleLagReconcile();
      return;
    }
    if (!item.sessionId) return;
    const participant = store.getParticipantBySessionId(item.sessionId);
    if (!participant) return;
    if (watchedIds.size > 0 && !watchedIds.has(participant.id)) {
      watchedIds.add(participant.id);
    }

    if (item.stream === 'agent') {
      const ev = item.event;
      if (ev.type === 'text.delta') {
        const prev = textBuffers.get(item.sessionId) ?? '';
        if (prev.length < limits.textBufferMaxChars) {
          textBuffers.set(
            item.sessionId,
            prev + ev.text.slice(0, Math.max(0, limits.textBufferMaxChars - prev.length)),
          );
        }
        return;
      }
      if (ev.type === 'turn.completed') {
        clearTimeoutTimer(participant.id);
        if (
          participant.autoSettle === 'explicit_only' &&
          !hasPendingAsks(participant) &&
          (queuedCounts.get(item.sessionId) ?? 0) === 0
        ) {
          const tx = transitionParticipant(
            store,
            participant.id,
            'waiting',
            (cur) => (cur.state === 'running' ? { updatedAt: now() } : null),
            { skipIfTerminal: true },
          );
          if (tx !== null && onSlotFreed !== undefined && !isClosed()) {
            await onSlotFreed(tx.updated.rootId);
          }
        }
        const refreshed = store.getParticipant(participant.id) ?? participant;
        await journal.append({
          type: 'participant.turn.completed',
          rootId: refreshed.rootId,
          subjectId: refreshed.id,
          data: {
            participantId: refreshed.id,
            turnCount: refreshed.turnCount,
            stopReason: ev.stopReason,
          },
        });
        scheduleImplicitSettle(participant.id);
        return;
      }
      if (ev.type === 'error') {
        await markFailed(participant.id, ev.message);
        return;
      }
      if (ev.type === 'permission.request') {
        if (dirijen) {
          try {
            const pending = await dirijen.attention.list({ sessionId: item.sessionId, pending: true });
            if (!pending.some((req) => req.id === ev.request.id)) {
              return;
            }
          } catch (error) {
            // Fail closed on attention lookup errors to avoid duplicate escalations.
            console.warn(
              `[dirijen] skipping permission escalation for '${item.sessionId}': ${errorMessage(error)}`,
            );
            return;
          }
        }
        clearSettleTimer(participant.id);
        pauseTimeout(participant.id);
        if (onAttentionRequested !== undefined) {
          await onAttentionRequested(participant, ev.request);
        }
        return;
      }
      return;
    }

    // Runtime events
    const rev = item.event;
    if (rev.type === 'prompt.queued') {
      queuedCounts.set(item.sessionId, (queuedCounts.get(item.sessionId) ?? 0) + 1);
      clearSettleTimer(participant.id);
      return;
    }
    if (rev.type === 'prompt.submitted') {
      const q = queuedCounts.get(item.sessionId) ?? 0;
      if (q > 0) queuedCounts.set(item.sessionId, q - 1);
      clearSettleTimer(participant.id);
      textBuffers.delete(item.sessionId);
      const tx = transitionParticipant(
        store,
        participant.id,
        'running',
        (cur) => {
          if (cur.state === 'running') return null;
          if (cur.state !== 'waiting' && cur.state !== 'blocked') return null;
          return { updatedAt: now() };
        },
        { skipIfTerminal: true },
      );
      const activeParticipant = tx?.updated ?? store.getParticipant(participant.id) ?? participant;
      if (!isTerminalParticipantState(activeParticipant.state)) {
        armTimeout(
          activeParticipant.id,
          activeParticipant.caps?.turnTimeoutMs ?? DEFAULT_COORD_CAPS.turnTimeoutMs,
        );
      }
      return;
    }
    if (rev.type === 'session.closed' || rev.type === 'session.deleted') {
      const reason = rev.type === 'session.deleted' ? 'session_deleted' : 'session_closed';
      if (isRootCoordinator(participant)) {
        if (participant.state === 'running' || participant.state === 'blocked') {
          transitionParticipant(
            store,
            participant.id,
            'waiting',
            (cur) => (cur.state === 'running' || cur.state === 'blocked' ? { updatedAt: now() } : null),
            { skipIfTerminal: true },
          );
          if (onSlotFreed !== undefined && !isClosed()) {
            await onSlotFreed(participant.rootId);
          }
        }
        return;
      }
      if (participant.state === 'running' || participant.state === 'blocked') {
        await markFailed(participant.id, reason, reason);
        return;
      }
      if (rev.type === 'session.deleted' && participant.state === 'waiting') {
        await settleParticipant(settlement, {
          participantId: participant.id,
          nextState: 'cancelled',
          transform: () => ({ error: reason, updatedAt: now() }),
          skipIfTerminal: true,
          cleanup: {
            evict: { before: 'with-session' },
            expireAsks: true,
          },
          events: {
            cancelled: { reason },
            settled: { outcome: 'failed', reason },
          },
          hook: { source: 'cancel' },
          slotFree: true,
        });
      }
      return;
    }
    if (rev.type === 'session.state') {
      if (rev.state === 'working') {
        transitionParticipant(
          store,
          participant.id,
          'running',
          (cur) => (cur.state === 'waiting' ? { updatedAt: now() } : null),
          { skipIfTerminal: true },
        );
      } else if (rev.state === 'exited' || rev.state === 'errored') {
        if (
          !isRootCoordinator(participant) &&
          (participant.state === 'running' || participant.state === 'blocked')
        ) {
          await markFailed(participant.id, `session_${rev.state}`, `session_${rev.state}`);
        }
      } else if (rev.state === 'cancelled') {
        if (
          !isRootCoordinator(participant) &&
          (participant.state === 'running' || participant.state === 'blocked')
        ) {
          // Defer slightly so a coordinated host shutdown (dirijen.close() before service.close())
          // does not misclassify graceful shutdown aborts as mid-run slot frees.
          scheduleTimer(settleTimers, participant.id, settleDelayMs, 'session cancel', async () => {
            if (isClosed()) return;
            await markFailed(participant.id, 'session_cancelled', 'session_cancelled');
          });
        }
      }
      return;
    }
    if (rev.type === 'attention.answered' || rev.type === 'attention.expired') {
      if (rev.type === 'attention.answered') {
        await reconcileRuntimeAttention(participant, rev.requestId, {
          type: 'answered',
          outcome: rev.outcome,
        });
      } else {
        await reconcileRuntimeAttention(participant, rev.requestId, { type: 'expired' });
      }
      const tx = transitionParticipant(
        store,
        participant.id,
        'running',
        (cur) => {
          if (cur.state !== 'blocked' || hasRemainingPendingEscalations(cur)) return null;
          return { updatedAt: now() };
        },
        { skipIfTerminal: true },
      );
      if (tx !== null) {
        resumeTimeout(participant.id);
      }
    }
  };

  const runLagReconciliation = async (): Promise<void> => {
    if (isClosed() || !dirijen) return;
    if (subscription.lagReconcileInFlight !== null) {
      await subscription.lagReconcileInFlight;
      return;
    }
    const pass = (async () => {
      const rootsToPromote = new Set<ParticipantId>();
      const all = store.listParticipants();
      for (const p of all) {
        if (isClosed()) break;
        if (p.sessionId === null || isTerminalParticipantState(p.state)) continue;
        if (p.state === 'queued') {
          rootsToPromote.add(p.rootId);
          continue;
        }
        if (p.state === 'waiting') continue;
        let session: Awaited<ReturnType<Dirijen['sessions']['get']>> | null = null;
        try {
          session = await dirijen.sessions.get(p.sessionId);
        } catch {
          session = null;
        }
        if (
          session === null ||
          session.state === 'exited' ||
          session.state === 'errored' ||
          session.state === 'cancelled'
        ) {
          const reason = session === null ? 'session_deleted' : `session_${session.state}`;
          if (isRootCoordinator(p)) {
            transitionParticipant(
              store,
              p.id,
              'waiting',
              (cur) => (cur.state === 'running' || cur.state === 'blocked' ? { updatedAt: now() } : null),
              { skipIfTerminal: true },
            );
            rootsToPromote.add(p.rootId);
          } else {
            await markFailed(p.id, reason, reason);
          }
          continue;
        }
        if (session.state === 'idle' && session.pendingAttention.length === 0) {
          if (p.state === 'running' && !hasPendingAsks(p) && (queuedCounts.get(p.sessionId) ?? 0) === 0) {
            scheduleImplicitSettle(p.id);
          }
        }
      }
      if (onSlotFreed !== undefined && !isClosed()) {
        for (const rootId of rootsToPromote) {
          await onSlotFreed(rootId);
        }
      }
    })();
    subscription.lagReconcileInFlight = pass;
    try {
      await pass;
    } finally {
      if (subscription.lagReconcileInFlight === pass) {
        subscription.lagReconcileInFlight = null;
      }
    }
  };

  const scheduleLagReconcile = (): void => {
    if (isClosed() || !dirijen || subscription.lagTimerArmed) return;
    subscription.lagTimerArmed = true;
    const fiber = fork(
      Effect.sleep(Duration.millis(limits.lagReconcileDelayMs)).pipe(
        Effect.andThen(
          Effect.sync(() => {
            subscription.lagTimerArmed = false;
            runTask('lag reconciliation', runLagReconciliation);
          }),
        ),
      ),
    );
    FiberSet.addUnsafe(tasks, fiber);
  };

  const ensureSubscribed = (): void => {
    if (!dirijen || subscription.running || isClosed()) return;
    subscription.running = true;
    const subscriptionEffect = Effect.scoped(
      Effect.gen(function* () {
        const iterator = yield* Effect.acquireRelease(
          Effect.sync(() => dirijen.events.subscribe()[Symbol.asyncIterator]()),
          (it) =>
            Effect.promise(() =>
              Promise.resolve(it.return?.()).then(
                () => undefined,
                (error: unknown) => {
                  console.warn('[dirijen] watch event iterator cleanup failed:', String(error));
                },
              ),
            ).pipe(
              Effect.timeoutOrElse({
                duration: Duration.millis(limits.iteratorCleanupTimeoutMs),
                orElse: () =>
                  Effect.sync(() => {
                    console.warn('[dirijen] watch event iterator cleanup timed out');
                  }),
              }),
              Effect.asVoid,
            ),
        );
        for (;;) {
          if (isClosed()) return;
          const next = yield* Effect.tryPromise({
            try: () => iterator.next(),
            catch: (error) => error,
          }).pipe(
            Effect.catchCause((cause) => {
              if (!Cause.hasInterruptsOnly(cause)) {
                console.warn('[dirijen] watch event read failed:', String(Cause.squash(cause)));
              }
              return Effect.succeed({ done: true, value: undefined } as IteratorResult<StreamItem>);
            }),
          );
          if (next.done || isClosed()) return;
          yield* Effect.tryPromise({
            try: () => handleStreamItem(next.value),
            catch: (error) => error,
          });
        }
      }),
    ).pipe(
      Effect.catchCause((cause) => {
        if (!Cause.hasInterruptsOnly(cause)) {
          console.warn('[dirijen] watch event subscription failed:', Cause.pretty(cause));
        }
        return Effect.void;
      }),
      Effect.ensuring(
        Effect.sync(() => {
          subscription.running = false;
        }),
      ),
    );
    FiberSet.addUnsafe(tasks, fork(subscriptionEffect));
  };

  const reconcileOnBoot: () => Promise<void> = async () => {
    ensureSubscribed();
    const all = store.listParticipants();
    const rootsToPromote = new Set<ParticipantId>();
    for (const p of all) {
      if (p.sessionId === null || isTerminalParticipantState(p.state)) continue;
      if (p.state === 'queued' || p.state === 'waiting') {
        // Queued participants await a slot; waiting (deferred/attached) peers are
        // idle by design and must stay healthy across restarts.
        watchedIds.add(p.id);
        if (p.state === 'queued') rootsToPromote.add(p.rootId);
        continue;
      }
      if (!dirijen) continue;
      let alive = false;
      try {
        const session = await dirijen.sessions.get(p.sessionId);
        alive = session.state === 'starting' || session.state === 'working' || session.state === 'blocked';
      } catch {
        alive = false;
      }
      if (!alive) {
        if (isRootCoordinator(p)) {
          transitionParticipant(
            store,
            p.id,
            'waiting',
            (cur) => (cur.state === 'running' || cur.state === 'blocked' ? { updatedAt: now() } : null),
            { skipIfTerminal: true },
          );
          watchedIds.add(p.id);
          continue;
        }
        const failed = await settleParticipant(settlement, {
          participantId: p.id,
          nextState: 'failed',
          transform: () => ({ error: 'host_restarted', updatedAt: now() }),
          skipIfTerminal: true,
          cleanup: { expireAsks: true },
          events: { settled: { outcome: 'failed', error: 'host_restarted' } },
        });
        if (failed !== null) {
          rootsToPromote.add(failed.rootId);
        }
      } else {
        watchedIds.add(p.id);
        armTimeout(p.id, p.caps?.turnTimeoutMs ?? DEFAULT_COORD_CAPS.turnTimeoutMs);
      }
    }
    if (onSlotFreed !== undefined) {
      for (const rootId of rootsToPromote) {
        await onSlotFreed(rootId);
      }
    }
  };

  return { ensureSubscribed, reconcileOnBoot };
}
