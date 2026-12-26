/**
 * Debounced wakeups for an agent session that has pending coordination asks.
 *
 * Escalations are created by the attention bridge without going through the
 * broker `messages.send` wake path, so without this hook a coordinator can end
 * its turn while a child is blocked on permission. The wake digest is sent only
 * if at least one request is still pending when the debounce fires.
 */

import type { Dirijen } from '@dirijen/protocol';
import { createDirijenBlockPrompt, type DirijenBlockAttributes } from '@dirijen/protocol/prompt-block';
import { Cause, Clock, Context, Duration, Effect, Exit, Fiber, FiberMap, Scope } from 'effect';
import type { CoordStore } from './store.ts';
import type { CoordMessage, Participant, ParticipantId } from './types.ts';

export const DEFAULT_WAKE_DEBOUNCE_MS = 500;
export const DEFAULT_MAX_SUMMARY_CHARS = 240;
export const DEFAULT_MAX_OBSERVED_EVENTS = 256;
export const DEFAULT_MAX_WAKE_BUFFER_ITEMS = 1000;

interface WakeItem {
  readonly line: string;
  readonly attributes?: DirijenBlockAttributes | undefined;
  readonly eventSeq?: number;
  readonly message?: CoordMessage | undefined;
  readonly stillRelevant?: () => boolean;
}

interface WakeBuffer {
  readonly items: WakeItem[];
}

export interface ParentWakeService {
  /** Wake the message recipient when a question/escalation is still pending. */
  wakeForMessage(message: CoordMessage, eventSeq?: number): void;
  /** Append a lifecycle summary line to the recipient's debounced wake digest. */
  wakeForParticipant(participant: Participant, summaryLine: string, eventSeq?: number): void;
  /** Suppress pending wakes for events the participant's session already observed. */
  markObserved(participantId: ParticipantId, eventSeqs: readonly number[]): void;
  close(): Promise<void>;
}

export interface ParentWakeOptions {
  readonly store: CoordStore;
  readonly dirijen?: Dirijen;
  readonly wakeDebounceMs?: number;
  /** Max characters kept per lifecycle summary line. */
  readonly maxSummaryChars?: number;
  /** Per-participant observed event-seq dedupe window bound. */
  readonly maxObservedEvents?: number;
  /** Max coalesced wake items retained before a debounce flush. */
  readonly maxBufferedItems?: number;
  /** Optional Effect clock; tests use TestClock. */
  readonly clock?: Clock.Clock;
}

function oneLine(text: string, maxChars = DEFAULT_MAX_SUMMARY_CHARS): string {
  const collapsed = text.replace(/\s+/g, ' ').trim();
  return collapsed.length > maxChars ? `${collapsed.slice(0, Math.max(0, maxChars - 1))}…` : collapsed;
}

function sanitizeTagBody(text: string): string {
  return text.replace(/<\//g, '&lt;/');
}

interface OptionPair {
  readonly id: string;
  readonly label: string;
}

function messageOptions(message: CoordMessage): OptionPair[] {
  const pairs: OptionPair[] = [];
  for (const raw of message.options ?? []) {
    const colon = raw.indexOf(':');
    if (colon > 0) {
      pairs.push({ id: raw.slice(0, colon).trim(), label: raw.slice(colon + 1).trim() });
    } else {
      pairs.push({ id: raw.trim(), label: raw.trim() });
    }
  }
  if (pairs.length > 0) return pairs;
  const metaIds = message.meta?.['optionIds'];
  if (Array.isArray(metaIds)) {
    for (const item of metaIds) {
      if (typeof item === 'string' && item.trim() !== '') {
        pairs.push({ id: item.trim(), label: item.trim() });
      }
    }
  }
  return pairs;
}

function optionsSummary(message: CoordMessage): string | undefined {
  const pairs = messageOptions(message);
  if (pairs.length === 0) return undefined;
  return pairs.map((pair) => (pair.id === pair.label ? pair.id : `${pair.id} (${pair.label})`)).join(', ');
}

function senderLabelFor(message: CoordMessage, store: CoordStore): string {
  const sender = store.getParticipantByAddress(message.from);
  return sender?.name?.trim() || sender?.role || message.from;
}

function isDelegatedAllowed(message: CoordMessage): boolean {
  return message.meta?.['delegatedAllowed'] !== false;
}

function attentionKindFor(message: CoordMessage): string | undefined {
  const value = message.meta?.['attentionKind'];
  return typeof value === 'string' ? value : undefined;
}

function messageEventAttributes(message: CoordMessage, store: CoordStore): DirijenBlockAttributes {
  const attributes: Record<string, string | boolean | undefined> = {
    kind: message.kind,
    'message-id': message.id,
    from: senderLabelFor(message, store),
  };
  if (message.kind === 'escalation') {
    const attentionKind = attentionKindFor(message);
    if (attentionKind !== undefined) attributes['attention-kind'] = attentionKind;
    attributes['delegated-allowed'] = isDelegatedAllowed(message);
  }
  return attributes;
}

function messageEventBody(
  message: CoordMessage,
  store: CoordStore,
  maxSummaryChars = DEFAULT_MAX_SUMMARY_CHARS,
): string {
  const sender = senderLabelFor(message, store);
  const base = `${message.kind} ${message.id} from ${sender}: ${oneLine(message.body, maxSummaryChars)}`;
  const opts = optionsSummary(message);
  return opts !== undefined ? `${base}\nOptions: ${opts}` : base;
}

function guidanceForMessage(message: CoordMessage, target: Participant): string {
  const pairs = messageOptions(message);
  const optionIds = pairs.map((pair) => pair.id);
  const optionsHint = optionIds.length > 0 ? ` (valid options: ${optionIds.join(' | ')})` : '';
  if (message.kind === 'escalation') {
    const attentionKind = attentionKindFor(message);
    if (attentionKind === 'question') {
      const optionMcp = optionIds.length > 0 ? ` (or \`option: "<one of: ${optionIds.join(' | ')}>"\`)` : '';
      const optionPart = optionIds.length > 0 ? ` (or \`--option <one of: ${optionIds.join(' | ')}>\`)` : '';
      return `- Escalation ${message.id}: call \`agent_reply({messageId:"${message.id}", answer:"<your answer>"})\`${optionMcp}, or inspect the question first if you are unsure. CLI fallback: run \`dirijen agent reply ${message.id} --answer "<your answer>"\`${optionPart}.`;
    }
    if (!isDelegatedAllowed(message) && target.role !== 'coordinator') {
      return `- Escalation ${message.id} requires coordinator or human approval; you cannot approve it directly. Wait for human approval or escalate to the coordinator. Do not attempt to reply to this escalation directly.`;
    }
    if (optionIds.length > 0) {
      return `- Escalation ${message.id}: call \`agent_reply({messageId:"${message.id}", option:"<optionId>"})\`${optionsHint}, for example \`agent_reply({messageId:"${message.id}", option:"${optionIds[0]}"})\`. Inspect the request first or ask the user if you are unsure. CLI fallback: run \`dirijen agent reply ${message.id} --option <optionId>\`${optionsHint}, for example \`dirijen agent reply ${message.id} --option ${optionIds[0]}\`.`;
    }
    return `- Escalation ${message.id}: call \`agent_reply({messageId:"${message.id}", answer:"<your answer>"})\`, or inspect the request and ask the user if you are unsure. CLI fallback: run \`dirijen agent reply ${message.id} --answer "<your answer>"\`.`;
  }
  const optionMcp = optionIds.length > 0 ? `, or \`option: "<one of: ${optionIds.join(' | ')}>"\`` : '';
  const optionPart = optionIds.length > 0 ? `, or \`--option <one of: ${optionIds.join(' | ')}>\`` : '';
  return `- Question ${message.id}: call \`agent_reply({messageId:"${message.id}", answer:"<your answer>"})\`${optionMcp}. CLI fallback: run \`dirijen agent reply ${message.id} --answer "<your answer>"\`${optionPart}.`;
}

function askInstructions(items: readonly WakeItem[], target: Participant): string {
  const lines = [
    'Call `agent_status({})` and `agent_inbox({status:["pending"]})`, answer every pending question/escalation with `agent_reply({messageId, option?, answer?})` (`option` for escalations, `answer` for questions), then finish your turn if nothing else is pending; you will be woken again on the next ask or settlement. Do not use sleep. CLI fallback: `dirijen agent status --json`, `dirijen agent inbox --unread --json`, `dirijen agent reply <messageId>` (`--option <id>` for escalations, `--answer "<text>"` for questions).',
  ];
  for (const item of items) {
    if (item.message !== undefined) {
      lines.push(guidanceForMessage(item.message, target));
    }
  }
  return lines.join('\n');
}

function buildAskPrompt(items: readonly WakeItem[], target: Participant): string {
  const block = createDirijenBlockPrompt('coordination_wakeup', {
    note: 'Pending coordination request(s) require your reply.',
    attributes: { kind: 'ask' },
    indent: '  ',
  });
  for (const item of items) {
    block.custom('event', {
      ...(item.attributes !== undefined ? { attributes: item.attributes } : {}),
      body: sanitizeTagBody(item.line.replace(/^- /, '')),
    });
  }
  block.custom('instructions', { body: askInstructions(items, target) });
  return block.render();
}

/**
 * Build a complete structured ask prompt for a single coordination question or
 * escalation. Shared by debounced parent wakeups and direct message wakes so
 * the recipient always receives the message id, options, and reply command.
 */
export function buildCoordMessageWakePrompt(
  message: CoordMessage,
  target: Participant,
  store: CoordStore,
): string {
  const item: WakeItem = {
    line: messageEventBody(message, store),
    attributes: messageEventAttributes(message, store),
    message,
  };
  return buildAskPrompt([item], target);
}

function hasActiveChildren(store: CoordStore, participant: Participant): boolean {
  return store
    .listParticipants({ parentId: participant.id })
    .some(
      (child) =>
        child.state === 'queued' ||
        child.state === 'running' ||
        child.state === 'waiting' ||
        child.state === 'blocked',
    );
}

function suppressesAskGuidance(store: CoordStore, target: Participant): boolean {
  if (target.state === 'cancelled' || target.state === 'failed') return true;
  if (
    target.role !== 'coordinator' &&
    target.reportSource === 'explicit_cli' &&
    !hasActiveChildren(store, target)
  ) {
    return true;
  }
  return false;
}

export function createParentWake(opts: ParentWakeOptions): ParentWakeService {
  const { store, dirijen } = opts;
  const wakeDebounceMs = opts.wakeDebounceMs ?? DEFAULT_WAKE_DEBOUNCE_MS;
  const maxSummaryChars = Math.max(1, Math.floor(opts.maxSummaryChars ?? DEFAULT_MAX_SUMMARY_CHARS));
  const maxObservedEvents = Math.max(1, Math.floor(opts.maxObservedEvents ?? DEFAULT_MAX_OBSERVED_EVENTS));
  const maxBufferedItems = Math.max(1, Math.floor(opts.maxBufferedItems ?? DEFAULT_MAX_WAKE_BUFFER_ITEMS));
  const buffers = new Map<ParticipantId, WakeBuffer>();
  const observedSeqs = new Map<ParticipantId, Set<number>>();
  const wakeScope = Scope.makeUnsafe();
  const debounceTimers = Effect.runSync(FiberMap.make<ParticipantId, void>().pipe(Scope.provide(wakeScope)));
  const promptFibers = new Set<Fiber.Fiber<void>>();
  const effectContext = opts.clock === undefined ? undefined : Context.make(Clock.Clock, opts.clock);
  const runFork = <A, E>(effect: Effect.Effect<A, E>): Fiber.Fiber<A, E> =>
    effectContext === undefined ? Effect.runFork(effect) : Effect.runForkWith(effectContext)(effect);
  let closed = false;

  const recordObserved = (participantId: ParticipantId, eventSeqs: readonly number[]): void => {
    if (eventSeqs.length === 0) return;
    const existing = observedSeqs.get(participantId) ?? new Set<number>();
    for (const seq of eventSeqs) existing.add(seq);
    // Keep the dedupe window bounded; pending debounces only live briefly.
    while (existing.size > maxObservedEvents) {
      const oldest = existing.values().next().value;
      if (oldest === undefined) break;
      existing.delete(oldest);
    }
    observedSeqs.set(participantId, existing);
  };

  const flush = (targetId: ParticipantId, buffer: WakeBuffer): void => {
    buffers.delete(targetId);
    if (closed || dirijen === undefined) return;
    const observed = observedSeqs.get(targetId);
    const active = buffer.items.filter((item) => {
      if (item.eventSeq !== undefined && observed?.has(item.eventSeq) === true) {
        observed.delete(item.eventSeq);
        return false;
      }
      return item.stillRelevant?.() !== false;
    });
    if (active.length === 0) return;
    const target = store.getParticipant(targetId);
    if (target?.sessionId === null || target?.sessionId === undefined) return;
    if (target.state === 'cancelled' || target.state === 'failed') return;
    const targetSessionId = target.sessionId;

    const askItems = active.filter((item) => item.message !== undefined);
    const lifecycleItems = active.filter((item) => item.message === undefined);
    const visibleItems =
      askItems.length > 0 && suppressesAskGuidance(store, target) ? lifecycleItems : active;
    if (visibleItems.length === 0) return;

    const hasAskItems = visibleItems.some((item) => item.message !== undefined);
    let digest: string;
    if (hasAskItems) {
      digest = buildAskPrompt(visibleItems, target);
    } else {
      const block = createDirijenBlockPrompt('coordination_wakeup', {
        note: 'Coordination participant update.',
        attributes: { kind: 'lifecycle' },
        indent: '  ',
      });
      for (const item of visibleItems) {
        block.custom('event', {
          ...(item.attributes !== undefined ? { attributes: item.attributes } : {}),
          body: sanitizeTagBody(item.line.replace(/^- /, '')),
        });
      }
      block.custom('instructions', {
        body: 'Call `agent_status({})`; inspect reports/diffs with `agent_diff` and integrate or report as needed, then finish your turn. CLI fallback: `dirijen agent status --json`.',
      });
      digest = block.render();
    }
    let promptFiber!: Fiber.Fiber<void>;
    promptFiber = runFork(
      Effect.tryPromise({
        try: () => dirijen.sessions.prompt(targetSessionId, digest, { await: false, onBusy: 'queue' }),
        catch: (error) => error,
      }).pipe(
        Effect.asVoid,
        Effect.catchCause((cause) => {
          if (!Cause.hasInterruptsOnly(cause)) {
            // Best-effort wakeup; the pending ask remains visible in status/inbox.
            console.warn('[coordination] parent wake prompt failed:', String(Cause.squash(cause)));
          }
          return Effect.void;
        }),
        Effect.ensuring(
          Effect.sync(() => {
            promptFibers.delete(promptFiber);
          }),
        ),
      ),
    );
    promptFibers.add(promptFiber);
  };

  const schedule = (target: Participant, item: WakeItem, askGuidance: boolean): void => {
    if (closed || dirijen === undefined || target.sessionId === null) return;
    if (askGuidance && suppressesAskGuidance(store, target)) return;
    if (item.eventSeq !== undefined && observedSeqs.get(target.id)?.has(item.eventSeq) === true) return;
    const existing = buffers.get(target.id);
    if (existing !== undefined) {
      existing.items.push(item);
      if (existing.items.length > maxBufferedItems) {
        existing.items.splice(0, existing.items.length - maxBufferedItems);
      }
      return;
    }
    const buffer: WakeBuffer = { items: [item] };
    buffers.set(target.id, buffer);
    const fiber = runFork(
      Effect.sleep(Duration.millis(wakeDebounceMs)).pipe(
        Effect.andThen(
          Effect.sync(() => {
            const current = buffers.get(target.id);
            if (current === buffer) flush(target.id, buffer);
          }),
        ),
      ),
    );
    FiberMap.setUnsafe(debounceTimers, target.id, fiber);
  };

  return {
    wakeForMessage(message, eventSeq) {
      if (message.kind !== 'question' && message.kind !== 'escalation') return;
      const target = store.getParticipantByAddress(message.to);
      if (target === null) return;
      schedule(
        target,
        {
          line: messageEventBody(message, store, maxSummaryChars),
          attributes: messageEventAttributes(message, store),
          message,
          ...(eventSeq !== undefined ? { eventSeq } : {}),
          stillRelevant: () => {
            const current = store.getMessage(message.id);
            return current !== null && (current.status === 'pending' || current.status === 'delivered');
          },
        },
        true,
      );
    },
    wakeForParticipant(participant, summaryLine, eventSeq) {
      schedule(
        participant,
        {
          line: summaryLine,
          attributes: { kind: 'lifecycle' },
          ...(eventSeq !== undefined ? { eventSeq } : {}),
        },
        false,
      );
    },
    markObserved(participantId, eventSeqs) {
      recordObserved(participantId, eventSeqs);
    },
    async close() {
      if (closed) return;
      closed = true;
      buffers.clear();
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
    },
  };
}

export { hasActiveChildren };
