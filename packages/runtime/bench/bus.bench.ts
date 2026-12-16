/**
 * Bus throughput at the retained-history bound (20k items), where the old
 * splice-on-every-publish cost lived. Synthetic session ids only.
 * Run with `bun run bench` in packages/runtime.
 */
import { performance } from 'node:perf_hooks';
import { createBus } from '../src/bus.ts';

const RETAINED = 20_000;
const SESSION_COUNT = 8;

const percentile = (sorted: readonly number[], p: number): number => {
  const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, index)] ?? 0;
};

const report = (label: string, samplesUs: number[]): void => {
  const sorted = [...samplesUs].sort((a, b) => a - b);
  console.log(
    `${label}: n=${sorted.length} median=${percentile(sorted, 50).toFixed(3)}us ` +
      `p95=${percentile(sorted, 95).toFixed(3)}us p99=${percentile(sorted, 99).toFixed(3)}us ` +
      `max=${(sorted.at(-1) ?? 0).toFixed(3)}us`,
  );
};

const bus = createBus({ historyLimit: RETAINED });
const publish = (i: number): void => {
  bus.publishAgent({
    sessionId: `ses_bench_${i % SESSION_COUNT}`,
    adapterId: 'synthetic',
    parentSessionId: null,
    event: { type: 'text.delta', text: 'delta' },
  });
};

// Warm up to (and past) the retained bound so the measured ring is wrapping.
for (let i = 0; i < RETAINED + 2_000; i += 1) publish(i);

const publishSamplesUs: number[] = [];
for (let i = 0; i < RETAINED; i += 1) {
  const start = performance.now();
  publish(i);
  publishSamplesUs.push((performance.now() - start) * 1_000);
}
console.log('bus publish at 20k retained (SLO: p99 < 5us, hard ceiling < 15us)');
report('publishAgent', publishSamplesUs);

const historySamplesUs: number[] = [];
const since = bus.lastSeq() - 100;
for (let i = 0; i < 200; i += 1) {
  const start = performance.now();
  bus.history({ sessionId: 'ses_bench_3', since });
  historySamplesUs.push((performance.now() - start) * 1_000);
}
report('history({sessionId,since})', historySamplesUs);

const itemsForSamplesUs: number[] = [];
for (let i = 0; i < 200; i += 1) {
  const start = performance.now();
  bus.itemsFor('ses_bench_3');
  itemsForSamplesUs.push((performance.now() - start) * 1_000);
}
report('itemsFor(session)', itemsForSamplesUs);
console.log(`retained=${bus.items().length} lastSeq=${bus.lastSeq()}`);
bus.close();
