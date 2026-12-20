/**
 * P7 — Watch & Settle.
 *
 * Subscribes to `@dirijen/runtime` events for managed participants, reconciles
 * crashed turns on boot, enforces per-turn timeouts, promotes queued
 * participants FIFO, and safely harvests implicit turn-end completions without
 * clobbering `turn-ending` attention asks or `explicit_only` peers.
 */

import type { AttentionOutcome } from '@dirijen/protocol';
import { errorMessage } from '@dirijen/protocol';
import { Cause, Clock, Context, Duration, Effect, Exit, FiberMap, FiberSet, Option, Scope } from 'effect';
import { attentionOutcomeSummary } from './attention.ts';
import { participantAddress } from './ids.ts';
import { hasActiveChildren } from './parent-wake.ts';
import {
  assertParticipantTransition,
  isActiveWorkerSlot,
  isRootCoordinator,
  isTerminalParticipantState,
  transitionParticipant,
} from './participant-fsm.ts';
import { CoordError, type Participant, type ParticipantId, type ParticipantReport } from './types.ts';
import { DEFAULT_SETTLE_DELAY_MS, type WatchOptions, type WatchService } from './watch/contracts.ts';
import { createWatchHandlers } from './watch/handlers.ts';

export type { WatchOptions, WatchService } from './watch/contracts.ts';

export function createWatch(opts: WatchOptions): WatchService {
  const { store, journal, mailbox, dirijen, hooks } = opts;
  const settleDelayMs = opts.settleDelayMs ?? DEFAULT_SETTLE_DELAY_MS;
  const clock = opts.clock;
  const now = opts.now ?? (clock !== undefined ? () => clock.currentTimeMillisUnsafe() : () => Date.now());

  const watchedIds = new Set<ParticipantId>();
  // One Closeable scope owns every countdown and background task. Timers are
  // fibers in keyed FiberMaps (re-arming a participant cancels the previous
  // countdown) and triggered work runs as supervised fibers whose failures are
  // logged, never dropped as unhandled rejections. `close()` awaits the scope.
  const watchScope = Scope.makeUnsafe();
  const settleTimers = Effect.runSync(FiberMap.make<ParticipantId>().pipe(Scope.provide(watchScope)));
  const timeoutTimers = Effect.runSync(FiberMap.make<ParticipantId>().pipe(Scope.provide(watchScope)));
  const tasks = Effect.runSync(FiberSet.make().pipe(Scope.provide(watchScope)));
  const fork = <A, E>(effect: Effect.Effect<A, E>) =>
    clock === undefined
      ? Effect.runFork(effect)
      : Effect.runForkWith(Context.make(Clock.Clock, clock))(effect);
  const timeoutDeadlines = new Map<ParticipantId, number>();
  const pausedTimeoutRemainingMs = new Map<ParticipantId, number>();
  const textBuffers = new Map<string, string>();
  const queuedCounts = new Map<string, number>();

  let subscriptionAbort: AbortController | null = null;
  let lagReconcileInFlight: Promise<void> | null = null;
  let lagTimerArmed = false;
  let closed = false;

  const runTask = (label: string, body: () => Promise<unknown>): void => {
    if (closed) return;
    const fiber = fork(
      Effect.tryPromise(body).pipe(
        Effect.catchCause((cause) =>
          Effect.sync(() => {
            if (Cause.hasInterruptsOnly(cause)) return;
            console.warn(`[dirijen] watch ${label} failed: ${Cause.pretty(cause)}`);
          }),
        ),
      ),
    );
    FiberSet.addUnsafe(tasks, fiber);
  };

  /** (Re-)arm the countdown for `participantId`; when it elapses, run `body` as a supervised task. */
  const scheduleTimer = (
    timers: typeof settleTimers,
    participantId: ParticipantId,
    delayMs: number,
    label: string,
    body: () => Promise<unknown>,
  ): void => {
    if (closed) return;
    const fiber = fork(
      Effect.sleep(Duration.millis(delayMs)).pipe(Effect.andThen(Effect.sync(() => runTask(label, body)))),
    );
    FiberMap.setUnsafe(timers, participantId, fiber);
  };

  const cancelTimer = (timers: typeof settleTimers, participantId: ParticipantId): void => {
    const fiber = FiberMap.getUnsafe(timers, participantId);
    if (Option.isSome(fiber)) fiber.value.interruptUnsafe();
  };

  const clearSettleTimer = (id: ParticipantId): void => {
    cancelTimer(settleTimers, id);
  };

  const clearTimeoutTimer = (id: ParticipantId): void => {
    cancelTimer(timeoutTimers, id);
    timeoutDeadlines.delete(id);
    pausedTimeoutRemainingMs.delete(id);
  };

  const evictParticipant = (participantId: ParticipantId, sessionId?: string | null): void => {
    clearSettleTimer(participantId);
    clearTimeoutTimer(participantId);
    watchedIds.delete(participantId);
    if (sessionId !== undefined && sessionId !== null) {
      textBuffers.delete(sessionId);
      queuedCounts.delete(sessionId);
    }
  };

  const pauseTimeout = (participantId: ParticipantId): void => {
    const deadline = timeoutDeadlines.get(participantId);
    cancelTimer(timeoutTimers, participantId);
    if (deadline !== undefined) {
      pausedTimeoutRemainingMs.set(participantId, Math.max(0, deadline - now()));
      timeoutDeadlines.delete(participantId);
    }
  };

  const resumeTimeout = (participantId: ParticipantId): void => {
    const remaining = pausedTimeoutRemainingMs.get(participantId);
    if (remaining === undefined) return;
    pausedTimeoutRemainingMs.delete(participantId);
    const p = store.getParticipant(participantId);
    if (!p || isTerminalParticipantState(p.state) || p.state === 'blocked') return;
    if (remaining <= 0) {
      runTask('turn timeout', () => markFailed(participantId, 'turn_timeout', 'turn_timeout'));
      return;
    }
    armTimeout(participantId, remaining);
  };

  const expireParticipantAsks = async (participant: Participant): Promise<void> => {
    const pending = store.listMessages({
      from: participant.address,
      rootId: participant.rootId,
      status: ['pending', 'delivered'],
      kind: ['question', 'escalation'],
    });
    for (const msg of pending) {
      await mailbox.expire(msg.id);
    }
  };

  const wakeParentOnSettlement = (participant: Participant, summaryLine: string, eventSeq?: number): void => {
    if (participant.wakeParentOnEvent === false || participant.parentId === null) return;
    const parent = store.getParticipant(participant.parentId);
    if (parent === null) return;
    opts.parentWake?.wakeForParticipant(parent, summaryLine, eventSeq);
  };

  const cascadeChildrenOnFailure = async (parent: Participant, reason: string): Promise<void> => {
    const children = store.listParticipants({ rootId: parent.rootId, parentId: parent.id });
    for (const child of children) {
      if (isTerminalParticipantState(child.state)) continue;
      if (dirijen && child.sessionId !== null) {
        try {
          await dirijen.sessions.interrupt(child.sessionId);
        } catch (error) {
          // Best effort: the child may already be idle, but record why.
          console.warn(`[dirijen] cascade interrupt of '${child.id}' failed: ${errorMessage(error)}`);
        }
      }
      await expireParticipantAsks(child);
      const tx = transitionParticipant(
        store,
        child.id,
        'cancelled',
        () => ({ error: reason, updatedAt: now() }),
        { skipIfTerminal: true },
      );
      if (tx === null) continue;
      store.setQueuedBrief(child.id, null);
      evictParticipant(child.id, child.sessionId);
      await journal.append({
        type: 'participant.cancelled',
        rootId: child.rootId,
        subjectId: child.id,
        data: { participantId: child.id, reason },
      });
      await journal.append({
        type: 'participant.settled',
        rootId: child.rootId,
        subjectId: child.id,
        data: { participantId: child.id, state: 'cancelled', outcome: 'failed', reason },
      });
      await hooks?.onSettled?.({ participant: tx.updated, source: 'error' });
      await cascadeChildrenOnFailure(tx.updated, reason);
    }
  };

  const markFailed = async (
    participantId: ParticipantId,
    message: string,
    reason?: string,
  ): Promise<Participant | null> => {
    evictParticipant(participantId);
    const snapshot = store.getParticipant(participantId);
    if (!snapshot || isTerminalParticipantState(snapshot.state)) return null;
    await expireParticipantAsks(snapshot);
    if (closed) return null;
    const tx = transitionParticipant(
      store,
      participantId,
      'failed',
      () => ({ error: message, updatedAt: now() }),
      { skipIfTerminal: true },
    );
    if (tx === null) return null;
    const failed = tx.updated;
    evictParticipant(failed.id, failed.sessionId);
    await journal.append({
      type: 'participant.turn.failed',
      rootId: failed.rootId,
      subjectId: failed.id,
      data: {
        participantId: failed.id,
        ...(reason !== undefined ? { reason } : {}),
        message,
      },
    });
    const settledEvent = await journal.append({
      type: 'participant.settled',
      rootId: failed.rootId,
      subjectId: failed.id,
      data: {
        participantId: failed.id,
        state: 'failed',
        outcome: 'failed',
        ...(reason !== undefined ? { reason } : { summary: message }),
      },
    });
    wakeParentOnSettlement(
      failed,
      `- ${failed.name ?? failed.id} (${failed.role}) failed: ${message}`,
      settledEvent.seq,
    );
    await hooks?.onSettled?.({
      participant: failed,
      source: reason === 'turn_timeout' ? 'timeout' : 'error',
    });
    await cascadeChildrenOnFailure(failed, 'parent_failed');
    if (opts.onSlotFreed !== undefined && !closed) {
      await opts.onSlotFreed(failed.rootId);
    }
    return failed;
  };

  const finalizeSettlement = async (
    participantId: ParticipantId,
    report: ParticipantReport,
    source: 'explicit_cli' | 'implicit_turn_end',
  ): Promise<Participant> => {
    clearSettleTimer(participantId);
    clearTimeoutTimer(participantId);

    const nextState =
      report.outcome === 'failed' ? 'failed' : report.outcome === 'blocked' ? 'blocked' : 'completed';
    const tx = transitionParticipant(
      store,
      participantId,
      nextState,
      (current) => {
        if (source === 'implicit_turn_end' && current.reportSource === 'explicit_cli') {
          return null;
        }
        assertParticipantTransition(current.state, nextState);
        return {
          report,
          reportSource: source,
          updatedAt: now(),
        };
      },
      { skipIfTerminal: source === 'implicit_turn_end', throwIfMissing: true },
    );
    if (tx === null) {
      const latest = store.getParticipant(participantId);
      if (latest !== null) return latest;
      throw new CoordError('PARTICIPANT_NOT_FOUND', `no participant '${participantId}'`);
    }
    const updated = tx.updated;
    if (isTerminalParticipantState(updated.state)) {
      evictParticipant(updated.id, updated.sessionId);
    }

    if (source === 'implicit_turn_end') {
      const targetAddr =
        updated.parentId !== null ? participantAddress(updated.parentId) : participantAddress(updated.rootId);
      await mailbox.send({
        from: updated.address,
        to: targetAddr,
        rootId: updated.rootId,
        kind: 'report',
        body: report.summary,
      });
    }

    const settledEvent = await journal.append({
      type: 'participant.settled',
      rootId: updated.rootId,
      subjectId: updated.id,
      data: {
        participantId: updated.id,
        state: updated.state,
        outcome: report.outcome,
        summary: report.summary,
        source,
      },
    });

    wakeParentOnSettlement(
      updated,
      `- ${updated.name ?? updated.id} (${updated.role}) ${updated.state}: ${report.summary}`,
      settledEvent.seq,
    );

    if (isTerminalParticipantState(updated.state)) {
      await hooks?.onSettled?.({ participant: updated, source });
    }

    if (updated.state === 'failed') {
      await cascadeChildrenOnFailure(updated, 'parent_failed');
    }

    if (!isActiveWorkerSlot(updated) && opts.onSlotFreed !== undefined && !closed) {
      await opts.onSlotFreed(updated.rootId);
    }

    return updated;
  };

  const armTimeout = (participantId: ParticipantId, timeoutMs: number): void => {
    clearTimeoutTimer(participantId);
    if (timeoutMs <= 0 || closed) return;
    const current = store.getParticipant(participantId);
    if (current?.state === 'blocked') {
      pausedTimeoutRemainingMs.set(participantId, timeoutMs);
      return;
    }
    timeoutDeadlines.set(participantId, now() + timeoutMs);
    scheduleTimer(timeoutTimers, participantId, timeoutMs, 'turn timeout', async () => {
      timeoutDeadlines.delete(participantId);
      {
        if (closed) return;
        const p = store.getParticipant(participantId);
        if (!p || isTerminalParticipantState(p.state)) return;
        if (p.state === 'blocked') return;
        if (dirijen && p.sessionId) {
          try {
            await dirijen.sessions.interrupt(p.sessionId);
          } catch {
            // Session may already be idle.
          }
        }
        await markFailed(participantId, 'turn_timeout', 'turn_timeout');
      }
    });
  };

  const hasPendingAsks = (participant: Participant): boolean => {
    const pending = store.listMessages({
      from: participant.address,
      rootId: participant.rootId,
      status: ['pending', 'delivered'],
      kind: ['question', 'escalation'],
      limit: 1,
    });
    return pending.length > 0;
  };

  const extractImplicitSummary = async (participant: Participant): Promise<string> => {
    if (participant.sessionId) {
      const buffered = textBuffers.get(participant.sessionId)?.trim();
      if (buffered) {
        textBuffers.delete(participant.sessionId);
        return buffered.slice(0, 2000);
      }
      if (dirijen) {
        try {
          const recall = await dirijen.sessions.recall(participant.sessionId, {
            lastTurns: 1,
            maxChars: 2000,
          });
          if (recall.markdown.trim() !== '') return recall.markdown.trim();
        } catch {
          // Fallback to generic summary.
        }
      }
    }
    return 'Turn completed without explicit summary.';
  };

  const scheduleImplicitSettle = (participantId: ParticipantId): void => {
    scheduleTimer(settleTimers, participantId, settleDelayMs, 'implicit settle', async () => {
      {
        if (closed) return;
        const current = store.getParticipant(participantId);
        if (!current || isTerminalParticipantState(current.state)) return;
        if (current.reportSource === 'explicit_cli') return;
        if (current.state === 'blocked') return;
        if (hasPendingAsks(current)) return;

        if (current.sessionId) {
          if ((queuedCounts.get(current.sessionId) ?? 0) > 0) return;
          if (dirijen) {
            try {
              const session = await dirijen.sessions.get(current.sessionId);
              if (
                session.state === 'starting' ||
                session.state === 'working' ||
                session.state === 'blocked'
              ) {
                return;
              }
              if (session.pendingAttention.length > 0) return;
            } catch {
              // Session lookup failure shouldn't crash watch loop.
            }
          }
        }

        if (
          isRootCoordinator(current) ||
          hasActiveChildren(store, current) ||
          current.autoSettle === 'explicit_only'
        ) {
          const tx = transitionParticipant(
            store,
            current.id,
            'waiting',
            (cur) => {
              if (cur.state !== 'running') return null;
              if (cur.reportSource === 'explicit_cli' || hasPendingAsks(cur)) return null;
              if (cur.sessionId && (queuedCounts.get(cur.sessionId) ?? 0) > 0) return null;
              return { updatedAt: now() };
            },
            { skipIfTerminal: true },
          );
          if (tx !== null && opts.onSlotFreed !== undefined && !closed) {
            await opts.onSlotFreed(tx.updated.rootId);
          }
          return;
        }

        const summary = await extractImplicitSummary(current);
        if (closed) return;
        await finalizeSettlement(current.id, { outcome: 'succeeded', summary }, 'implicit_turn_end');
      }
    });
  };

  const reconcileRuntimeAttention = async (
    participant: Participant,
    requestId: string,
    event: { readonly type: 'answered'; readonly outcome: AttentionOutcome } | { readonly type: 'expired' },
  ): Promise<void> => {
    const pending = store
      .listMessages({
        rootId: participant.rootId,
        kind: ['escalation'],
        status: ['pending', 'delivered'],
      })
      .filter((message) => message.meta?.['requestId'] === requestId);
    for (const message of pending) {
      if (event.type === 'answered') {
        try {
          await mailbox.reply(message.id, {
            answer: attentionOutcomeSummary(event.outcome),
            from: message.to,
          });
        } catch {
          // The mailbox path may have resolved it concurrently; first answer wins.
        }
      } else {
        try {
          await mailbox.expire(message.id);
        } catch {
          // Already answered or expired elsewhere.
        }
      }
      const alreadyResolved = store
        .readEvents({ rootId: participant.rootId, types: ['attention.resolved'], tail: true, limit: 200 })
        .events.some((entry) => entry.data['requestId'] === requestId);
      if (!alreadyResolved) {
        await journal.append({
          type: 'attention.resolved',
          rootId: participant.rootId,
          subjectId: participant.id,
          data: {
            participantId: participant.id,
            messageId: message.id,
            requestId,
            outcome: event.type === 'answered' ? event.outcome.type : 'cancelled',
          },
        });
      }
    }
  };

  const hasRemainingPendingEscalations = (participant: Participant): boolean =>
    store.listMessages({
      from: participant.address,
      rootId: participant.rootId,
      kind: ['escalation'],
      status: ['pending', 'delivered'],
      limit: 1,
    }).length > 0;

  const { ensureSubscribed, reconcileOnBoot } = createWatchHandlers({
    settleDelayMs,
    now,
    watchedIds,
    settleTimers,
    tasks,
    fork,
    textBuffers,
    queuedCounts,
    isClosed: () => closed,
    getSubscriptionAbort: () => subscriptionAbort,
    setSubscriptionAbort: (value) => {
      subscriptionAbort = value;
    },
    getLagReconcileInFlight: () => lagReconcileInFlight,
    setLagReconcileInFlight: (value) => {
      lagReconcileInFlight = value;
    },
    getLagTimerArmed: () => lagTimerArmed,
    setLagTimerArmed: (value) => {
      lagTimerArmed = value;
    },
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
  });
  const watch: WatchService['watch'] = async (participantId) => {
    watchedIds.add(participantId);
    ensureSubscribed();
  };

  const recordReport: WatchService['recordReport'] = async (input) => {
    const participant = store.getParticipant(input.participantId);
    if (!participant) {
      throw new CoordError('PARTICIPANT_NOT_FOUND', `participant '${input.participantId}' not found`);
    }
    const report: ParticipantReport = {
      outcome: input.outcome,
      summary: input.summary,
      ...(input.artifacts !== undefined && input.artifacts.length > 0 ? { artifacts: input.artifacts } : {}),
    };
    return finalizeSettlement(participant.id, report, 'explicit_cli');
  };

  const settleIfTerminal: WatchService['settleIfTerminal'] = async (participantId) => {
    const p = store.getParticipant(participantId);
    if (!p) return null;
    if (isTerminalParticipantState(p.state)) return p;
    return null;
  };

  return {
    watch,
    recordReport,
    settleIfTerminal,
    reconcileOnBoot,
    armTimeout,
    clearTimeout: clearTimeoutTimer,
    pauseTimeout,
    resumeTimeout,
    markFailed,
    evictParticipant,
    close() {
      closed = true;
      if (subscriptionAbort !== null) {
        subscriptionAbort.abort();
        subscriptionAbort = null;
      }
      // Closing interrupts every countdown and supervised task, and completes
      // only after all finalizers finish so shutdown is awaited by callers.
      return Effect.runPromise(Scope.close(watchScope, Exit.void));
    },
  };
}
