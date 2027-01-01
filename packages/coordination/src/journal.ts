/**
 * P3 — Journal & Wait.
 *
 * Append-only ordered coordination events plus replay-safe blocking wait. The
 * wait resolves from persisted events first, then parks on an in-process
 * listener until a matching event commits, `timeoutMs` elapses, or `signal`
 * aborts — zero polling.
 */

import * as Cause from 'effect/Cause';
import * as Clock from 'effect/Clock';
import * as Context from 'effect/Context';
import * as Deferred from 'effect/Deferred';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import type * as Fiber from 'effect/Fiber';
import { EventTypeRegistry } from './events.ts';
import type { CoordStore } from './store.ts';
import type {
  CoordEvent,
  EventReadResult,
  JournalPort,
  ParticipantId,
  ReadEventsInput,
  WaitInput,
  WaitResult,
} from './types.ts';

export interface JournalService extends JournalPort {
  close(): void;
  /** Deliver an already persisted event; does not append it a second time. */
  publish?(event: CoordEvent): void;
}

export interface JournalOptions {
  readonly store: CoordStore;
  readonly now?: () => number;
  /** Optional Effect clock; tests use TestClock. */
  readonly clock?: Clock.Clock;
  /** Injectable event-type registry; defaults to a fresh built-in registry. */
  readonly eventTypes?: EventTypeRegistry;
}

interface Waiter {
  readonly afterSeq: number;
  readonly rootId: ParticipantId | undefined;
  readonly types: readonly string[] | undefined;
  readonly subjectIds: readonly string[] | undefined;
  readonly mode: WaitInput['mode'] | undefined;
  readonly interruptTypes: readonly string[] | undefined;
  readonly match: (event: CoordEvent) => boolean;
  readonly deferred: Deferred.Deferred<WaitResult>;
  settled: boolean;
  timeoutFiber: Fiber.Fiber<void> | null;
  cleanupAbort: (() => void) | null;
}

type WaitReplayInput = Pick<
  WaitInput,
  'afterSeq' | 'rootId' | 'types' | 'subjectId' | 'subjectIds' | 'mode' | 'interruptTypes'
>;

function effectiveSubjectIds(
  subjectId: string | undefined,
  subjectIds: readonly string[] | undefined,
): readonly string[] | undefined {
  if (subjectIds !== undefined && subjectIds.length > 0) return subjectIds;
  if (subjectId !== undefined) return [subjectId];
  return undefined;
}

function matchesFilter(
  event: CoordEvent,
  rootId: ParticipantId | undefined,
  types: readonly string[] | undefined,
  subjects: readonly string[] | undefined,
): boolean {
  if (rootId !== undefined && event.rootId !== rootId) return false;
  if (types !== undefined && types.length > 0 && !types.includes(event.type)) return false;
  if (subjects !== undefined && subjects.length > 0) {
    if (event.subjectId === undefined || !subjects.includes(event.subjectId)) return false;
  }
  return true;
}

function matchesWaitFilter(
  event: CoordEvent,
  rootId: ParticipantId | undefined,
  types: readonly string[] | undefined,
  subjects: readonly string[] | undefined,
  interruptTypes: readonly string[] | undefined,
): boolean {
  if (rootId !== undefined && event.rootId !== rootId) return false;
  if (interruptTypes?.includes(event.type) === true) return true;
  return matchesFilter(event, rootId, types, subjects);
}

function isBarrierSatisfied(
  events: readonly CoordEvent[],
  subjects: readonly string[] | undefined,
  mode: WaitInput['mode'] | undefined,
  interruptTypes: readonly string[] | undefined,
): boolean {
  if (events.length === 0) return false;
  if (interruptTypes !== undefined && events.some((ev) => interruptTypes.includes(ev.type))) {
    return true;
  }
  if (subjects === undefined || subjects.length <= 1 || mode === undefined || mode === 'any') {
    return true;
  }
  const needed =
    mode === 'all' ? subjects.length : Math.min(subjects.length, Math.max(1, Math.floor(mode.quorum)));
  const seenSubjects = new Set<string>();
  for (const ev of events) {
    if (ev.subjectId !== undefined && subjects.includes(ev.subjectId)) {
      seenSubjects.add(ev.subjectId);
    }
  }
  return seenSubjects.size >= needed;
}

export function createJournal(opts: JournalOptions): JournalService {
  const { store } = opts;
  const now = opts.now ?? (() => Date.now());
  const eventTypes = opts.eventTypes ?? new EventTypeRegistry();
  const waiters = new Set<Waiter>();
  const effectContext = opts.clock === undefined ? undefined : Context.make(Clock.Clock, opts.clock);
  const runFork = <A, E>(effect: Effect.Effect<A, E>): Fiber.Fiber<A, E> =>
    effectContext === undefined ? Effect.runFork(effect) : Effect.runForkWith(effectContext)(effect);
  const runPromise = <A, E>(effect: Effect.Effect<A, E>): Promise<A> =>
    effectContext === undefined ? Effect.runPromise(effect) : Effect.runPromiseWith(effectContext)(effect);
  const subscribers = new Set<(event: CoordEvent) => void>();

  const replay = (input: ReadEventsInput): EventReadResult => store.readEvents(input);

  const replayWait = (input: WaitReplayInput): { result: EventReadResult; settled: boolean } => {
    const subjects = effectiveSubjectIds(input.subjectId, input.subjectIds);
    const hasInterrupts = input.interruptTypes !== undefined && input.interruptTypes.length > 0;
    const singleSubject = subjects !== undefined && subjects.length === 1 ? subjects[0] : undefined;

    let base: EventReadResult;
    if (!hasInterrupts && (subjects === undefined || subjects.length <= 1)) {
      base = replay({
        afterSeq: input.afterSeq,
        ...(input.rootId !== undefined ? { rootId: input.rootId } : {}),
        ...(input.types !== undefined ? { types: input.types } : {}),
        ...(singleSubject !== undefined ? { subjectId: singleSubject } : {}),
      });
    } else if (subjects !== undefined && subjects.length > 1) {
      const primary = replay({
        afterSeq: input.afterSeq,
        ...(input.rootId !== undefined ? { rootId: input.rootId } : {}),
        ...(input.types !== undefined ? { types: input.types } : {}),
      });
      const interrupts = hasInterrupts
        ? replay({
            afterSeq: input.afterSeq,
            ...(input.rootId !== undefined ? { rootId: input.rootId } : {}),
            types: input.interruptTypes,
          })
        : null;
      const mergedBySeq = new Map<number, CoordEvent>();
      for (const ev of primary.events) {
        if (matchesWaitFilter(ev, input.rootId, input.types, subjects, input.interruptTypes)) {
          mergedBySeq.set(ev.seq, ev);
        }
      }
      if (interrupts !== null) {
        for (const ev of interrupts.events) {
          mergedBySeq.set(ev.seq, ev);
        }
      }
      base = {
        headSeq: interrupts ? Math.max(primary.headSeq, interrupts.headSeq) : primary.headSeq,
        events: [...mergedBySeq.values()].sort((a, b) => a.seq - b.seq),
        truncated: primary.truncated || (interrupts?.truncated ?? false),
      };
    } else {
      const primary = replay({
        afterSeq: input.afterSeq,
        ...(input.rootId !== undefined ? { rootId: input.rootId } : {}),
        ...(input.types !== undefined ? { types: input.types } : {}),
        ...(singleSubject !== undefined ? { subjectId: singleSubject } : {}),
      });
      const interrupts = replay({
        afterSeq: input.afterSeq,
        ...(input.rootId !== undefined ? { rootId: input.rootId } : {}),
        ...(input.interruptTypes !== undefined ? { types: input.interruptTypes } : {}),
      });
      const mergedBySeq = new Map<number, CoordEvent>();
      for (const ev of primary.events) mergedBySeq.set(ev.seq, ev);
      for (const ev of interrupts.events) mergedBySeq.set(ev.seq, ev);
      base = {
        headSeq: Math.max(primary.headSeq, interrupts.headSeq),
        events: [...mergedBySeq.values()].sort((a, b) => a.seq - b.seq),
        truncated: primary.truncated || interrupts.truncated,
      };
    }

    const settled = isBarrierSatisfied(base.events, subjects, input.mode, input.interruptTypes);
    return { result: base, settled };
  };

  const cleanupWaiter = (waiter: Waiter): void => {
    if (waiter.timeoutFiber !== null) {
      waiter.timeoutFiber.interruptUnsafe();
      waiter.timeoutFiber = null;
    }
    if (waiter.cleanupAbort !== null) {
      waiter.cleanupAbort();
      waiter.cleanupAbort = null;
    }
    waiters.delete(waiter);
  };

  const settleWaiter = (waiter: Waiter, result: WaitResult): void => {
    if (waiter.settled) return;
    waiter.settled = true;
    cleanupWaiter(waiter);
    Deferred.doneUnsafe(waiter.deferred, Effect.succeed(result));
  };

  const tryResolveWaiter = (waiter: Waiter): void => {
    const { result, settled } = replayWait({
      afterSeq: waiter.afterSeq,
      ...(waiter.rootId !== undefined ? { rootId: waiter.rootId } : {}),
      ...(waiter.types !== undefined ? { types: waiter.types } : {}),
      ...(waiter.subjectIds !== undefined ? { subjectIds: waiter.subjectIds } : {}),
      ...(waiter.mode !== undefined ? { mode: waiter.mode } : {}),
      ...(waiter.interruptTypes !== undefined ? { interruptTypes: waiter.interruptTypes } : {}),
    });
    if (!settled) return;
    settleWaiter(waiter, {
      settled: true,
      headSeq: result.headSeq,
      events: result.events,
      truncated: result.truncated,
    });
  };

  const notifyQueue: CoordEvent[] = [];
  let draining = false;

  const deliverOne = (event: CoordEvent): void => {
    for (const sub of [...subscribers]) {
      try {
        sub(event);
      } catch {
        // Subscribers are best-effort observers (e.g. SSE bridge).
      }
    }
    for (const waiter of [...waiters]) {
      if (event.seq <= waiter.afterSeq) continue;
      if (!waiter.match(event)) continue;
      tryResolveWaiter(waiter);
    }
  };

  const notify = (event: CoordEvent): void => {
    notifyQueue.push(event);
    if (draining) return;
    draining = true;
    try {
      while (notifyQueue.length > 0) {
        const next = notifyQueue.shift();
        if (next !== undefined) deliverOne(next);
      }
    } finally {
      draining = false;
    }
  };

  return {
    async append(input) {
      eventTypes.assertEventType(input.type);
      const event = store.appendEvent({
        type: input.type,
        ...(input.rootId !== undefined ? { rootId: input.rootId } : {}),
        ...(input.subjectId !== undefined ? { subjectId: input.subjectId } : {}),
        data: input.data ?? {},
        ts: now(),
      });
      notify(event);
      return event;
    },

    async read(input = {}) {
      return replay(input);
    },

    async head() {
      return store.headSeq();
    },

    wait(input: WaitInput): Promise<WaitResult> {
      const immediate = replayWait(input);
      if (immediate.settled) {
        return Promise.resolve({
          settled: true,
          headSeq: immediate.result.headSeq,
          events: immediate.result.events,
          truncated: immediate.result.truncated,
        });
      }
      if (input.signal?.aborted) {
        return Promise.resolve({
          settled: false,
          headSeq: immediate.result.headSeq,
          events: immediate.result.events,
          truncated: immediate.result.truncated,
        });
      }
      const subjects = effectiveSubjectIds(input.subjectId, input.subjectIds);
      const deferred = Deferred.makeUnsafe<WaitResult>();
      let waiter!: Waiter;
      const settleUnresolved = (): void => {
        if (waiter.settled) return;
        const snapshot = replayWait(input);
        settleWaiter(waiter, {
          settled: false,
          headSeq: snapshot.result.headSeq,
          events: snapshot.result.events,
          truncated: snapshot.result.truncated,
        });
      };
      waiter = {
        afterSeq: input.afterSeq,
        rootId: input.rootId,
        types: input.types,
        subjectIds: subjects,
        mode: input.mode,
        interruptTypes: input.interruptTypes,
        match: (event) =>
          matchesWaitFilter(event, waiter.rootId, waiter.types, waiter.subjectIds, waiter.interruptTypes),
        deferred,
        settled: false,
        timeoutFiber: null,
        cleanupAbort: null,
      };
      waiters.add(waiter);
      if (input.timeoutMs !== undefined) {
        const timeoutMs = Math.max(0, input.timeoutMs);
        const fiber = runFork(
          Effect.sleep(Duration.millis(timeoutMs)).pipe(
            Effect.andThen(
              Effect.sync(() => {
                waiter.timeoutFiber = null;
                settleUnresolved();
              }),
            ),
            Effect.catchCause((cause) => {
              if (!Cause.hasInterruptsOnly(cause)) {
                console.warn('[coordination] journal wait timer failed:', String(Cause.squash(cause)));
              }
              return Effect.void;
            }),
          ),
        );
        waiter.timeoutFiber = fiber;
      }
      if (input.signal !== undefined) {
        const signal = input.signal;
        const onAbort = (): void => settleUnresolved();
        signal.addEventListener('abort', onAbort, { once: true });
        waiter.cleanupAbort = () => signal.removeEventListener('abort', onAbort);
        if (signal.aborted) settleUnresolved();
      }
      return runPromise(Deferred.await(deferred));
    },

    publish(event) {
      notify(event);
    },

    subscribe(listener) {
      subscribers.add(listener);
      return () => {
        subscribers.delete(listener);
      };
    },

    close() {
      for (const waiter of [...waiters]) {
        const snapshot = replay({
          afterSeq: waiter.afterSeq,
          ...(waiter.rootId !== undefined ? { rootId: waiter.rootId } : {}),
        });
        settleWaiter(waiter, {
          settled: false,
          headSeq: snapshot.headSeq,
          events: [],
          truncated: snapshot.truncated,
        });
      }
      subscribers.clear();
    },
  };
}
