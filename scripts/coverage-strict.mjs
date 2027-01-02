#!/usr/bin/env bun
/**
 * Coverage floor gate: runs `bun test --coverage` per package and fails when the
 * package's average line or function coverage over its `src/**` files drops
 * below the floor recorded in `scripts/coverage-baseline.json`.
 *
 * Usage: bun scripts/coverage-strict.mjs [package ...] [--write-baseline]
 *
 * With no package args it covers protocol, platform, harness-kit, runtime,
 * coordination, exec, acp, cli, web-sdk and web. `web` runs its test files
 * directly, so build it first; it uses the same `--timeout 60000
 * --max-concurrency 4` as its test script, without which the heavier suites
 * time out under coverage instrumentation.
 *
 * After raising coverage, or on purpose lowering it, record the new numbers with
 * `--write-baseline`. The harness adapters are not in the default set because
 * much of their code drives live external processes. Packages with no `test/`
 * directory are skipped.
 */

import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BASELINE = join(ROOT, 'scripts', 'coverage-baseline.json');
const METRICS = ['lines', 'funcs'];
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
  let writeBaseline = false;
  for (const arg of argv) {
    if (arg === '--write-baseline') writeBaseline = true;
    else if (arg.startsWith('--')) throw new Error(`Unknown option: ${arg}`);
    else packages.push(arg);
  }
  return { packages: packages.length > 0 ? packages : DEFAULT_PACKAGES, writeBaseline };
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
    });
  }
  return rows;
}

/** Mean of one column over the rows, rounded down to two decimals. */
const average = (rows, metric) =>
  Math.floor((rows.reduce((sum, row) => sum + row[metric], 0) / rows.length) * 100) / 100;

/** Runs one package under coverage. `measured` is null when nothing trustworthy was produced. */
export function measurePackage(name, { root = ROOT, spawn = spawnSync } = {}) {
  const dir = join(root, 'packages', name);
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
  const rows = parseCoverageTable(output).filter((row) => row.file.startsWith('src/'));

  const problems = [];
  // Passing tests and a telemetry-only report are not evidence of coverage.
  if (rows.length === 0) problems.push(`coverage produced no src/** coverage rows for ${name}`);
  for (const row of rows) {
    for (const metric of METRICS) {
      if (row[metric] === null) problems.push(`${row.file}: missing or invalid ${metric} coverage`);
    }
  }
  const usable = problems.length === 0;
  if (result.status !== 0) {
    problems.push(`bun test exited ${result.status ?? 'signal'} for ${name}`);
    problems.push(...new Set(output.split('\n').filter((line) => line.startsWith('(fail)'))));
  }
  const measured = usable
    ? { lines: average(rows, 'lines'), funcs: average(rows, 'funcs'), files: rows.length }
    : null;
  return { measured, problems };
}

/** Metrics that fell more than `tolerance` points below their floor. */
export function belowFloor(measured, floor, tolerance) {
  return METRICS.filter((metric) => measured[metric] < floor[metric] - tolerance).map(
    (metric) => `${metric} ${measured[metric]}% is below the floor ${floor[metric]}%`,
  );
}

/** Check one package, updating `baseline` in place when `writeBaseline` is set. */
export function runPackage(name, baseline, { writeBaseline = false, root = ROOT, spawn = spawnSync } = {}) {
  if (!existsSync(join(root, 'packages', name, 'test'))) {
    console.log(`\n== ${name} ==\n  skipped: no test/ directory`);
    return true;
  }
  const { measured, problems } = measurePackage(name, { root, spawn });
  console.log(`\n== ${name} ==`);
  if (measured !== null) {
    console.log(`  lines=${measured.lines}% funcs=${measured.funcs}% over ${measured.files} src files`);
    const floor = baseline.packages[name];
    if (writeBaseline) {
      if (problems.length === 0) {
        baseline.packages[name] = { lines: measured.lines, funcs: measured.funcs };
      }
    } else if (floor === undefined) {
      problems.push(`no floor recorded for ${name}; run with --write-baseline`);
    } else {
      problems.push(...belowFloor(measured, floor, baseline.tolerance));
    }
  }
  for (const problem of problems.slice(0, 20)) console.log(`    ${problem}`);
  if (problems.length > 20) console.log(`    ... and ${problems.length - 20} more`);
  return problems.length === 0;
}

if (import.meta.main) {
  let ok = true;
  try {
    const { packages, writeBaseline } = parseArgs(process.argv.slice(2));
    const baseline = existsSync(BASELINE)
      ? JSON.parse(readFileSync(BASELINE, 'utf8'))
      : { tolerance: 0.5, packages: {} };
    for (const name of packages) {
      if (!runPackage(name, baseline, { writeBaseline })) ok = false;
    }
    if (writeBaseline) writeFileSync(BASELINE, `${JSON.stringify(baseline, null, 2)}\n`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    ok = false;
  }
  console.log(ok ? '\ncoverage-strict: PASS' : '\ncoverage-strict: FAIL');
  process.exit(ok ? 0 : 1);
}
