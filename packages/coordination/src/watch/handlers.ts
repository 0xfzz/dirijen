/**
 * Stream reconciliation handlers extracted from `watch.ts`.
 */

import type { AttentionOutcome, AttentionRequest, Dirijen, StreamItem } from '@dirijen/protocol';
import { errorMessage } from '@dirijen/protocol';
import type { Effect as EffectValue } from 'effect';
import { Cause, Duration, Effect, type FiberMap, FiberSet } from 'effect';
import type { JournalService } from '../journal.ts';
import { detachSeat } from '../participant/detach.ts';
import { isRootCoordinator, isTerminalParticipantState, transitionParticipant } from '../participant-fsm.ts';
import { appendTail, classifyStopReason, isFatalTurnError, type TurnEndVerdict } from '../policy/outcome.ts';
import { type SettlementDeps, settleParticipant } from '../settlement.ts';
import type { CoordStore } from '../store.ts';
import { DEFAULT_COORD_CAPS, type Participant, type ParticipantId } from '../types.ts';
import {
  advanceWatchLastSeq,
  nextWatchReconnectAttempt,
  type WatchLimits,
  watchReconnectDelayMs,
  watchReconnectFilter,
} from './contracts.ts';
import { iteratorCleanupEffect, warnUnlessInterrupted } from './stream.ts';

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
  reconnectAttempt: number;
  lastSeq: number | null;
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
  /** Settle a participant whose turn ended early (cut off or refused), keeping its partial output. */
  readonly failEarlyTurn: (
    participantId: ParticipantId,
    verdict: Exclude<TurnEndVerdict, 'complete'>,
    stopReason: string,
  ) => Promise<Participant | null>;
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
    failEarlyTurn,
    hasPendingAsks,
    scheduleImplicitSettle,
    reconcileRuntimeAttention,
    hasRemainingPendingEscalations,
  } = participants;

  const handleAgentEvent = async (
    sessionId: string,
    participant: Participant,
    ev: Extract<StreamItem, { stream: 'agent' }>['event'],
  ): Promise<void> => {
    if (ev.type === 'text.delta') {
      // Keep the newest text: the end of an answer is what a parent needs.
      textBuffers.set(
        sessionId,
        appendTail(textBuffers.get(sessionId) ?? '', ev.text, limits.textBufferMaxChars),
      );
      return;
    }
    if (ev.type === 'turn.completed') {
      await handleTurnCompleted(sessionId, participant, ev);
      return;
    }
    if (ev.type === 'error') {
      // A non-fatal error is a report only; the harness keeps going.
      if (isFatalTurnError(ev)) await markFailed(participant.id, ev.message);
      return;
    }
    if (ev.type === 'permission.request') {
      await handlePermissionRequest(sessionId, participant, ev);
    }
  };

  const handleTurnCompleted = async (
    sessionId: string,
    participant: Participant,
    ev: Extract<Extract<StreamItem, { stream: 'agent' }>['event'], { type: 'turn.completed' }>,
  ): Promise<void> => {
    clearTimeoutTimer(participant.id);
    const verdict = classifyStopReason(ev.stopReason);
    if (verdict !== 'complete' && !isRootCoordinator(participant)) {
      await journal.append({
        type: 'participant.turn.completed',
        rootId: participant.rootId,
        subjectId: participant.id,
        data: {
          participantId: participant.id,
          turnCount: participant.turnCount,
          stopReason: ev.stopReason,
        },
      });
      const failed = await failEarlyTurn(participant.id, verdict, ev.stopReason);
      if (failed !== null) return;
    }
    const canImplicit =
      participant.autoSettle === 'explicit_only' &&
      !hasPendingAsks(participant) &&
      (queuedCounts.get(sessionId) ?? 0) === 0;
    if (canImplicit) {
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
  };

  const handlePermissionRequest = async (
    sessionId: string,
    participant: Participant,
    ev: Extract<Extract<StreamItem, { stream: 'agent' }>['event'], { type: 'permission.request' }>,
  ): Promise<void> => {
    if (dirijen) {
      try {
        const pending = await dirijen.attention.list({ sessionId, pending: true });
        if (!pending.some((req) => req.id === ev.request.id)) return;
      } catch (error) {
        console.warn(`[dirijen] skipping permission escalation for '${sessionId}': ${errorMessage(error)}`);
        return;
      }
    }
    clearSettleTimer(participant.id);
    pauseTimeout(participant.id);
    if (onAttentionRequested !== undefined) await onAttentionRequested(participant, ev.request);
  };

  const countQueued = (sessionId: string, delta: 1 | -1): void => {
    queuedCounts.set(sessionId, Math.max(0, (queuedCounts.get(sessionId) ?? 0) + delta));
  };
  const handlePromptQueued = (sessionId: string, participant: Participant): void => {
    countQueued(sessionId, 1);
    clearSettleTimer(participant.id);
  };

  const handlePromptSubmitted = (sessionId: string, participant: Participant): void => {
    countQueued(sessionId, -1);
    clearSettleTimer(participant.id);
    textBuffers.delete(sessionId);
    const tx = transitionParticipant(
      store,
      participant.id,
      'running',
      (cur) => {
        if (cur.state === 'running') return null;
        // A person talking to the origin chat re-occupies a coordinator seat that
        // had reported or errored; workers must be re-prompted through the host.
        const resumable =
          cur.state === 'waiting' ||
          cur.state === 'blocked' ||
          (isRootCoordinator(cur) && (cur.state === 'failed' || cur.state === 'completed'));
        if (!resumable) return null;
        return {
          updatedAt: now(),
          ...(cur.state === 'failed' || cur.state === 'completed' ? { clearTerminalMetadata: true } : {}),
        };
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
  };

  /** A coordinator with no turn left to finish idles in `waiting`; its run is untouched. */
  const parkCoordinator = (participant: Participant): void => {
    transitionParticipant(
      store,
      participant.id,
      'waiting',
      (cur) => (cur.state === 'running' || cur.state === 'blocked' ? { updatedAt: now() } : null),
      { skipIfTerminal: true },
    );
  };

  /** The chat is gone but the run is not: a deleted session detaches the seat for a person to adopt. */
  const endCoordinatorSession = async (
    participant: Participant,
    type: 'session.closed' | 'session.deleted',
    reason: string,
  ): Promise<void> => {
    if (type === 'session.deleted') await detachSeat({ store, journal, now }, participant, reason);
    else parkCoordinator(participant);
    if (onSlotFreed !== undefined && !isClosed()) await onSlotFreed(participant.rootId);
  };

  const handleSessionEnded = async (
    participant: Participant,
    type: 'session.closed' | 'session.deleted',
  ): Promise<void> => {
    const reason = type === 'session.deleted' ? 'session_deleted' : 'session_closed';
    if (isRootCoordinator(participant)) {
      await endCoordinatorSession(participant, type, reason);
      return;
    }
    if (participant.state === 'running' || participant.state === 'blocked') {
      await markFailed(participant.id, reason, reason);
      return;
    }
    if (type === 'session.deleted' && participant.state === 'waiting') {
      await settleParticipant(settlement, {
        participantId: participant.id,
        nextState: 'cancelled',
        transform: () => ({ error: reason, updatedAt: now() }),
        skipIfTerminal: true,
        cleanup: { evict: { before: 'with-session' }, expireAsks: true },
        events: { cancelled: { reason }, settled: { outcome: 'failed', reason } },
        hook: { source: 'cancel' },
        slotFree: true,
      });
    }
  };

  const handleSessionState = async (participant: Participant, state: string): Promise<void> => {
    if (state === 'working') {
      transitionParticipant(
        store,
        participant.id,
        'running',
        (cur) => (cur.state === 'waiting' ? { updatedAt: now() } : null),
        { skipIfTerminal: true },
      );
      return;
    }
    if (state === 'exited' || state === 'errored') {
      if (
        !isRootCoordinator(participant) &&
        (participant.state === 'running' || participant.state === 'blocked')
      ) {
        await markFailed(participant.id, `session_${state}`, `session_${state}`);
      }
      return;
    }
    if (
      state === 'cancelled' &&
      !isRootCoordinator(participant) &&
      (participant.state === 'running' || participant.state === 'blocked')
    ) {
      scheduleTimer(settleTimers, participant.id, settleDelayMs, 'session cancel', async () => {
        if (isClosed()) return;
        await markFailed(participant.id, 'session_cancelled', 'session_cancelled');
      });
    }
  };

  const handleAttentionResolved = async (
    participant: Participant,
    rev: Extract<
      Extract<StreamItem, { stream: 'runtime' }>['event'],
      { type: 'attention.answered' | 'attention.expired' }
    >,
  ): Promise<void> => {
    await reconcileRuntimeAttention(
      participant,
      rev.requestId,
      rev.type === 'attention.answered' ? { type: 'answered', outcome: rev.outcome } : { type: 'expired' },
    );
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
    if (tx !== null) resumeTimeout(participant.id);
  };

  const handleRuntimeEvent = async (
    sessionId: string,
    item: StreamItem,
    participant: Participant,
  ): Promise<void> => {
    const rev = item.event;
    if (rev.type === 'prompt.queued') return handlePromptQueued(sessionId, participant);
    if (rev.type === 'prompt.submitted') return handlePromptSubmitted(sessionId, participant);
    if (rev.type === 'prompt.dropped') return countQueued(sessionId, -1);
    if (rev.type === 'session.closed' || rev.type === 'session.deleted') {
      return handleSessionEnded(participant, rev.type);
    }
    if (rev.type === 'session.state') return handleSessionState(participant, rev.state);
    if (rev.type === 'attention.answered' || rev.type === 'attention.expired') {
      await handleAttentionResolved(participant, rev);
    }
  };

  const handleStreamItem = async (item: StreamItem): Promise<void> => {
    if (isClosed()) return;
    if (item.stream === 'runtime' && item.event.type === 'stream.lagged') {
      scheduleLagReconcile();
      return;
    }
    const sessionId = item.sessionId;
    if (!sessionId) return;
    const participant = store.getParticipantBySessionId(sessionId);
    if (!participant) return;
    if (watchedIds.size > 0 && !watchedIds.has(participant.id)) watchedIds.add(participant.id);
    if (item.stream === 'agent') {
      await handleAgentEvent(sessionId, participant, item.event);
      return;
    }
    await handleRuntimeEvent(sessionId, item, participant);
  };

  const reconcileLagParticipant = async (
    p: Participant,
    rootsToPromote: Set<ParticipantId>,
  ): Promise<void> => {
    if (p.sessionId === null || isTerminalParticipantState(p.state)) return;
    if (p.state === 'queued') {
      rootsToPromote.add(p.rootId);
      return;
    }
    if (p.state === 'waiting') return;
    let session: Awaited<ReturnType<Dirijen['sessions']['get']>> | null = null;
    try {
      session = dirijen ? await dirijen.sessions.get(p.sessionId) : null;
    } catch {
      session = null;
    }
    const gone =
      session === null ||
      session.state === 'exited' ||
      session.state === 'errored' ||
      session.state === 'cancelled';
    if (session === null || gone) {
      const reason = session === null ? 'session_deleted' : `session_${session.state}`;
      if (isRootCoordinator(p)) {
        if (session === null) await detachSeat({ store, journal, now }, p, reason);
        else {
          parkCoordinator(p);
        }
        rootsToPromote.add(p.rootId);
      } else {
        await markFailed(p.id, reason, reason);
      }
      return;
    }
    if (
      session.state === 'idle' &&
      session.pendingAttention.length === 0 &&
      p.state === 'running' &&
      !hasPendingAsks(p) &&
      (queuedCounts.get(p.sessionId) ?? 0) === 0
    ) {
      scheduleImplicitSettle(p.id);
      return;
    }
    if (session.state === 'idle' && p.state === 'running' && !hasPendingAsks(p)) {
      scheduleImplicitSettle(p.id);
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
      for (const p of store.listParticipants()) {
        if (isClosed()) break;
        await reconcileLagParticipant(p, rootsToPromote);
      }
      if (rootsToPromote.size === 0) return;
      for (const rootId of rootsToPromote) {
        if (!isClosed()) await onSlotFreed?.(rootId);
      }
    })().finally(() => {
      subscription.lagReconcileInFlight = null;
    });
    subscription.lagReconcileInFlight = pass;
    await pass;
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

  const applyMissedItem = async (item: StreamItem): Promise<void> => {
    if (item.stream === 'runtime' && item.event.type === 'stream.lagged') {
      scheduleLagReconcile();
      return;
    }
    await handleStreamItem(item);
    if (typeof item.seq === 'number') {
      subscription.lastSeq = advanceWatchLastSeq(subscription.lastSeq, item.seq, false);
    }
  };

  const applyMissedHistory = async (missed: readonly StreamItem[]): Promise<void> => {
    for (let index = 0; index < missed.length; index += 1) {
      const item = missed[index];
      if (item === undefined || isClosed()) return;
      if (typeof item.seq === 'number' && subscription.lastSeq !== null && item.seq <= subscription.lastSeq) {
        continue;
      }
      await applyMissedItem(item);
    }
  };

  const reconcileMissedEvents = async (): Promise<void> => {
    if (isClosed() || !dirijen) return;
    const canReconcileRuntime = typeof dirijen.sessions?.get === 'function';
    const since = subscription.lastSeq;
    const eventsPort = dirijen.events;
    if (since === null || typeof eventsPort.history !== 'function') {
      if (canReconcileRuntime) scheduleLagReconcile();
      return;
    }
    try {
      const missed = await eventsPort.history({ since });
      const firstSeq = missed.find((item) => typeof item.seq === 'number')?.seq;
      if (firstSeq !== undefined && firstSeq > since + 1 && canReconcileRuntime) {
        // Bounded ring buffer wrapped past `since` without a lag notice; force full reconcile.
        scheduleLagReconcile();
      }
      await applyMissedHistory(missed);
    } catch (error) {
      console.warn(`[dirijen] watch missed-event reconciliation failed: ${errorMessage(error)}`);
      if (canReconcileRuntime) scheduleLagReconcile();
    }
  };

  const ensureSubscribed = (): void => {
    if (!dirijen || subscription.running || isClosed()) return;
    subscription.running = true;
    const runtime = dirijen;

    const consumeOnce = Effect.scoped(
      Effect.gen(function* () {
        const filter = watchReconnectFilter(subscription.lastSeq);
        const iterator = yield* Effect.acquireRelease(
          Effect.sync(() =>
            (filter === undefined ? runtime.events.subscribe() : runtime.events.subscribe(filter))[
              Symbol.asyncIterator
            ](),
          ),
          (it) => iteratorCleanupEffect(it, limits.iteratorCleanupTimeoutMs),
        );
        for (;;) {
          if (isClosed()) return;
          const next = yield* Effect.tryPromise({
            try: () => iterator.next(),
            catch: (error) => error,
          }).pipe(
            Effect.catchCause((cause) => {
              warnUnlessInterrupted('watch event read failed', cause);
              return Effect.succeed({ done: true, value: undefined } as IteratorResult<StreamItem>);
            }),
          );
          if (next.done || isClosed()) return;
          const item = next.value;
          yield* Effect.tryPromise({
            try: () => handleStreamItem(item),
            catch: (error) => error,
          }).pipe(
            Effect.catchCause((cause) => {
              if (!Cause.hasInterruptsOnly(cause)) {
                console.warn('[dirijen] watch event handling failed:', Cause.pretty(cause));
              }
              return Effect.void;
            }),
          );
          const isLag = item.stream === 'runtime' && item.event.type === 'stream.lagged';
          if (isLag) {
            scheduleLagReconcile();
          }
          if (typeof item.seq === 'number') {
            subscription.lastSeq = advanceWatchLastSeq(subscription.lastSeq, item.seq, isLag);
          }
          subscription.reconnectAttempt = 0;
        }
      }),
    );

    const subscriptionEffect = Effect.gen(function* () {
      let hasDisconnected = false;
      while (!isClosed()) {
        if (hasDisconnected || subscription.lastSeq !== null) {
          yield* Effect.promise(() => reconcileMissedEvents());
          if (isClosed()) return;
        }
        yield* consumeOnce.pipe(
          Effect.catchCause((cause) => {
            if (!Cause.hasInterruptsOnly(cause)) {
              console.warn('[dirijen] watch event subscription failed:', Cause.pretty(cause));
            }
            return Effect.void;
          }),
        );
        if (isClosed()) return;
        hasDisconnected = true;
        const attempt = subscription.reconnectAttempt;
        const delayMs = watchReconnectDelayMs(attempt, limits);
        subscription.reconnectAttempt = nextWatchReconnectAttempt(attempt);
        yield* Effect.sleep(Duration.millis(delayMs));
      }
    }).pipe(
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

  /** A coordinator whose chat is gone detaches; one whose chat is merely idle parks in `waiting`. */
  const parkCoordinatorOnBoot = async (p: Participant, sessionGone: boolean): Promise<void> => {
    if (sessionGone) {
      await detachSeat({ store, journal, now }, p, 'session_deleted');
    } else {
      parkCoordinator(p);
    }
    watchedIds.add(p.id);
  };

  /** A child that was mid-turn when the host stopped is failed, its parent told, and hooks run. */
  const settleLostChild = (p: Participant): Promise<Participant | null> =>
    settleParticipant(settlement, {
      participantId: p.id,
      nextState: 'failed',
      transform: () => ({ error: 'host_restarted', updatedAt: now() }),
      skipIfTerminal: true,
      cleanup: { expireAsks: true },
      events: { settled: { outcome: 'failed', error: 'host_restarted' } },
      wakeParent: {
        summaryLine: (lost) => `- ${lost.name ?? lost.id} (${lost.role}) failed: host_restarted`,
        timing: 'before-hook',
      },
      hook: { source: 'error' },
    });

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
      let sessionGone = false;
      try {
        const session = await dirijen.sessions.get(p.sessionId);
        alive = session.state === 'starting' || session.state === 'working' || session.state === 'blocked';
      } catch {
        sessionGone = true;
      }
      if (!alive) {
        if (isRootCoordinator(p)) {
          await parkCoordinatorOnBoot(p, sessionGone);
          continue;
        }
        const failed = await settleLostChild(p);
        if (failed !== null) rootsToPromote.add(failed.rootId);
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
