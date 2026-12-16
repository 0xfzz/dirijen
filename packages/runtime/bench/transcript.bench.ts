/**
 * Transcript projection: cold `project()` over the whole log versus an
 * incremental projector advanced by a single delta (the `sessions.messages()`
 * hot path after the cache). Synthetic ids only.
 * Run with `bun run bench` in packages/runtime.
 */
import { performance } from 'node:perf_hooks';
import type { StreamItem } from '@dirijen/protocol';
import { createProjector, project } from '../src/transcript.ts';

const TOTAL = 20_000;
const SESSION = 'ses_bench_transcript';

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

const items: StreamItem[] = [
  {
    stream: 'runtime',
    seq: 1,
    at: 1_700_000_000_000,
    sessionId: SESSION,
    event: { type: 'prompt.submitted', sessionId: SESSION, turnId: 'turn_bench_1', text: 'bench prompt' },
  },
];
for (let seq = 2; seq <= TOTAL; seq += 1) {
  items.push({
    stream: 'agent',
    seq,
    at: 1_700_000_000_000 + seq,
    sessionId: SESSION,
    adapterId: 'synthetic',
    parentSessionId: null,
    turnId: 'turn_bench_1',
    event: { type: 'text.delta', text: 'x' },
  });
}

// Cold: project the full log from scratch, every read.
for (let i = 0; i < 3; i += 1) project(items);
const coldSamples: number[] = [];
for (let i = 0; i < 30; i += 1) {
  const start = performance.now();
  project(items);
  coldSamples.push(performance.now() - start);
}
console.log(`transcript cold project() over ${TOTAL} items`);
report('cold project', coldSamples);

// Incremental: projector already caught up; each read applies one new delta.
const projector = createProjector();
for (const item of items) projector.apply(item);
for (let i = 0; i < 20; i += 1) {
  projector.apply({
    stream: 'agent',
    seq: TOTAL + 1 + i,
    at: 1_700_000_000_000 + TOTAL + i,
    sessionId: SESSION,
    adapterId: 'synthetic',
    parentSessionId: null,
    turnId: 'turn_bench_1',
    event: { type: 'text.delta', text: 'y' },
  });
  projector.messages();
}
const incrementalSamples: number[] = [];
for (let i = 0; i < 200; i += 1) {
  const start = performance.now();
  projector.apply({
    stream: 'agent',
    seq: TOTAL + 100 + i,
    at: 1_700_000_000_000 + TOTAL + i,
    sessionId: SESSION,
    adapterId: 'synthetic',
    parentSessionId: null,
    turnId: 'turn_bench_1',
    event: { type: 'text.delta', text: 'z' },
  });
  projector.messages();
  incrementalSamples.push(performance.now() - start);
}
console.log('transcript incremental: 1 delta + messages() (SLO: p95 < 0.1ms, hard ceiling < 0.5ms)');
report('incremental', incrementalSamples);
