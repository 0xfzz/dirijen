/**
 * Per-session FIFO prompt queue (`onBusy: 'queue'`).
 *
 * A waiting prompt is journaled, and leaves the journal exactly when it starts a
 * turn or is published as `prompt.dropped`. A restart reports what is left and
 * never runs it: the turn it was queued behind died, nobody may be watching,
 * and its launch environment and grants were memory-only.
 */

import type { PromptOpts, Turn } from '@dirijen/protocol';
import { DirijenError, errorMessage } from '@dirijen/protocol';
import type { Bus } from '../../bus.ts';

import { DEFAULT_MAX_QUEUED_PROMPTS } from '../../defaults.ts';
import {
  createMemoryPromptJournal,
  type PromptQueueJournal,
  type QueuedPromptEntry,
} from './prompt-journal.ts';

interface QueuedPrompt extends QueuedPromptEntry {
  readonly id: number;
  readonly opts: PromptOpts;
  resolve(turn: Turn): void;
  reject(error: unknown): void;
}

interface SessionQueue {
  readonly waiting: QueuedPrompt[];
  /** Taken from `waiting` and being validated; no turn exists for it yet. */
  head: QueuedPrompt | undefined;
  /** A turn settled while `head` was in flight, so a busy refusal is worth retrying. */
  settledMeanwhile: boolean;
}

/** The handshake between a prompt's dispatch and the queue it may have waited in. */
export interface QueuedDispatch {
  readonly phase: 'prompt' | 'queued';
  /** Throws when the prompt was dropped while it was still being validated. */
  assertLive(): void;
  /** Call once the turn exists: the prompt now belongs to the transcript. */
  started(): void;
}

/** A prompt that never waited has nothing to check or to clear. */
export const DIRECT_DISPATCH: QueuedDispatch = {
  phase: 'prompt',
  assertLive: () => undefined,
  started: () => undefined,
};

export type PromptDispatch = (text: string, opts: PromptOpts, queued: QueuedDispatch) => Promise<Turn>;

export interface PromptQueue {
  enqueue(sessionId: string, text: string, opts: PromptOpts): Promise<Turn>;
  drain(sessionId: string, dispatch: PromptDispatch): void;
  rejectSession(sessionId: string, reason: string): void;
  rejectAll(reason: string): void;
  /** Report prompts a previous process left in the journal. Never runs them. */
  recover(sessionExists: (sessionId: string) => boolean): void;
}

export interface PromptQueueOptions {
  /** Maximum prompts waiting behind one session's running turn. */
  maxQueuedPrompts?: number;
  journal?: PromptQueueJournal;
  /** Is a turn running for this session? Such a refusal keeps the prompt queued. */
  isBusy?: (sessionId: string) => boolean;
  warn?: (message: string) => void;
}

export function createPromptQueue(bus: Bus, opts: PromptQueueOptions = {}): PromptQueue {
  const queues = new Map<string, SessionQueue>();
  const journal = opts.journal ?? createMemoryPromptJournal();
  const isBusy = opts.isBusy ?? (() => false);
  const requested = opts.maxQueuedPrompts ?? DEFAULT_MAX_QUEUED_PROMPTS;
  const maxQueuedPrompts = Number.isFinite(requested)
    ? Math.max(1, Math.floor(requested))
    : DEFAULT_MAX_QUEUED_PROMPTS;

  const queueFor = (sessionId: string): SessionQueue => {
    const existing = queues.get(sessionId);
    if (existing !== undefined) return existing;
    const created: SessionQueue = { waiting: [], head: undefined, settledMeanwhile: false };
    queues.set(sessionId, created);
    return created;
  };

  // Never throws: it runs between a turn's start and its run, where a failure would
  // leave the session `working` forever. A row left behind only repeats a notice.
  const forget = (id: number): void => {
    try {
      journal.remove(id);
    } catch (error) {
      opts.warn?.(`could not clear queued prompt ${id} from the journal: ${errorMessage(error)}`);
    }
  };

  // Publish before forgetting: a crash in between repeats the notice rather than losing it.
  const reportDropped = (id: number, entry: QueuedPromptEntry, reason: string): void => {
    bus.publishRuntime(
      {
        type: 'prompt.dropped',
        sessionId: entry.sessionId,
        text: entry.text,
        reason,
        ...(entry.clientRequestId ? { clientRequestId: entry.clientRequestId } : {}),
      },
      entry.sessionId,
    );
    forget(id);
  };

  const drain = (sessionId: string, dispatch: PromptDispatch): void => {
    const queue = queues.get(sessionId);
    if (queue === undefined) return;
    if (queue.head !== undefined) {
      queue.settledMeanwhile = true;
      return;
    }
    const next = queue.waiting.shift();
    if (next === undefined) {
      queues.delete(sessionId);
      return;
    }
    queue.head = next;
    queue.settledMeanwhile = false;

    const started = (): void => {
      if (queue.head !== next) return;
      queue.head = undefined;
      forget(next.id);
    };
    const failed = (error: unknown): void => {
      // Already started (its turn owns the failure) or already reported as dropped.
      if (queue.head !== next) {
        next.reject(error);
        return;
      }
      queue.head = undefined;
      const busy = isBusy(sessionId);
      if (busy || queue.settledMeanwhile) {
        queue.waiting.unshift(next);
        if (!busy) drain(sessionId, dispatch);
        return;
      }
      reportDropped(next.id, next, errorMessage(error));
      next.reject(error);
      drain(sessionId, dispatch);
    };

    dispatch(
      next.text,
      { ...next.opts, onBusy: 'reject' },
      {
        phase: 'queued',
        assertLive() {
          if (queue.head !== next) {
            throw new DirijenError('INVALID_STATE', 'the queued prompt was dropped before it started');
          }
        },
        started,
      },
    ).then((turn) => {
      started();
      next.resolve(turn);
    }, failed);
  };

  const rejectSession = (sessionId: string, reason: string): void => {
    const queue = queues.get(sessionId);
    if (queue === undefined) return;
    queues.delete(sessionId);
    const pending = queue.head === undefined ? queue.waiting : [queue.head, ...queue.waiting];
    queue.head = undefined;
    for (const item of pending.splice(0)) {
      reportDropped(item.id, item, reason);
      item.reject(new DirijenError('INVALID_STATE', reason, 'The queued prompt was not run.'));
    }
  };

  return {
    enqueue(sessionId, text, promptOpts) {
      if ((queues.get(sessionId)?.waiting.length ?? 0) >= maxQueuedPrompts) {
        return Promise.reject(
          new DirijenError(
            'INVALID_STATE',
            `session '${sessionId}' prompt queue is full at ${maxQueuedPrompts} prompts`,
            'Wait for the running turn, interrupt it, or retry after a queued prompt starts.',
          ),
        );
      }
      return new Promise<Turn>((resolve, reject) => {
        const { clientRequestId } = promptOpts;
        const entry: QueuedPromptEntry = {
          sessionId,
          text,
          ...(clientRequestId ? { clientRequestId } : {}),
        };
        // Journal first: a prompt that cannot be recorded is refused, not half-queued.
        const id = journal.add(entry);
        const queue = queueFor(sessionId);
        queue.waiting.push({ ...entry, id, opts: promptOpts, resolve, reject });
        bus.publishRuntime(
          {
            type: 'prompt.queued',
            sessionId,
            text,
            position: queue.waiting.length,
            ...(clientRequestId ? { clientRequestId } : {}),
          },
          sessionId,
        );
      });
    },

    drain,
    rejectSession,

    rejectAll(reason) {
      for (const sessionId of [...queues.keys()]) rejectSession(sessionId, reason);
    },

    recover(sessionExists) {
      const held = new Set(
        [...queues.values()].flatMap((queue) =>
          [...(queue.head === undefined ? [] : [queue.head]), ...queue.waiting].map((item) => item.id),
        ),
      );
      for (const entry of journal.list()) {
        if (held.has(entry.id)) continue;
        if (sessionExists(entry.sessionId)) reportDropped(entry.id, entry, 'the runtime restarted');
        else forget(entry.id);
      }
    },
  };
}
