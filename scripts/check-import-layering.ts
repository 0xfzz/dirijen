/**
 * Import layering and workspace package-cycle guard.
 *
 * Complements the manifest layer table in `check-builtin-isolation.ts` by
 * scanning real source imports (including dynamic imports, type imports,
 * re-exports, and cross-package relative paths) and forbidding:
 *   - runtime -> web-sdk / web
 *   - web-sdk -> web
 *   - protocol -> any workspace package
 *   - adapter-* -> plugins
 *   - web client (`packages/web/src/client/**`) -> protocol
 *
 * It also fails on any new cycle in the workspace package graph. Pre-existing
 * allowed cycles or legacy forbidden imports can be recorded in
 * `scripts/import-layering-baseline.json` with `--write-baseline`.
 *
 * Usage:
 *   bun scripts/check-import-layering.ts
 *   bun scripts/check-import-layering.ts --self-test
 *   bun scripts/check-import-layering.ts --write-baseline
 */

import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  baselineFromScan,
  collectRepoFiles,
  compareWithBaseline,
  discoverPackages,
  type LayeringBaseline,
  loadBaselineData,
  scanImportLayering,
  serializeBaseline,
  type WorkspacePackage,
} from './lib/import-layering.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BASELINE_PATH = join(ROOT, 'scripts', 'import-layering-baseline.json');

function assertSelfTest(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`import-layering self-test failed: ${message}`);
}

function fixturePackages(): WorkspacePackage[] {
  return [
    { name: '@dirijen/protocol', dir: 'packages/protocol', kind: 'package', isAdapter: false },
    { name: '@dirijen/platform', dir: 'packages/platform', kind: 'package', isAdapter: false },
    { name: '@dirijen/runtime', dir: 'packages/runtime', kind: 'package', isAdapter: false },
    { name: '@dirijen/web-sdk', dir: 'packages/web-sdk', kind: 'package', isAdapter: false },
    { name: '@dirijen/web', dir: 'packages/web', kind: 'package', isAdapter: false },
    {
      name: '@dirijen/adapter-demo',
      dir: 'packages/adapter-demo',
      kind: 'package',
      isAdapter: true,
    },
    { name: '@dirijen-plugins/demo', dir: 'plugins/demo', kind: 'plugin', isAdapter: false },
  ];
}

function runSelfTest(): void {
  const packages = fixturePackages();
  const fixture: Record<string, string> = {
    'packages/protocol/src/ok.ts': "import { join } from 'node:path';\nexport const x = join('a', 'b');\n",
    'packages/protocol/src/bad.ts':
      "import { runtime } from '@dirijen/runtime';\nexport const x = runtime;\n",
    'packages/platform/src/ok.ts': "import { x } from '@dirijen/protocol';\nexport const y = x;\n",
    'packages/runtime/src/ok.ts': "import { x } from '@dirijen/protocol';\nexport const y = x;\n",
    'packages/runtime/src/bad.ts': "import { sdk } from '@dirijen/web-sdk/client';\nexport const y = sdk;\n",
    'packages/runtime/src/bad-web.ts': "const web = await import('@dirijen/web');\nexport { web };\n",
    'packages/web-sdk/src/bad.ts': "import { web } from '@dirijen/web';\nexport const y = web;\n",
    'packages/web-sdk/src/comment-only.ts': "// import { web } from '@dirijen/web';\nexport const y = 1;\n",
    'packages/adapter-demo/src/bad.ts':
      "import { plugin } from '@dirijen-plugins/demo';\nexport const y = plugin;\n",
    'packages/adapter-demo/src/bad-relative.ts':
      "import { plugin } from '../../../../plugins/demo/src/server.ts';\nexport const y = plugin;\n",
    'packages/web/src/client/bad.ts':
      "import { isRecord } from '@dirijen/protocol';\nexport const x = isRecord;\n",
    'packages/web/src/server/ok.ts': "import { x } from '@dirijen/web-sdk';\nexport const y = x;\n",
    'packages/web/src/server/cycle.ts': "import { r } from '@dirijen/runtime';\nexport const y = r;\n",
    'packages/runtime/src/cycle.ts': "import { w } from '@dirijen/web-sdk';\nexport const y = w;\n",
    'packages/web-sdk/src/cycle.ts': "import { r } from '@dirijen/runtime';\nexport const y = r;\n",
    'packages/web/build.mjs': "import { build } from '@dirijen/web-sdk/dev';\nexport const x = build;\n",
  };
  const scan = scanImportLayering(packages, fixture);
  const forbiddenKeys = new Set(
    scan.forbidden.map((finding) => `${finding.rule}|${finding.file}|${finding.specifier}`),
  );
  assertSelfTest(
    forbiddenKeys.has('runtime-to-web|packages/runtime/src/bad.ts|@dirijen/web-sdk/client'),
    'runtime -> web-sdk',
  );
  assertSelfTest(
    forbiddenKeys.has('runtime-to-web|packages/runtime/src/bad-web.ts|@dirijen/web'),
    'dynamic runtime -> web',
  );
  assertSelfTest(
    forbiddenKeys.has('web-sdk-to-web|packages/web-sdk/src/bad.ts|@dirijen/web'),
    'web-sdk -> web',
  );
  assertSelfTest(
    forbiddenKeys.has('protocol-to-workspace|packages/protocol/src/bad.ts|@dirijen/runtime'),
    'protocol -> workspace package',
  );
  assertSelfTest(
    forbiddenKeys.has('adapter-to-plugin|packages/adapter-demo/src/bad.ts|@dirijen-plugins/demo'),
    'adapter -> plugin',
  );
  assertSelfTest(
    scan.forbidden.some(
      (finding) =>
        finding.rule === 'adapter-to-plugin' && finding.file === 'packages/adapter-demo/src/bad-relative.ts',
    ),
    'adapter -> plugin relative path',
  );
  assertSelfTest(
    forbiddenKeys.has('web-client-to-protocol|packages/web/src/client/bad.ts|@dirijen/protocol'),
    'web client -> protocol',
  );
  assertSelfTest(
    !scan.forbidden.some((finding) => finding.file === 'packages/web-sdk/src/comment-only.ts'),
    'commented imports are ignored',
  );
  assertSelfTest(
    !scan.forbidden.some((finding) => finding.file === 'packages/web/build.mjs'),
    'build entry import allowed',
  );
  assertSelfTest(
    scan.cycles.some(
      (cycle) =>
        cycle.packages.includes('@dirijen/runtime') &&
        cycle.packages.includes('@dirijen/web-sdk') &&
        cycle.path[0] === cycle.path[cycle.path.length - 1],
    ),
    'cycle detected',
  );

  const baseline = baselineFromScan(scan);
  const atBaseline = compareWithBaseline(scan, baseline);
  assertSelfTest(atBaseline.failures.length === 0, 'baseline allows existing findings');
  assertSelfTest(atBaseline.newCycles.length === 0, 'baseline allows existing cycles');

  const baselineFile = serializeBaseline(scan);
  assertSelfTest(baselineFile.includes('allowedCycles'), 'serialized baseline includes cycles');
  const roundTrip = loadBaselineData(JSON.parse(baselineFile));
  assertSelfTest(
    compareWithBaseline(scan, roundTrip).failures.length === 0,
    'serialized baseline round-trips',
  );

  const newForbidden = {
    ...fixture,
    'packages/web-sdk/src/new-bad.ts': "import { web } from '@dirijen/web';\nexport const y = web;\n",
  };
  assertSelfTest(
    compareWithBaseline(scanImportLayering(packages, newForbidden), baseline).failures.some(
      (finding) => finding.rule === 'web-sdk-to-web' && finding.file === 'packages/web-sdk/src/new-bad.ts',
    ),
    'new forbidden edge fails',
  );

  const grown = {
    ...fixture,
    'packages/web-sdk/src/bad.ts':
      "import { web } from '@dirijen/web';\nimport { web as w2 } from '@dirijen/web';\nexport const y = [web, w2];\n",
  };
  assertSelfTest(
    compareWithBaseline(scanImportLayering(packages, grown), baseline).failures.some(
      (finding) => finding.rule === 'web-sdk-to-web' && finding.file === 'packages/web-sdk/src/bad.ts',
    ),
    'count growth fails',
  );

  const newCyclePackages = [
    ...packages,
    { name: '@dirijen/exec', dir: 'packages/exec', kind: 'package' as const, isAdapter: false },
  ];
  const newCycle = {
    ...fixture,
    'packages/exec/src/a.ts': "import { x } from '@dirijen/platform';\nexport const x = x;\n",
    'packages/platform/src/b.ts': "import { y } from '@dirijen/exec';\nexport const y = y;\n",
  };
  const newCycleScan = scanImportLayering(newCyclePackages, newCycle);
  assertSelfTest(
    compareWithBaseline(newCycleScan, baseline).newCycles.some((cycle) =>
      cycle.packages.includes('@dirijen/exec'),
    ),
    'new cycle fails',
  );
  assertSelfTest(
    compareWithBaseline(scanImportLayering(packages, fixture), {
      allowedForbidden: {},
      allowedCycles: [['@dirijen/web', '@dirijen/web-sdk']],
    }).reducedEntries >= 1,
    'stale baseline entries are tolerated and reported',
  );

  console.log(
    'Import layering self-test OK: forbidden edges, relative plugin paths, cycles, and ratchet behavior detected.',
  );
}

async function loadBaseline(): Promise<LayeringBaseline> {
  try {
    const raw = JSON.parse(await readFile(BASELINE_PATH, 'utf8')) as unknown;
    return loadBaselineData(raw);
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return { allowedForbidden: {}, allowedCycles: [] };
    }
    throw error;
  }
}

async function main(): Promise<void> {
  const args = new Set(process.argv.slice(2));
  if (args.has('--self-test')) {
    runSelfTest();
    return;
  }

  const packages = await discoverPackages(ROOT);
  const sources = await collectRepoFiles(ROOT);
  const scan = scanImportLayering(packages, sources);

  if (args.has('--write-baseline')) {
    await writeFile(BASELINE_PATH, serializeBaseline(scan), 'utf8');
    console.log(
      `Wrote import-layering baseline: ${scan.forbidden.length} legacy forbidden import(s), ${scan.cycles.length} allowed cycle(s) across ${Object.keys(sources).length} source files.`,
    );
    return;
  }

  const baseline = await loadBaseline();
  const result = compareWithBaseline(scan, baseline);
  if (result.failures.length > 0 || result.newCycles.length > 0) {
    console.error('Import layering / cycle violations:\n');
    for (const failure of result.failures) {
      console.error(
        `  - [${failure.rule}] ${failure.file}:${failure.line}: ${failure.specifier} (${failure.source} -> ${failure.target})`,
      );
    }
    for (const cycle of result.newCycles) {
      console.error(`  - [cycle] ${cycle.path.join(' -> ')}`);
    }
    process.exit(1);
  }
  console.log(
    `Import layering OK: ${packages.length} workspace packages, ${Object.keys(sources).length} source files checked; ` +
      `${scan.forbidden.length} baseline forbidden import(s), ${scan.cycles.length} allowed cycle(s), ${result.reducedEntries} reduced/stale tolerated.`,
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
