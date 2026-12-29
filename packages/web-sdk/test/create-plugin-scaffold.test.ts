/**
 * Plugin scaffold (plan T-09, gap G-05): a plugin created outside this repository links the SDK of the
 * host that scaffolded it, because the package is not published; one created inside keeps the version range.
 */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { readPluginManifestResult } from '../src/plugins/manifest-reader.ts';

const SDK_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = resolve(SDK_ROOT, '..', '..');
const SCRIPT = join(SDK_ROOT, 'scripts', 'create-plugin.mjs');

function scaffold(parent: string, name: string): string {
  const target = join(parent, name);
  execFileSync(process.execPath, [SCRIPT, name, '--dir', target], { stdio: 'pipe' });
  return target;
}

const readPkg = (dir: string): Record<string, unknown> =>
  JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as Record<string, unknown>;

test('outside the repository the SDK is linked from the host that ran the scaffold', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'dirijen-scaffold-'));
  try {
    const dir = scaffold(parent, 'outside-probe');
    const pkg = readPkg(dir);
    const dev = pkg['devDependencies'] as Record<string, string>;
    assert.equal(dev['@dirijen/web-sdk'], `link:${SDK_ROOT}`);
    assert.ok(existsSync(join(SDK_ROOT, 'package.json')), 'the linked folder is a real SDK');
    const meta = pkg['peerDependenciesMeta'] as Record<string, { optional?: boolean }>;
    assert.equal(meta['@dirijen/web-sdk']?.optional, true, 'the host provides the SDK at runtime');
    const manifest = await readPluginManifestResult(dir);
    assert.equal(manifest.manifest?.id, 'outside-probe', 'the generated manifest is valid');
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});

test('inside the repository the SDK stays a version range for the workspace', () => {
  const parent = join(REPO_ROOT, '.artifact', `zz-scaffold-test-${process.pid}`);
  mkdirSync(parent, { recursive: true });
  try {
    const dev = readPkg(scaffold(parent, 'inside-probe'))['devDependencies'] as Record<string, string>;
    assert.match(dev['@dirijen/web-sdk'] ?? '', /^\^\d/);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});
