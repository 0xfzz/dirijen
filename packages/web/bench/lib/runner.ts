/**
 * Shared benchmark runner for `@dirijen/web`.
 *
 * Measures wall-clock latency percentiles (`min`, `p50`, `p95`, `p99`, `max`),
 * throughput (`ops/s`), and GC-settled memory deltas (`rss`, `heapUsed`,
 * `external`), evaluates metrics against optimization triggers, and persists
 * machine-readable JSON + human-readable Markdown summaries under
 * `.artifact/benchmarks/`.
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
export const WEB_ROOT = resolve(HERE, '../..');
export const REPO_ROOT = resolve(WEB_ROOT, '../..');
export const BENCH_ARTIFACT_DIR = resolve(REPO_ROOT, '.artifact/benchmarks');

export type BenchSuiteId =
  | 'bundle'
  | 'server'
  | 'state-sse'
  | 'engines'
  | 'browser'
  | 'memory'
  | 'remote'
  | 'chaos'
  | 'strictness'
  | 'runtime';
export type BenchUnit = 'ms' | 'bytes' | 'kb' | 'mb' | 'ops/s' | 'fps' | 'count' | 'ratio';
export type BenchDirection = 'lower' | 'higher';

export interface LatencyStats {
  readonly iterations: number;
  readonly min: number;
  readonly p50: number;
  readonly p95: number;
  readonly p99: number;
  readonly max: number;
  readonly mean: number;
  readonly totalMs: number;
  readonly opsPerSec: number;
}

export interface MemoryDelta {
  readonly heapDeltaBytes: number;
  readonly rssDeltaBytes: number;
  readonly externalDeltaBytes: number;
  readonly peakHeapUsedBytes: number;
  readonly peakRssBytes: number;
}

export interface BenchBudget {
  /** Upper bound for "lower is better" metrics (breach -> `slow`). */
  readonly max?: number;
  /** Lower bound for "higher is better" metrics (breach -> `slow`). */
  readonly min?: number;
  readonly label?: string;
}

export type BenchStatus = 'ok' | 'slow' | 'telemetry';

export interface BenchMetric {
  readonly id: string;
  readonly suite: BenchSuiteId;
  readonly name: string;
  readonly unit: BenchUnit;
  readonly direction: BenchDirection;
  readonly value: number;
  /** `ok`/`slow` only when a numeric budget gates the metric; unbudgeted metrics are `telemetry` and never counted as passing gates. */
  readonly status: BenchStatus;
  readonly budget?: BenchBudget;
  readonly stats?: LatencyStats;
  readonly memory?: MemoryDelta;
  readonly meta?: Record<string, unknown>;
}

export interface BenchReport {
  readonly generatedAt: string;
  readonly label: string;
  readonly runtime: {
    readonly bunVersion: string;
    readonly platform: string;
    readonly arch: string;
  };
  readonly summary: {
    readonly total: number;
    readonly ok: number;
    readonly slow: number;
    /** Unbudgeted metrics reported for information only (excluded from the ok count). */
    readonly telemetry: number;
  };
  readonly metrics: readonly BenchMetric[];
}

export interface MeasureOptions {
  readonly suite: BenchSuiteId;
  readonly id: string;
  readonly name: string;
  readonly warmup?: number;
  readonly iterations?: number;
  readonly budget?: BenchBudget;
  readonly trackMemory?: boolean;
  readonly unit?: BenchUnit;
  readonly meta?: Record<string, unknown>;
}

export function forceGc(): void {
  const bunRuntime = (globalThis as { Bun?: { gc?: (sync?: boolean) => void } }).Bun;
  if (bunRuntime?.gc) {
    bunRuntime.gc(true);
    return;
  }
  const gc = (globalThis as { gc?: () => void }).gc;
  if (typeof gc === 'function') gc();
}

export function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

export function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

export function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx] ?? 0;
}

export function computeLatencyStats(samples: readonly number[], totalMsOverride?: number): LatencyStats {
  const sorted = [...samples].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  const totalMs = totalMsOverride ?? sum;
  const iterations = sorted.length;
  const mean = iterations > 0 ? sum / iterations : 0;
  const opsPerSec = totalMs > 0 ? (iterations / totalMs) * 1000 : 0;
  return {
    iterations,
    min: round4(sorted[0] ?? 0),
    p50: round4(percentile(sorted, 50)),
    p95: round4(percentile(sorted, 95)),
    p99: round4(percentile(sorted, 99)),
    max: round4(sorted[sorted.length - 1] ?? 0),
    mean: round4(mean),
    totalMs: round2(totalMs),
    opsPerSec: round2(opsPerSec),
  };
}

export function evaluateBudget(
  value: number,
  direction: BenchDirection,
  budget?: BenchBudget,
): BenchStatus {
  // Non-finite evidence is invalid rather than harmless telemetry. A finite
  // metric with no numeric bound is reported for information and excluded from
  // pass counts; an empty gated selection must never be reported as all-green.
  if (!Number.isFinite(value)) return 'slow';
  if (!budget || (budget.max === undefined && budget.min === undefined)) return 'telemetry';
  const boundIsInvalid =
    (budget.max !== undefined && !Number.isFinite(budget.max)) ||
    (budget.min !== undefined && !Number.isFinite(budget.min));
  if (boundIsInvalid) return 'slow';
  if (direction === 'lower' && budget.max !== undefined && value > budget.max) return 'slow';
  if (direction === 'higher' && budget.min !== undefined && value < budget.min) return 'slow';
  return 'ok';
}

export function makeMetric(input: {
  readonly id: string;
  readonly suite: BenchSuiteId;
  readonly name: string;
  readonly unit: BenchUnit;
  readonly direction?: BenchDirection;
  readonly value: number;
  readonly budget?: BenchBudget;
  readonly stats?: LatencyStats;
  readonly memory?: MemoryDelta;
  readonly meta?: Record<string, unknown>;
}): BenchMetric {
  const direction = input.direction ?? (input.unit === 'ops/s' || input.unit === 'fps' ? 'higher' : 'lower');
  const status = evaluateBudget(input.value, direction, input.budget);
  return {
    id: input.id,
    suite: input.suite,
    name: input.name,
    unit: input.unit,
    direction,
    value: round4(input.value),
    status,
    ...(input.budget ? { budget: input.budget } : {}),
    ...(input.stats ? { stats: input.stats } : {}),
    ...(input.memory ? { memory: input.memory } : {}),
    ...(input.meta ? { meta: input.meta } : {}),
  };
}

/** Measure a synchronous or asynchronous micro/macro operation using p95 latency as primary scalar. */
export async function measureLatency(
  opts: MeasureOptions,
  fn: (iteration: number, isWarmup: boolean) => void | Promise<void>,
): Promise<BenchMetric> {
  const warmup = opts.warmup ?? 10;
  const iterations = opts.iterations ?? 100;

  for (let i = 0; i < warmup; i += 1) {
    await fn(i, true);
  }

  let baseMem: NodeJS.MemoryUsage | undefined;
  let peakHeap = 0;
  let peakRss = 0;
  if (opts.trackMemory) {
    forceGc();
    baseMem = process.memoryUsage();
    peakHeap = baseMem.heapUsed;
    peakRss = baseMem.rss;
  }

  const samples: number[] = new Array(iterations);
  const overallStart = performance.now();
  for (let i = 0; i < iterations; i += 1) {
    const t0 = performance.now();
    await fn(i, false);
    const t1 = performance.now();
    samples[i] = t1 - t0;
    if (opts.trackMemory && (i & 15) === 15) {
      const m = process.memoryUsage();
      if (m.heapUsed > peakHeap) peakHeap = m.heapUsed;
      if (m.rss > peakRss) peakRss = m.rss;
    }
  }
  const overallMs = performance.now() - overallStart;

  let memory: MemoryDelta | undefined;
  if (opts.trackMemory && baseMem) {
    forceGc();
    const after = process.memoryUsage();
    memory = {
      heapDeltaBytes: after.heapUsed - baseMem.heapUsed,
      rssDeltaBytes: after.rss - baseMem.rss,
      externalDeltaBytes: after.external - baseMem.external,
      peakHeapUsedBytes: Math.max(peakHeap, after.heapUsed),
      peakRssBytes: Math.max(peakRss, after.rss),
    };
  }

  const stats = computeLatencyStats(samples, overallMs);
  return makeMetric({
    id: opts.id,
    suite: opts.suite,
    name: opts.name,
    unit: opts.unit ?? 'ms',
    direction: 'lower',
    value: stats.p95,
    ...(opts.budget !== undefined ? { budget: opts.budget } : {}),
    stats,
    ...(memory !== undefined ? { memory } : {}),
    ...(opts.meta !== undefined ? { meta: opts.meta } : {}),
  });
}

/** Measure event loop lag over `durationMs` at 10ms intervals while `workload` executes. */
export async function measureWithEventLoopLag<T>(
  workload: () => Promise<T>,
  intervalMs = 5,
): Promise<{ readonly result: T; readonly elapsedMs: number; readonly lagStats: LatencyStats }> {
  const lagSamples: number[] = [];
  let expected = performance.now() + intervalMs;
  const timer = setInterval(() => {
    const now = performance.now();
    lagSamples.push(Math.max(0, now - expected));
    expected = now + intervalMs;
  }, intervalMs);

  const started = performance.now();
  try {
    const result = await workload();
    const elapsedMs = performance.now() - started;
    clearInterval(timer);
    return {
      result,
      elapsedMs,
      lagStats: computeLatencyStats(lagSamples),
    };
  } catch (err) {
    clearInterval(timer);
    throw err;
  }
}

export function buildReport(label: string, metrics: readonly BenchMetric[]): BenchReport {
  let ok = 0;
  let slow = 0;
  let telemetry = 0;
  for (const metric of metrics) {
    if (metric.status === 'slow') slow += 1;
    else if (metric.status === 'telemetry') telemetry += 1;
    else ok += 1;
  }
  const bunVersion = (globalThis as { Bun?: { version?: string } }).Bun?.version ?? 'unknown';
  return {
    generatedAt: new Date().toISOString(),
    label,
    runtime: {
      bunVersion,
      platform: process.platform,
      arch: process.arch,
    },
    summary: { total: metrics.length, ok, slow, telemetry },
    metrics,
  };
}

function formatBudget(metric: BenchMetric): string {
  if (!metric.budget) return 'telemetry';
  if (metric.budget.max !== undefined) return `<= ${metric.budget.max} ${metric.unit}`;
  if (metric.budget.min !== undefined) return `>= ${metric.budget.min} ${metric.unit}`;
  return metric.budget.label ?? '-';
}

export function formatReportMarkdown(report: BenchReport): string {
  const lines: string[] = [
    `# Benchmark Report: ${report.label}`,
    '',
    `- **Generated:** ${report.generatedAt}`,
    `- **Runtime:** Bun ${report.runtime.bunVersion} (${report.runtime.platform}/${report.runtime.arch})`,
    `- **Summary:** ${report.summary.ok} ok, ${report.summary.slow} slow, ${report.summary.telemetry} telemetry (${report.summary.total} total)`,
    '',
    '| Suite | Metric | Value | Unit | p50 | p95 | max | Budget | Status |',
    '|---|---|---:|---|---:|---:|---:|---|---|',
  ];

  for (const m of report.metrics) {
    const p50 = m.stats ? String(m.stats.p50) : '-';
    const p95 = m.stats ? String(m.stats.p95) : '-';
    const max = m.stats ? String(m.stats.max) : '-';
    const statusBadge = m.status === 'slow' ? 'SLOW' : m.status === 'telemetry' ? 'telemetry' : 'ok';
    lines.push(
      `| ${m.suite} | ${m.name} | ${m.value} | ${m.unit} | ${p50} | ${p95} | ${max} | ${formatBudget(m)} | ${statusBadge} |`,
    );
  }

  lines.push('');
  return lines.join('\n');
}

/** True when the argv asks for hard-gate semantics (`--gate`). */
export function gateRequested(argv: readonly string[] = process.argv.slice(2)): boolean {
  return argv.includes('--gate');
}

/** Exit-code gate: 1 for invalid/breached metrics or an empty gated selection. */
export function gateExitCode(metrics: readonly BenchMetric[]): 0 | 1 {
  let gated = 0;
  for (const metric of metrics) {
    if (!Number.isFinite(metric.value)) return 1;
    const budget = metric.budget;
    const isGated = budget !== undefined && (budget.max !== undefined || budget.min !== undefined);
    if (!isGated) continue;
    gated += 1;
    if (
      metric.status !== 'ok' ||
      !Number.isFinite(metric.value) ||
      (budget.max !== undefined && !Number.isFinite(budget.max)) ||
      (budget.min !== undefined && !Number.isFinite(budget.min))
    ) {
      return 1;
    }
  }
  // Missing measurement data is not a successful gate. Unbudgeted metrics may
  // accompany the selection, but cannot be the only evidence that it passed.
  return gated > 0 ? 0 : 1;
}

export function printSuiteSummary(suite: string, metrics: readonly BenchMetric[]): void {
  process.stdout.write(`\n=== [${suite}] ===\n`);
  for (const m of metrics) {
    const badge = m.status === 'slow' ? 'SLOW' : m.status === 'telemetry' ? ' TEL ' : ' OK ';
    const extra = m.stats ? ` (p50=${m.stats.p50} p95=${m.stats.p95} max=${m.stats.max})` : '';
    process.stdout.write(`  [${badge}] ${m.name}: ${m.value} ${m.unit}${extra}\n`);
  }
}

export async function saveBenchReport(
  name: string,
  metrics: readonly BenchMetric[],
  label = name,
): Promise<{ readonly jsonPath: string; readonly mdPath: string; readonly report: BenchReport }> {
  await mkdir(BENCH_ARTIFACT_DIR, { recursive: true });
  const report = buildReport(label, metrics);
  const jsonPath = resolve(BENCH_ARTIFACT_DIR, `${name}.json`);
  const mdPath = resolve(BENCH_ARTIFACT_DIR, `${name}.md`);
  await writeFile(jsonPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  await writeFile(mdPath, formatReportMarkdown(report), 'utf8');
  return { jsonPath, mdPath, report };
}

export async function loadBenchReport(nameOrPath: string): Promise<BenchReport> {
  const path = nameOrPath.endsWith('.json') ? resolve(nameOrPath) : resolve(BENCH_ARTIFACT_DIR, `${nameOrPath}.json`);
  const raw = await readFile(path, 'utf8');
  return JSON.parse(raw) as BenchReport;
}
