/**
 * Compare two saved benchmark JSON reports (`baseline` vs `optimized`) and emit
 * a Markdown table under `.artifact/benchmarks/comparison.md`.
 *
 * Usage:
 *   bun bench/compare.ts baseline optimized
 */

import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { BENCH_ARTIFACT_DIR, type BenchMetric, loadBenchReport, round2 } from './lib/runner.ts';

function deltaPct(base: BenchMetric, next: BenchMetric): string {
  if (base.value === 0) return next.value === 0 ? '0.0%' : 'n/a';
  const rawPct = ((next.value - base.value) / Math.abs(base.value)) * 100;
  const sign = rawPct > 0 ? '+' : '';
  return `${sign}${round2(rawPct)}%`;
}

export async function compareReports(baseName: string, afterName: string): Promise<string> {
  const baseline = await loadBenchReport(baseName);
  const after = await loadBenchReport(afterName);

  const afterMap = new Map(after.metrics.map((m) => [m.id, m]));
  const lines: string[] = [
    `# Benchmark Comparison: ${baseline.label} -> ${after.label}`,
    '',
    `- **Baseline slow metrics:** ${baseline.summary.slow}/${baseline.summary.total}`,
    `- **After slow metrics:** ${after.summary.slow}/${after.summary.total}`,
    '',
    '| Suite | Metric | Baseline | After | Change | Unit | After Status |',
    '|---|---|---:|---:|---:|---|---|',
  ];

  for (const baseMetric of baseline.metrics) {
    const nextMetric = afterMap.get(baseMetric.id);
    if (!nextMetric) continue;
    const status = nextMetric.status === 'slow' ? 'SLOW' : nextMetric.status === 'telemetry' ? 'telemetry' : 'ok';
    lines.push(
      `| ${baseMetric.suite} | ${baseMetric.name} | ${baseMetric.value} | ${nextMetric.value} | ${deltaPct(baseMetric, nextMetric)} | ${baseMetric.unit} | ${status} |`,
    );
  }

  lines.push('');
  const markdown = lines.join('\n');
  const outPath = resolve(BENCH_ARTIFACT_DIR, 'comparison.md');
  await writeFile(outPath, markdown, 'utf8');
  return outPath;
}

if (import.meta.main) {
  const [baseArg = 'baseline', afterArg = 'optimized'] = process.argv.slice(2);
  const outPath = await compareReports(baseArg, afterArg);
  process.stdout.write(`Comparison written -> ${outPath}\n`);
}
