/**
 * Stream reconciliation handlers extracted from `watch.ts`.
 */
import type { AttentionOutcome, Dirijen, StreamItem } from '@dirijen/protocol';

import { errorMessage } from '@dirijen/protocol';
import type { Effect as EffectValue } from 'effect';
import { Cause, Duration, Effect, type FiberMap, FiberSet } from 'effect';
import { isRootCoordinator, isTerminalParticipantState, transitionParticipant } from '../participant-fsm.ts';
import { DEFAULT_COORD_CAPS, type Participant, type ParticipantId } from '../types.ts';
import type { WatchOptions, WatchService } from '../watch.ts';

export interface WatchHandlerDeps {
  readonly settleDelayMs: number;
  readonly now: () => number;
  readonly watchedIds: Set<ParticipantId>;
  readonly settleTimers: FiberMap.FiberMap<ParticipantId>;
  readonly tasks: FiberSet.FiberSet<unknown>;
  readonly fork: <A, E>(effect: EffectValue.Effect<A, E>) => ReturnType<typeof EffectValue.runFork>;
  readonly textBuffers: Map<string, string>;
  readonly queuedCounts: Map<string, number>;
  readonly isClosed: () => boolean;
  readonly getSubscriptionRunning: () => boolean;
  readonly setSubscriptionRunning: (value: boolean) => void;
  readonly getLagReconcileInFlight: () => Promise<void> | null;
  readonly setLagReconcileInFlight: (value: Promise<void> | null) => void;
  readonly getLagTimerArmed: () => boolean;
  readonly setLagTimerArmed: (value: boolean) => void;
  readonly runTask: (label: string, body: () => Promise<unknown>) => void;
  readonly scheduleTimer: (
    timers: FiberMap.FiberMap<ParticipantId>,
    participantId: ParticipantId,
    delayMs: number,
    label: string,
    body: () => Promise<unknown>,
  ) => void;
  readonly clearSettleTimer: (id: ParticipantId) => void;
  readonly clearTimeoutTimer: (id: ParticipantId) => void;
  readonly evictParticipant: (participantId: ParticipantId, sessionId?: string | null) => void;
  readonly pauseTimeout: (participantId: ParticipantId) => void;
  readonly resumeTimeout: (participantId: ParticipantId) => void;
  readonly expireParticipantAsks: (participant: Participant) => Promise<void>;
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
  readonly store: WatchOptions['store'];
  readonly journal: WatchOptions['journal'];
  readonly dirijen: WatchOptions['dirijen'];
  readonly hooks: WatchOptions['hooks'];
  readonly opts: WatchOptions;
}

export function createWatchHandlers(deps: WatchHandlerDeps) {
  const {
    settleDelayMs,
    now,
    watchedIds,
    settleTimers,
    tasks,
    fork,
    textBuffers,
    queuedCounts,
    isClosed,
    getSubscriptionRunning,
    setSubscriptionRunning,
    getLagReconcileInFlight,
    setLagReconcileInFlight,
    getLagTimerArmed,
    setLagTimerArmed,
    runTask,
    scheduleTimer,
    clearSettleTimer,
    clearTimeoutTimer,
    evictParticipant,
    pauseTimeout,
    resumeTimeout,
    expireParticipantAsks,
    markFailed,
    armTimeout,
    hasPendingAsks,
    scheduleImplicitSettle,
    reconcileRuntimeAttention,
    hasRemainingPendingEscalations,
    store,
    journal,
    dirijen,
    hooks,
    opts,
  } = deps;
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
        if (prev.length < 4000) {
          textBuffers.set(item.sessionId, prev + ev.text);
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
          if (tx !== null && opts.onSlotFreed !== undefined && !isClosed()) {
            await opts.onSlotFreed(tx.updated.rootId);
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
            // Fail isClosed() on attention lookup errors to avoid duplicate escalations.
            console.warn(
              `[dirijen] skipping permission escalation for '${item.sessionId}': ${errorMessage(error)}`,
            );
            return;
          }
        }
        clearSettleTimer(participant.id);
        pauseTimeout(participant.id);
        if (opts.onAttentionRequested !== undefined) {
          await opts.onAttentionRequested(participant, ev.request);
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
          if (opts.onSlotFreed !== undefined && !isClosed()) {
            await opts.onSlotFreed(participant.rootId);
          }
        }
        return;
      }
      if (participant.state === 'running' || participant.state === 'blocked') {
        await markFailed(participant.id, reason, reason);
        return;
      }
      if (rev.type === 'session.deleted' && participant.state === 'waiting') {
        evictParticipant(participant.id, participant.sessionId);
        await expireParticipantAsks(participant);
        const tx = transitionParticipant(
          store,
          participant.id,
          'cancelled',
          () => ({ error: reason, updatedAt: now() }),
          { skipIfTerminal: true },
        );
        if (tx !== null) {
          const cancelled = tx.updated;
          await journal.append({
            type: 'participant.cancelled',
            rootId: cancelled.rootId,
            subjectId: cancelled.id,
            data: { participantId: cancelled.id, reason },
          });
          await journal.append({
            type: 'participant.settled',
            rootId: cancelled.rootId,
            subjectId: cancelled.id,
            data: { participantId: cancelled.id, state: 'cancelled', outcome: 'failed', reason },
          });
          await hooks?.onSettled?.({ participant: cancelled, source: 'cancel' });
          if (opts.onSlotFreed !== undefined && !isClosed()) {
            await opts.onSlotFreed(cancelled.rootId);
          }
        }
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
    if (getLagReconcileInFlight() !== null) {
      await getLagReconcileInFlight();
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
      if (opts.onSlotFreed !== undefined && !isClosed()) {
        for (const rootId of rootsToPromote) {
          await opts.onSlotFreed(rootId);
        }
      }
    })();
    setLagReconcileInFlight(pass);
    try {
      await pass;
    } finally {
      if (getLagReconcileInFlight() === pass) {
        setLagReconcileInFlight(null);
      }
    }
  };

  const scheduleLagReconcile = (): void => {
    if (isClosed() || !dirijen || getLagTimerArmed()) return;
    setLagTimerArmed(true);
    const fiber = fork(
      Effect.sleep(Duration.millis(25)).pipe(
        Effect.andThen(
          Effect.sync(() => {
            setLagTimerArmed(false);
            runTask('lag reconciliation', runLagReconciliation);
          }),
        ),
      ),
    );
    FiberSet.addUnsafe(tasks, fiber);
  };

  const ensureSubscribed = (): void => {
    if (!dirijen || getSubscriptionRunning() || isClosed()) return;
    setSubscriptionRunning(true);
    const subscription = Effect.scoped(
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
                duration: Duration.millis(100),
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
          setSubscriptionRunning(false);
        }),
      ),
    );
    FiberSet.addUnsafe(tasks, fork(subscription));
  };

  const reconcileOnBoot: WatchService['reconcileOnBoot'] = async () => {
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
        await expireParticipantAsks(p);
        const tx = transitionParticipant(
          store,
          p.id,
          'failed',
          () => ({ error: 'host_restarted', updatedAt: now() }),
          { skipIfTerminal: true },
        );
        if (tx !== null) {
          const failed = tx.updated;
          await journal.append({
            type: 'participant.settled',
            rootId: failed.rootId,
            subjectId: failed.id,
            data: {
              participantId: failed.id,
              state: 'failed',
              outcome: 'failed',
              error: 'host_restarted',
            },
          });
          rootsToPromote.add(failed.rootId);
        }
      } else {
        watchedIds.add(p.id);
        armTimeout(p.id, p.caps?.turnTimeoutMs ?? DEFAULT_COORD_CAPS.turnTimeoutMs);
      }
    }
    if (opts.onSlotFreed !== undefined) {
      for (const rootId of rootsToPromote) {
        await opts.onSlotFreed(rootId);
      }
    }
  };

  return { ensureSubscribed, reconcileOnBoot };
}
