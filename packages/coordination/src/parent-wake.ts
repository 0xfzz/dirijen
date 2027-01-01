/**
 * Durable wake scheduler.
 *
 * Mail is the source of truth; a wake is only a nudge to read it. Every woken
 * message carries a persisted delivery state (`pending` → `sending` →
 * `delivered` | `undeliverable`), so a wake that was buffered when the host
 * stopped is rebuilt from the database at boot, and a failed send is retried
 * with backoff instead of being dropped. Delivery is at least once: the wake
 * text names the message id, so a repeat is recognisable.
 *
 * Wakes for one recipient inside the debounce window coalesce into one prompt.
 * Lifecycle lines that have no stored message (`wakeForParticipant`) stay
 * in-memory; settlements that need to survive a restart are sent as mail.
 *
 * A result for a recipient that is still working is held until its turn ends:
 * the turn may yet read it with `wait`, and a queued prompt cannot be taken back.
 */

import type { Dirijen } from '@dirijen/protocol';
import * as Cause from 'effect/Cause';
import * as Clock from 'effect/Clock';
import * as Context from 'effect/Context';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Fiber from 'effect/Fiber';
import * as FiberMap from 'effect/FiberMap';
import * as Scope from 'effect/Scope';
import { nextAttemptDelayMs, shouldWake } from './policy/delivery.ts';
import type { CoordStore } from './store.ts';
import type { CoordHooksPort, CoordMessage, MailboxPort, Participant, ParticipantId } from './types.ts';
import {
  buildAskPrompt,
  buildLifecyclePrompt,
  DEFAULT_MAX_SUMMARY_CHARS,
  instructionPrompt,
  isAskMessage,
  suppressesAskGuidance,
  type WakeItem,
  wakeItemFromMessage,
} from './wake/format.ts';

export { buildCoordMessageWakePrompt, hasActiveChildren } from './wake/format.ts';

/** A notice that cannot be sent must not break the delivery that triggered it. */
const ignoreFailure = (): undefined => undefined;

export const DEFAULT_WAKE_DEBOUNCE_MS = 500;
export { DEFAULT_MAX_SUMMARY_CHARS };
export const DEFAULT_MAX_OBSERVED_EVENTS = 256;
export const DEFAULT_MAX_WAKE_BUFFER_ITEMS = 1000;

interface WakeBuffer {
  readonly items: WakeItem[];
}

interface Batch {
  readonly items: WakeItem[];
  readonly text: string;
}

/** Sends text into a participant's session; resolves once the runtime has taken it. */
export type WakeDelivery = (
  target: Participant,
  text: string,
  context: {
    readonly clientRequestId: string;
    /** `participant` for mail that is a turn of the recipient's own task (instructions, answers, questions). */
    readonly via: 'participant' | 'session';
    readonly onBusy: 'queue' | 'steer';
  },
) => Promise<void>;

export interface ParentWakeService {
  /** Track `message` for delivery and wake its recipient (debounced, retried, replayed at boot). */
  wakeForMessage(message: CoordMessage, eventSeq?: number): void;
  /** Append a lifecycle summary line to the recipient's debounced wake digest. */
  wakeForParticipant(participant: Participant, summaryLine: string, eventSeq?: number): void;
  /** Suppress pending wakes for events the participant's session already observed. */
  markObserved(participantId: ParticipantId, eventSeqs: readonly number[]): void;
  close(): Promise<void>;
}

/** The durable half of the scheduler: stored settlement notices, seat refills and boot replay. */
export interface DurableWakeService extends ParentWakeService {
  /**
   * Tell `parent` that `child` settled. With a mailbox the notice is stored mail, so it survives
   * a restart; `viaReport` reuses the report the child already sent instead of adding a notice.
   */
  notifySettlement(
    child: Participant,
    parent: Participant,
    summaryLine: string,
    opts?: { readonly eventSeq?: number; readonly viaReport?: boolean },
  ): Promise<void>;
  /** Re-send anything still owed to `participantId` now (a detached seat was just filled). */
  wakeRecipient(participantId: ParticipantId): void;
  /** Boot replay: make interrupted sends pending again and wake every recipient that has mail owed. */
  recover(): void;
}

export function isDurableWake(wake: ParentWakeService): wake is DurableWakeService {
  return 'notifySettlement' in wake;
}

export interface ParentWakeOptions {
  readonly store: CoordStore;
  readonly dirijen?: Dirijen;
  /** How a wake reaches a session; defaults to a queued prompt on the participant's session. */
  readonly deliver?: WakeDelivery;
  /** Used to expire an undeliverable question and tell its sender. */
  readonly mailbox?: Pick<MailboxPort, 'send' | 'expire'>;
  /** While `true` for a recipient, its mail stays owed and no turn is started for it. */
  readonly isHeld?: (target: Participant) => boolean;
  /** Who takes the wakes of a coordinator seat nobody sits in; `null` leaves the mail owed. */
  readonly standIn?: (target: Participant) => Participant | null;
  /** While `true` for a recipient, its results wait; questions and instructions still go. */
  readonly isBusy?: (seat: Participant) => Promise<boolean>;
  /** Plugin hook that may reword a wake or skip it. */
  readonly hooks?: Pick<CoordHooksPort, 'beforeWake'>;
  readonly wakeDebounceMs?: number;
  /** Max characters kept per lifecycle summary line. */
  readonly maxSummaryChars?: number;
  /** Per-participant observed event-seq dedupe window bound. */
  readonly maxObservedEvents?: number;
  /** Max coalesced wake items retained before a debounce flush. */
  readonly maxBufferedItems?: number;
  readonly now?: () => number;
  /** Optional Effect clock; tests use TestClock. */
  readonly clock?: Clock.Clock;
}

type WakeRunFork = <A, E>(effect: Effect.Effect<A, E>) => Fiber.Fiber<A, E>;

interface ParentWakeHost {
  readonly now: () => number;
  readonly deliver: WakeDelivery | undefined;
  readonly effectContext: Context.Context<Clock.Clock> | undefined;
}

async function markMessageUndeliverable(
  store: CoordStore,
  mailbox: Pick<MailboxPort, 'send' | 'expire'> | undefined,
  message: CoordMessage,
  reason: string,
): Promise<void> {
  store.setMessageDelivery(message.id, { state: 'undeliverable', nextAttemptAt: null });
  if (mailbox === undefined) return;
  if (isAskMessage(message)) await mailbox.expire(message.id).catch(ignoreFailure);
  // Notices and answers are never reported back, which keeps a dead pair from looping.
  if (message.kind === 'notice' || message.kind === 'answer' || message.kind === 'report') return;
  await mailbox
    .send({
      from: message.to,
      to: message.from,
      ...(message.rootId !== undefined ? { rootId: message.rootId } : {}),
      kind: 'notice',
      body: `Message ${message.id} (${message.kind}) was not delivered: ${reason}.`,
      meta: { lifecycle: true, undeliverable: true, messageId: message.id },
    })
    .catch(ignoreFailure);
}

async function sendWakePrompt(
  deliver: WakeDelivery | undefined,
  hooks: Pick<CoordHooksPort, 'beforeWake'> | undefined,
  input: { readonly target: Participant; readonly batch: Batch; readonly clientRequestId: string },
): Promise<void> {
  if (deliver === undefined) return;
  const { target, batch } = input;
  let text = batch.text;
  if (hooks?.beforeWake !== undefined) {
    const decision = await hooks.beforeWake({
      target,
      text,
      messageIds: batch.items.flatMap((item) => (item.message !== undefined ? [item.message.id] : [])),
    });
    if (decision?.cancel === true) return;
    if (decision?.text !== undefined && decision.text.trim() !== '') text = decision.text;
  }
  const kinds = new Set(batch.items.map((item) => item.message?.kind));
  const steer = batch.items.some((item) => item.message?.meta?.['onBusy'] === 'steer');
  await deliver(target, text, {
    clientRequestId: input.clientRequestId,
    via: kinds.has('instruction') || kinds.has('answer') || kinds.has('question') ? 'participant' : 'session',
    onBusy: steer ? 'steer' : 'queue',
  });
}

/** A child's outcome, which `wait` can also return; unlike a question or an instruction. */
function isResult(item: WakeItem): boolean {
  if (item.message === undefined) return item.attributes?.['kind'] === 'lifecycle';
  return item.message.kind === 'report' || item.message.meta?.['lifecycle'] === true;
}

/** Instructions are separate prompts; all other pending work shares one digest. */
function buildWakeBatches(active: readonly WakeItem[], target: Participant, seat: Participant): Batch[] {
  // A stand-in sits in another run, so the digest has to name the one that changed.
  const runId = seat.rootId === target.rootId ? undefined : target.rootId;
  const batches: Batch[] = [];
  const digestItems: WakeItem[] = [];
  for (const item of active) {
    if (item.message?.kind === 'instruction') {
      batches.push({ items: [item], text: instructionPrompt(item.message) });
    } else {
      digestItems.push(item);
    }
  }
  if (digestItems.length > 0) {
    const hasAsk = digestItems.some((item) => isAskMessage(item.message));
    batches.push({
      items: digestItems,
      text: hasAsk ? buildAskPrompt(digestItems, target, runId) : buildLifecyclePrompt(digestItems, runId),
    });
  }
  return batches;
}

/** Bind the host runtime clock and optional default session transport once. */
function createParentWakeHost(opts: ParentWakeOptions): ParentWakeHost {
  const clock = opts.clock;
  const now =
    opts.now ??
    (clock !== undefined
      ? () => clock.currentTimeMillisUnsafe()
      : () => Effect.runSync(Clock.currentTimeMillis));
  const dirijen = opts.dirijen;
  const deliver =
    opts.deliver ??
    (dirijen === undefined
      ? undefined
      : async (target, text, context) => {
          const sessionId = target.sessionId;
          if (sessionId === null) return;
          await dirijen.sessions.prompt(sessionId, text, {
            await: false,
            onBusy: 'queue',
            clientRequestId: context.clientRequestId,
          });
        });
  const effectContext: ParentWakeHost['effectContext'] =
    clock === undefined ? undefined : Context.make<Clock.Clock, Clock.Clock>(Clock.Clock, clock);
  return { now, deliver, effectContext };
}

interface MessageFanoutOptions {
  readonly store: CoordStore;
  readonly deliver: WakeDelivery | undefined;
  readonly isClosed: () => boolean;
  readonly scope: Scope.Scope;
  readonly runFork: WakeRunFork;
  readonly flush: (targetId: ParticipantId) => void;
  readonly debounceMs: number;
  readonly maxObservedEvents: number;
  readonly maxBufferedItems: number;
}

interface WakeScheduler {
  schedule(target: Participant, item: WakeItem, askGuidance: boolean): void;
  recordObserved(participantId: ParticipantId, eventSeqs: readonly number[]): void;
  consumeObserved(participantId: ParticipantId, eventSeq: number | undefined): boolean;
  takeBuffered(targetId: ParticipantId): readonly WakeItem[];
  /** Put taken items back and look again later. Call without awaiting after `takeBuffered`. */
  hold(targetId: ParticipantId, items: readonly WakeItem[], delayMs: number): void;
  debounce(targetId: ParticipantId, delayMs: number): void;
  clear(): void;
}

/**
 * Whether `item`'s message is already buffered. A report is mailed before its settlement is
 * journalled, so the later announcement is the one that knows the event sequence: keep it.
 */
function absorbRepeat(items: WakeItem[], item: WakeItem): boolean {
  const index = items.findIndex((held) => held.message?.id === item.message?.id);
  const held = items[index];
  if (held === undefined) return false;
  if (item.eventSeq !== undefined) items[index] = { ...held, eventSeq: item.eventSeq };
  return true;
}

/** A line with no stored message can be dropped at once; mail must reach the flush to be released. */
function alreadySeenLine(observed: ReadonlySet<number> | undefined, item: WakeItem): boolean {
  return item.message === undefined && item.eventSeq !== undefined && observed?.has(item.eventSeq) === true;
}

/** Stored mail carries no journal sequence of its own; take it from the buffered announcement. */
function withBufferedSeqs(owed: readonly WakeItem[], buffered: readonly WakeItem[]): WakeItem[] {
  return owed.map((item) => {
    const eventSeq = buffered.find((held) => held.message?.id === item.message?.id)?.eventSeq;
    return eventSeq === undefined ? item : { ...item, eventSeq };
  });
}

/** Bounded per-recipient fanout, event observation, and debounce ownership. */
function createMessageFanout(opts: MessageFanoutOptions): WakeScheduler {
  const buffers = new Map<ParticipantId, WakeBuffer>();
  const observedSeqs = new Map<ParticipantId, Set<number>>();
  const debounceTimers = Effect.runSync(FiberMap.make<ParticipantId, void>().pipe(Scope.provide(opts.scope)));
  const debounce = (targetId: ParticipantId, delayMs: number): void => {
    if (opts.isClosed()) return;
    const fiber = opts.runFork(
      Effect.sleep(Duration.millis(delayMs)).pipe(Effect.andThen(Effect.sync(() => opts.flush(targetId)))),
    );
    FiberMap.setUnsafe(debounceTimers, targetId, fiber);
  };
  return {
    schedule(target, item, askGuidance) {
      if (opts.isClosed() || opts.deliver === undefined) return;
      if (askGuidance && suppressesAskGuidance(opts.store, target)) return;
      if (alreadySeenLine(observedSeqs.get(target.id), item)) return;
      const existing = buffers.get(target.id);
      if (existing !== undefined) {
        if (item.message !== undefined && absorbRepeat(existing.items, item)) return;
        existing.items.push(item);
        if (existing.items.length > opts.maxBufferedItems) {
          existing.items.splice(0, existing.items.length - opts.maxBufferedItems);
        }
        return;
      }
      buffers.set(target.id, { items: [item] });
      debounce(target.id, opts.debounceMs);
    },
    recordObserved(participantId, eventSeqs) {
      if (eventSeqs.length === 0) return;
      const existing = observedSeqs.get(participantId) ?? new Set<number>();
      for (const seq of eventSeqs) existing.add(seq);
      while (existing.size > opts.maxObservedEvents) {
        const oldest = existing.values().next().value;
        if (oldest === undefined) break;
        existing.delete(oldest);
      }
      observedSeqs.set(participantId, existing);
    },
    consumeObserved(participantId, eventSeq) {
      if (eventSeq === undefined) return false;
      const observed = observedSeqs.get(participantId);
      if (observed?.has(eventSeq) !== true) return false;
      observed.delete(eventSeq);
      return true;
    },
    takeBuffered(targetId) {
      const buffer = buffers.get(targetId);
      buffers.delete(targetId);
      return buffer?.items ?? [];
    },
    hold(targetId, items, delayMs) {
      if (opts.isClosed()) return;
      buffers.set(targetId, { items: [...items] });
      debounce(targetId, delayMs);
    },
    debounce,
    clear() {
      buffers.clear();
    },
  };
}

type MessageUndeliverable = (message: CoordMessage, reason: string) => Promise<void>;

interface DurableWakeApiOptions {
  readonly store: CoordStore;
  readonly scheduler: WakeScheduler;
  readonly deliver: WakeDelivery | undefined;
  readonly mailbox: Pick<MailboxPort, 'send' | 'expire'> | undefined;
  readonly maxSummaryChars: number;
  readonly markUndeliverable: MessageUndeliverable;
  readonly isClosed: () => boolean;
  readonly close: () => Promise<void>;
}

/** Durable wake methods stay separate from the per-flush send machinery. */
function createDurableWakeApi(opts: DurableWakeApiOptions): DurableWakeService {
  const { store, scheduler, mailbox } = opts;
  const wakeForMessage: ParentWakeService['wakeForMessage'] = (message, eventSeq) => {
    if (!shouldWake(message.kind, { lifecycle: message.meta?.['lifecycle'] === true })) return;
    const target = store.getParticipantByAddress(message.to);
    if (target === null) return;
    // Persist before buffering so a restart can rebuild this wake.
    if (message.deliveryState === undefined) store.setMessageDelivery(message.id, { state: 'pending' });
    if (target.state === 'failed' || target.state === 'cancelled') {
      void opts.markUndeliverable(message, `recipient is ${target.state}`);
      return;
    }
    const item = wakeItemFromMessage(message, store, opts.maxSummaryChars);
    scheduler.schedule(target, eventSeq !== undefined ? { ...item, eventSeq } : item, isAskMessage(message));
  };
  const wakeForParticipant: ParentWakeService['wakeForParticipant'] = (
    participant,
    summaryLine,
    eventSeq,
  ) => {
    scheduler.schedule(
      participant,
      {
        line: summaryLine,
        attributes: { kind: 'lifecycle' },
        ...(eventSeq !== undefined ? { eventSeq } : {}),
      },
      false,
    );
  };
  return {
    wakeForMessage,
    wakeForParticipant,
    markObserved: scheduler.recordObserved,
    async notifySettlement(child, parent, summaryLine, notifyOpts = {}) {
      if (opts.isClosed() || opts.deliver === undefined) return;
      const { eventSeq, viaReport } = notifyOpts;
      if (viaReport === true) {
        const report = store
          .listMessages({ from: child.address, to: parent.address, kind: ['report'] })
          .at(-1);
        if (report !== undefined) {
          wakeForMessage(report, eventSeq);
          return;
        }
      }
      if (mailbox === undefined) {
        wakeForParticipant(parent, summaryLine, eventSeq);
        return;
      }
      await mailbox
        .send({
          from: child.address,
          to: parent.address,
          rootId: child.rootId,
          kind: 'notice',
          body: summaryLine,
          meta: { lifecycle: true, childId: child.id, ...(eventSeq !== undefined ? { eventSeq } : {}) },
        })
        .catch((error: unknown) => {
          console.warn('[coordination] settlement notice failed:', String(error));
        });
    },
    wakeRecipient(participantId) {
      if (!opts.isClosed()) scheduler.debounce(participantId, 0);
    },
    recover() {
      if (opts.isClosed()) return;
      store.resetSendingDeliveries();
      const recipients = new Set<ParticipantId>();
      for (const message of store.listDeliveries({ states: ['pending'] })) {
        const target = store.getParticipantByAddress(message.to);
        if (target !== null) recipients.add(target.id);
      }
      for (const id of recipients) scheduler.debounce(id, 0);
    },
    close: opts.close,
  };
}

export function createParentWake(opts: ParentWakeOptions): DurableWakeService {
  const { store, mailbox } = opts;
  const { now, deliver, effectContext } = createParentWakeHost(opts);
  const wakeDebounceMs = opts.wakeDebounceMs ?? DEFAULT_WAKE_DEBOUNCE_MS;
  const maxSummaryChars = Math.max(1, Math.floor(opts.maxSummaryChars ?? DEFAULT_MAX_SUMMARY_CHARS));
  const maxObservedEvents = Math.max(1, Math.floor(opts.maxObservedEvents ?? DEFAULT_MAX_OBSERVED_EVENTS));
  const maxBufferedItems = Math.max(1, Math.floor(opts.maxBufferedItems ?? DEFAULT_MAX_WAKE_BUFFER_ITEMS));
  const flushing = new Map<ParticipantId, { rerun: boolean }>();
  const wakeScope = Scope.makeUnsafe();
  const retryTimers = Effect.runSync(FiberMap.make<ParticipantId, void>().pipe(Scope.provide(wakeScope)));
  const promptFibers = new Set<Fiber.Fiber<void>>();
  const runFork: WakeRunFork = (effect) =>
    effectContext === undefined ? Effect.runFork(effect) : Effect.runForkWith(effectContext)(effect);
  let closed = false;
  const scheduler = createMessageFanout({
    store,
    deliver,
    isClosed: () => closed,
    scope: wakeScope,
    runFork,
    flush: (targetId) => startFlush(targetId),
    debounceMs: wakeDebounceMs,
    maxObservedEvents,
    maxBufferedItems,
  });

  /** Tracked messages stop being owed once delivered, expired or undeliverable. */
  const releaseOwed = (items: readonly WakeItem[]): void => {
    const ids = items.flatMap((item) => (item.message !== undefined ? [item.message.id] : []));
    if (ids.length > 0) store.markDeliveryDelivered(ids, now());
  };

  const markUndeliverable: MessageUndeliverable = (message, reason) =>
    markMessageUndeliverable(store, mailbox, message, reason);

  /** Messages owed to `target` that are due now, rebuilt from the database. */
  const owedItems = (target: Participant): WakeItem[] =>
    store
      .listDeliveries({ states: ['pending'], to: target.address, dueAt: now() })
      .map((message) => wakeItemFromMessage(message, store, maxSummaryChars));

  const scheduleRetry = (targetId: ParticipantId, delayMs: number): void => {
    if (closed) return;
    const fiber = runFork(
      Effect.sleep(Duration.millis(delayMs)).pipe(Effect.andThen(Effect.sync(() => startFlush(targetId)))),
    );
    FiberMap.setUnsafe(retryTimers, targetId, fiber);
  };

  /** Count a failed send; back off, or give up once attempts are spent. */
  const recordFailure = async (targetId: ParticipantId, items: readonly WakeItem[], error: unknown) => {
    console.warn('[coordination] wake delivery failed:', String(error));
    let retryIn: number | null = null;
    for (const item of items) {
      const message = item.message === undefined ? null : store.getMessage(item.message.id);
      if (message === null || message.deliveryState === undefined) continue;
      const attempts = (message.deliveryAttempts ?? 0) + 1;
      const delay = nextAttemptDelayMs(attempts);
      if (delay === null) {
        await markUndeliverable(message, 'delivery retries were spent');
        continue;
      }
      store.setMessageDelivery(message.id, { state: 'pending', attempts, nextAttemptAt: now() + delay });
      retryIn = retryIn === null ? delay : Math.min(retryIn, delay);
    }
    if (retryIn !== null) scheduleRetry(targetId, retryIn);
  };

  /** Buffered wakes plus everything the database says is owed, one item per message. */
  const gatherItems = (targetId: ParticipantId, target: Participant | null): WakeItem[] => {
    const owned = scheduler.takeBuffered(targetId);
    const owed = target === null ? [] : withBufferedSeqs(owedItems(target), owned);
    const known = new Set(owed.map((item) => item.message?.id));
    const buffered = owned.filter((item) => item.message === undefined || !known.has(item.message.id));
    return [...buffered, ...owed];
  };

  /** Drop wakes the recipient already saw, read elsewhere, or that no longer matter. */
  const keepActive = (readers: readonly ParticipantId[], items: readonly WakeItem[]): WakeItem[] => {
    const active: WakeItem[] = [];
    for (const item of items) {
      if (readers.some((reader) => scheduler.consumeObserved(reader, item.eventSeq))) {
        releaseOwed([item]);
        continue;
      }
      const fresh = item.message === undefined ? null : store.getMessage(item.message.id);
      if (fresh?.deliveryState === 'delivered' || fresh?.deliveryState === 'undeliverable') continue;
      if (item.stillRelevant?.() === false) {
        releaseOwed([item]);
        continue;
      }
      active.push(item);
    }
    return active;
  };

  const failAll = async (items: readonly WakeItem[], reason: string): Promise<void> => {
    const messages = items.flatMap((item) => item.message ?? []);
    for (const message of messages) await markUndeliverable(message, reason);
  };

  /** What can still be sent to `target` once its own state is taken into account. */
  const reachable = (active: readonly WakeItem[], target: Participant): WakeItem[] => {
    // An answer to a participant that already finished its task has nothing left to resolve.
    const live =
      target.state === 'completed' ? active.filter((item) => item.message?.kind !== 'answer') : [...active];
    if (live.length !== active.length) {
      releaseOwed(active.filter((item) => item.message?.kind === 'answer'));
    }
    const asks = live.filter((item) => isAskMessage(item.message));
    if (asks.length === 0 || !suppressesAskGuidance(store, target)) return live;
    releaseOwed(asks);
    return live.filter((item) => !isAskMessage(item.message));
  };

  /** The session that hears `target`'s wakes: its own, or a stand-in for an empty seat. */
  const seatFor = (target: Participant): Participant | null => {
    const seat = target.sessionId !== null ? target : (opts.standIn?.(target) ?? null);
    return seat === null || seat.sessionId === null ? null : seat;
  };

  /** Keep a busy recipient's results for later and return what goes out now. */
  const holdResults = (targetId: ParticipantId, items: readonly WakeItem[]): WakeItem[] => {
    const held = items.filter(isResult);
    if (held.length > 0) scheduler.hold(targetId, held, wakeDebounceMs);
    return items.filter((item) => !isResult(item));
  };

  const sendBatch = async (targetId: ParticipantId, seat: Participant, batch: Batch): Promise<void> => {
    for (const item of batch.items) {
      if (item.message !== undefined) store.setMessageDelivery(item.message.id, { state: 'sending' });
    }
    const requestId = batch.items.find((item) => item.message !== undefined)?.message?.id ?? `wake_${now()}`;
    try {
      await sendWakePrompt(deliver, opts.hooks, { target: seat, batch, clientRequestId: requestId });
      releaseOwed(batch.items);
    } catch (error) {
      if (!closed) await recordFailure(targetId, batch.items, error);
    }
  };

  const midTurn = async (seat: Participant | null): Promise<boolean> =>
    seat !== null && opts.isBusy !== undefined && (await opts.isBusy(seat));

  const sendAll = async (
    target: Participant,
    seat: Participant,
    items: readonly WakeItem[],
  ): Promise<void> => {
    for (const batch of buildWakeBatches(items, target, seat)) {
      if (closed) return;
      await sendBatch(target.id, seat, batch);
    }
  };

  const runFlush = async (targetId: ParticipantId): Promise<void> => {
    const target = store.getParticipant(targetId);
    if (target === null) return failAll(gatherItems(targetId, null), 'recipient is gone');
    // Before taking anything from the buffer, so a held wake loses nothing.
    if (opts.isHeld?.(target) === true) return;
    const seat = seatFor(target);
    const busy = await midTurn(seat);
    if (closed) return;
    // Whoever hears for the target may be the one who already read the result.
    const readers = seat === null || seat.id === targetId ? [targetId] : [targetId, seat.id];
    const active = keepActive(readers, gatherItems(targetId, target));
    if (active.length === 0) return;
    if (target.state === 'cancelled' || target.state === 'failed') {
      return failAll(active, `recipient is ${target.state}`);
    }
    // A detached seat has no session yet; the mail stays owed until someone fills it.
    if (seat === null) return;
    const live = reachable(active, target);
    await sendAll(target, seat, busy ? holdResults(targetId, live) : live);
  };

  /** Run one flush per recipient at a time; a request that arrives mid-flush runs again after it. */
  function startFlush(targetId: ParticipantId): void {
    if (closed) return;
    const running = flushing.get(targetId);
    if (running !== undefined) {
      running.rerun = true;
      return;
    }
    const state = { rerun: false };
    flushing.set(targetId, state);
    let promptFiber!: Fiber.Fiber<void>;
    promptFiber = runFork(
      Effect.tryPromise({ try: () => runFlush(targetId), catch: (error) => error }).pipe(
        Effect.catchCause((cause) => {
          if (!Cause.hasInterruptsOnly(cause)) {
            console.warn('[coordination] parent wake failed:', String(Cause.squash(cause)));
          }
          return Effect.void;
        }),
        Effect.ensuring(
          Effect.sync(() => {
            promptFibers.delete(promptFiber);
            flushing.delete(targetId);
            if (state.rerun) startFlush(targetId);
          }),
        ),
      ),
    );
    promptFibers.add(promptFiber);
  }

  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    scheduler.clear();
    for (const fiber of promptFibers) fiber.interruptUnsafe();
    await Promise.all(
      [...promptFibers].map((fiber) =>
        Effect.runPromise(Fiber.interrupt(fiber)).catch((error: unknown) => {
          console.warn('[coordination] interrupting parent wake prompt failed:', String(error));
        }),
      ),
    );
    promptFibers.clear();
    await Effect.runPromise(Scope.close(wakeScope, Exit.void)).catch((error: unknown) => {
      console.warn('[coordination] closing parent wake scope failed:', String(error));
    });
  };
  return createDurableWakeApi({
    store,
    scheduler,
    deliver,
    mailbox,
    maxSummaryChars,
    markUndeliverable,
    isClosed: () => closed,
    close,
  });
}
