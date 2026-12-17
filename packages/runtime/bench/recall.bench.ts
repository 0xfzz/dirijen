/**
 * Recall views: compile, lower (brief/adaptive/transposed), and resolve a
 * pointer over a synthetic multi-message transcript. Synthetic ids only.
 */
import { performance } from 'node:perf_hooks';
import type { Block, Message } from '@dirijen/protocol';
import { compileTranscript, resolveCompiledPointer } from '../src/views/compiler.ts';
import { buildSessionView, invalidateCompiledViews } from '../src/views/compiler.ts';

const SESSION = 'ses_bench_recall';
const messages: Message[] = [];
for (let index = 0; index < 400; index += 1) {
  const blocks: Block[] =
    index % 3 === 0
      ? [{ type: 'text', text: `user question ${index} about token refresh single-flight` }]
      : [
          { type: 'thinking', text: `reasoning ${index} about retries` },
          { type: 'text', text: `answer ${index} switched to single-flight promise` },
        ];
  messages.push({
    id: `m_${index}`,
    sessionId: SESSION,
    seq: index + 1,
    at: 1_700_000_000_000 + index,
    role: index % 3 === 0 ? 'user' : 'assistant',
    blocks,
  });
}

const report = (label: string, samples: number[]): void => {
  const sorted = [...samples].sort((a, b) => a - b);
  const p95 = sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)] ?? 0;
  const median = sorted[Math.floor(sorted.length / 2)] ?? 0;
  console.log(`${label}: median=${median.toFixed(3)}ms p95=${p95.toFixed(3)}ms`);
};

invalidateCompiledViews();
const compileSamples: number[] = [];
for (let run = 0; run < 20; run += 1) {
  invalidateCompiledViews();
  const start = performance.now();
  compileTranscript({
    sessionId: SESSION,
    messages,
    projectionHeadSeq: run,
    source: 'dirijen-log',
  });
  compileSamples.push(performance.now() - start);
}
report('compileTranscript cold (400 messages)', compileSamples);

const compiled = compileTranscript({
  sessionId: SESSION,
  messages,
  projectionHeadSeq: 99,
  source: 'dirijen-log',
});
const lowerSamples: number[] = [];
for (let run = 0; run < 100; run += 1) {
  const start = performance.now();
  buildSessionView(compiled, { view: 'adaptive', query: 'single-flight token' });
  lowerSamples.push(performance.now() - start);
}
report('adaptive lowering', lowerSamples);

const pointerSamples: number[] = [];
for (let run = 0; run < 200; run += 1) {
  const start = performance.now();
  resolveCompiledPointer(compiled, { sessionId: SESSION, startLine: 10, endLine: 80 });
  pointerSamples.push(performance.now() - start);
}
report('resolve pointer slice', pointerSamples);
