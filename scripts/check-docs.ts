/**
 * Docs/commands guard.
 *
 * Checks repository Markdown docs against the tree and manifests:
 *   - relative doc links/images exist;
 *   - documented `bun run` / `--cwd` commands reference real package scripts;
 *   - state-root docs keep global config/state under `<home>/.dirijen`
 *     (`STATE_DIR_NAME`) and working-directory artifacts under `<cwd>/.ansambel`
 *     (`WORKSPACE_DIR_NAME`);
 *   - explicit export tables / `exported from` / `re-exports` claims match
 *     package/subpath/source exports;
 *   - hardcoded numeric test-count claims are flagged unless annotated with
 *     `<!-- docs-check: allow-test-count -->`;
 *   - `FORMAL.md` model totals and per-package catalog match the model files.
 *
 * Usage:
 *   bun scripts/check-docs.ts
 *   bun scripts/check-docs.ts --self-test
 */

import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scanExportClaims } from './lib/doc-claims.ts';
import { createExportScanContext, type PackageManifestInfo } from './lib/doc-exports.ts';
import {
  type DocsFinding,
  parseStateDirConstants,
  type ScriptScanContext,
  scanDocs,
  scanDocumentedScripts,
  scanRelativeDocLinks,
  scanStateRootClaims,
  scanTestCountClaims,
} from './lib/docs-scan.ts';
import { scanFormalCatalog } from './lib/formal-catalog.ts';
import { listFormalModels } from './lib/formal-model-selection.ts';
import { loadSourceMap, readDirectory, walkSourceFiles } from './lib/repo-files.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SKIP_DOC_DIRECTORIES = new Set([
  '.git',
  '.state',
  '.dirijen',
  '.ansambel',
  '.artifact',
  '.turbo',
  '.next',
  '.cache',
  'node_modules',
  'dist',
  'coverage',
  'out',
  'build',
]);

function assertSelfTest(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`docs self-test failed: ${message}`);
}

function runSelfTest(): void {
  const exists = (path: string): boolean =>
    new Set(['packages/demo', 'packages/demo/README.md', 'packages/demo/guide.md']).has(path);
  const linkDoc = [
    '# Demo',
    '[ok](./guide.md)',
    '[dir](./)',
    '[bad](./missing.md)',
    '[anchor](#section)',
    '[external](https://example.com/missing.md)',
    '![img](./missing.png)',
    '`[inline-code](./missing-inline.md)`',
    '```md',
    '[fenced](./missing-fenced.md)',
    '```',
  ].join('\n');
  const linkFindings = scanRelativeDocLinks('packages/demo/README.md', linkDoc, exists);
  assertSelfTest(
    linkFindings.length === 2 &&
      linkFindings.some((finding) => finding.detail.includes('./missing.md')) &&
      linkFindings.some((finding) => finding.detail.includes('./missing.png')),
    `relative link rule detects missing targets only: ${JSON.stringify(linkFindings)}`,
  );

  const scriptsByDir = new Map<string, ReadonlySet<string>>([
    ['packages/demo', new Set(['test', 'typecheck'])],
    ['packages/other', new Set(['typecheck', 'conformance'])],
  ]);
  const scriptContext: ScriptScanContext = {
    rootScripts: new Set(['root:only', 'check', 'verify']),
    scriptsByDir,
  };
  const scriptDoc = [
    '```bash',
    'bun run test',
    'bun run typecheck',
    'bun run --cwd ../other typecheck',
    'bun run --cwd packages/other conformance',
    'bun run root:only',
    'bun run <script>',
    'bun --cwd packages/other typecheck',
    'bun run missing-script',
    'bun run --cwd ../other missing',
    'bun run --cwd packages/other nope',
    '```',
  ].join('\n');
  const scriptFindings = scanDocumentedScripts('packages/demo/README.md', scriptDoc, scriptContext);
  assertSelfTest(
    scriptFindings.length === 3 &&
      scriptFindings.some((finding) => finding.detail.includes('"missing-script"')) &&
      scriptFindings.some(
        (finding) => finding.detail.includes('missing') && finding.detail.includes('packages/other'),
      ) &&
      scriptFindings.some((finding) => finding.detail.includes('"nope"')),
    `script rule detects missing package/root scripts: ${JSON.stringify(scriptFindings)}`,
  );
  const rootScriptFindings = scanDocumentedScripts(
    'README.md',
    '`bun run --cwd packages/demo test`\n`bun run nope-root`',
    scriptContext,
  );
  assertSelfTest(
    rootScriptFindings.length === 1 &&
      rootScriptFindings[0]?.detail.includes('nope-root') &&
      rootScriptFindings[0]?.line === 2,
    `root docs resolve --cwd against root manifest: ${JSON.stringify(rootScriptFindings)}`,
  );
  const tableScriptFindings = scanDocumentedScripts(
    'packages/demo/README.md',
    ['| Script | Purpose |', '|---|---|', '| `typecheck` | ok |', '| `build` | missing |'].join('\n'),
    scriptContext,
  );
  assertSelfTest(
    tableScriptFindings.length === 1 &&
      tableScriptFindings[0]?.detail.includes('"build"') &&
      tableScriptFindings[0]?.detail.includes('script table'),
    `script table claims verify against package scripts: ${JSON.stringify(tableScriptFindings)}`,
  );

  const constants = parseStateDirConstants(
    "export const STATE_DIR_NAME = '.dirijen';\nexport const WORKSPACE_DIR_NAME = '.ansambel';\n",
  );
  assertSelfTest(constants?.canonical === '.dirijen', 'parses canonical global state dir constant');
  assertSelfTest(constants?.legacy === '.ansambel', 'parses workspace dir constant');
  assertSelfTest(
    parseStateDirConstants("export const STATE_DIR_NAME = '.dirijen';") === undefined,
    'missing workspace constant is rejected',
  );
  const stateDoc = [
    'Default state dir: `~/.ansambel`.',
    '',
    'Store files in `<cwd>/.ansambel` by default.',
    '',
    'Global config `~/.dirijen`; workspace artifacts `<cwd>/.ansambel`.',
    '',
    'Wrong workspace root `<cwd>/.dirijen`.',
  ].join('\n');
  const stateFindings = scanStateRootClaims(
    'packages/demo/README.md',
    stateDoc,
    constants ?? { canonical: '.dirijen', legacy: '.ansambel' },
  );
  assertSelfTest(
    stateFindings.length === 2 &&
      stateFindings.every((finding) => finding.rule === 'state-root') &&
      stateFindings.map((finding) => finding.line).join(',') === '1,7',
    `state-root rule flags global .ansambel and cwd .dirijen while allowing <home>/.dirijen and <cwd>/.ansambel: ${JSON.stringify(stateFindings)}`,
  );

  const testCountDoc = [
    'Runs 42 tests.',
    '`bun run test` # 11 test files',
    'tests (5 files)',
    '288 distinct states, pass.',
    '<!-- docs-check: allow-test-count -->',
    'Validated 7 tests.',
    '42 test cases cover it.',
  ].join('\n');
  const testCountFindings = scanTestCountClaims('packages/demo/README.md', testCountDoc);
  assertSelfTest(
    testCountFindings.length === 4 &&
      testCountFindings.map((finding) => finding.line).join(',') === '1,2,3,7',
    `test-count rule flags numeric claims unless annotated: ${JSON.stringify(testCountFindings)}`,
  );

  const exportSources: Record<string, string> = {
    'packages/demo/src/index.ts': [
      "export { alpha, type Beta } from './inner.ts';",
      "export * from './more.ts';",
      "export { shared } from '@scope/other';",
    ].join('\n'),
    'packages/demo/src/inner.ts': 'export const alpha = 1;\nexport interface Beta {}\n',
    'packages/demo/src/more.ts': [
      'export function gamma() {}',
      'export const DEFAULT_ONE = 1;',
      'export const HttpError = 1;',
      'export const parseJsonBody = 1;',
    ].join('\n'),
    'packages/demo/src/file.ts': 'export const onlyHere = 1;\n',
    'packages/other/src/index.ts': 'export const shared = 1;\n',
  };
  const manifests: PackageManifestInfo[] = [
    { name: '@scope/demo', dir: 'packages/demo', exports: { '.': './src/index.ts' } },
    { name: '@scope/other', dir: 'packages/other', exports: { '.': './src/index.ts' } },
  ];
  const exportContext = createExportScanContext({ sources: exportSources, manifests });
  const exportDoc = [
    '# Demo',
    '',
    '| Area | Key exports | Notes |',
    '|---|---|---|',
    '| Core | `alpha`, `Beta`, `gamma`, `DEFAULT_*`, `shared` | ok |',
    '| Broken | `ghost`, `NOPE_*` | bad |',
    '',
    '| File | Primitive | Key exports |',
    '|---|---|---|',
    '| `src/file.ts` | thing | `onlyHere`, `missingHere` |',
    '',
    '`@scope/demo` re-exports `shared` from `@scope/other`.',
    '',
    '`ghostProse`, `alpha` (exported by `@scope/demo`).',
    '',
    'HTTP helpers (`HttpError`, `parseJsonBody`, `missingParen`) are re-exported directly from `@scope/demo`.',
  ].join('\n');
  const exportFindings = scanExportClaims('packages/demo/README.md', exportDoc, exportContext);
  const exportDetails = exportFindings.map((finding) => finding.detail).join('\n');
  assertSelfTest(
    exportFindings.length === 5 &&
      exportDetails.includes('"ghost"') &&
      exportDetails.includes('"NOPE_*"') &&
      exportDetails.includes('"missingHere"') &&
      exportDetails.includes('"ghostProse"') &&
      exportDetails.includes('"missingParen"'),
    `export-claim rule detects missing symbols across tables/files/prose: ${exportDetails}`,
  );
  assertSelfTest(
    !exportDetails.includes('"alpha"') &&
      !exportDetails.includes('"Beta"') &&
      !exportDetails.includes('"DEFAULT_*"') &&
      !exportDetails.includes('"HttpError"') &&
      !exportDetails.includes('"shared"'),
    `export-claim rule accepts real exports and re-exports: ${exportDetails}`,
  );

  const combined = scanDocs(
    {
      'packages/demo/README.md': [
        '# Demo',
        '[bad](./nope.md)',
        '```bash',
        'bun run missing-script',
        '```',
        'Default `~/.ansambel` root.',
        '42 tests.',
      ].join('\n'),
      'packages/demo/claims.md': '| Area | Key exports |\n|---|---|\n| Core | `ghost` |\n',
    },
    {
      exists,
      scripts: scriptContext,
      stateDirs: constants ?? { canonical: '.dirijen', legacy: '.ansambel' },
      exports: exportContext,
    },
  );
  const rules = new Set(combined.map((finding) => finding.rule));
  for (const expected of ['doc-link', 'doc-script', 'state-root', 'api-export', 'test-count'] as const) {
    assertSelfTest(rules.has(expected), `scanDocs reports ${expected}`);
  }

  const formalModels = [
    'packages/demo/formal/alpha.tla.ts',
    'packages/demo/formal/beta.tla.ts',
    'plugins/extra/formal/gamma.tla.ts',
  ];
  const truthfulCatalog = [
    'Currently **3 models**.',
    '## Model catalog',
    'Derived from the files (3 total).',
    '- `packages/demo` (2): `alpha`, `beta`',
    '- `plugins/extra` (1): `gamma`',
  ].join('\n');
  assertSelfTest(
    scanFormalCatalog('FORMAL.md', truthfulCatalog, formalModels).length === 0,
    'formal catalog accepts claims that match the files',
  );
  const staleCatalog = [
    'Currently **2 models**.',
    '## Model catalog',
    'Derived from the files (4 total).',
    '- `packages/demo` (1): `alpha`, `removed`',
  ].join('\n');
  const formalFindings = scanFormalCatalog('FORMAL.md', staleCatalog, formalModels);
  assertSelfTest(
    formalFindings.map((finding) => finding.line).join(',') === '1,3,4,4,4,2' &&
      formalFindings.every((finding) => finding.rule === 'formal-count'),
    `formal catalog flags stale totals, counts, names, and packages: ${JSON.stringify(formalFindings)}`,
  );

  console.log(
    'Docs self-test OK: link, script, state-root, API export, test-count, and formal-count fixtures all detect failures.',
  );
}

async function walkMarkdown(directory: string, out: string[]): Promise<void> {
  for (const entry of await readDirectory(directory)) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      if (!SKIP_DOC_DIRECTORIES.has(entry.name)) await walkMarkdown(path, out);
    } else if (entry.isFile() && entry.name.endsWith('.md')) {
      out.push(path);
    }
  }
}

async function collectDocFiles(): Promise<string[]> {
  const files: string[] = [];
  await walkMarkdown(ROOT, files);
  return files.map((file) => relative(ROOT, file).replace(/\\/g, '/')).sort();
}

function flattenExports(value: unknown): Record<string, string> {
  if (typeof value === 'string') return { '.': value };
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {};
  const exportsMap: Record<string, string> = {};
  for (const [key, target] of Object.entries(value)) {
    if (typeof target === 'string') {
      exportsMap[key] = target;
      continue;
    }
    if (typeof target === 'object' && target !== null) {
      const nested = Object.values(target).find((candidate) => typeof candidate === 'string');
      if (typeof nested === 'string') exportsMap[key] = nested;
    }
  }
  return exportsMap;
}

async function loadManifest(
  dir: string,
  required: boolean,
): Promise<
  { name: string; dir: string; exports: Record<string, string>; scripts: Record<string, unknown> } | undefined
> {
  const path = join(ROOT, dir, 'package.json');
  let raw: string;
  try {
    raw = await readFile(path, 'utf8');
  } catch (error) {
    if (!required && error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined;
    throw error;
  }
  const parsed = JSON.parse(raw) as unknown;
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(`${dir}/package.json must contain a JSON object`);
  }
  const manifest = parsed as Record<string, unknown>;
  const name = typeof manifest.name === 'string' ? manifest.name : '';
  const scripts =
    typeof manifest.scripts === 'object' && manifest.scripts !== null && !Array.isArray(manifest.scripts)
      ? (manifest.scripts as Record<string, unknown>)
      : {};
  return { name, dir, exports: flattenExports(manifest.exports), scripts };
}

async function collectWorkspaceManifests(): Promise<
  {
    name: string;
    dir: string;
    exports: Record<string, string>;
    scripts: Record<string, unknown>;
  }[]
> {
  const manifests: {
    name: string;
    dir: string;
    exports: Record<string, string>;
    scripts: Record<string, unknown>;
  }[] = [];
  for (const top of ['packages', 'plugins']) {
    for (const entry of await readDirectory(join(ROOT, top))) {
      if (!entry.isDirectory()) continue;
      const manifest = await loadManifest(`${top}/${entry.name}`, false);
      if (manifest !== undefined) manifests.push(manifest);
    }
  }
  return manifests.sort((a, b) => a.dir.localeCompare(b.dir));
}

async function collectSourceFiles(): Promise<string[]> {
  const files: string[] = [];
  for (const top of ['packages', 'plugins']) {
    for (const entry of await readDirectory(join(ROOT, top))) {
      if (!entry.isDirectory()) continue;
      await walkSourceFiles(join(ROOT, top, entry.name, 'src'), files);
    }
  }
  const serverEntry = join(ROOT, 'packages', 'web', 'server.ts');
  if (existsSync(serverEntry)) files.push(serverEntry);
  return [...new Set(files)].sort();
}

async function main(): Promise<void> {
  const args = new Set(process.argv.slice(2));
  if (args.has('--self-test')) {
    runSelfTest();
    return;
  }

  const docFiles = await collectDocFiles();
  const docs = await loadSourceMap(
    ROOT,
    docFiles.map((file) => join(ROOT, file)),
  );
  const rootManifest = await loadManifest('.', true);
  if (rootManifest === undefined) throw new Error('root package.json is missing');
  const workspaceManifests = await collectWorkspaceManifests();
  const scriptsByDir = new Map<string, ReadonlySet<string>>(
    workspaceManifests.map((manifest) => [manifest.dir, new Set(Object.keys(manifest.scripts))]),
  );
  const scripts: ScriptScanContext = {
    rootScripts: new Set(Object.keys(rootManifest.scripts)),
    scriptsByDir,
  };

  const platformConfigPath = 'packages/platform/src/config.ts';
  const stateDirs = parseStateDirConstants(await readFile(join(ROOT, platformConfigPath), 'utf8'));
  const findings: DocsFinding[] = [];
  if (stateDirs === undefined) {
    findings.push({
      rule: 'state-root',
      file: platformConfigPath,
      line: 1,
      detail: 'missing distinct STATE_DIR_NAME / WORKSPACE_DIR_NAME string constants',
    });
  }
  const resolvedStateDirs = stateDirs ?? { canonical: '', legacy: '' };

  const sourceFiles = await collectSourceFiles();
  const sources = await loadSourceMap(ROOT, sourceFiles);
  const exportContext = createExportScanContext({
    sources,
    manifests: workspaceManifests.map((manifest) => ({
      name: manifest.name,
      dir: manifest.dir,
      exports: manifest.exports,
    })),
  });

  findings.push(
    ...scanDocs(docs, {
      exists: (repoPath) => existsSync(join(ROOT, repoPath)),
      scripts,
      stateDirs: resolvedStateDirs,
      exports: exportContext,
    }),
  );

  const formalModels = (await listFormalModels(ROOT)).map((file) => relative(ROOT, file).replace(/\\/g, '/'));
  findings.push(...scanFormalCatalog('FORMAL.md', docs['FORMAL.md'] ?? '', formalModels));

  if (findings.length > 0) {
    console.error('Documentation / command guard violations:\n');
    for (const finding of findings) {
      console.error(`  - [${finding.rule}] ${finding.file}:${finding.line}: ${finding.detail}`);
    }
    process.exit(1);
  }
  console.log(
    `Docs check OK: ${docFiles.length} Markdown files verified for links, documented scripts, ` +
      `state-root constants (global ${resolvedStateDirs.canonical}, workspace ${resolvedStateDirs.legacy}), ` +
      `API export claims, test-count claims, and ${formalModels.length} formal models.`,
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
