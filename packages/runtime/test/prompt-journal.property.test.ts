/**
 * Properties of the queue journal: the row codec, and the rule that every
 * admitted prompt is started, reported dropped, or still journaled — exactly one.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { Turn } from '@dirijen/protocol';
import * as fc from 'fast-check';
import { createBus } from '../src/bus.ts';
import { createMemoryPromptJournal } from '../src/sessions/session/prompt-journal.ts';
import { createPromptQueue, type PromptDispatch } from '../src/sessions/session/queue.ts';
import { decodeQueuedPrompt, encodeQueuedPrompt } from '../src/store/prompt-journal.ts';
import { fcParams } from './setup-fc.ts';

test('a journal row round-trips any entry', async () => {
  await fc.assert(
    fc.property(
      fc.record(
        {
          sessionId: fc.string({ unit: 'binary' }),
          text: fc.string({ unit: 'binary' }),
          clientRequestId: fc.string(),
        },
        { requiredKeys: ['sessionId', 'text'] },
      ),
      (entry) => assert.deepEqual(decodeQueuedPrompt(encodeQueuedPrompt(entry)), { ...entry }),
    ),
    fcParams,
  );
});

test('an arbitrary stored value decodes to a well-formed entry or nothing, never throwing', async () => {
  await fc.assert(
    fc.property(fc.oneof(fc.string(), fc.json(), fc.anything()), (raw) => {
      const entry = decodeQueuedPrompt(raw);
      if (entry === undefined) return;
      assert.equal(typeof entry.sessionId, 'string');
      assert.equal(typeof entry.text, 'string');
    }),
    fcParams,
  );
});

const sessionId = fc.constantFrom('a', 'b');
const operation = fc.oneof(
  fc.record({ kind: fc.constant('enqueue' as const), sessionId }),
  fc.record({
    kind: fc.constant('drain' as const),
    sessionId,
    outcome: fc.constantFrom('starts' as const, 'fails' as const, 'busy' as const),
  }),
  fc.record({ kind: fc.constant('close' as const), sessionId }),
);

test('every admitted prompt is started once, dropped once, or still journaled', async () => {
  await fc.assert(
    fc.asyncProperty(fc.array(operation, { maxLength: 30 }), async (operations) => {
      const bus = createBus({ now: () => 0 });
      const journal = createMemoryPromptJournal();
      let busy = false;
      const queue = createPromptQueue(bus, { journal, isBusy: () => busy, maxQueuedPrompts: 3 });
      const admitted: string[] = [];
      const started: string[] = [];
      const outcomes: Array<Promise<unknown>> = [];
      for (const [index, op] of operations.entries()) {
        busy = false;
        if (op.kind === 'enqueue') {
          const text = `prompt-${index}`;
          const before = journal.list().length;
          outcomes.push(queue.enqueue(op.sessionId, text, {}).catch(() => undefined));
          if (journal.list().length > before) admitted.push(text);
        } else if (op.kind === 'close') {
          queue.rejectSession(op.sessionId, 'session closed');
        } else {
          const dispatch: PromptDispatch = async (text, _opts, queued) => {
            if (op.outcome === 'busy') busy = true;
            if (op.outcome !== 'starts') throw new Error(op.outcome);
            queued.assertLive();
            queued.started();
            started.push(text);
            return { prompt: text } as Turn;
          };
          queue.drain(op.sessionId, dispatch);
        }
        await new Promise((resolve) => setImmediate(resolve));
      }
      const dropped = bus
        .history({ types: ['prompt.dropped'] })
        .map((item) =>
          item.stream === 'runtime' && item.event.type === 'prompt.dropped' ? item.event.text : '',
        );
      const waiting = journal.list().map((entry) => entry.text);
      assert.deepEqual([...started, ...dropped, ...waiting].sort(), [...admitted].sort());
      queue.rejectAll('done');
      await Promise.all(outcomes);
      assert.deepEqual(journal.list(), []);
      bus.close();
    }),
    { ...fcParams, numRuns: 150 },
  );
});
