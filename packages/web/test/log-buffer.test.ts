/**
 * Unit and HTTP/SSE integration tests for core/web runtime log capture (`LogBuffer`,
 * `GET /api/logs`, `GET /api/logs/stream`).
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { LogEntry, LogsResponse } from '@dirijen/web-sdk';
import {
  LogBuffer,
  parseCoreLogLine,
  type StderrWritePort,
  tapStderrLogs,
} from '../src/server/log-buffer.ts';
import { demoSpec } from './fixtures/spec.ts';
import { boot } from './helpers.ts';

test('parseCoreLogLine parses structured JSON and plain core logger lines', () => {
  assert.equal(parseCoreLogLine('unrelated stderr output'), null);

  assert.deepEqual(
    parseCoreLogLine('[dirijen:debug] {"msg":"attention raised","id":"ask-1","kind":"permission"}'),
    {
      level: 'debug',
      message: 'attention raised',
      data: { id: 'ask-1', kind: 'permission' },
    },
  );

  assert.deepEqual(parseCoreLogLine('[dirijen:warn] plain diagnostic note'), {
    level: 'warn',
    message: 'plain diagnostic note',
  });
});

test('LogBuffer bounds size, filters by query, and notifies live subscribers', () => {
  const buf = new LogBuffer(3);
  const seen: LogEntry[] = [];
  const off = buf.subscribe((entry) => seen.push(entry));

  buf.push({ source: 'web', level: 'info', message: 'boot' });
  buf.push({ source: 'core', level: 'debug', message: 'tick 1' });
  buf.push({ source: 'core', level: 'warn', message: 'tick 2' });
  buf.push({ source: 'web', level: 'error', message: 'boom' });
  off();

  assert.equal(seen.length, 4);
  assert.equal(buf.list().length, 3);
  assert.equal(buf.list()[0]?.message, 'tick 1');
  assert.deepEqual(
    buf.list({ afterId: 2, level: 'error' }).map((e) => e.message),
    ['boom'],
  );
});

test('LogBuffer normalizes limit and fails closed for negative, NaN, and zero limits', () => {
  const buf = new LogBuffer(5);
  for (let i = 1; i <= 4; i += 1) {
    buf.push({ source: 'web', level: 'info', message: `m${i}` });
  }
  const messages = (query: Parameters<LogBuffer['list']>[0]): string[] =>
    buf.list(query).map((entry) => entry.message);

  assert.deepEqual(messages({ limit: 2 }), ['m3', 'm4']);
  assert.deepEqual(messages({ limit: 2.9 }), ['m3', 'm4']);
  assert.deepEqual(messages({ limit: 0 }), []);
  assert.deepEqual(messages({ limit: -1 }), []);
  assert.deepEqual(messages({ limit: Number.NaN }), []);
  assert.deepEqual(messages({ limit: Number.NEGATIVE_INFINITY }), []);
  assert.deepEqual(messages({ limit: Number.POSITIVE_INFINITY }), ['m1', 'm2', 'm3', 'm4']);
});

test('tapStderrLogs captures split writes through an injected stderr port and detaches cleanly', () => {
  const buf = new LogBuffer();
  const forwarded: string[] = [];
  const originalWrite: StderrWritePort['write'] = (chunk) => {
    forwarded.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
    return true;
  };
  const stderr: StderrWritePort = {
    write(...args) {
      return originalWrite(...args);
    },
  };
  const before = stderr.write;
  const detach = tapStderrLogs(buf, { stderr, now: () => 42 });
  try {
    stderr.write('[dirijen:info] {"msg":"split ');
    stderr.write('line","ok":true}\n');
  } finally {
    detach();
  }
  detach();

  assert.equal(stderr.write, before, 'detach restores the exact original write method');
  assert.equal(forwarded.join(''), '[dirijen:info] {"msg":"split line","ok":true}\n');
  const captured = buf.list({ source: 'core' });
  assert.equal(captured.length, 1);
  assert.equal(captured[0]?.level, 'info');
  assert.equal(captured[0]?.message, 'split line');
  assert.deepEqual(captured[0]?.data, { ok: true });
  assert.equal(captured[0]?.ts, 42);

  // Injecting the clock keeps LogBuffer timestamps deterministic too.
  const timed = new LogBuffer({ maxEntries: 2, now: () => 7 });
  const entry = timed.push({ source: 'web', level: 'warn', message: 'clock' });
  assert.equal(entry.ts, 7);
});

test('GET /api/logs and /api/logs/stream expose startup and live core diagnostic logs', async () => {
  const booted = await boot({
    wrappers: { adapters: [], adapterSpecs: [] },
    spec: demoSpec({ fast: true, noPermission: false }),
    tapStderr: true,
  });

  try {
    const initial = await booted.call<LogsResponse>('/api/logs');
    assert.equal(initial.status, 200);
    assert.ok(initial.body.entries.some((e) => e.source === 'web' && e.message.includes('listening')));

    // Start streaming after the startup log, then trigger an error/404 web log and verify SSE delivery.
    const controller = new AbortController();
    const res = await booted.fetch(`/api/logs/stream?afterId=${initial.body.lastId}`, {
      headers: { accept: 'text/event-stream' },
      signal: controller.signal,
    });
    assert.equal(res.status, 200);
    assert.ok(res.body !== null);

    // Emit a live core diagnostic log and a 404 API log while stream is connected.
    process.stderr.write('[dirijen:info] {"msg":"live test event","seq":99}\n');
    await booted.call('/api/sessions/does_not_exist');

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let collected = '';
    const deadline = Date.now() + 3_000;
    while (
      Date.now() < deadline &&
      (!collected.includes('live test event') || !collected.includes('GET /api/sessions/does_not_exist'))
    ) {
      const { value, done } = await reader.read();
      if (done) break;
      collected += decoder.decode(value, { stream: true });
    }
    controller.abort();

    assert.ok(collected.includes('live test event'), `expected core log in stream, got:\n${collected}`);
    assert.ok(
      collected.includes('GET /api/sessions/does_not_exist'),
      `expected 404 web warning in stream, got:\n${collected}`,
    );
  } finally {
    await booted.dispose();
  }
});
