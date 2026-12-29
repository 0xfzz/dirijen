#!/usr/bin/env bun
/**
 * Strict coverage gate: runs `bun test --coverage` per package and fails when
 * any tracked `src/**` file is below the line/function (and branch, when the
 * Bun version reports it) threshold.
 *
 * Usage: bun scripts/coverage-strict.mjs [package ...] [--lines=N] [--funcs=N] [--branches=N]
 * Thresholds default to 100 and may also be set via COVERAGE_LINES /
 * COVERAGE_FUNCS / COVERAGE_BRANCHES. With no package args it covers protocol,
 * platform, harness-kit, runtime, exec, acp, cli, web-sdk and web. `web`
 * runs its test files directly (no pre-build), mirroring its test:coverage
 * flags (`--timeout 60000 --max-concurrency 4`) minus the build step; without
 * those flags its heavier suites time out under coverage instrumentation.
 *
 * The harness adapters (adapter-agy/-claude/-codex/-opencode/-pi) and
 * adapter-example are deliberately not in the default gate: much of their
 * code drives live external processes, so their src coverage cannot reach
 * 100% under `bun test`. Pass them explicitly to measure them, e.g.
 * `bun scripts/coverage-strict.mjs adapter-pi --lines=0 --funcs=0` prints the
 * per-file numbers without failing the run. Packages with no `test/`
 * directory are skipped instead of crashing the run.
 *
 * Note: Bun 1.3's coverage table has no % Branches column; branches are
 * reported as `n/a` and not gated unless the installed Bun emits the column.
 */

import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_PACKAGES = [
  'protocol',
  'platform',
  'harness-kit',
  'runtime',
  'coordination',
  'exec',
  'acp',
  'cli',
  'web-sdk',
  'web',
];

export function parseArgs(argv) {
  const packages = [];
  const thresholds = {
    lines: Number(process.env.COVERAGE_LINES ?? 100),
    funcs: Number(process.env.COVERAGE_FUNCS ?? 100),
    branches: Number(process.env.COVERAGE_BRANCHES ?? 100),
  };
  for (const arg of argv) {
    if (arg.startsWith('--lines=')) thresholds.lines = Number(arg.slice('--lines='.length));
    else if (arg.startsWith('--funcs=')) thresholds.funcs = Number(arg.slice('--funcs='.length));
    else if (arg.startsWith('--branches=')) thresholds.branches = Number(arg.slice('--branches='.length));
    else if (!arg.startsWith('--')) packages.push(arg);
  }
  for (const [metric, threshold] of Object.entries(thresholds)) {
    if (!Number.isFinite(threshold) || threshold < 0 || threshold > 100) {
      throw new Error(`Invalid ${metric} coverage threshold: ${threshold}; expected a number from 0 to 100.`);
    }
  }
  return { packages: packages.length > 0 ? packages : DEFAULT_PACKAGES, thresholds };
}

export function parseCoverageTable(output) {
  const rows = [];
  let columns = null;
  for (const line of output.split('\n')) {
    if (!line.includes('|')) continue;
    const cells = line.split('|').map((cell) => cell.trim());
    if (cells.some((cell) => cell.startsWith('%'))) {
      columns = cells;
      continue;
    }
    if (!columns) continue;
    const file = cells[0];
    if (!file || file.startsWith('-')) continue;
    const valueFor = (name) => {
      const index = columns.indexOf(name);
      if (index === -1) return null;
      const value = Number.parseFloat(cells[index] ?? '');
      return Number.isFinite(value) ? value : null;
    };
    rows.push({
      file,
      funcs: valueFor('% Funcs'),
      lines: valueFor('% Lines'),
      branches: valueFor('% Branches'),
    });
  }
  return rows;
}

export function runPackage(name, thresholds, { root = ROOT, spawn = spawnSync } = {}) {
  const dir = join(root, 'packages', name);
  if (!existsSync(join(dir, 'test'))) {
    console.log(`\n== ${name} ==\n  skipped: no test/ directory`);
    return true;
  }
  const testFiles = readdirSync(join(dir, 'test'))
    .filter((entry) => entry.endsWith('.test.ts'))
    .sort()
    .map((entry) => `test/${entry}`);
  const timeoutMs = Number(process.env.COVERAGE_TIMEOUT_MS ?? 900_000);
  const extraFlags = name === 'web' ? ['--timeout', '60000', '--max-concurrency', '4'] : [];
  const result = spawn('bun', ['test', '--coverage', ...extraFlags, ...testFiles], {
    cwd: dir,
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 64 * 1024 * 1024,
  });
  const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
  const rows = parseCoverageTable(output).filter((row) => row.file !== 'All files');
  const srcRows = rows.filter((row) => row.file.startsWith('src/'));
  const allRow = parseCoverageTable(output).find((row) => row.file === 'All files');

  const failures = [];
  // Passing tests and a telemetry-only report are not evidence of coverage.
  // Fail closed only for this measured command; the documented no-test-dir
  // early return above remains a skip rather than an invented coverage claim.
  if (srcRows.length === 0) {
    failures.push(`coverage produced no src/** coverage rows for ${name}`);
  }
  for (const row of srcRows) {
    if (row.lines === null) failures.push(`${row.file}: missing or invalid line coverage`);
    else if (row.lines < thresholds.lines)
      failures.push(`${row.file}: lines ${row.lines}% < ${thresholds.lines}%`);
    if (row.funcs === null) failures.push(`${row.file}: missing or invalid function coverage`);
    else if (row.funcs < thresholds.funcs)
      failures.push(`${row.file}: funcs ${row.funcs}% < ${thresholds.funcs}%`);
    // Bun currently omits the branch column. Keep that documented metric
    // optional, but never silently emulate it with the unrelated line metric.
    if (row.branches !== null && row.branches < thresholds.branches)
      failures.push(`${row.file}: branches ${row.branches}% < ${thresholds.branches}%`);
  }
  if (result.status !== 0) failures.push(`bun test exited ${result.status ?? 'signal'} for ${name}`);

  const fmt = (value) => (value === null || value === undefined ? 'n/a' : `${value}%`);
  console.log(`\n== ${name} (bun exit ${result.status ?? '?'}) ==`);
  console.log(
    `All files: funcs=${fmt(allRow?.funcs)} lines=${fmt(allRow?.lines)} branches=${fmt(allRow?.branches)} (src files: ${srcRows.length})`,
  );
  const worst = [...srcRows].sort((a, b) => (a.lines ?? 101) - (b.lines ?? 101)).slice(0, 5);
  for (const row of worst)
    console.log(
      `  worst ${row.file}: lines=${fmt(row.lines)} funcs=${fmt(row.funcs)} branches=${fmt(row.branches)}`,
    );
  if (failures.length > 0) {
    console.log(`  BELOW THRESHOLD (${failures.length}):`);
    for (const failure of failures.slice(0, 20)) console.log(`    ${failure}`);
    if (failures.length > 20) console.log(`    ... and ${failures.length - 20} more`);
  } else {
    console.log('  meets thresholds');
  }
  return failures.length === 0;
}

if (import.meta.main) {
  let ok = true;
  try {
    const { packages, thresholds } = parseArgs(process.argv.slice(2));
    console.log(
      `coverage-strict: packages=${packages.join(', ')} lines>=${thresholds.lines} funcs>=${thresholds.funcs} branches>=${thresholds.branches}`,
    );
    for (const name of packages) {
      if (!runPackage(name, thresholds)) ok = false;
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    ok = false;
  }
  console.log(ok ? '\ncoverage-strict: PASS' : '\ncoverage-strict: FAIL');
  process.exit(ok ? 0 : 1);
}
