import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { belowFloor, measurePackage, parseArgs, parseCoverageTable, runPackage } from './coverage-strict.mjs';

const FLOOR = { lines: 100, funcs: 100 };
const VALID_REPORT = `
File            | % Funcs | % Lines
----------------|---------|--------
All files       |  100.00 |  100.00
src/measured.ts |  100.00 |  100.00
`;

function runFixture(
  t,
  output,
  { exitCode = 0, testDirectory = true, floors = { probe: FLOOR }, writeBaseline = false } = {},
) {
  const root = mkdtempSync(join(tmpdir(), 'coverage-strict-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const packageRoot = join(root, 'packages', 'probe');
  mkdirSync(packageRoot, { recursive: true });
  if (testDirectory) {
    mkdirSync(join(packageRoot, 'test'));
    writeFileSync(join(packageRoot, 'test', 'probe.test.ts'), 'export {};\n');
  }
  const invocations = [];
  const baseline = { tolerance: 0.5, packages: { ...floors } };
  const passed = runPackage('probe', baseline, {
    root,
    writeBaseline,
    spawn(command, args, options) {
      invocations.push({ command, args, options });
      return { status: exitCode, signal: null, stdout: output, stderr: '' };
    },
  });
  return { passed, invocations, baseline };
}

function measureFixture(output, status) {
  const root = mkdtempSync(join(tmpdir(), 'coverage-strict-'));
  mkdirSync(join(root, 'packages', 'probe', 'test'), { recursive: true });
  try {
    return measurePackage('probe', { root, spawn: () => ({ status, stdout: output, stderr: '' }) });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test('the measured command accepts nonempty valid source coverage', (t) => {
  const { passed, invocations } = runFixture(t, VALID_REPORT);
  assert.equal(passed, true);
  assert.equal(invocations.length, 1);
  const [{ command, args, options }] = invocations;
  assert.equal(command, 'bun');
  assert.deepEqual(args, ['test', '--coverage', 'test/probe.test.ts']);
  assert.equal(options.cwd.endsWith(join('packages', 'probe')), true);
});

test('coverage-only mode fails closed when no source rows were measured', (t) => {
  for (const output of ['', '0 tests pass\n', 'All files | n/a | n/a\n']) {
    const { passed, invocations } = runFixture(t, output);
    assert.equal(passed, false, `should reject report: ${output}`);
    assert.deepEqual(invocations[0]?.args.slice(0, 2), ['test', '--coverage']);
  }
});

test('invalid line and function measurements fail even against a zero floor', (t) => {
  const invalid = VALID_REPORT.replaceAll('100.00', 'n/a');
  const { passed } = runFixture(t, invalid, { floors: { probe: { lines: 0, funcs: 0 } } });
  assert.equal(passed, false);
  assert.equal(
    parseCoverageTable(invalid).some((row) => row.file === 'src/measured.ts'),
    true,
  );
});

test('a drop beyond the tolerance fails and one within it passes', (t) => {
  assert.equal(runFixture(t, VALID_REPORT.replaceAll('100.00', ' 99.50')).passed, true);
  assert.equal(runFixture(t, VALID_REPORT.replaceAll('100.00', ' 99.49')).passed, false);
  assert.deepEqual(belowFloor({ lines: 80, funcs: 70 }, { lines: 80, funcs: 75 }, 0.5), [
    'funcs 70% is below the floor 75%',
  ]);
});

test('a package without a recorded floor fails until one is written', (t) => {
  assert.equal(runFixture(t, VALID_REPORT, { floors: {} }).passed, false);
  const written = runFixture(t, VALID_REPORT, { floors: {}, writeBaseline: true });
  assert.equal(written.passed, true);
  assert.deepEqual(written.baseline.packages.probe, FLOOR);
});

test('a failing test fails the gate and records no floor', (t) => {
  assert.equal(runFixture(t, VALID_REPORT, { exitCode: 1 }).passed, false);
  const written = runFixture(t, VALID_REPORT, { exitCode: 1, floors: {}, writeBaseline: true });
  assert.equal(written.passed, false);
  assert.deepEqual(written.baseline.packages, {});
});

test('a failing run names the failing tests', () => {
  const result = measureFixture(`${VALID_REPORT}\n(fail) saves a draft [3ms]\n`, 1);
  assert.deepEqual(result.problems.slice(1), ['(fail) saves a draft [3ms]']);
});

test('documented no-test-directory skip does not run a different command', (t) => {
  const { passed, invocations } = runFixture(t, '', { testDirectory: false });
  assert.equal(passed, true);
  assert.equal(invocations.length, 0);
});

test('unknown options are rejected instead of ignored', () => {
  assert.throws(() => parseArgs(['--lines=0']), /Unknown option/);
  assert.equal(parseArgs(['cli', '--write-baseline']).writeBaseline, true);
});
