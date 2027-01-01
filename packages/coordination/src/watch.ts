/**
 * P7 — Watch & Settle.
 *
 * Subscribes to `@dirijen/runtime` events for managed participants, reconciles
 * crashed turns on boot, enforces per-turn timeouts, promotes queued
 * participants FIFO, and safely harvests implicit turn-end completions without
 * clobbering `turn-ending` attention asks or `explicit_only` peers.
 */

import type { AttentionOutcome } from '@dirijen/protocol';
import * as Cause from 'effect/Cause';
import * as Clock from 'effect/Clock';
import * as Context from 'effect/Context';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as FiberMap from 'effect/FiberMap';
import * as FiberSet from 'effect/FiberSet';
import * as Option from 'effect/Option';
import * as Scope from 'effect/Scope';
import { attentionOutcomeSummary } from './attention.ts';
import { participantAddress } from './ids.ts';
import { hasActiveChildren } from './parent-wake.ts';
import {
  assertParticipantTransition,
  isRootCoordinator,
  isTerminalParticipantState,
  transitionParticipant,
} from './participant/fsm.ts';
import { earlyEndReport, type TurnEndVerdict, tailChars } from './policy/outcome.ts';
import { type SettlementDeps, settleParticipant } from './settlement.ts';
import { CoordError, type Participant, type ParticipantId, type ParticipantReport } from './types.ts';
import { participantHeading } from './wake/format.ts';
import {
  DEFAULT_SETTLE_DELAY_MS,
  resolveWatchLimits,
  type WatchOptions,
  type WatchService,
} from './watch/contracts.ts';
import { createWatchHandlers } from './watch/handlers.ts';

export type { WatchOptions, WatchService } from './watch/contracts.ts';
export {
  advanceWatchLastSeq,
  DEFAULT_SETTLE_DELAY_MS,
  DEFAULT_WATCH_LIMITS,
  nextWatchReconnectAttempt,
  resolveWatchLimits,
  type WatchLimits,
  watchReconnectDelayMs,
  watchReconnectFilter,
} from './watch/contracts.ts';

export function createWatch(opts: WatchOptions): WatchService {
  const { store, journal, mailbox, dirijen, hooks, parentWake } = opts;
  const settleDelayMs = opts.settleDelayMs ?? DEFAULT_SETTLE_DELAY_MS;
  const limits = resolveWatchLimits(opts);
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

  const subscription = {
    running: false,
    lagReconcileInFlight: null as Promise<void> | null,
    lagTimerArmed: false,
    reconnectAttempt: 0,
    lastSeq: null as number | null,
  };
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

  const settlementDeps: SettlementDeps = {
    store,
    journal,
    mailbox,
    ...(hooks !== undefined ? { hooks } : {}),
    ...(parentWake !== undefined ? { parentWake } : {}),
    ...(dirijen !== undefined ? { dirijen } : {}),
    now,
    isClosed: () => closed,
    evictParticipant,
    clearParticipantTimers: (participantId) => {
      clearSettleTimer(participantId);
      clearTimeoutTimer(participantId);
    },
    ...(opts.onSlotFreed !== undefined ? { onSlotFreed: opts.onSlotFreed } : {}),
    warn: (message) => console.warn(message),
  };

  /**
   * A coordinator's turn error is a fact about one turn, not the end of its seat:
   * record it and leave the run and its children running.
   */
  const recordCoordinatorTurnError = async (
    coordinator: Participant,
    message: string,
    reason?: string,
  ): Promise<Participant | null> => {
    clearSettleTimer(coordinator.id);
    clearTimeoutTimer(coordinator.id);
    transitionParticipant(
      store,
      coordinator.id,
      'waiting',
      (cur) => (cur.state === 'running' || cur.state === 'blocked' ? { updatedAt: now() } : null),
      { skipIfTerminal: true },
    );
    await journal.append({
      type: 'participant.turn.failed',
      rootId: coordinator.rootId,
      subjectId: coordinator.id,
      data: { participantId: coordinator.id, message, ...(reason !== undefined ? { reason } : {}) },
    });
    return store.getParticipant(coordinator.id);
  };

  const markFailed = async (
    participantId: ParticipantId,
    message: string,
    reason?: string,
  ): Promise<Participant | null> => {
    const current = store.getParticipant(participantId);
    if (current !== null && isRootCoordinator(current) && !isTerminalParticipantState(current.state)) {
      return recordCoordinatorTurnError(current, message, reason);
    }
    return settleParticipant(settlementDeps, {
      participantId,
      nextState: 'failed',
      transform: () => ({ error: message, updatedAt: now() }),
      skipIfTerminal: true,
      cleanup: {
        evict: { before: 'without-session', after: 'with-session' },
        expireAsks: true,
        abortIfClosed: true,
        requireActiveSnapshot: true,
      },
      events: {
        turnFailed: { message, ...(reason !== undefined ? { reason } : {}) },
        settled: {
          outcome: 'failed',
          ...(reason !== undefined ? { reason } : { summary: message }),
        },
      },
      wakeParent: {
        summaryLine: (p) => `- ${participantHeading(p.name ?? p.id, p.role)} failed: ${message}`,
        timing: 'before-hook',
      },
      hook: { source: reason === 'turn_timeout' ? 'timeout' : 'error' },
      cascade: { reason: 'parent_failed' },
      slotFree: true,
    });
  };

  const finalizeSettlement = async (
    participantId: ParticipantId,
    reported: ParticipantReport,
    source: 'explicit_cli' | 'implicit_turn_end',
  ): Promise<Participant> => {
    const nextState =
      reported.outcome === 'failed' ? 'failed' : reported.outcome === 'blocked' ? 'blocked' : 'completed';
    const current = store.getParticipant(participantId);
    let report = reported;
    if (current !== null && hooks?.beforeSettle !== undefined) {
      const rewrite = await hooks.beforeSettle({ participant: current, report });
      if (rewrite?.summary !== undefined && rewrite.summary.trim() !== '') {
        report = { ...report, summary: rewrite.summary };
      }
    }
    const updated = await settleParticipant(settlementDeps, {
      participantId,
      nextState,
      transform: (current) => {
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
      skipIfTerminal: source === 'implicit_turn_end',
      throwIfMissing: true,
      cleanup: {
        clearTimers: true,
        evict: { after: 'with-session', afterIfTerminal: true },
      },
      events: {
        settled: {
          outcome: report.outcome,
          summary: report.summary,
          source,
        },
      },
      ...(source === 'implicit_turn_end'
        ? {
            beforeEvents: async (settled: Participant) => {
              const targetAddr =
                settled.parentId !== null
                  ? participantAddress(settled.parentId)
                  : participantAddress(settled.rootId);
              await mailbox.send({
                from: settled.address,
                to: targetAddr,
                rootId: settled.rootId,
                kind: 'report',
                body: report.summary,
              });
            },
          }
        : {}),
      wakeParent: {
        summaryLine: (p) => `- ${participantHeading(p.name ?? p.id, p.role)} ${p.state}: ${report.summary}`,
        timing: 'before-hook',
        viaReport: true,
      },
      hook: { source, onlyIfTerminal: true },
      cascade: { reason: 'parent_failed', whenState: 'failed' },
      slotFree: true,
    });
    if (updated === null) {
      const latest = store.getParticipant(participantId);
      if (latest !== null) return latest;
      throw new CoordError('PARTICIPANT_NOT_FOUND', `no participant '${participantId}'`);
    }
    return updated;
  };

  const failEarlyTurn = async (
    participantId: ParticipantId,
    verdict: Exclude<TurnEndVerdict, 'complete'>,
    stopReason: string,
  ): Promise<Participant | null> => {
    const current = store.getParticipant(participantId);
    if (current === null || isTerminalParticipantState(current.state)) return null;
    if (current.reportSource === 'explicit_cli') return null;
    const partial = current.sessionId !== null ? (textBuffers.get(current.sessionId) ?? '') : '';
    if (current.sessionId !== null) textBuffers.delete(current.sessionId);
    const report = earlyEndReport(verdict, stopReason, partial, limits.summaryMaxChars);
    return finalizeSettlement(participantId, report, 'implicit_turn_end');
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
        return tailChars(buffered, limits.summaryMaxChars);
      }
      if (dirijen) {
        try {
          const recall = await dirijen.sessions.recall(participant.sessionId, {
            lastTurns: 1,
            maxChars: limits.summaryMaxChars,
          });
          if (recall.markdown.trim() !== '') return recall.markdown.trim();
        } catch {
          // Fallback to generic summary.
        }
      }
    }
    return 'Turn completed without explicit summary.';
  };

  /**
   * A participant whose turn ended with a question still open is parked: it keeps
   * its place in the run but releases its concurrency slot, and the answer wakes it.
   */
  const parkWaiting = async (participant: Participant): Promise<void> => {
    const tx = transitionParticipant(
      store,
      participant.id,
      'waiting',
      (cur) => {
        if (cur.state !== 'running' || cur.reportSource === 'explicit_cli') return null;
        if (cur.sessionId && (queuedCounts.get(cur.sessionId) ?? 0) > 0) return null;
        return { updatedAt: now() };
      },
      { skipIfTerminal: true },
    );
    if (tx !== null && opts.onSlotFreed !== undefined && !closed) await opts.onSlotFreed(tx.updated.rootId);
  };

  const scheduleImplicitSettle = (participantId: ParticipantId): void => {
    scheduleTimer(settleTimers, participantId, settleDelayMs, 'implicit settle', async () => {
      {
        if (closed) return;
        const current = store.getParticipant(participantId);
        if (!current || isTerminalParticipantState(current.state)) return;
        if (current.reportSource === 'explicit_cli') return;
        if (current.state === 'blocked') return;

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
          hasPendingAsks(current) ||
          isRootCoordinator(current) ||
          hasActiveChildren(store, current) ||
          current.autoSettle === 'explicit_only'
        ) {
          await parkWaiting(current);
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
        .readEvents({
          rootId: participant.rootId,
          types: ['attention.resolved'],
          tail: true,
          limit: limits.attentionLookbackLimit,
        })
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
    services: {
      store,
      journal,
      ...(dirijen !== undefined ? { runtime: dirijen } : {}),
      settlement: settlementDeps,
      callbacks: {
        isClosed: () => closed,
        ...(opts.onSlotFreed !== undefined ? { onSlotFreed: opts.onSlotFreed } : {}),
        ...(opts.observeItem !== undefined ? { observeItem: opts.observeItem } : {}),
        ...(opts.onAttentionRequested !== undefined
          ? { onAttentionRequested: opts.onAttentionRequested }
          : {}),
      },
    },
    state: { watchedIds, textBuffers, queuedCounts },
    subscription,
    time: { now, settleDelayMs, limits },
    scheduler: { settleTimers, tasks, fork, runTask, scheduleTimer },
    participants: {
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
    },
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
      // Closing interrupts every countdown, the event subscription, and
      // supervised tasks; it completes only after all finalizers finish.
      return Effect.runPromise(Scope.close(watchScope, Exit.void)).finally(() => {
        subscription.running = false;
      });
    },
  };
}
