/**
 * Full-stack benchmark runner across all suites (`bun bench/run-all.ts`).
 *
 * Usage:
 *   bun bench/run-all.ts [--out baseline|optimized|report] [--gate]
 *
 * `--gate` exits non-zero when any metric breaches its hard budget.
 */

import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { runBrowserBench } from './browser.bench.ts';
import { runBundleBench } from './bundle.bench.ts';
import { runChaosBench } from './chaos.bench.ts';
import { runEnginesBench } from './engines.bench.ts';
import {
  type BenchMetric,
  gateExitCode,
  gateRequested,
  makeMetric,
  printSuiteSummary,
  round2,
  saveBenchReport,
  WEB_ROOT,
} from './lib/runner.ts';
import { runMemoryBench } from './memory.bench.ts';
import { runRemoteBench } from './remote.bench.ts';
import { runServerBench } from './server.bench.ts';
import { runStateSseBench } from './state-sse.bench.ts';

interface SpawnOutcome {
  readonly code: number;
  readonly elapsedMs: number;
  readonly stdoutTail: string;
}

function spawnCapture(command: string, args: readonly string[], cwd: string): Promise<SpawnOutcome> {
  return new Promise((resolve, reject) => {
    const started = performance.now();
    const child = spawn(command, [...args], { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let tail = '';
    child.stdout.on('data', (chunk: Buffer) => {
      tail = (tail + String(chunk)).slice(-4000);
    });
    child.stderr.on('data', (chunk: Buffer) => {
      tail = (tail + String(chunk)).slice(-4000);
    });
    child.once('error', reject);
    child.once('exit', (code) => {
      resolve({ code: code ?? -1, elapsedMs: performance.now() - started, stdoutTail: tail });
    });
  });
}

/**
 * Runtime/packages suite: the `@dirijen/runtime` benches (bus, transcript,
 * store — package-local scripts with their own printed reports) run as a
 * subprocess and gate on exit code, plus a CLI cold-start measurement.
 * Adapter NDJSON throughput remains package-local (fixture controller in
 * `bench/lib/fixtures.ts`); see the final report's coverage notes.
 */
async function runRuntimeSuite(): Promise<BenchMetric[]> {
  const runtimeDir = join(WEB_ROOT, '..', 'runtime');
  const benchRun = await spawnCapture('bun', ['run', 'bench'], runtimeDir);
  const cliRun = await spawnCapture('bun', [join(WEB_ROOT, '..', 'cli', 'src', 'cli.ts'), '--help'], WEB_ROOT);
  return [
    makeMetric({
      suite: 'runtime',
      id: 'runtime.bench_suite_ok',
      name: 'Runtime bench suite (bus/transcript/store) exits cleanly (1=yes)',
      unit: 'count',
      direction: 'higher',
      value: benchRun.code === 0 ? 1 : 0,
      budget: { min: 1, label: 'runtime bench suite must pass' },
      meta: { elapsedMs: round2(benchRun.elapsedMs), stdoutTail: benchRun.stdoutTail.slice(-1500) },
    }),
    makeMetric({
      suite: 'runtime',
      id: 'runtime.cli_cold_start_help_ms',
      name: 'CLI cold start: dirijen --help wall time',
      unit: 'ms',
      direction: 'lower',
      value: round2(cliRun.elapsedMs),
      budget: { max: 250, label: '<= 250 ms (plan hard-fail; target <= 100 ms)' },
      meta: { exitCode: cliRun.code },
    }),
  ];
}

function parseOutFlag(argv: readonly string[]): string {
  const idx = argv.indexOf('--out');
  if (idx >= 0 && argv[idx + 1]) return argv[idx + 1] as string;
  return 'report';
}

export async function runAllSuites(outName = 'report'): Promise<BenchMetric[]> {
  const allMetrics: BenchMetric[] = [];

  const suites: Array<{ name: string; run: () => Promise<BenchMetric[]> }> = [
    { name: 'bundle', run: runBundleBench },
    { name: 'server', run: runServerBench },
    { name: 'state-sse', run: runStateSseBench },
    { name: 'engines', run: runEnginesBench },
    { name: 'remote', run: runRemoteBench },
    { name: 'chaos', run: runChaosBench },
    { name: 'browser', run: runBrowserBench },
    { name: 'memory', run: runMemoryBench },
    { name: 'runtime', run: runRuntimeSuite },
  ];

  for (const suite of suites) {
    process.stdout.write(`\nRunning benchmark suite: ${suite.name}...\n`);
    const metrics = await suite.run();
    allMetrics.push(...metrics);
    printSuiteSummary(suite.name, metrics);
  }

  const saved = await saveBenchReport(outName, allMetrics, `Dirijen Web Full Benchmark (${outName})`);
  process.stdout.write(
    `\n=== COMPLETE (${saved.report.summary.ok} ok, ${saved.report.summary.slow} slow, ${saved.report.summary.telemetry} telemetry) ===\n` +
      `JSON:     ${saved.jsonPath}\n` +
      `Markdown: ${saved.mdPath}\n`,
  );
  return allMetrics;
}

if (import.meta.main) {
  const outName = parseOutFlag(process.argv.slice(2));
  const metrics = await runAllSuites(outName);
  if (gateRequested()) process.exit(gateExitCode(metrics));
}
