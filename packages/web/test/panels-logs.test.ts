/**
 * Logs panel helper tests: capped stream hook, WeakMap JSON cache, event
 * summaries, clock formatter, and filter option tables.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { LogEntry, StreamItem } from '@dirijen/web-sdk';
import { Window } from 'happy-dom';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import {
  appendCapped,
  formatClock,
  formatEventSummary,
  LOG_LEVEL_OPTIONS,
  LOG_SOURCE_OPTIONS,
  MAX_LOG_DISPLAY_ITEMS,
  stringifyWeakCached,
  useCappedStream,
} from '../src/client/panels/logs-helpers.ts';

const GLOBAL_KEYS = [
  'window',
  'document',
  'navigator',
  'IS_REACT_ACT_ENVIRONMENT',
  'HTMLElement',
  'Element',
  'Node',
  'Event',
  'MouseEvent',
  'PointerEvent',
  'requestAnimationFrame',
  'cancelAnimationFrame',
] as const;

async function withDom(fn: (win: Window) => Promise<void>): Promise<void> {
  const prev: Record<string, PropertyDescriptor | undefined> = {};
  for (const key of GLOBAL_KEYS) prev[key] = Object.getOwnPropertyDescriptor(globalThis, key);
  const win = new Window({ url: 'http://example.com/', width: 1280, height: 800 });
  Object.assign(globalThis, {
    window: win,
    document: win.document,
    navigator: win.navigator,
    IS_REACT_ACT_ENVIRONMENT: true,
    HTMLElement: win.HTMLElement,
    Element: win.Element,
    Node: win.Node,
    Event: win.Event,
    MouseEvent: win.MouseEvent,
    PointerEvent: win.PointerEvent ?? win.MouseEvent,
    requestAnimationFrame: win.requestAnimationFrame.bind(win),
    cancelAnimationFrame: win.cancelAnimationFrame.bind(win),
  });
  try {
    await fn(win);
  } finally {
    await win.close();
    for (const key of GLOBAL_KEYS) {
      const desc = prev[key];
      if (desc === undefined) delete (globalThis as Record<string, unknown>)[key];
      else Object.defineProperty(globalThis, key, desc);
    }
  }
}

function CappedStreamProbe({
  active,
  open,
  onStream,
}: {
  active: boolean;
  open: (emit: (item: LogEntry) => void) => { close(): void };
  onStream: (stream: ReturnType<typeof useCappedStream<LogEntry>>) => void;
}) {
  const stream = useCappedStream<LogEntry>({
    active,
    maxItems: 2,
    open,
    keyOf: (item) => item.id,
  });
  onStream(stream);
  return React.createElement('div', null, stream.items.map((item) => item.id).join(','));
}

test('appendCapped keeps the newest window and honors non-positive limits', () => {
  assert.deepEqual(appendCapped([], 'a', 2), ['a']);
  assert.deepEqual(appendCapped(['a', 'b'], 'c', 2), ['b', 'c']);
  assert.deepEqual(appendCapped(['a'], 'b', 0), []);
  assert.deepEqual(appendCapped(['a'], 'b', -1), []);
});

test('stringifyWeakCached returns JSON for objects, caches identity, and survives cycles/primitives', () => {
  assert.equal(stringifyWeakCached('text'), '"text"');
  assert.equal(stringifyWeakCached(42), '42');
  assert.equal(stringifyWeakCached(null), 'null');
  assert.equal(stringifyWeakCached(10n), '10');

  const value = { a: 1 };
  const first = stringifyWeakCached(value);
  assert.equal(first, '{"a":1}');
  // Mutating the same identity must return the cached serialization.
  value.a = 2;
  assert.equal(stringifyWeakCached(value), '{"a":1}');

  const cyclic: Record<string, unknown> = {};
  cyclic['self'] = cyclic;
  assert.equal(stringifyWeakCached(cyclic), '[object Object]');
});

test('formatEventSummary uses event type and cached remainder, falling back to stream', () => {
  const item = {
    seq: 1,
    stream: 'session',
    at: 1,
    event: { type: 'turn.started', data: { n: 1 } },
  } as unknown as StreamItem;
  assert.equal(formatEventSummary(item), 'turn.started {"data":{"n":1}}');
  const noType = { seq: 2, stream: 'system', at: 2, event: {} } as unknown as StreamItem;
  assert.equal(formatEventSummary(noType), 'system');
  const empty = { seq: 3, stream: 'system', at: 3, event: { type: 'ping' } } as unknown as StreamItem;
  assert.equal(formatEventSummary(empty), 'ping');
  const malformed = { seq: 4, stream: 'system', at: 4, event: null } as unknown as StreamItem;
  assert.equal(formatEventSummary(malformed), 'system');
});

test('formatClock prints local HH:mm:ss.SSS and option tables cover all levels/sources', () => {
  const ts = new Date(2026, 0, 2, 3, 4, 5, 6).getTime();
  assert.equal(formatClock(ts), '03:04:05.006');
  assert.deepEqual([...LOG_LEVEL_OPTIONS], ['all', 'debug', 'info', 'warn', 'error']);
  assert.deepEqual([...LOG_SOURCE_OPTIONS], ['all', 'core', 'web']);
  assert.equal(MAX_LOG_DISPLAY_ITEMS, 500);
});

test('useCappedStream dedupes, caps, clears, closes on deactivate, and resets on reactivation', async () => {
  await withDom(async (win) => {
    const emissions: Array<{ emit: (item: LogEntry) => void; closed: number }> = [];
    const open = (emit: (item: LogEntry) => void) => {
      const record = { emit, closed: 0 };
      emissions.push(record);
      return {
        close: () => {
          record.closed += 1;
        },
      };
    };
    const entry = (id: number): LogEntry =>
      ({ id, ts: id, source: 'core', level: 'info', message: `m${id}` }) as LogEntry;

    let stream: ReturnType<typeof useCappedStream<LogEntry>> | undefined;
    const onStream = (next: ReturnType<typeof useCappedStream<LogEntry>>): void => {
      stream = next;
    };

    const host = win.document.createElement('div');
    win.document.body.appendChild(host);
    const root = createRoot(host as unknown as Parameters<typeof createRoot>[0]);
    try {
      await act(async () => {
        root.render(React.createElement(CappedStreamProbe, { active: true, open, onStream }));
      });
      assert.equal(emissions.length, 1);
      await act(async () => {
        const emit = emissions[0]?.emit;
        emit?.(entry(1));
        emit?.(entry(2));
        emit?.(entry(2));
        emit?.(entry(3));
      });
      assert.equal(stream?.items.map((item) => item.id).join(','), '2,3');

      await act(async () => {
        stream?.clear();
      });
      assert.equal(stream?.items.length, 0);
      await act(async () => {
        emissions[0]?.emit(entry(4));
      });
      assert.equal(stream?.items.map((item) => item.id).join(','), '4');

      await act(async () => {
        root.render(React.createElement(CappedStreamProbe, { active: false, open, onStream }));
      });
      assert.equal(emissions[0]?.closed, 1);
      await act(async () => {
        root.render(React.createElement(CappedStreamProbe, { active: true, open, onStream }));
      });
      assert.equal(emissions.length, 2);
      assert.equal(stream?.items.length, 0, 'reactivation starts a fresh capped stream');
      await act(async () => {
        emissions[1]?.emit(entry(5));
      });
      assert.equal(stream?.items.map((item) => item.id).join(','), '5');
    } finally {
      act(() => root.unmount());
    }
    assert.equal(emissions[1]?.closed, 1, 'unmount closes the active stream');
  });
});
