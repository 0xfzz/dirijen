/**
 * Build versioning is checked against the emitted shell, not against the source
 * of `build.mjs`: if any asset URL loses its `?v=` or drifts from the service
 * worker's precache, the build itself (and this test) must fail.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

interface ShellAsset {
  readonly name: string;
  readonly versioned: boolean;
  readonly hashed: boolean;
}

interface BuildHelpers {
  readonly SHELL_ASSETS: readonly ShellAsset[];
  readonly ICON_ASSETS: readonly string[];
  assetVersion(name: string, publicDir?: string): Promise<string>;
  shellVersion(publicDir?: string): Promise<string>;
  shellPrecache(versions: Record<string, string>): string[];
  versionShellUrls(html: string, versions: Record<string, string>): { html: string; seen: Set<string> };
  assertShellVersioning(html: string, precache: readonly string[]): void;
}

const require = createRequire(import.meta.url);
const {
  ICON_ASSETS,
  SHELL_ASSETS,
  assertShellVersioning,
  assetVersion,
  shellPrecache,
  shellVersion,
  versionShellUrls,
} = require('../build.mjs') as BuildHelpers;

const VERSIONED = SHELL_ASSETS.filter((asset) => asset.versioned).map((asset) => asset.name);
const HASH = '0123456789ab';

test('asset URLs are versioned regardless of quote style or attribute order', () => {
  const versions = Object.fromEntries(VERSIONED.map((name) => [name, HASH]));
  const html = `<html><head>
    <link rel='stylesheet' href='/globals.css'>
    <script src='/theme-init.js'></script>
  </head><body><script type='module' src='/app.js'></script></body></html>`;

  const { html: rewritten, seen } = versionShellUrls(html, versions);
  assert.match(rewritten, /href='\/globals\.css\?v=0123456789ab'/);
  assert.match(rewritten, /src='\/theme-init\.js\?v=0123456789ab'/);
  assert.match(rewritten, /src='\/app\.js\?v=0123456789ab'/);
  assert.deepEqual([...seen].sort(), [...VERSIONED].sort());
  for (const name of VERSIONED) assert.doesNotMatch(rewritten, new RegExp(`['"]/${name}['"]`));
});

test('changing a shell asset changes its cache key and the build version', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-build-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const asset of SHELL_ASSETS) {
    await writeFile(join(dir, asset.name), asset.name === 'index.html' ? '<html></html>' : 'first');
  }
  for (const icon of ICON_ASSETS) {
    const target = join(dir, icon);
    await mkdir(join(target, '..'), { recursive: true });
    await writeFile(target, 'first');
  }

  const beforeAsset = await assetVersion('app.js', dir);
  const beforeShell = await shellVersion(dir);
  await writeFile(join(dir, 'app.js'), 'second');
  const afterAsset = await assetVersion('app.js', dir);
  const afterShell = await shellVersion(dir);

  assert.match(beforeAsset, /^[0-9a-f]{12}$/);
  assert.match(beforeShell, /^[0-9a-f]{16}$/);
  assert.notEqual(afterAsset, beforeAsset);
  assert.notEqual(afterShell, beforeShell);

  const icon = ICON_ASSETS[0];
  assert.ok(icon !== undefined, 'build must expose icon assets');
  await writeFile(join(dir, icon), 'changed icon bytes');
  assert.notEqual(await shellVersion(dir), afterShell, 'icon-only edits must rotate the shell version');
});

test('every emitted asset URL is versioned and matches the service-worker precache', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  const worker = await readFile(new URL('../public/sw.js', import.meta.url), 'utf8');
  const precacheMatch = /const PRECACHE_URLS = (\[[\s\S]*?\]);/.exec(worker);
  assert.ok(precacheMatch, 'sw.js must contain a generated precache list');
  const precache = JSON.parse(precacheMatch[1] ?? '[]') as string[];

  const versions: Record<string, string> = {};
  for (const name of VERSIONED) {
    const found = new RegExp(`/${name.replace('.', '\\.')}\\?v=([0-9a-f]{12})`).exec(html)?.[1];
    assert.ok(found, `index.html must version ${name}`);
    versions[name] = found;
  }
  assert.deepEqual(shellPrecache(versions), precache);
  assertShellVersioning(html, precache);

  // The assertion is meaningful: an unversioned HTML must be rejected.
  assert.throws(
    () => assertShellVersioning(html.replace(/\?v=[0-9a-f]{12}/g, ''), precache),
    /not build-versioned/,
  );
});

// --- atomic publish ----------------------------------------------------------
//
// The server serves `public/` WHILE `bun build.mjs` runs (that is the normal
// redeploy: rebuild, reload). Cleaning the live directory first opened a
// window where every asset 404'd and a reload died unstyled. Production
// builds now emit into a staging sibling and swap it in wholesale; a failed
// build must leave the previous complete shell byte-for-byte intact.

const PACKAGE_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');

async function liveShellWithSentinel(): Promise<{ dir: string; out: string; cleanup(): Promise<void> }> {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-build-atomic-'));
  const out = join(dir, 'public');
  await mkdir(out, { recursive: true });
  await writeFile(join(out, 'app.js'), 'OLD-LIVE-SHELL');
  await writeFile(join(out, 'index.html'), 'OLD-LIVE-INDEX');
  return {
    dir,
    out,
    cleanup: () => rm(dir, { recursive: true, force: true }),
  };
}

function runBuild(entry: string, out: string) {
  return spawnSync('bun', ['build.mjs', '--entry', entry, '--out', out], {
    cwd: PACKAGE_DIR,
    encoding: 'utf8',
    timeout: 120_000,
  });
}

test('a production build publishes atomically: new shell in place, no staging leftovers', async (t) => {
  const { dir, out, cleanup } = await liveShellWithSentinel();
  t.after(cleanup);
  const entry = join(dir, 'entry.mjs');
  await writeFile(entry, 'export const marker = 41 + 1;\n');

  const result = runBuild(entry, out);
  assert.equal(result.status, 0, `build failed:\n${result.stdout}\n${result.stderr}`);

  const app = await readFile(join(out, 'app.js'), 'utf8');
  assert.notEqual(app, 'OLD-LIVE-SHELL', 'the new bundle replaced the live one');
  const html = await readFile(join(out, 'index.html'), 'utf8');
  assert.match(html, /\/app\.js\?v=[0-9a-f]{12}/, 'the new index versions the new bundle');
  const siblings = await readdir(dir);
  assert.deepEqual(
    siblings.filter((name) => name.includes('.staging-') || name.includes('.old-')),
    [],
    'no staging/backup siblings survive a successful publish',
  );
});

test('a failed production build leaves the live shell untouched and cleans its staging dir', async (t) => {
  const { dir, out, cleanup } = await liveShellWithSentinel();
  t.after(cleanup);
  const entry = join(dir, 'entry.mjs');
  await writeFile(entry, 'export const = ;\n');

  const result = runBuild(entry, out);
  assert.notEqual(result.status, 0, 'a syntax-broken entry must fail the build');

  assert.equal(
    await readFile(join(out, 'app.js'), 'utf8'),
    'OLD-LIVE-SHELL',
    'the live bundle survived the failed build',
  );
  assert.equal(await readFile(join(out, 'index.html'), 'utf8'), 'OLD-LIVE-INDEX');
  const siblings = await readdir(dir);
  assert.deepEqual(
    siblings.filter((name) => name.includes('.staging-') || name.includes('.old-')),
    [],
    'the failed build dropped its staging dir instead of leaking it',
  );
});
