/**
 * Hardcoding guard.
 *
 * Flags literal ports/loopback URLs, semver literals, real home paths,
 * `.ansambel`/`.dirijen` state-root literals, and concrete workspace adapter or
 * plugin ids outside explicit config/descriptor/manifest/fixture allowlists.
 * Existing debt is recorded in `scripts/hardcoded-baseline.json`; new
 * files/rules/details/counts fail and removals are tolerated.
 *
 * Usage:
 *   bun scripts/check-hardcoded.ts
 *   bun scripts/check-hardcoded.ts --self-test
 *   bun scripts/check-hardcoded.ts --write-baseline
 */

import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scanHardcodedFiles, type WorkspaceIdentity } from './lib/hardcoded-scan.ts';
import {
  baselineEntriesFromFindings,
  compareRatchetBaseline,
  loadRatchetBaselineData,
  loadRatchetBaselineFile,
  serializeRatchetBaseline,
} from './lib/ratchet.ts';
import { loadSourceMap, readDirectory, walkSourceFiles } from './lib/repo-files.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BASELINE_PATH = join(ROOT, 'scripts', 'hardcoded-baseline.json');
const BASELINE_NOTE =
  'Ratchet baseline of pre-existing hardcoded literals. New files/rules/details/counts fail; removals are tolerated.';

function assertSelfTest(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`hardcoded self-test failed: ${message}`);
}

async function loadIdentity(): Promise<WorkspaceIdentity> {
  const adapters: { id: string; dir: string }[] = [];
  for (const entry of await readDirectory(join(ROOT, 'packages'))) {
    if (!entry.isDirectory() || !entry.name.startsWith('adapter-')) continue;
    const dir = `packages/${entry.name}`;
    try {
      const manifest = JSON.parse(await readFile(join(ROOT, dir, 'dirijen.adapter.json'), 'utf8')) as {
        id?: unknown;
      };
      if (typeof manifest.id === 'string' && manifest.id.trim() !== '') {
        adapters.push({ id: manifest.id.trim(), dir });
        continue;
      }
    } catch {
      // Fall back to the directory-derived id below.
    }
    adapters.push({ id: entry.name.slice('adapter-'.length), dir });
  }
  const plugins: { id: string; dir: string }[] = [];
  for (const entry of await readDirectory(join(ROOT, 'plugins'))) {
    if (!entry.isDirectory()) continue;
    const dir = `plugins/${entry.name}`;
    try {
      const manifest = JSON.parse(await readFile(join(ROOT, dir, 'dirijen.plugin.json'), 'utf8')) as {
        id?: unknown;
      };
      if (typeof manifest.id === 'string' && manifest.id.trim() !== '') {
        plugins.push({ id: manifest.id.trim(), dir });
      }
    } catch {
      // A plugin without a manifest cannot register an id.
    }
  }
  adapters.sort((a, b) => a.dir.localeCompare(b.dir));
  plugins.sort((a, b) => a.dir.localeCompare(b.dir));
  return { adapters, plugins };
}

async function collectFiles(): Promise<string[]> {
  const files: string[] = [];
  for (const top of ['packages', 'plugins']) {
    for (const entry of await readDirectory(join(ROOT, top))) {
      if (!entry.isDirectory()) continue;
      const root = join(ROOT, top, entry.name);
      await walkSourceFiles(join(root, 'src'), files);
      await walkSourceFiles(join(root, 'scripts'), files);
      for (const extra of ['build.mjs', 'template/build.mjs']) {
        try {
          await readFile(join(root, extra), 'utf8');
          files.push(join(root, extra));
        } catch {
          // Optional build entry.
        }
      }
    }
  }
  const extras = [
    join(ROOT, 'packages', 'web', 'server.ts'),
    join(ROOT, 'packages', 'web-sdk', 'template', 'package.json.tmpl'),
  ];
  for (const path of extras) {
    try {
      await readFile(path, 'utf8');
      files.push(path);
    } catch {
      // Optional template file.
    }
  }
  await walkSourceFiles(join(ROOT, 'packages', 'web-sdk', 'template', 'src'), files);
  return [...new Set(files)].sort();
}

function runSelfTest(): void {
  const identity: WorkspaceIdentity = {
    adapters: [{ id: 'demo', dir: 'packages/adapter-demo' }],
    plugins: [{ id: 'demo-plugin', dir: 'plugins/demo-plugin' }],
  };
  const fixture: Record<string, string> = {
    'packages/demo/src/ports.ts': [
      'export const port = 8788;',
      "export const devPort = '8792';",
      "export const url = 'http://localhost:5173/app';",
      "export const loop = 'http://127.0.0.1:8788/';",
      '// localhost:9999 and 8788 in a comment must not trigger',
      'export const text = "literal 8788 inside prose is not a port";',
    ].join('\n'),
    'packages/demo/src/versions.ts': [
      "export const version = '1.2.3';",
      "export const range = '^2.0.0';",
    ].join('\n'),
    'packages/demo/src/homes.ts': [
      "export const real = '/home/sample-user/work';",
      "export const mac = '/Users/sample-user/work';",
      "export const win = 'C:\\\\Users\\\\sample-user\\\\work';",
      "export const synthetic = '/home/user/work';",
    ].join('\n'),
    'packages/demo/src/roots.ts': [
      "export const legacy = '.ansambel/attachments';",
      "export const canonical = '.dirijen/adapters';",
      "export const cssClass = '.dirijen-agent';",
      '// .dirijen in comments must not trigger',
    ].join('\n'),
    'packages/web/src/server/plugins/host-resources.ts':
      "export const ROOT = '.dirijen';\nexport const LEGACY = '.ansambel';\n",
    'packages/adapter-demo/src/descriptor.ts': "export const descriptor = { id: 'demo' };\n",
    'plugins/demo-plugin/src/shared.ts': "export const PLUGIN_ID = 'demo-plugin';\n",
    'packages/web/src/server/discovery.ts': [
      "export const chosen = 'demo';",
      "export const plugin = 'demo-plugin';",
    ].join('\n'),
    'packages/demo/src/sample.fixtures.ts': "export const version = '9.9.9';\n",
    'packages/demo/test/example.test.ts': "export const url = 'http://localhost:9999';\n",
  };

  const findings = scanHardcodedFiles(fixture, identity);
  const keys = new Set(findings.map((finding) => `${finding.rule}|${finding.file}|${finding.detail}`));
  assertSelfTest(keys.has('literal-port|packages/demo/src/ports.ts|port:8788'), 'numeric port');
  assertSelfTest(keys.has('literal-port|packages/demo/src/ports.ts|port:8792'), 'string port');
  assertSelfTest(keys.has('literal-port|packages/demo/src/ports.ts|localhost:5173'), 'localhost URL');
  assertSelfTest(keys.has('literal-port|packages/demo/src/ports.ts|127.0.0.1:8788'), 'loopback URL');
  assertSelfTest(
    !findings.some((finding) => finding.file === 'packages/demo/src/ports.ts' && finding.line === 5),
    'comments must not trigger',
  );
  assertSelfTest(keys.has('semver-literal|packages/demo/src/versions.ts|1.2.3'), 'semver literal');
  assertSelfTest(keys.has('semver-literal|packages/demo/src/versions.ts|^2.0.0'), 'semver range');
  assertSelfTest(keys.has('home-path|packages/demo/src/homes.ts|/home/<user>'), 'unix home path');
  assertSelfTest(keys.has('home-path|packages/demo/src/homes.ts|/Users/<user>'), 'mac home path');
  assertSelfTest(keys.has('home-path|packages/demo/src/homes.ts|C:\\Users\\<user>'), 'windows home path');
  assertSelfTest(
    !findings.some(
      (finding) => finding.file === 'packages/demo/src/homes.ts' && finding.detail.includes('user/work'),
    ),
    'synthetic /home/user is allowed',
  );
  assertSelfTest(keys.has('state-root|packages/demo/src/roots.ts|.ansambel'), 'legacy state root');
  assertSelfTest(keys.has('state-root|packages/demo/src/roots.ts|.dirijen'), 'canonical state root');
  assertSelfTest(
    !findings.some(
      (finding) => finding.file === 'packages/demo/src/roots.ts' && finding.detail.includes('agent'),
    ),
    'CSS class names must not trigger state-root rule',
  );
  assertSelfTest(
    !findings.some((finding) => finding.file === 'packages/web/src/server/plugins/host-resources.ts'),
    'explicit config allowlist is exempt',
  );
  assertSelfTest(
    !findings.some((finding) => finding.file === 'packages/adapter-demo/src/descriptor.ts'),
    'own adapter descriptor is exempt',
  );
  assertSelfTest(
    !findings.some((finding) => finding.file === 'plugins/demo-plugin/src/shared.ts'),
    'own plugin id declaration is exempt',
  );
  assertSelfTest(
    keys.has('concrete-id|packages/web/src/server/discovery.ts|adapter:demo'),
    'cross-package adapter id',
  );
  assertSelfTest(
    keys.has('concrete-id|packages/web/src/server/discovery.ts|plugin:demo-plugin'),
    'cross-package plugin id',
  );
  assertSelfTest(
    !findings.some(
      (finding) =>
        finding.file === 'packages/demo/src/sample.fixtures.ts' ||
        finding.file === 'packages/demo/test/example.test.ts',
    ),
    'fixtures and tests are excluded',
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

  const newFile = {
    ...fixture,
    'packages/demo/src/new.ts': 'export const port = 8788;\n',
  };
  assertSelfTest(
    compareRatchetBaseline(scanHardcodedFiles(newFile, identity), baseline).failures.some(
      (failure) => failure.file === 'packages/demo/src/new.ts',
    ),
    'new file violation fails',
  );
  const grown = {
    ...fixture,
    'packages/demo/src/versions.ts': `${fixture['packages/demo/src/versions.ts']}\nexport const other = '3.4.5';\n`,
  };
  assertSelfTest(
    compareRatchetBaseline(scanHardcodedFiles(grown, identity), baseline).failures.some(
      (failure) => failure.file === 'packages/demo/src/versions.ts' && failure.detail === '3.4.5',
    ),
    'new detail in existing file fails',
  );
  const grownCount = {
    ...fixture,
    'packages/demo/src/versions.ts': `${fixture['packages/demo/src/versions.ts']}\nexport const again = '1.2.3';\n`,
  };
  assertSelfTest(
    compareRatchetBaseline(scanHardcodedFiles(grownCount, identity), baseline).failures.some(
      (failure) => failure.file === 'packages/demo/src/versions.ts' && failure.count > failure.allowed,
    ),
    'count growth fails',
  );
  const removed = { ...fixture };
  delete removed['packages/demo/src/homes.ts'];
  const removedComparison = compareRatchetBaseline(scanHardcodedFiles(removed, identity), baseline);
  assertSelfTest(removedComparison.failures.length === 0, 'removals are tolerated');
  assertSelfTest(removedComparison.reducedEntries >= 1, 'removals reported as reduced');

  console.log(
    'Hardcoded self-test OK: ports/URLs, semver, home paths, state roots, concrete ids, allowlists, and ratchet behavior.',
  );
}

async function main(): Promise<void> {
  const args = new Set(process.argv.slice(2));
  if (args.has('--self-test')) {
    runSelfTest();
    return;
  }
  const identity = await loadIdentity();
  const files = await collectFiles();
  const sources = await loadSourceMap(ROOT, files);
  const findings = scanHardcodedFiles(sources, identity);

  if (args.has('--write-baseline')) {
    await writeFile(
      BASELINE_PATH,
      serializeRatchetBaseline(baselineEntriesFromFindings(findings), BASELINE_NOTE),
      'utf8',
    );
    console.log(
      `Wrote hardcoded baseline: ${findings.length} finding(s) across ${Object.keys(sources).length} source files ` +
        `(${identity.adapters.length} adapters, ${identity.plugins.length} plugins).`,
    );
    return;
  }

  const baseline = await loadRatchetBaselineFile(BASELINE_PATH);
  const result = compareRatchetBaseline(findings, baseline);
  if (result.failures.length > 0) {
    console.error('Hardcoded literals above the ratchet baseline:\n');
    for (const failure of result.failures) {
      const lines = failure.lines.length > 0 ? ` (lines ${failure.lines.join(', ')})` : '';
      console.error(
        `  - [${failure.rule}] ${failure.file}: ${failure.detail} count=${failure.count} ` +
          `allowed=${failure.allowed}${lines}`,
      );
    }
    process.exit(1);
  }
  console.log(
    `Hardcoded OK: ${Object.keys(sources).length} source files checked; ${result.findingCount} ` +
      `literal finding(s) within baseline (${result.baselineEntries} entries, ` +
      `${result.reducedEntries} reduced/stale tolerated).`,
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
