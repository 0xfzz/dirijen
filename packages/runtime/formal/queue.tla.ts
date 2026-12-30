/**
 * DIRECT — exercises `packages/runtime/src/sessions/session/queue.ts`
 * (`createPromptQueue`: `enqueue`, `drain`, `rejectSession`, `recover` and the
 * `QueuedDispatch` handshake) over the real in-memory journal port and a fake
 * bus that records published events.
 *
 * State: `history`, the sequence of operations taken so far, and `holds`, the
 * oracle's verdict. Each step appends one operation and replays the whole
 * history on a fresh queue, so the queue's closure state never has to be part of
 * the model state.
 * Bounds: at most 4 operations; sessions `s1|s2`; a dispatch starts, fails, is
 * refused as busy, or stays in flight until released.
 * Properties: every admitted prompt is exactly one of started, dropped, or
 * still journaled; `s1` starts in FIFO order; a busy refusal drops nothing; a
 * failed head drops only itself and its follower starts; a closed session holds nothing; a restart
 * never dispatches and leaves the journal empty; `s2` is untouched by `s1`.
 * Exclusions: SQLite encoding, bus delivery, the recovery-time session lookup,
 * a turn settling while a head is in flight (covered by a unit test).
 */
import type { Turn } from '@dirijen/protocol';
import type { Bus } from '../src/bus.ts';
import { createMemoryPromptJournal } from '../src/sessions/session/prompt-journal.ts';
import { createPromptQueue, type PromptDispatch } from '../src/sessions/session/queue.ts';

type Op = 'enqueue' | 'enqueueOther' | 'starts' | 'fails' | 'busy' | 'hold' | 'release' | 'close' | 'restart';

let history: Op[] = [];
let holds = true;

const flush = async (): Promise<void> => {
  for (let tick = 0; tick < 6; tick += 1) await Promise.resolve();
};

const same = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.join('|') === b.join('|');

const replay = async (ops: readonly Op[]): Promise<boolean> => {
  const journal = createMemoryPromptJournal();
  const dropped: string[] = [];
  const bus = {
    publishRuntime: (event: { type: string; text?: string }) => {
      if (event.type === 'prompt.dropped') dropped.push(String(event.text));
    },
  } as unknown as Bus;
  let busy = false;
  const makeQueue = () => createPromptQueue(bus, { journal, isBusy: () => busy });
  let queue = makeQueue();
  const admitted: string[] = [];
  const started: string[] = [];
  let release: (() => void) | undefined;
  let ok = true;
  let count = 0;

  const waiting = (): string[] => journal.list().map((entry) => entry.text);
  const enqueue = (session: 's1' | 's2'): void => {
    count += 1;
    const text = `${session}:${count}`;
    admitted.push(text);
    void queue.enqueue(session, text, {}).catch(() => undefined);
  };

  for (const op of ops) {
    const droppedBefore = dropped.length;
    const startedBefore = started.length;
    const otherBefore = waiting().filter((text) => text.startsWith('s2'));
    busy = false;
    if (op === 'enqueue') enqueue('s1');
    else if (op === 'enqueueOther') enqueue('s2');
    else if (op === 'close') queue.rejectSession('s1', 'session closed');
    else if (op === 'release') release?.();
    else if (op === 'restart') {
      // The old process is gone: its held dispatch never resumes.
      release = undefined;
      queue = makeQueue();
      queue.recover(() => true);
    } else {
      let calls = 0;
      const dispatch: PromptDispatch = async (text, _opts, queued) => {
        calls += 1;
        if (op === 'busy') busy = true;
        // `fails` breaks only the head, so the follower shows the isolation.
        if (op === 'busy' || (op === 'fails' && calls === 1)) throw new Error(op);
        if (op === 'hold') {
          await new Promise<void>((resolve) => {
            release = resolve;
          });
        }
        queued.assertLive();
        queued.started();
        started.push(text);
        return { prompt: text } as unknown as Turn;
      };
      queue.drain('s1', dispatch);
    }
    await flush();

    const stillWaiting = waiting();
    const accounted = [...started, ...dropped, ...stillWaiting];
    if (!same([...accounted].sort(), [...admitted].sort())) ok = false;
    if (op === 'busy' && dropped.length !== droppedBefore) ok = false;
    if (op === 'fails' && dropped.length > droppedBefore) {
      const followers = stillWaiting.filter((text) => text.startsWith('s1')).length;
      if (dropped.length !== droppedBefore + 1) ok = false;
      // A follower is dispatched at once: it starts unless there was none.
      if (followers > 0 && started.length === startedBefore) ok = false;
    }
    if (op === 'close' && stillWaiting.some((text) => text.startsWith('s1'))) ok = false;
    if (op === 'restart' && (stillWaiting.length > 0 || started.length !== startedBefore)) ok = false;
    if (op !== 'restart' && op !== 'enqueueOther') {
      const otherAfter = stillWaiting.filter((text) => text.startsWith('s2'));
      if (!same(otherBefore, otherAfter)) ok = false;
    }
  }
  const order = started.map((text) => Number(text.split(':')[1]));
  return ok && order.every((value, index) => index === 0 || value > (order[index - 1] ?? 0));
};

export const step = async (op: Op) => {
  if (history.length >= 4 || !holds) return;
  history = [...history, op];
  holds = await replay(history);
};

export const everyPromptRunsOnceOrIsReported = () => holds;
