/**
 * Full-stack benchmark runner across all 6 suites (`bun bench/run-all.ts`).
 *
 * Usage:
 *   bun bench/run-all.ts [--out baseline|optimized|report]
 */

import { runBrowserBench } from './browser.bench.ts';
import { runBundleBench } from './bundle.bench.ts';
import { runEnginesBench } from './engines.bench.ts';
import {
  type BenchMetric,
  printSuiteSummary,
  saveBenchReport,
} from './lib/runner.ts';
import { runMemoryBench } from './memory.bench.ts';
import { runServerBench } from './server.bench.ts';
import { runStateSseBench } from './state-sse.bench.ts';

function parseOutFlag(argv: readonly string[]): string {
  const idx = argv.indexOf('--out');
  if (idx >= 0 && argv[idx + 1]) return argv[idx + 1] as string;
  return 'report';
}

export async function runAllSuites(outName = 'report'): Promise<void> {
  const allMetrics: BenchMetric[] = [];

  const suites: Array<{ name: string; run: () => Promise<BenchMetric[]> }> = [
    { name: 'bundle', run: runBundleBench },
    { name: 'server', run: runServerBench },
    { name: 'state-sse', run: runStateSseBench },
    { name: 'engines', run: runEnginesBench },
    { name: 'browser', run: runBrowserBench },
    { name: 'memory', run: runMemoryBench },
  ];

  for (const suite of suites) {
    process.stdout.write(`\nRunning benchmark suite: ${suite.name}...\n`);
    const metrics = await suite.run();
    allMetrics.push(...metrics);
    printSuiteSummary(suite.name, metrics);
  }

  const saved = await saveBenchReport(outName, allMetrics, `Dirijen Web Full Benchmark (${outName})`);
  process.stdout.write(
    `\n=== COMPLETE (${saved.report.summary.ok} ok, ${saved.report.summary.slow} slow) ===\n` +
      `JSON:     ${saved.jsonPath}\n` +
      `Markdown: ${saved.mdPath}\n`,
  );
}

if (import.meta.main) {
  const outName = parseOutFlag(process.argv.slice(2));
  await runAllSuites(outName);
}
