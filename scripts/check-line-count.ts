/**
 * File-size guard: keeps production source files from growing past the 700-line
 * ceiling. Pre-existing oversized files are explicitly allowlisted for gradual
 * decomposition and ratcheted through `scripts/line-count-baseline.json`; new
 * growth, new files, or new allowlist entries without a baseline entry fail
 * `bun run check`, while shrink is tolerated until the file drops back under
 * the ceiling.
 *
 * The scan covers package/plugin `src` TypeScript + `.mjs`, package/plugin
 * build entries, the web server entry, and scripts. A coarse per-directory
 * budget (total source lines) keeps a directory from hiding many near-limit
 * files; pre-existing over-budget directories are allowlisted and ratcheted the
 * same way.
 *
 * Usage:
 *   bun scripts/check-line-count.ts
 *   bun scripts/check-line-count.ts --self-test
 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  collectLineCountFiles,
  countLines,
  DIRECTORY_BUDGET,
  evaluateLineCounts,
  LINE_LIMIT,
  type LineCountBaseline,
  loadLineCountBaselineFile,
  parseLineCountBaseline,
} from './lib/line-count.ts';
import { loadSourceMap } from './lib/repo-files.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BASELINE_PATH = join(ROOT, 'scripts', 'line-count-baseline.json');
const ALLOWLIST = new Set<string>();
const DIRECTORY_ALLOWLIST = new Set<string>([
  'packages/coordination/src',
  'packages/runtime/src',
  'packages/web/src/client/composer',
  'packages/web/src/client/coordination',
  'packages/web/src/client/thread',
]);

function assertSelfTest(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`line-count self-test failed: ${message}`);
}

function sourceWithLines(count: number): string {
  return Array.from({ length: count }, (_, index) => `line ${index + 1}`).join('\n');
}

function directorySources(dir: string, fileCount: number, linesPerFile: number): Record<string, string> {
  const result: Record<string, string> = {};
  for (let index = 0; index < fileCount; index += 1) {
    result[`${dir}/file-${index}.ts`] = sourceWithLines(linesPerFile);
  }
  return result;
}

async function selfTestScanner(): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), 'dirijen-line-count-'));
  try {
    const fixtures: Record<string, string> = {
      'packages/demo/src/main.ts': 'export {};\n',
      'packages/demo/src/view.tsx': 'export {};\n',
      'packages/demo/src/worker.mjs': 'export {};\n',
      'packages/demo/src/nested/util.ts': 'export {};\n',
      'packages/demo/src/test/ignored.ts': 'export {};\n',
      'packages/demo/src/tests/ignored.ts': 'export {};\n',
      'packages/demo/src/fixtures/ignored.ts': 'export {};\n',
      'packages/demo/src/formal/ignored.ts': 'export {};\n',
      'packages/demo/src/dist/ignored.ts': 'export {};\n',
      'packages/demo/src/node_modules/ignored.ts': 'export {};\n',
      'packages/demo/template/src/template.ts': 'export {};\n',
      'packages/demo/build.mjs': 'export {};\n',
      'packages/demo/template/build.mjs': 'export {};\n',
      'packages/demo/scripts/tool.ts': 'export {};\n',
      'packages/demo/scripts/tool.mjs': 'export {};\n',
      'packages/demo/scripts/fixtures/ignored.ts': 'export {};\n',
      'packages/demo/scripts/formal/ignored.ts': 'export {};\n',
      'packages/demo/scripts/test/ignored.ts': 'export {};\n',
      'packages/demo/test/ignored.ts': 'export {};\n',
      'packages/web/server.ts': 'export {};\n',
      'plugins/demo/src/plugin.ts': 'export {};\n',
      'scripts/check.ts': 'export {};\n',
      'scripts/lib/helper.ts': 'export {};\n',
      'scripts/coverage.mjs': 'export {};\n',
      'scripts/fixtures/ignored.ts': 'export {};\n',
      'scripts/formal/ignored.ts': 'export {};\n',
      'scripts/test/ignored.ts': 'export {};\n',
    };
    for (const [rel, content] of Object.entries(fixtures)) {
      const path = join(root, rel);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, content, 'utf8');
    }
    const collected = await collectLineCountFiles(root);
    const rels = collected.map((file) => relative(root, file).replaceAll('\\', '/')).sort();
    const expected = [
      'packages/demo/build.mjs',
      'packages/demo/scripts/tool.mjs',
      'packages/demo/scripts/tool.ts',
      'packages/demo/src/main.ts',
      'packages/demo/src/nested/util.ts',
      'packages/demo/src/view.tsx',
      'packages/demo/src/worker.mjs',
      'packages/demo/template/build.mjs',
      'packages/demo/template/src/template.ts',
      'packages/web/server.ts',
      'plugins/demo/src/plugin.ts',
      'scripts/check.ts',
      'scripts/coverage.mjs',
      'scripts/lib/helper.ts',
    ];
    assertSelfTest(
      JSON.stringify(rels) === JSON.stringify(expected),
      `scanner collected unexpected files: ${rels.join(', ')}`,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

async function runSelfTest(): Promise<void> {
  const baseline: LineCountBaseline = parseLineCountBaseline({
    version: 1,
    note: 'self-test fixture',
    files: {
      'packages/demo/src/large.ts': 750,
      'packages/demo/src/pruned.ts': 900,
    },
    directories: {
      'packages/demo/src/over': 6100,
      'packages/demo/src/pruned-dir': 7000,
    },
  });
  const allowlist = new Set(['packages/demo/src/large.ts']);
  const directoryAllowlist = new Set(['packages/demo/src/over']);
  const fixture: Record<string, string> = {
    'packages/demo/src/index.ts': sourceWithLines(700),
    'packages/demo/src/large.ts': sourceWithLines(750),
    ...directorySources('packages/demo/src/over', 10, 610),
    'packages/web/build.mjs': 'export {};\n',
  };
  const evaluate = (
    sources: Record<string, string>,
    overrides: {
      allowlist?: ReadonlySet<string>;
      directoryAllowlist?: ReadonlySet<string>;
      baseline?: LineCountBaseline;
    } = {},
  ) =>
    evaluateLineCounts({
      sources,
      allowlist: overrides.allowlist ?? allowlist,
      directoryAllowlist: overrides.directoryAllowlist ?? directoryAllowlist,
      baseline: overrides.baseline ?? baseline,
    });

  assertSelfTest(countLines(sourceWithLines(700)) === 700, 'line counting helper matches ceiling');

  const atBaseline = evaluate(fixture);
  assertSelfTest(
    atBaseline.findings.length === 0,
    `at-baseline fixture has no findings: ${atBaseline.findings.join('; ')}`,
  );
  assertSelfTest(
    atBaseline.stale.length === 0,
    `at-baseline fixture has no stale entries: ${atBaseline.stale.join('; ')}`,
  );

  const newOversized = evaluate({
    ...fixture,
    'packages/demo/src/new.ts': sourceWithLines(701),
  });
  assertSelfTest(
    newOversized.findings.some((finding) => finding === 'packages/demo/src/new.ts: 701 lines (limit 700)'),
    'new oversized file fails',
  );

  const overCeiling = evaluate({
    ...fixture,
    'packages/demo/src/large.ts': sourceWithLines(900),
  });
  assertSelfTest(
    overCeiling.findings.some(
      (finding) => finding === 'packages/demo/src/large.ts: 900 lines (exceeds baseline ceiling 750)',
    ),
    'allowlisted file over baseline ceiling fails',
  );

  const grown = evaluate({
    ...fixture,
    'packages/demo/src/large.ts': sourceWithLines(751),
  });
  assertSelfTest(
    grown.findings.some(
      (finding) =>
        finding.includes('packages/demo/src/large.ts: 751 lines') && finding.includes('baseline ceiling 750'),
    ),
    'allowlisted file growth fails',
  );

  const shrunk = evaluate({
    ...fixture,
    'packages/demo/src/large.ts': sourceWithLines(720),
  });
  assertSelfTest(
    shrunk.findings.length === 0 && shrunk.stale.length === 0,
    'allowlisted file shrink is tolerated while above limit',
  );

  const shrunkBelowLimit = evaluate({
    ...fixture,
    'packages/demo/src/large.ts': sourceWithLines(700),
  });
  assertSelfTest(
    shrunkBelowLimit.findings.length === 0 &&
      shrunkBelowLimit.stale.some(
        (entry) => entry === 'packages/demo/src/large.ts: 700 lines (no longer exceeds 700)',
      ),
    'allowlisted file at or below limit is stale',
  );

  const newDirectory = evaluate({
    ...fixture,
    ...directorySources('packages/demo/src/unmanaged', 10, 601),
  });
  assertSelfTest(
    newDirectory.findings.some(
      (finding) => finding === 'packages/demo/src/unmanaged/: 6010 total lines (directory budget 6000)',
    ),
    'new directory over budget fails',
  );

  const overDirectoryCeiling = evaluate({
    ...fixture,
    'packages/demo/src/over/file-0.ts': sourceWithLines(611),
  });
  assertSelfTest(
    overDirectoryCeiling.findings.some(
      (finding) =>
        finding === 'packages/demo/src/over/: 6101 total lines (exceeds directory baseline ceiling 6100)',
    ),
    'allowlisted directory over baseline ceiling fails',
  );

  const staleDirectory = evaluate({
    ...fixture,
    ...directorySources('packages/demo/src/over', 10, 600),
  });
  assertSelfTest(
    staleDirectory.stale.some(
      (entry) => entry === 'packages/demo/src/over/: 6000 total lines (under directory budget 6000)',
    ),
    'allowlisted directory under budget is stale',
  );

  const addedAllowlist = new Set([...allowlist, 'packages/demo/src/new.ts']);
  const unbaselinedAllowlist = evaluate(
    {
      ...fixture,
      'packages/demo/src/new.ts': sourceWithLines(750),
    },
    { allowlist: addedAllowlist },
  );
  assertSelfTest(
    unbaselinedAllowlist.findings.some(
      (finding) => finding === 'packages/demo/src/new.ts: 750 lines (allowlisted but missing from baseline)',
    ),
    'newly added allowlist entry missing from baseline fails',
  );

  const addedDirectoryAllowlist = new Set([...directoryAllowlist, 'packages/demo/src/unmanaged']);
  const unbaselinedDirectoryAllowlist = evaluate(
    {
      ...fixture,
      ...directorySources('packages/demo/src/unmanaged', 10, 601),
    },
    { directoryAllowlist: addedDirectoryAllowlist },
  );
  assertSelfTest(
    unbaselinedDirectoryAllowlist.findings.some(
      (finding) =>
        finding ===
        'packages/demo/src/unmanaged/: 6010 total lines (directory allowlisted but missing from baseline)',
    ),
    'newly added directory allowlist entry missing from baseline fails',
  );

  const baselineWithNewFile: LineCountBaseline = {
    files: { ...baseline.files, 'packages/demo/src/new.ts': 900 },
    directories: baseline.directories,
  };
  const notAllowlistedWithBaseline = evaluate(
    {
      ...fixture,
      'packages/demo/src/new.ts': sourceWithLines(750),
    },
    { baseline: baselineWithNewFile },
  );
  assertSelfTest(
    notAllowlistedWithBaseline.findings.some(
      (finding) => finding === 'packages/demo/src/new.ts: 750 lines (limit 700)',
    ),
    'baseline entry does not bypass the limit without an allowlist entry',
  );

  const removedSource = { ...fixture };
  delete removedSource['packages/demo/src/large.ts'];
  const missingSource = evaluate(removedSource);
  assertSelfTest(
    missingSource.stale.some((entry) => entry === 'packages/demo/src/large.ts: missing from scanned sources'),
    'allowlist entry missing from scanned sources is stale',
  );

  await selfTestScanner();

  console.log(
    'File-size guard self-test OK: limit, baseline ceilings, growth, shrink/stale, directory budget, ' +
      'unbaselined allowlist entries, removals, and source scanning.',
  );
}

async function main(): Promise<void> {
  const args = new Set(process.argv.slice(2));
  if (args.has('--self-test')) {
    await runSelfTest();
    return;
  }
  const files = await collectLineCountFiles(ROOT);
  const sources = await loadSourceMap(ROOT, files);
  const baseline = await loadLineCountBaselineFile(BASELINE_PATH);
  const result = evaluateLineCounts({
    sources,
    allowlist: ALLOWLIST,
    directoryAllowlist: DIRECTORY_ALLOWLIST,
    baseline,
  });
  if (result.findings.length > 0 || result.stale.length > 0) {
    if (result.findings.length > 0) {
      console.error('File-size guard violations:\n');
      for (const finding of result.findings) console.error(`  - ${finding}`);
    }
    if (result.stale.length > 0) {
      console.error('Stale file-size allowlist entries (remove them):\n');
      for (const entry of result.stale) console.error(`  - ${entry}`);
    }
    process.exit(1);
  }
  console.log(
    `File-size guard OK: ${result.checkedFiles} source files checked (limit ${LINE_LIMIT}, ${ALLOWLIST.size} existing allowlisted; ` +
      `directory budget ${DIRECTORY_BUDGET}, ${DIRECTORY_ALLOWLIST.size} existing over-budget directories).`,
  );
}

if (import.meta.main) {
  try {
    await main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
