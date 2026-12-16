/**
 * Store write throughput: event `append`, synchronous `putSession`, and the
 * coalesced `touchSession` path (many touches, one transaction).
 * Synthetic ids only; writes go to a temporary state dir, removed at the end.
 * Run with `bun run bench` in packages/runtime.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { createCtx } from '@dirijen/platform';
import type { Session, StreamItem } from '@dirijen/protocol';
import { createStore } from '../src/store.ts';

const percentileMs = (sorted: readonly number[], p: number): number => {
  const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, index)] ?? 0;
};

const report = (label: string, samplesMs: number[]): void => {
  const sorted = [...samplesMs].sort((a, b) => a - b);
  console.log(
    `${label}: n=${sorted.length} median=${percentileMs(sorted, 50).toFixed(4)}ms ` +
      `p95=${percentileMs(sorted, 95).toFixed(4)}ms max=${(sorted.at(-1) ?? 0).toFixed(4)}ms`,
  );
};

const benchSession = (id: string): Session => ({
  id,
  adapterId: 'synthetic',
  parentSessionId: null,
  cwd: '/workspace/bench',
  state: 'idle',
  nativeId: null,
  forkFrom: null,
  commands: [],
  availableModes: [],
  availableEfforts: [],
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_000_000,
  lastSeq: 0,
  pendingAttention: [],
  generation: 0,
  preAuthorized: false,
  onNoAnswer: 'deny',
  preAuthorize: null,
});

const item = (seq: number): StreamItem => ({
  stream: 'agent',
  seq,
  at: 1_700_000_000_000 + seq,
  sessionId: 'ses_bench_store',
  adapterId: 'synthetic',
  parentSessionId: null,
  event: { type: 'text.delta', text: 'delta' },
});

const dir = await mkdtemp(join(tmpdir(), 'dirijen-store-bench-'));
const ctx = createCtx({ quiet: true });
const store = createStore(ctx, { dir });
await store.load();
try {
  const session = benchSession('ses_bench_store');
  store.putSession(session);

  // Append: durable log writes.
  for (let seq = 1; seq <= 200; seq += 1) store.append(item(seq));
  const appendSamples: number[] = [];
  for (let seq = 201; seq <= 5_200; seq += 1) {
    const start = performance.now();
    store.append(item(seq));
    appendSamples.push(performance.now() - start);
  }
  console.log('store append (SLO context: putSession + append p95 < 0.2ms, ceiling < 1ms)');
  report('append', appendSamples);

  // Synchronous putSession: serialize + upsert per call.
  const putSamples: number[] = [];
  for (let i = 0; i < 1_000; i += 1) {
    session.updatedAt = 1_700_000_000_000 + i;
    const start = performance.now();
    store.putSession(session);
    putSamples.push(performance.now() - start);
  }
  report('putSession (sync)', putSamples);

  // Coalesced touches: 100 touches, then one flush; amortized per touch.
  const touchBatchSamples: number[] = [];
  for (let batch = 0; batch < 20; batch += 1) {
    const start = performance.now();
    for (let i = 0; i < 100; i += 1) {
      session.updatedAt = 1_700_000_100_000 + batch * 100 + i;
      store.touchSession(session);
    }
    await store.flush();
    touchBatchSamples.push((performance.now() - start) / 100);
  }
  report('touchSession coalesced (amortized)', touchBatchSamples);
} finally {
  await store.close();
  await rm(dir, { recursive: true, force: true });
}
