/**
 * Domain-purity guard.
 *
 * Bans ambient `Date.now()` / `Math.random()` / `new Date()` in domain modules
 * (runtime, coordination, acp, exec, harness-kit, protocol, adapters, web-sdk
 * shared/contracts/plugins/server, web server state/auth) and new top-level
 * mutable `let` declarations in non-UI modules. Tests, fixtures, UI/client
 * modules, docs, and formal models are out of scope.
 *
 * Ambient-time legacy debt is shared with `scripts/platform-boundary-baseline.json`
 * so the two guards do not carry duplicate baseline entries. Top-level `let`
 * debt lives in `scripts/domain-purity-baseline.json`; both ratchet: new
 * files/details/counts fail and removals are tolerated.
 *
 * Usage:
 *   bun scripts/check-domain-purity.ts
 *   bun scripts/check-domain-purity.ts --self-test
 *   bun scripts/check-domain-purity.ts --write-baseline
 */

import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDomainAmbientPath, scanDomainPurityFiles } from './lib/domain-purity.ts';
import {
  baselineEntriesFromFindings,
  compareRatchetBaseline,
  loadRatchetBaselineData,
  loadRatchetBaselineFile,
  type RatchetBaselineEntry,
  serializeRatchetBaseline,
} from './lib/ratchet.ts';
import { loadSourceMap, readDirectory, walkSourceFiles } from './lib/repo-files.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BASELINE_PATH = join(ROOT, 'scripts', 'domain-purity-baseline.json');
const PLATFORM_BASELINE_PATH = join(ROOT, 'scripts', 'platform-boundary-baseline.json');
const BASELINE_NOTE =
  'Ratchet baseline of pre-existing top-level mutable let declarations in non-UI modules. Ambient-time legacy entries are shared with scripts/platform-boundary-baseline.json; new files/details/counts fail and removals are tolerated.';

function assertSelfTest(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`domain-purity self-test failed: ${message}`);
}

async function collectFiles(): Promise<string[]> {
  const files: string[] = [];
  for (const top of ['packages', 'plugins']) {
    for (const entry of await readDirectory(join(ROOT, top))) {
      if (!entry.isDirectory()) continue;
      await walkSourceFiles(join(ROOT, top, entry.name, 'src'), files);
    }
  }
  files.push(join(ROOT, 'packages', 'web', 'server.ts'));
  return [...new Set(files)].sort();
}

async function loadSharedAmbientBaseline(): Promise<RatchetBaselineEntry[]> {
  try {
    const raw = JSON.parse(await readFile(PLATFORM_BASELINE_PATH, 'utf8')) as {
      allowed?: Record<string, unknown>;
    };
    const ambient = raw.allowed?.['ambient-time'];
    if (typeof ambient !== 'object' || ambient === null) return [];
    const entries: RatchetBaselineEntry[] = [];
    for (const [file, byDetail] of Object.entries(ambient as Record<string, Record<string, unknown>>)) {
      if (!isDomainAmbientPath(file) || typeof byDetail !== 'object' || byDetail === null) continue;
      for (const [detail, count] of Object.entries(byDetail)) {
        if (typeof count === 'number' && Number.isFinite(count) && count > 0) {
          entries.push({ rule: 'ambient-time', file, detail, count });
        }
      }
    }
    return entries;
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return [];
    throw error;
  }
}

function runSelfTest(): void {
  const fixture: Record<string, string> = {
    'packages/runtime/src/clock.ts': [
      'export const now = Date.now();',
      'export const random = Math.random();',
      'export const stamp = new Date();',
      '// Date.now() in comments ignored',
      "export const label = 'Date.now() in strings ignored';",
    ].join('\n'),
    'packages/coordination/src/recipes/demo.ts': 'export const now = () => Date.now();\n',
    'packages/adapter-demo/src/probe.ts': 'export const now = Date.now();\n',
    'packages/web-sdk/src/shared/clock.ts': 'export const now = Date.now();\n',
    'packages/web/src/server/state/service.ts': 'export const now = Date.now();\n',
    'packages/web/src/server/auth/store.ts': 'export const now = Date.now();\n',
    'packages/web/src/server/routes/other.ts': 'export const now = Date.now();\n',
    'packages/web/src/client/view.tsx': 'export const now = Date.now();\nlet clientState = 0;\n',
    'packages/web-sdk/src/client/legacy.ts': 'let defaultRuntime = null;\n',
    'plugins/aquarium/src/canvas-renderer.ts': 'let cached = null;\n',
    'packages/platform/src/state.ts': 'let cached = 0;\nexport let counter = 1;\n',
    'plugins/demo/src/server.ts': 'let moduleState = 0;\n',
    'packages/platform/src/fn.ts': 'export function f() { let local = 1; return local; }\n',
    'packages/platform/src/block.ts': 'if (true) { let block = 1; }\n',
    'packages/demo/test/helper.test.ts': 'let testState = 0;\nDate.now();\n',
    'packages/demo/src/fixtures/state.ts': 'let fixtureState = 0;\nDate.now();\n',
  };
  const findings = scanDomainPurityFiles(fixture);
  const keys = new Set(findings.map((finding) => `${finding.rule}|${finding.file}|${finding.detail}`));
  assertSelfTest(keys.has('ambient-time|packages/runtime/src/clock.ts|Date.now'), 'Date.now');
  assertSelfTest(keys.has('ambient-time|packages/runtime/src/clock.ts|Math.random'), 'Math.random');
  assertSelfTest(keys.has('ambient-time|packages/runtime/src/clock.ts|new Date'), 'new Date');
  assertSelfTest(
    keys.has('ambient-time|packages/coordination/src/recipes/demo.ts|Date.now'),
    'coordination recipes',
  );
  assertSelfTest(
    keys.has('ambient-time|packages/adapter-demo/src/probe.ts|Date.now'),
    'adapter ambient time',
  );
  assertSelfTest(
    keys.has('ambient-time|packages/web/src/server/state/service.ts|Date.now'),
    'web server state ambient time',
  );
  assertSelfTest(
    keys.has('ambient-time|packages/web/src/server/auth/store.ts|Date.now'),
    'web server auth ambient time',
  );
  assertSelfTest(
    !findings.some((finding) => finding.file === 'packages/web/src/server/routes/other.ts'),
    'ambient-time scope excludes non-state/auth server routes',
  );
  assertSelfTest(
    !findings.some(
      (finding) =>
        finding.rule === 'ambient-time' &&
        (finding.file === 'packages/web/src/client/view.tsx' ||
          finding.file === 'packages/demo/src/fixtures/state.ts' ||
          finding.file === 'packages/demo/test/helper.test.ts'),
    ),
    'UI paths, fixtures, and tests are excluded from ambient-time',
  );
  assertSelfTest(keys.has('top-level-let|packages/platform/src/state.ts|let:cached'), 'top-level let');
  assertSelfTest(
    keys.has('top-level-let|packages/platform/src/state.ts|let:counter'),
    'exported top-level let',
  );
  assertSelfTest(
    keys.has('top-level-let|plugins/demo/src/server.ts|let:moduleState'),
    'plugin non-UI top-level let',
  );
  assertSelfTest(
    !findings.some(
      (finding) =>
        finding.rule === 'top-level-let' &&
        (finding.file === 'packages/platform/src/fn.ts' ||
          finding.file === 'packages/platform/src/block.ts' ||
          finding.file === 'packages/web/src/client/view.tsx' ||
          finding.file === 'packages/web-sdk/src/client/legacy.ts' ||
          finding.file === 'plugins/aquarium/src/canvas-renderer.ts' ||
          finding.file === 'packages/demo/test/helper.test.ts'),
    ),
    'inner lets, UI modules, and tests are excluded from top-level-let',
  );

  const baseline = baselineEntriesFromFindings(findings);
  assertSelfTest(
    compareRatchetBaseline(findings, baseline).failures.length === 0,
    'at-baseline fixture passes',
  );
  const roundTrip = loadRatchetBaselineData(
    JSON.parse(serializeRatchetBaseline(baseline, BASELINE_NOTE)) as unknown,
  );
  assertSelfTest(
    compareRatchetBaseline(findings, roundTrip).failures.length === 0,
    'serialized baseline round-trips',
  );

  const merged = [
    ...baseline.filter((entry) => entry.rule === 'top-level-let'),
    { rule: 'ambient-time', file: 'packages/runtime/src/clock.ts', detail: 'Date.now', count: 1 },
  ];
  assertSelfTest(
    merged.some(
      (entry) =>
        entry.rule === 'ambient-time' &&
        entry.file === 'packages/runtime/src/clock.ts' &&
        entry.detail === 'Date.now',
    ),
    'combined baseline preserves shared ambient entries',
  );

  const newFile = {
    ...fixture,
    'packages/runtime/src/new.ts': 'export const now = Date.now();\n',
  };
  assertSelfTest(
    compareRatchetBaseline(scanDomainPurityFiles(newFile), baseline).failures.some(
      (failure) => failure.rule === 'ambient-time' && failure.file === 'packages/runtime/src/new.ts',
    ),
    'new file violation fails',
  );
  const grown = {
    ...fixture,
    'packages/platform/src/state.ts': `${fixture['packages/platform/src/state.ts']}let extra = 2;\n`,
  };
  assertSelfTest(
    compareRatchetBaseline(scanDomainPurityFiles(grown), baseline).failures.some(
      (failure) => failure.rule === 'top-level-let' && failure.detail === 'let:extra',
    ),
    'new detail in existing file fails',
  );
  const removed = { ...fixture };
  delete removed['packages/runtime/src/clock.ts'];
  const removedComparison = compareRatchetBaseline(scanDomainPurityFiles(removed), baseline);
  assertSelfTest(removedComparison.failures.length === 0, 'removals are tolerated');
  assertSelfTest(removedComparison.reducedEntries >= 1, 'removals reported as reduced');

  console.log(
    'Domain purity self-test OK: ambient time, top-level let, UI/fixture exclusions, and ratchet behavior.',
  );
}

async function main(): Promise<void> {
  const args = new Set(process.argv.slice(2));
  if (args.has('--self-test')) {
    runSelfTest();
    return;
  }
  const files = await collectFiles();
  const sources = await loadSourceMap(ROOT, files);
  const findings = scanDomainPurityFiles(sources);

  if (args.has('--write-baseline')) {
    const letFindings = findings.filter((finding) => finding.rule === 'top-level-let');
    await writeFile(
      BASELINE_PATH,
      serializeRatchetBaseline(baselineEntriesFromFindings(letFindings), BASELINE_NOTE),
      'utf8',
    );
    const ambientCount = findings.filter((finding) => finding.rule === 'ambient-time').length;
    console.log(
      `Wrote domain-purity baseline: ${letFindings.length} top-level-let finding(s) across ` +
        `${Object.keys(sources).length} source files; ${ambientCount} ambient-time legacy finding(s) remain ` +
        'tracked in scripts/platform-boundary-baseline.json.',
    );
    return;
  }

  const domainBaseline = await loadRatchetBaselineFile(BASELINE_PATH);
  const sharedAmbient = await loadSharedAmbientBaseline();
  const effectiveBaseline = [...domainBaseline, ...sharedAmbient];
  const result = compareRatchetBaseline(findings, effectiveBaseline);
  if (result.failures.length > 0) {
    console.error('Domain purity violations above the ratchet baseline:\n');
    for (const failure of result.failures) {
      const lines = failure.lines.length > 0 ? ` (lines ${failure.lines.join(', ')})` : '';
      console.error(
        `  - [${failure.rule}] ${failure.file}: ${failure.detail} count=${failure.count} ` +
          `allowed=${failure.allowed}${lines}`,
      );
    }
    process.exit(1);
  }
  const ambientCount = findings.filter((finding) => finding.rule === 'ambient-time').length;
  const letCount = findings.filter((finding) => finding.rule === 'top-level-let').length;
  console.log(
    `Domain purity OK: ${Object.keys(sources).length} source files checked; ${ambientCount} ambient-time ` +
      `legacy finding(s) shared with platform-boundary baseline; ${letCount} top-level-let finding(s) ` +
      `within baseline (${result.baselineEntries} entries, ${result.reducedEntries} reduced/stale tolerated).`,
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
