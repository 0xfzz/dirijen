/**
 * Package-script uniformity guard.
 *
 * Verifies that root, workspace package, and plugin manifests follow the shared
 * script template documented in `scripts/lib/package-scripts.ts`:
 *   - root declares verify/check/typecheck/test/formal/lint/format with the
 *     expected workflow entrypoints;
 *   - every package/plugin declares `test` (bun test + typecheck/build) and
 *     `typecheck` (`tsc -p .`);
 *   - every plugin declares `build` (`bun build.mjs`);
 *   - `packages/web` declares `build` and `start`;
 *   - extra scripts remain allowed.
 *
 * Usage:
 *   bun scripts/check-package-scripts.ts
 *   bun scripts/check-package-scripts.ts --self-test
 */

import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  auditPackageScripts,
  type RootManifest,
  type WorkspaceKind,
  type WorkspaceManifest,
} from './lib/package-scripts.ts';
import { readDirectory } from './lib/repo-files.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

function assertSelfTest(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`package-scripts self-test failed: ${message}`);
}

function validRoot(): RootManifest {
  return {
    scripts: {
      verify: 'bun run check && bun run typecheck && bun run test',
      check: 'biome check packages plugins scripts && bun scripts/check-strict.ts',
      typecheck: "bun run --filter '*' --if-present typecheck",
      test: "bun run --filter '*' --if-present test",
      formal: 'bun scripts/run-formal.ts',
      lint: 'biome lint packages plugins scripts',
      format: 'biome format --write packages plugins scripts',
      extra: 'echo allowed',
    },
  };
}

function validWorkspaces(): WorkspaceManifest[] {
  return [
    {
      dir: 'packages/demo',
      kind: 'package',
      name: '@scope/demo',
      scripts: {
        test: 'bun run typecheck && bun test --timeout 30000 test/*.test.ts',
        typecheck: 'tsc -p .',
        extra: 'echo allowed',
      },
    },
    {
      dir: 'packages/web',
      kind: 'package',
      name: '@scope/web',
      scripts: {
        test: 'bun run lint:ui && bun run build && bun run typecheck && bun test test/*.test.ts',
        typecheck: 'tsc -p .',
        build: 'bun build.mjs',
        start: 'bun server.ts',
      },
    },
    {
      dir: 'plugins/demo',
      kind: 'plugin',
      name: '@scope/plugin-demo',
      scripts: {
        test: 'bun run build && bun test --timeout 30000 test/*.test.ts',
        typecheck: 'tsc -p .',
        build: 'bun build.mjs',
        extra: 'echo allowed',
      },
    },
  ];
}

function runSelfTest(): void {
  const valid = auditPackageScripts(validRoot(), validWorkspaces());
  assertSelfTest(valid.length === 0, `valid fixture passes: ${JSON.stringify(valid)}`);

  const workspaces = validWorkspaces();
  const demo = workspaces[0];
  const web = workspaces[1];
  const plugin = workspaces[2];
  if (demo === undefined || web === undefined || plugin === undefined) {
    throw new Error('package-scripts self-test fixture setup failed');
  }

  const missingPackageTest = auditPackageScripts(validRoot(), [
    { ...demo, scripts: { typecheck: 'tsc -p .' } },
    web,
    plugin,
  ]);
  assertSelfTest(
    missingPackageTest.some((finding) => finding.script === 'test' && finding.detail.includes('missing')),
    'missing package test script fails',
  );

  const missingPackageTypecheck = auditPackageScripts(validRoot(), [
    { ...demo, scripts: { test: 'bun run typecheck && bun test' } },
    web,
    plugin,
  ]);
  assertSelfTest(
    missingPackageTypecheck.some(
      (finding) => finding.script === 'typecheck' && finding.detail.includes('missing'),
    ),
    'missing package typecheck script fails',
  );

  const missingPluginBuild = auditPackageScripts(validRoot(), [
    demo,
    web,
    { ...plugin, scripts: { test: plugin.scripts.test, typecheck: 'tsc -p .' } },
  ]);
  assertSelfTest(
    missingPluginBuild.some(
      (finding) => finding.file === 'plugins/demo/package.json' && finding.script === 'build',
    ),
    'missing plugin build script fails',
  );

  const pluginMissingTestStep = auditPackageScripts(validRoot(), [
    demo,
    web,
    { ...plugin, scripts: { ...plugin.scripts, test: 'bun test test/*.test.ts' } },
  ]);
  assertSelfTest(
    pluginMissingTestStep.some(
      (finding) => finding.script === 'test' && finding.detail.includes('typecheck or build'),
    ),
    'plugin test without typecheck/build fails',
  );

  const packageMissingBunTest = auditPackageScripts(validRoot(), [
    { ...demo, scripts: { ...demo.scripts, test: 'bun run typecheck' } },
    web,
    plugin,
  ]);
  assertSelfTest(
    packageMissingBunTest.some((finding) => finding.script === 'test' && finding.detail.includes('bun test')),
    'test script without bun test fails',
  );

  const packageMissingTypecheckStep = auditPackageScripts(validRoot(), [
    { ...demo, scripts: { ...demo.scripts, test: 'bun test test/*.test.ts' } },
    web,
    plugin,
  ]);
  assertSelfTest(
    packageMissingTypecheckStep.some(
      (finding) => finding.script === 'test' && finding.detail.includes('bun run typecheck'),
    ),
    'package test without typecheck fails',
  );

  const wrongTypecheckShape = auditPackageScripts(validRoot(), [
    { ...demo, scripts: { ...demo.scripts, typecheck: 'bun x tsc --noEmit' } },
    web,
    plugin,
  ]);
  assertSelfTest(
    wrongTypecheckShape.some(
      (finding) => finding.script === 'typecheck' && finding.detail.includes('expected "tsc -p ."'),
    ),
    'non-uniform typecheck shape fails',
  );

  const webMissingStart = auditPackageScripts(validRoot(), [
    demo,
    { ...web, scripts: { ...web.scripts, start: undefined } },
    plugin,
  ]);
  assertSelfTest(
    webMissingStart.some(
      (finding) => finding.file === 'packages/web/package.json' && finding.script === 'start',
    ),
    'web missing start fails',
  );

  const missingWorkspaceName = auditPackageScripts(validRoot(), [{ ...demo, name: undefined }, web, plugin]);
  assertSelfTest(
    missingWorkspaceName.some((finding) => finding.detail.includes('missing package name')),
    'workspace missing manifest name fails',
  );

  const missingRootVerify = auditPackageScripts(
    { scripts: { ...validRoot().scripts, verify: undefined } },
    validWorkspaces(),
  );
  assertSelfTest(
    missingRootVerify.some((finding) => finding.file === 'package.json' && finding.script === 'verify'),
    'missing root verify fails',
  );

  const incompleteVerify = auditPackageScripts(
    { scripts: { ...validRoot().scripts, verify: 'bun run check' } },
    validWorkspaces(),
  );
  assertSelfTest(
    incompleteVerify.filter((finding) => finding.script === 'verify').length === 2,
    'root verify must invoke check, typecheck, and test',
  );

  const wrongFormal = auditPackageScripts(
    { scripts: { ...validRoot().scripts, formal: 'node scripts/other.ts' } },
    validWorkspaces(),
  );
  assertSelfTest(
    wrongFormal.some(
      (finding) => finding.script === 'formal' && finding.detail.includes('scripts/run-formal.ts'),
    ),
    'root formal must run scripts/run-formal.ts',
  );

  const wrongPluginBuild = auditPackageScripts(validRoot(), [
    demo,
    web,
    { ...plugin, scripts: { ...plugin.scripts, build: 'tsc -p .' } },
  ]);
  assertSelfTest(
    wrongPluginBuild.some(
      (finding) => finding.script === 'build' && finding.detail.includes('bun build.mjs'),
    ),
    'plugin build shape must stay uniform',
  );

  console.log(
    'Package-scripts self-test OK: missing/malformed workspace, plugin, web, and root scripts are detected.',
  );
}

async function readManifest(path: string): Promise<Record<string, unknown>> {
  const raw = JSON.parse(await readFile(path, 'utf8')) as unknown;
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error(`${path} must contain a JSON object`);
  }
  return raw as Record<string, unknown>;
}

function scriptsOf(manifest: Record<string, unknown>, path: string): Readonly<Record<string, unknown>> {
  const scripts = manifest.scripts;
  if (scripts === undefined) return {};
  if (typeof scripts !== 'object' || scripts === null || Array.isArray(scripts)) {
    throw new Error(`${path} "scripts" must be a JSON object`);
  }
  return scripts as Record<string, unknown>;
}

async function collectWorkspaces(): Promise<WorkspaceManifest[]> {
  const workspaces: WorkspaceManifest[] = [];
  for (const [top, kind] of [
    ['packages', 'package'],
    ['plugins', 'plugin'],
  ] as const satisfies readonly (readonly [string, WorkspaceKind])[]) {
    for (const entry of await readDirectory(join(ROOT, top))) {
      if (!entry.isDirectory()) continue;
      const dir = `${top}/${entry.name}`;
      const manifestPath = join(ROOT, dir, 'package.json');
      let manifest: Record<string, unknown>;
      try {
        manifest = await readManifest(manifestPath);
      } catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
          workspaces.push({ dir, kind, scripts: {} });
          continue;
        }
        throw error;
      }
      workspaces.push({
        dir,
        kind,
        name: typeof manifest.name === 'string' ? manifest.name : undefined,
        scripts: scriptsOf(manifest, `${dir}/package.json`),
      });
    }
  }
  return workspaces.sort((a, b) => a.dir.localeCompare(b.dir));
}

async function main(): Promise<void> {
  const args = new Set(process.argv.slice(2));
  if (args.has('--self-test')) {
    runSelfTest();
    return;
  }

  const rootManifest = await readManifest(join(ROOT, 'package.json'));
  const root: RootManifest = { scripts: scriptsOf(rootManifest, 'package.json') };
  const workspaces = await collectWorkspaces();
  const findings = auditPackageScripts(root, workspaces);
  if (findings.length > 0) {
    console.error('Package-script uniformity violations:\n');
    for (const finding of findings) {
      console.error(`  - ${finding.file}: ${finding.script}: ${finding.detail}`);
    }
    process.exit(1);
  }
  console.log(
    `Package scripts OK: root template and ${workspaces.length} workspace manifests ` +
      `(${workspaces.filter((workspace) => workspace.kind === 'package').length} packages, ` +
      `${workspaces.filter((workspace) => workspace.kind === 'plugin').length} plugins) match the shared script contract.`,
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
