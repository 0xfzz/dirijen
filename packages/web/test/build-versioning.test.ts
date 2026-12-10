/**
 * Build versioning is checked against the emitted shell, not against the source
 * of `build.mjs`: if any asset URL loses its `?v=` or drifts from the service
 * worker's precache, the build itself (and this test) must fail.
 */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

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
