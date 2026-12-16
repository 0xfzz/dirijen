/**
 * Suite 4 — Client Pure-Compute Engines (`bun bench/engines.bench.ts`).
 *
 * Benchmarks `fold.ts`, `lexMarkdown`, `highlight.ts`, `diff.ts`/`patch-parser.ts`,
 * `file-change-parser.ts` + `partial-json.ts`, `csv.ts`, `code-preview-perf.ts`,
 * and `@dirijen/web-sdk` Display IR translator registry throughput.
 */

import type { StreamItem } from '@dirijen/web-sdk';
import { createDisplayAdapter } from '@dirijen/web-sdk/display';
import {
  analyzeCodeText,
  findMatchingLines,
  splitTextLines,
} from '../src/client/files/code-preview-perf.ts';
import { changedSpanBetween, parseGitPatches } from '../src/client/git/patch-parser.ts';
import { parseCsvRows } from '../src/client/lib/engines/csv.ts';
import { diffEngine } from '../src/client/lib/engines/diff.ts';
import { tokenizeHighlightLine } from '../src/client/lib/engines/highlight.ts';
import { lexMarkdown } from '../src/client/lib/engines/markdown.ts';
import { createFolder } from '../src/client/thread/fold.ts';
import { asRecord } from '../src/client/transcript/change-extractors/partial-json.ts';
import { extractFileChangesFromToolCall } from '../src/client/transcript/file-change-parser.ts';
import {
  buildSyntheticMessages,
  generateCodeText,
  generateCsv,
  generateMarkdownDoc,
  generateUnifiedPatch,
} from './lib/fixtures.ts';
import {
  type BenchMetric,
  measureLatency,
  printSuiteSummary,
  round2,
  saveBenchReport,
  makeMetric,
} from './lib/runner.ts';

export async function runEnginesBench(): Promise<BenchMetric[]> {
  const metrics: BenchMetric[] = [];

  // 1. Live fold: 200-message seed + 10,000 deltas + messages()
  const seed200 = buildSyntheticMessages('fold_sess', 200, 1);
  const baseSeq = (seed200.at(-1)?.seq ?? 400) + 1;

  metrics.push(
    await measureLatency(
      {
        suite: 'engines',
        id: 'engines.fold_apply_200msg_ms',
        name: 'fold.apply() + messages() @ 200 messages (per delta)',
        warmup: 200,
        iterations: 2000,
        trackMemory: true,
        budget: { max: 0.2, label: '<= 0.2 ms p95' },
      },
      (() => {
        const folder = createFolder(seed200);
        let seq = baseSeq;
        return (i: number) => {
          const item: StreamItem = {
            stream: 'agent',
            adapterId: 'demo',
            parentSessionId: null,
            sessionId: 'fold_sess',
            turnId: 'turn_live',
            seq: seq++,
            at: 1_750_000_100_000 + i,
            event: { type: 'text.delta', text: `tok_${i} ` },
          };
          folder.apply(item);
          folder.messages();
        };
      })(),
    ),
  );

  const burstFolder = createFolder(seed200);
  const burstStart = performance.now();
  for (let i = 0; i < 10_000; i += 1) {
    burstFolder.apply({
      stream: 'agent',
      adapterId: 'demo',
      parentSessionId: null,
      sessionId: 'fold_sess',
      turnId: 'turn_live',
      seq: baseSeq + i,
      at: 1_750_000_200_000 + i,
      event:
        i % 50 === 49
          ? {
              type: 'tool.call',
              id: `t_${Math.floor(i / 50)}`,
              name: 'Edit',
              title: 'Edit file',
              kind: 'edit',
            }
          : i % 10 === 9
            ? { type: 'thinking.delta', text: 'reasoning...' }
            : { type: 'text.delta', text: `word_${i} ` },
    });
  }
  const fold10kMs = performance.now() - burstStart;
  metrics.push(
    makeMetric({
      suite: 'engines',
      id: 'engines.fold_10k_burst_ms',
      name: 'fold.apply() 10,000 mixed deltas burst',
      unit: 'ms',
      value: round2(fold10kMs),
      budget: { max: 50, label: '<= 50 ms amended regression guard (no §4 numeric target)' },
    }),
  );

  // 2. Markdown lexing (1 KB, 20 KB, 100 KB)
  const md1 = generateMarkdownDoc(1);
  const md20 = generateMarkdownDoc(20);
  const md100 = generateMarkdownDoc(100);

  metrics.push(
    await measureLatency(
      {
        suite: 'engines',
        id: 'engines.markdown_1kb_ms',
        name: 'lexMarkdown(1 KB doc)',
        warmup: 20,
        iterations: 400,
        budget: { max: 5, label: '<= 5 ms p95 amended regression guard (no §4 numeric target)' },
      },
      () => {
        lexMarkdown(md1);
      },
    ),
    await measureLatency(
      {
        suite: 'engines',
        id: 'engines.markdown_20kb_ms',
        name: 'lexMarkdown(20 KB doc)',
        warmup: 10,
        iterations: 100,
        budget: { max: 5, label: '<= 5 ms p95' },
      },
      () => {
        lexMarkdown(md20);
      },
    ),
    await measureLatency(
      {
        suite: 'engines',
        id: 'engines.markdown_100kb_ms',
        name: 'lexMarkdown(100 KB doc)',
        warmup: 5,
        iterations: 30,
        budget: { max: 20, label: '<= 20 ms p95 amended regression guard (no §4 numeric target)' },
      },
      () => {
        lexMarkdown(md100);
      },
    ),
  );

  // 3. Syntax highlighting (200 lines & 5,000 lines TS)
  const code200 = generateCodeText(200).split('\n');
  const code5k = generateCodeText(5000).split('\n');

  metrics.push(
    await measureLatency(
      {
        suite: 'engines',
        id: 'engines.highlight_200lines_ms',
        name: 'tokenizeHighlightLine × 200 TS lines',
        warmup: 5,
        iterations: 60,
        budget: { max: 20, label: '<= 20 ms p95 amended regression guard (no §4 numeric target)' },
      },
      () => {
        for (const line of code200) tokenizeHighlightLine(line, 'ts');
      },
    ),
    await measureLatency(
      {
        suite: 'engines',
        id: 'engines.highlight_5klines_ms',
        name: 'tokenizeHighlightLine × 5,000 TS lines',
        warmup: 2,
        iterations: 10,
        budget: { max: 60, label: '<= 60 ms p95' },
      },
      () => {
        for (const line of code5k) tokenizeHighlightLine(line, 'ts');
      },
    ),
  );

  // 4. Unified patch parsing & line diffing (5,000 lines)
  const patch5k = generateUnifiedPatch(5000, 25);
  const old500 = generateCodeText(500);
  const new500 = old500.replace(/const v_(\d+) =/g, (_, n) =>
    Number(n) % 5 === 0 ? `let updated_${n} =` : `const v_${n} =`,
  );

  metrics.push(
    await measureLatency(
      {
        suite: 'engines',
        id: 'engines.patch_parser_5k_ms',
        name: 'parseGitPatches(5,000-line multi-file patch)',
        warmup: 3,
        iterations: 30,
        budget: { max: 20, label: '<= 20 ms p95' },
      },
      () => {
        parseGitPatches(patch5k);
        changedSpanBetween('  const oldValue = compute(a, b, c);', '  const newValue = compute(a, b, d);');
      },
    ),
    await measureLatency(
      {
        suite: 'engines',
        id: 'engines.diff_compute_500lines_ms',
        name: 'diffEngine.computeLineDiff(500 lines)',
        warmup: 5,
        iterations: 50,
        budget: { max: 20, label: '<= 20 ms p95 amended regression guard (no §4 numeric target)' },
      },
      () => {
        diffEngine.computeLineDiff(old500, new500, 1);
      },
    ),
  );

  // 5. Partial JSON streaming recovery & file change extraction (2,000 chunks)
  const fullJsonPayload = JSON.stringify({
    file_path: '/workspace/src/engine.ts',
    old_string: 'const timeout = 1000;\n'.repeat(10),
    new_string: 'const timeout = 2000;\n'.repeat(10),
  });
  const step = Math.max(1, Math.floor(fullJsonPayload.length / 40));
  const partialChunks: string[] = [];
  for (let cut = step; cut < fullJsonPayload.length; cut += step) {
    partialChunks.push(fullJsonPayload.slice(0, cut));
  }

  metrics.push(
    await measureLatency(
      {
        suite: 'engines',
        id: 'engines.partial_json_2k_ms',
        name: 'Partial JSON + extractFileChangesFromToolCall (2,000 chunks)',
        warmup: 3,
        iterations: 20,
        budget: { max: 100, label: '<= 100 ms p95 amended regression guard (no §4 numeric target)' },
      },
      () => {
        for (let i = 0; i < 2000; i += 1) {
          const raw = partialChunks[i % partialChunks.length] ?? fullJsonPayload;
          asRecord(raw, 0, true);
          if ((i & 7) === 7) {
            extractFileChangesFromToolCall({
              type: 'tool_call',
              id: `tc_${i}`,
              name: 'Edit',
              title: 'Edit file',
              kind: 'edit',
              status: 'in_progress',
              input: raw,
            });
          }
        }
      },
    ),
  );

  // 6. CSV parser (50,000 rows)
  const csv50k = generateCsv(50_000);
  metrics.push(
    await measureLatency(
      {
        suite: 'engines',
        id: 'engines.csv_50k_rows_ms',
        name: 'parseCsvRows(50,000 rows)',
        warmup: 1,
        iterations: 8,
        budget: { max: 200, label: '<= 200 ms p95 amended regression guard (no §4 numeric target)' },
      },
      () => {
        parseCsvRows(csv50k);
      },
    ),
  );

  // 7. Code preview perf (100k lines split, analyze, find)
  const code100k = generateCodeText(100_000);
  const split100k = splitTextLines(code100k);

  metrics.push(
    await measureLatency(
      {
        suite: 'engines',
        id: 'engines.code_preview_split_analyze_100k_ms',
        name: 'splitTextLines + analyzeCodeText (100k lines)',
        warmup: 2,
        iterations: 15,
        budget: { max: 35, label: '<= 35 ms p95' },
      },
      () => {
        const lines = splitTextLines(code100k);
        analyzeCodeText(code100k, lines);
      },
    ),
    await measureLatency(
      {
        suite: 'engines',
        id: 'engines.code_preview_find_100k_ms',
        name: 'findMatchingLines (100k lines)',
        warmup: 2,
        iterations: 20,
        budget: { max: 30, label: '<= 30 ms p95' },
      },
      () => {
        findMatchingLines(split100k, 'handler_50');
      },
    ),
  );

  // 8. Display IR adapter lookup throughput
  const displayAdapter = createDisplayAdapter(
    Array.from({ length: 12 }, (_, idx) => ({
      id: `translator-${idx}`,
      pluginId: `plugin-${idx}`,
      priority: idx * 10,
      domains: ['transcript.block'] as const,
      translate(input, next) {
        if (idx === 11) {
          return {
            id: input.id,
            sourcePluginId: `plugin-${idx}`,
            title: input.kind,
            body: {
              type: 'card',
              title: input.kind,
              children: [{ type: 'text', text: 'bench' }],
            },
          };
        }
        return next();
      },
    })),
  );

  metrics.push(
    await measureLatency(
      {
        suite: 'engines',
        id: 'engines.display_adapter_translate_10k_ms',
        name: 'DisplayAdapter.translate() × 10,000 calls (12 translators)',
        warmup: 3,
        iterations: 30,
        budget: { max: 25, label: '<= 25 ms p95' },
      },
      () => {
        for (let i = 0; i < 10_000; i += 1) {
          displayAdapter.translate({
            id: `inp_${i}`,
            domain: 'transcript.block',
            kind: 'tool_call',
            surface: 'transcript',
            payload: {},
            context: { compact: false },
          });
        }
      },
    ),
  );

  return metrics;
}

if (import.meta.main) {
  const metrics = await runEnginesBench();
  printSuiteSummary('engines', metrics);
  const saved = await saveBenchReport('engines', metrics, 'Suite 4: Client Pure-Compute Engines');
  process.stdout.write(`Saved report -> ${saved.jsonPath}\n`);
}
