import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { parseArgs, parseCoverageTable, runPackage } from './coverage-strict.mjs';

const THRESHOLDS = { lines: 100, funcs: 100, branches: 100 };
const VALID_REPORT = `
File            | % Funcs | % Lines
----------------|---------|--------
All files       |  100.00 |  100.00
src/measured.ts |  100.00 |  100.00
`;

function runFixture(t, output, { exitCode = 0, testDirectory = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'coverage-strict-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const packageRoot = join(root, 'packages', 'probe');
  mkdirSync(packageRoot, { recursive: true });
  if (testDirectory) {
    mkdirSync(join(packageRoot, 'test'));
    writeFileSync(join(packageRoot, 'test', 'probe.test.ts'), 'export {};\n');
  }
  const invocations = [];
  const passed = runPackage('probe', THRESHOLDS, {
    root,
    spawn(command, args, options) {
      invocations.push({ command, args, options });
      return { status: exitCode, signal: null, stdout: output, stderr: '' };
    },
  });
  return { passed, invocations };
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

test('invalid line and function measurements fail even below zero thresholds', (t) => {
  const invalid = VALID_REPORT.replaceAll('100.00', 'n/a');
  const { passed } = runFixture(t, invalid);
  assert.equal(passed, false);
  const rows = parseCoverageTable(invalid);
  assert.equal(
    rows.some((row) => row.file === 'src/measured.ts'),
    true,
  );
  assert.equal(parseArgs(['--lines=0', '--funcs=0']).thresholds.lines, 0);
});

test('Bun may omit branch coverage without inventing a different metric', (t) => {
  assert.equal(parseCoverageTable(VALID_REPORT)[1]?.branches, null);
  const { passed } = runFixture(t, VALID_REPORT);
  assert.equal(passed, true);
});

test('a failing test remains failed when coverage is otherwise valid', (t) => {
  const { passed } = runFixture(t, VALID_REPORT, { exitCode: 1 });
  assert.equal(passed, false);
});

test('documented no-test-directory skip does not run a different command', (t) => {
  const { passed, invocations } = runFixture(t, '', { testDirectory: false });
  assert.equal(passed, true);
  assert.equal(invocations.length, 0);
});

test('non-finite and out-of-range coverage thresholds are rejected', () => {
  for (const argument of ['--lines=NaN', '--funcs=Infinity', '--branches=-1', '--lines=101']) {
    assert.throws(() => parseArgs([argument]), /Invalid .* coverage threshold/);
  }
});
