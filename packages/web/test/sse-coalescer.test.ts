/**
 * Unit coverage for `SseDeltaCoalescer`: burst deltas batch per session in
 * one micro-window, non-delta frames flush their session first and publish
 * immediately, and clearing drops pending frames without publishing them.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { StreamItem } from '@dirijen/web-sdk';
import {
  mergeCoalescedDeltaFrames,
  type PendingSseFrame,
  SseDeltaCoalescer,
} from '../src/server/routes/events.ts';

function frame(seq: number, sessionId: string, event: Record<string, unknown>): PendingSseFrame {
  const item = { stream: 'agent', seq, sessionId, event } as unknown as StreamItem;
  return { item, eventId: String(seq) };
}

interface ManualTimer {
  run: () => void;
  cancelled: boolean;
}

function manualScheduler(): {
  timers: ManualTimer[];
  schedule: (run: () => void, delayMs: number) => unknown;
  unschedule: (handle: unknown) => void;
} {
  const timers: ManualTimer[] = [];
  return {
    timers,
    schedule: (run) => {
      const timer: ManualTimer = { run, cancelled: false };
      timers.push(timer);
      return timer;
    },
    unschedule: (handle) => {
      (handle as ManualTimer).cancelled = true;
    },
  };
}

function collectBatches(): {
  batches: number[][];
  sink: (frames: readonly PendingSseFrame[]) => void;
} {
  const batches: number[][] = [];
  return {
    batches,
    sink: (frames) => {
      batches.push(frames.map((entry) => entry.item.seq));
    },
  };
}

test('deltas publish immediately when coalescing is not allowed', () => {
  const scheduler = manualScheduler();
  const { batches, sink } = collectBatches();
  const coalescer = new SseDeltaCoalescer({
    shouldCoalesce: () => false,
    sink,
    schedule: scheduler.schedule,
    unschedule: scheduler.unschedule,
  });
  coalescer.push(frame(1, 'ses_a', { type: 'text.delta', text: 'hi' }));
  coalescer.push(frame(2, 'ses_a', { type: 'thinking.delta', text: 'hmm' }));
  assert.deepEqual(batches, [[1], [2]]);
  assert.equal(scheduler.timers.length, 0);
});

test('burst deltas batch per session and flush on the window timer', () => {
  const scheduler = manualScheduler();
  const { batches, sink } = collectBatches();
  const coalescer = new SseDeltaCoalescer({
    shouldCoalesce: () => true,
    sink,
    schedule: scheduler.schedule,
    unschedule: scheduler.unschedule,
  });
  coalescer.push(frame(1, 'ses_a', { type: 'text.delta', text: 'a' }));
  coalescer.push(frame(2, 'ses_a', { type: 'text.delta', text: 'b' }));
  coalescer.push(frame(3, 'ses_b', { type: 'text.delta', text: 'c' }));
  assert.deepEqual(batches, []);
  assert.equal(coalescer.pendingCount, 3);
  assert.equal(scheduler.timers.length, 1, 'one shared window timer');

  scheduler.timers[0]?.run();
  assert.deepEqual(batches, [[1, 2], [3]]);
  assert.equal(coalescer.pendingCount, 0);
});

test('a terminal frame flushes only its own session first, then publishes', () => {
  const scheduler = manualScheduler();
  const { batches, sink } = collectBatches();
  const coalescer = new SseDeltaCoalescer({
    shouldCoalesce: () => true,
    sink,
    schedule: scheduler.schedule,
    unschedule: scheduler.unschedule,
  });
  coalescer.push(frame(1, 'ses_a', { type: 'text.delta', text: 'a' }));
  coalescer.push(frame(2, 'ses_b', { type: 'text.delta', text: 'b' }));
  coalescer.push(frame(3, 'ses_a', { type: 'turn.completed' }));

  assert.deepEqual(batches, [[1], [3]], 'ses_a batch precedes its terminal frame');
  assert.equal(coalescer.pendingCount, 1, 'ses_b deltas stay buffered');

  coalescer.flushAll();
  assert.deepEqual(batches, [[1], [3], [2]]);
});

test('wire merge fuses consecutive same-turn text deltas into one frame', () => {
  const frames: PendingSseFrame[] = [
    {
      item: {
        stream: 'agent',
        seq: 1,
        at: 10,
        sessionId: 'ses_a',
        adapterId: 'demo',
        parentSessionId: null,
        turnId: 'turn_1',
        event: { type: 'text.delta', text: 'hel' },
      },
      eventId: '1',
    },
    {
      item: {
        stream: 'agent',
        seq: 2,
        at: 11,
        sessionId: 'ses_a',
        adapterId: 'demo',
        parentSessionId: null,
        turnId: 'turn_1',
        event: { type: 'text.delta', text: 'lo' },
      },
      eventId: '2',
    },
    {
      item: {
        stream: 'agent',
        seq: 3,
        at: 12,
        sessionId: 'ses_a',
        adapterId: 'demo',
        parentSessionId: null,
        turnId: 'turn_1',
        event: { type: 'thinking.delta', text: 'hmm' },
      },
      eventId: '3',
    },
  ];
  const merged = mergeCoalescedDeltaFrames(frames);
  assert.equal(merged.length, 2, 'two text deltas merged; thinking delta kept separate');
  const first = merged[0];
  assert.ok(first !== undefined && first.item.stream === 'agent');
  assert.equal(first.eventId, '2', 'merged frame keeps the LAST delta seq/event id');
  assert.deepEqual(first.item.event, { type: 'text.delta', text: 'hello' });
  assert.equal(merged[1]?.item.stream, 'agent');
  assert.deepEqual(merged[1]?.item.event, { type: 'thinking.delta', text: 'hmm' });
});

test('wire merge keeps distinct turns/agents and non-delta frames in order', () => {
  const frames: PendingSseFrame[] = [
    {
      item: {
        stream: 'agent',
        seq: 1,
        at: 10,
        sessionId: 'ses_a',
        adapterId: 'demo',
        parentSessionId: null,
        turnId: 'turn_1',
        event: { type: 'text.delta', text: 'a' },
      },
      eventId: '1',
    },
    {
      item: {
        stream: 'agent',
        seq: 2,
        at: 11,
        sessionId: 'ses_a',
        adapterId: 'demo',
        parentSessionId: null,
        turnId: 'turn_2',
        event: { type: 'text.delta', text: 'b' },
      },
      eventId: '2',
    },
    {
      item: {
        stream: 'agent',
        seq: 3,
        at: 12,
        sessionId: 'ses_a',
        adapterId: 'demo',
        parentSessionId: null,
        turnId: 'turn_2',
        event: { type: 'turn.completed', stopReason: 'end_turn' },
      },
      eventId: '3',
    },
  ];
  const merged = mergeCoalescedDeltaFrames(frames);
  assert.deepEqual(
    merged.map((entry) => entry.eventId),
    ['1', '2', '3'],
    'different turns are never merged and non-delta frames keep their position',
  );
});

test('clear drops pending deltas and cancels the window timer', () => {
  const scheduler = manualScheduler();
  const { batches, sink } = collectBatches();
  const coalescer = new SseDeltaCoalescer({
    shouldCoalesce: () => true,
    sink,
    schedule: scheduler.schedule,
    unschedule: scheduler.unschedule,
  });
  coalescer.push(frame(1, 'ses_a', { type: 'text.delta', text: 'a' }));
  coalescer.clear();
  assert.equal(coalescer.pendingCount, 0);
  assert.equal(scheduler.timers[0]?.cancelled, true);
  coalescer.push(frame(2, 'ses_a', { type: 'turn.completed' }));
  assert.deepEqual(batches, [[2]], 'cleared deltas are never published');
});

test('coalescing flip flushes the pending session batch before an immediate delta', () => {
  let coalesce = true;
  const scheduler = manualScheduler();
  const { batches, sink } = collectBatches();
  const coalescer = new SseDeltaCoalescer({
    shouldCoalesce: () => coalesce,
    sink,
    schedule: scheduler.schedule,
    unschedule: scheduler.unschedule,
  });
  coalescer.push(frame(1, 'ses_a', { type: 'text.delta', text: 'a' }));
  coalescer.push(frame(2, 'ses_b', { type: 'text.delta', text: 'b' }));
  assert.equal(coalescer.pendingCount, 2);

  coalesce = false;
  coalescer.push(frame(3, 'ses_a', { type: 'text.delta', text: 'c' }));
  assert.deepEqual(batches, [[1], [3]], 'ses_a order is preserved and ses_b stays buffered');
  assert.equal(coalescer.pendingCount, 1);

  coalescer.flushAll();
  assert.deepEqual(batches, [[1], [3], [2]]);
  assert.equal(coalescer.pendingCount, 0);
  assert.equal(scheduler.timers[0]?.cancelled, true);
});
