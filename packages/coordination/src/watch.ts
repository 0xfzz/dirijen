/**
 * P7 — Watch & Settle.
 *
 * Subscribes to `@dirijen/runtime` events for managed participants, reconciles
 * crashed turns on boot, enforces per-turn timeouts, promotes queued
 * participants FIFO, and safely harvests implicit turn-end completions without
 * clobbering `turn-ending` attention asks or `explicit_only` peers.
 */

import type { AttentionOutcome, AttentionRequest, Dirijen, StreamItem } from '@dirijen/protocol';
import { Cause, Clock, Context, Duration, Effect, Exit, FiberMap, FiberSet, Option, Scope } from 'effect';
import { attentionOutcomeSummary } from './attention.ts';
import { participantAddress } from './ids.ts';
import type { JournalService } from './journal.ts';
import { hasActiveChildren, type ParentWakeService } from './parent-wake.ts';
import {
  assertParticipantTransition,
  isActiveWorkerSlot,
  isRootCoordinator,
  isTerminalParticipantState,
  transitionParticipant,
} from './participant-fsm.ts';
import type { CoordStore } from './store.ts';
import {
  CoordError,
  type CoordHooksPort,
  DEFAULT_COORD_CAPS,
  type MailboxPort,
  type Participant,
  type ParticipantId,
  type ParticipantReport,
  type WatchPort,
} from './types.ts';

export interface WatchService extends WatchPort {
  reconcileOnBoot(): Promise<void>;
  armTimeout(participantId: ParticipantId, timeoutMs: number): void;
  clearTimeout(participantId: ParticipantId): void;
  pauseTimeout(participantId: ParticipantId): void;
  resumeTimeout(participantId: ParticipantId): void;
  markFailed(participantId: ParticipantId, message: string, reason?: string): Promise<Participant | null>;
  evictParticipant(participantId: ParticipantId, sessionId?: string | null): void;
  close(): Promise<void>;
}

export interface WatchOptions {
  readonly store: CoordStore;
  readonly journal: JournalService;
  readonly mailbox: MailboxPort;
  readonly dirijen?: Dirijen;
  readonly hooks?: CoordHooksPort;
  readonly parentWake?: ParentWakeService;
  readonly settleDelayMs?: number;
  readonly now?: () => number;
  /** Optional Clock (e.g. Effect TestClock) used for supervised countdowns. */
  readonly clock?: Clock.Clock | undefined;
  readonly onSlotFreed?: (rootId: ParticipantId) => Promise<void>;
  readonly onAttentionRequested?: (participant: Participant, request: AttentionRequest) => Promise<void>;
}

const DEFAULT_SETTLE_DELAY_MS = 250;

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
          console.warn(
            `[dirijen] cascade interrupt of '${child.id}' failed: ${error instanceof Error ? error.message : String(error)}`,
          );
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

  const handleStreamItem = async (item: StreamItem): Promise<void> => {
    if (closed) return;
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
          if (tx !== null && opts.onSlotFreed !== undefined && !closed) {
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
            // Fail closed on attention lookup errors to avoid duplicate escalations.
            console.warn(
              `[dirijen] skipping permission escalation for '${item.sessionId}': ${
                error instanceof Error ? error.message : String(error)
              }`,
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
          if (opts.onSlotFreed !== undefined && !closed) {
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
          if (opts.onSlotFreed !== undefined && !closed) {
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
            if (closed) return;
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
    if (closed || !dirijen) return;
    if (lagReconcileInFlight !== null) {
      await lagReconcileInFlight;
      return;
    }
    const pass = (async () => {
      const rootsToPromote = new Set<ParticipantId>();
      const all = store.listParticipants();
      for (const p of all) {
        if (closed) break;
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
      if (opts.onSlotFreed !== undefined && !closed) {
        for (const rootId of rootsToPromote) {
          await opts.onSlotFreed(rootId);
        }
      }
    })();
    lagReconcileInFlight = pass;
    try {
      await pass;
    } finally {
      if (lagReconcileInFlight === pass) {
        lagReconcileInFlight = null;
      }
    }
  };

  const scheduleLagReconcile = (): void => {
    if (closed || !dirijen || lagTimerArmed) return;
    lagTimerArmed = true;
    const fiber = fork(
      Effect.sleep(Duration.millis(25)).pipe(
        Effect.andThen(
          Effect.sync(() => {
            lagTimerArmed = false;
            runTask('lag reconciliation', runLagReconciliation);
          }),
        ),
      ),
    );
    FiberSet.addUnsafe(tasks, fiber);
  };

  const ensureSubscribed = (): void => {
    if (!dirijen || subscriptionAbort !== null || closed) return;
    const controller = new AbortController();
    subscriptionAbort = controller;
    void (async () => {
      try {
        for await (const item of dirijen.events.subscribe()) {
          if (controller.signal.aborted || closed) break;
          await handleStreamItem(item);
        }
      } catch {
        // Subscription ended on runtime close.
      }
    })();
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
