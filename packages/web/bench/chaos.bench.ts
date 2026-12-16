/**
 * Suite 8 — Fault Injection & No-Hang Assertions (`bun bench/chaos.bench.ts`).
 *
 * Every check is a bounded 1 = yes assertion (`direction: higher`, budget
 * `min: 1`): request deadlines settle a stalled fetch, a parent abort is
 * classified distinctly from a timeout, SSE resume replays from the last seq
 * instead of a reload, disconnected subscribers are cleaned up, and a slow
 * SSE client never blocks the publisher. All waits carry hard timeouts so
 * the suite itself can never hang.
 */

import { createServer } from 'node:http';
import { createHttpTransport, type DeadlineHandle, withDeadline, WireError } from '@dirijen/web-sdk/client';
import { startBenchServer } from './lib/fixtures.ts';
import {
  type BenchMetric,
  gateExitCode,
  gateRequested,
  makeMetric,
  printSuiteSummary,
  round2,
  saveBenchReport,
} from './lib/runner.ts';

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function errorKind(err: unknown): string {
  return err instanceof Error ? err.name : 'UnknownError';
}

interface AbortOutcome {
  readonly rejected: boolean;
  readonly elapsedMs: number;
  readonly timedOut: boolean;
}

/** Fetch under a deadline handle and report how (and how fast) it settled. */
async function fetchExpectAbort(url: string, deadline: DeadlineHandle): Promise<AbortOutcome> {
  const started = performance.now();
  let rejected = false;
  try {
    const res = await fetch(url, { signal: deadline.signal });
    await res.arrayBuffer().catch(() => undefined);
  } catch {
    rejected = true;
  }
  return {
    rejected,
    elapsedMs: round2(performance.now() - started),
    timedOut: deadline.timedOut(),
  };
}

interface DelayedStub {
  readonly url: string;
  readonly close: () => Promise<void>;
}

/** HTTP stub that never responds before `delayMs` (and drops the timer on disconnect). */
async function startDelayedStub(delayMs = 5_000): Promise<DelayedStub> {
  const server = createServer((req, res) => {
    const timer = setTimeout(() => {
      if (!res.writableEnded && !res.destroyed) {
        res.writeHead(200, { 'content-type': 'text/plain' });
        res.end('late');
      }
    }, delayMs);
    const cancel = (): void => clearTimeout(timer);
    req.on('close', cancel);
    res.on('close', cancel);
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('delayed stub failed to bind a TCP port');
  }
  return {
    url: `http://127.0.0.1:${address.port}/`,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

/**
 * HTTP stub that sends headers + a partial JSON body immediately, then
 * stalls — the case a headers-only deadline cannot bound.
 */
async function startStalledBodyStub(stallMs = 5_000): Promise<DelayedStub> {
  const server = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.write('{"partial":');
    const timer = setTimeout(() => {
      if (!res.writableEnded && !res.destroyed) res.end('1}');
    }, stallMs);
    const cancel = (): void => clearTimeout(timer);
    req.on('close', cancel);
    res.on('close', cancel);
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('stalled-body stub failed to bind a TCP port');
  }
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

interface SseFrameRecord {
  readonly seq: number;
  readonly bytes: number;
}

/** Fetch SSE reader that records parsed frames and supports bounded waits. */
class SseCollector {
  readonly frames: SseFrameRecord[] = [];
  readonly #controller: AbortController;
  readonly #reader: ReadableStreamDefaultReader<Uint8Array>;

  private constructor(
    controller: AbortController,
    reader: ReadableStreamDefaultReader<Uint8Array>,
  ) {
    this.#controller = controller;
    this.#reader = reader;
  }

  static async connect(url: string, connectTimeoutMs = 3_000): Promise<SseCollector> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), connectTimeoutMs);
    try {
      const res = await fetch(url, {
        signal: controller.signal,
        headers: { accept: 'text/event-stream' },
      });
      if (!res.ok || !res.body) throw new Error(`SSE connect failed (${res.status})`);
      const collector = new SseCollector(controller, res.body.getReader());
      void collector.#pump();
      return collector;
    } finally {
      clearTimeout(timer);
    }
  }

  async #pump(): Promise<void> {
    const decoder = new TextDecoder();
    const encoder = new TextEncoder();
    let buffer = '';
    try {
      for (;;) {
        const { value, done } = await this.#reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let cut = buffer.indexOf('\n\n');
        while (cut >= 0) {
          const frame = buffer.slice(0, cut);
          buffer = buffer.slice(cut + 2);
          const trimmed = frame.trim();
          if (trimmed.length > 0) {
            this.frames.push({
              seq: SseCollector.#frameSeq(trimmed),
              bytes: encoder.encode(frame).length + 2,
            });
          }
          cut = buffer.indexOf('\n\n');
        }
      }
    } catch {
      // Aborted intentionally on close.
    }
  }

  static #frameSeq(frame: string): number {
    const idMatch = /(?:^|\n)id:\s*(\d+)/.exec(frame);
    if (idMatch?.[1]) return Number(idMatch[1]);
    const dataMatch = /(?:^|\n)data:\s*(.*)/.exec(frame);
    if (dataMatch?.[1]) {
      try {
        const parsed = JSON.parse(dataMatch[1]) as { seq?: unknown };
        if (typeof parsed.seq === 'number') return parsed.seq;
      } catch {
        // Fall through to the unknown-seq marker.
      }
    }
    return -1;
  }

  /** Bounded poll for a frame matching `predicate`; resolves null on timeout. */
  async waitFor(
    predicate: (frame: SseFrameRecord) => boolean,
    timeoutMs: number,
  ): Promise<SseFrameRecord | null> {
    const deadline = performance.now() + timeoutMs;
    for (;;) {
      const found = this.frames.find(predicate);
      if (found) return found;
      if (performance.now() >= deadline) return null;
      await sleep(10);
    }
  }

  close(): void {
    void this.#reader.cancel().catch(() => {});
    this.#controller.abort();
  }
}

function yesMetric(input: {
  readonly id: string;
  readonly name: string;
  readonly value: number;
  readonly meta: Record<string, unknown>;
}): BenchMetric {
  return makeMetric({
    suite: 'chaos',
    id: input.id,
    name: input.name,
    unit: 'count',
    direction: 'higher',
    value: input.value,
    budget: { min: 1, label: 'must hold (1 = yes)' },
    meta: input.meta,
  });
}

export async function runChaosBench(): Promise<BenchMetric[]> {
  // 1 + 4. Deadline and parent-abort behaviour against a stalled stub.
  const stub = await startDelayedStub(5_000);
  let timeoutMetric: BenchMetric;
  let parentAbortMetric: BenchMetric;
  try {
    {
      const deadline = withDeadline(300);
      const outcome = await fetchExpectAbort(stub.url, deadline);
      const timedOut = outcome.timedOut;
      deadline.cleanup();
      const ok = outcome.rejected && timedOut && outcome.elapsedMs < 1_500;
      timeoutMetric = yesMetric({
        id: 'chaos.fetch_timeout_settles',
        name: 'Fetch deadline settles a stalled request (1=yes)',
        value: ok ? 1 : 0,
        meta: {
          deadlineMs: 300,
          assertWithinMs: 1_500,
          elapsedMs: outcome.elapsedMs,
          rejected: outcome.rejected,
          timedOut,
        },
      });
    }
    {
      const parent = new AbortController();
      const parentTimer = setTimeout(() => parent.abort(), 200);
      const deadline = withDeadline(5_000, parent.signal);
      const outcome = await fetchExpectAbort(stub.url, deadline);
      const timedOut = outcome.timedOut;
      const parentAborted = parent.signal.aborted;
      clearTimeout(parentTimer);
      deadline.cleanup();
      const ok = outcome.rejected && !timedOut && parentAborted && outcome.elapsedMs < 1_500;
      parentAbortMetric = yesMetric({
        id: 'chaos.stalled_request_bounded',
        name: 'Parent abort bounds a stalled request without timeout classification (1=yes)',
        value: ok ? 1 : 0,
        meta: {
          parentAbortAtMs: 200,
          deadlineMs: 5_000,
          assertWithinMs: 1_500,
          elapsedMs: outcome.elapsedMs,
          rejected: outcome.rejected,
          timedOut,
          parentAborted,
        },
      });
    }
  } finally {
    await stub.close();
  }

  // 1b. A stalled response BODY (headers already sent) must still settle at
  //     the transport deadline as a TIMEOUT — the deadline covers the read.
  let stalledBodyMetric: BenchMetric;
  {
    const bodyStub = await startStalledBodyStub(5_000);
    try {
      const transport = createHttpTransport({ baseUrl: bodyStub.url, requestTimeoutMs: 300 });
      const started = performance.now();
      let code: string | null = null;
      let elapsedMs = 0;
      try {
        await transport.call('GET', '/');
      } catch (err) {
        code = err instanceof WireError ? err.code : errorKind(err);
      } finally {
        elapsedMs = round2(performance.now() - started);
      }
      const ok = code === 'TIMEOUT' && elapsedMs < 1_500;
      stalledBodyMetric = yesMetric({
        id: 'chaos.stalled_body_timeout_settles',
        name: 'Transport deadline settles a stalled response body as TIMEOUT (1=yes)',
        value: ok ? 1 : 0,
        meta: { deadlineMs: 300, assertWithinMs: 1_500, elapsedMs, code },
      });
    } finally {
      await bodyStub.close();
    }
  }

  // 2 + 3 + 5. SSE resume, disconnect cleanup, and slow-client behaviour.
  const server = await startBenchServer({ sessionCount: 3, messagesPerPrimarySession: 5 });
  const sessionId = server.sessionIds[0] ?? 'bench_sess_0';
  const baseline = server.controller.activeSubscriberCount();
  let resumeMetric: BenchMetric;
  let cleanupMetric: BenchMetric;
  let slowClientMetric: BenchMetric;
  try {
    {
      let ok = false;
      let lastSeq = 0;
      let resumedSeq: number | null = null;
      let framesBeforeDisconnect = 0;
      let targetSeq = 0;
      let firstPhaseOk = false;
      let errorKindSeen: string | null = null;
      let connA: SseCollector | undefined;
      let connB: SseCollector | undefined;
      try {
        connA = await SseCollector.connect(`${server.url}/api/events?since=0`);
        await sleep(50);
        const pushed = [1, 2, 3].map((i) =>
          server.controller.pushAgentDelta(sessionId, 'turn_chaos', `chaos-${i} `),
        );
        targetSeq = pushed.at(-1)?.seq ?? 0;
        const seen = await connA.waitFor((frame) => frame.seq >= targetSeq, 3_000);
        framesBeforeDisconnect = connA.frames.length;
        if (seen) {
          firstPhaseOk = true;
          lastSeq = seen.seq;
        }
        connA.close();
        connA = undefined;
        await sleep(50);
        server.controller.pushAgentDelta(sessionId, 'turn_chaos', 'chaos-after-1 ');
        server.controller.pushAgentDelta(sessionId, 'turn_chaos', 'chaos-after-2 ');
        connB = await SseCollector.connect(`${server.url}/api/events?since=${lastSeq}`);
        const resumed = await connB.waitFor((frame) => frame.seq > lastSeq, 3_000);
        if (resumed) resumedSeq = resumed.seq;
        ok = firstPhaseOk && resumed !== null;
        connB.close();
        connB = undefined;
      } catch (err) {
        errorKindSeen = errorKind(err);
        ok = false;
      } finally {
        connA?.close();
        connB?.close();
      }
      resumeMetric = yesMetric({
        id: 'chaos.sse_resume_no_reload',
        name: 'SSE reconnect resumes from last seq without reload (1=yes)',
        value: ok ? 1 : 0,
        meta: {
          targetSeq,
          lastSeqBeforeDisconnect: lastSeq,
          resumedSeq,
          framesBeforeDisconnect,
          error: errorKindSeen,
        },
      });
    }

    {
      let ok = false;
      let finalCount = server.controller.activeSubscriberCount();
      const started = performance.now();
      while (performance.now() - started < 3_000) {
        finalCount = server.controller.activeSubscriberCount();
        if (finalCount <= baseline) {
          ok = true;
          break;
        }
        await sleep(25);
      }
      finalCount = server.controller.activeSubscriberCount();
      cleanupMetric = yesMetric({
        id: 'chaos.sse_disconnect_cleanup',
        name: 'SSE disconnect returns subscriber count to baseline (1=yes)',
        value: ok ? 1 : 0,
        meta: {
          baseline,
          finalCount,
          waitedMs: round2(performance.now() - started),
          pollBudgetMs: 3_000,
        },
      });
    }

    {
      let ok = false;
      let connected = false;
      let pushElapsedMs = 0;
      let errorKindSeen: string | null = null;
      const controller = new AbortController();
      const connectTimer = setTimeout(() => controller.abort(), 3_000);
      let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
      try {
        const eventsUrl = `${server.url}/api/events?sessionId=${encodeURIComponent(sessionId)}&backfill=0`;
        const res = await fetch(eventsUrl, {
          signal: controller.signal,
          headers: { accept: 'text/event-stream' },
        });
        clearTimeout(connectTimer);
        if (!res.ok || !res.body) throw new Error(`SSE connect failed (${res.status})`);
        connected = true;
        // Deliberately never read: the publisher must not block on this client.
        reader = res.body.getReader();
        const started = performance.now();
        for (let i = 0; i < 200; i += 1) {
          server.controller.pushAgentDelta(sessionId, 'turn_chaos_slow', `slow-${i} `);
        }
        pushElapsedMs = round2(performance.now() - started);
        await sleep(100);
        ok = connected && pushElapsedMs < 2_000;
      } catch (err) {
        errorKindSeen = errorKind(err);
        ok = false;
      } finally {
        clearTimeout(connectTimer);
        if (reader) void reader.cancel().catch(() => {});
        controller.abort();
      }
      slowClientMetric = yesMetric({
        id: 'chaos.slow_client_no_hang',
        name: 'Slow (non-reading) SSE client does not block publishing (1=yes)',
        value: ok ? 1 : 0,
        meta: {
          pushed: 200,
          pushElapsedMs,
          pushBudgetMs: 2_000,
          connected,
          error: errorKindSeen,
        },
      });
    }
  } finally {
    await server.dispose();
  }

  return [timeoutMetric, stalledBodyMetric, resumeMetric, cleanupMetric, parentAbortMetric, slowClientMetric];
}

if (import.meta.main) {
  const metrics = await runChaosBench();
  printSuiteSummary('chaos', metrics);
  const saved = await saveBenchReport('chaos', metrics, 'Suite 8: Fault Injection & No-Hang');
  process.stdout.write(`Saved report -> ${saved.jsonPath}\n`);
  process.exit(gateRequested() ? gateExitCode(metrics) : 0);
}
