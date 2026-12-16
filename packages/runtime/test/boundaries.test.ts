/**
 * Boundary tests for `@dirijen/runtime` and the package dependency DAG.
 *
 *   protocol/          ─▶ (nothing)
 *   platform/          ─▶ protocol                    (only)
 *   adapter-utils/     ─▶ protocol, platform          (no engine, no exec)
 *   exec/              ─▶ protocol, platform, adapter-utils
 *   acp/               ─▶ protocol, platform, adapter-utils   (never exec)
 *   runtime/           ─▶ protocol, platform          (only)
 *   adapter-* / src    ─✗─ @dirijen/runtime (deps & src)
 *   runtime/src        ─✗─ adapter-* / cli / web
 */

import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const PKGS = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

type Manifest = {
  name?: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
};

async function manifest(name: string): Promise<Manifest> {
  return JSON.parse(await readFile(join(PKGS, name, 'package.json'), 'utf8')) as Manifest;
}

async function packageNames(): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(PKGS, { withFileTypes: true })) {
    if (entry.isDirectory()) out.push(entry.name);
  }
  return out;
}

const importSpecsOf = (source: string): string[] =>
  [
    ...source.matchAll(/(?:from|import)\s+['"]([^'"]+)['"]/g),
    ...source.matchAll(/import\s*\(\s*['"]([^'"]+)['"]\s*\)/g),
  ].map((m) => m[1] as string);

async function filesUnder(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await filesUnder(path)));
    else if (entry.name.endsWith('.ts')) out.push(path);
  }
  return out;
}

test('layer dependency DAG holds across protocol, platform, adapter-utils, acp, exec, and runtime', async () => {
  assert.deepEqual(Object.keys((await manifest('protocol')).dependencies ?? {}), []);
  assert.deepEqual(Object.keys((await manifest('platform')).dependencies ?? {}).sort(), [
    '@dirijen/protocol',
  ]);
  assert.deepEqual(Object.keys((await manifest('adapter-utils')).dependencies ?? {}).sort(), [
    '@dirijen/platform',
    '@dirijen/protocol',
  ]);
  assert.deepEqual(Object.keys((await manifest('runtime')).dependencies ?? {}).sort(), [
    '@dirijen/platform',
    '@dirijen/protocol',
  ]);
  const acpDeps = Object.keys((await manifest('acp')).dependencies ?? {});
  assert.equal(acpDeps.includes('@dirijen/exec'), false, '@dirijen/acp must not depend on @dirijen/exec');
});

test('platform/src stays a pure OS/SQLite seam without engine imports', async () => {
  const offenders: string[] = [];
  const platformDir = join(PKGS, 'platform', 'src');
  for (const file of await filesUnder(platformDir)) {
    for (const spec of importSpecsOf(await readFile(file, 'utf8'))) {
      const ok = spec === '@dirijen/protocol' || spec.startsWith('node:') || spec.startsWith('./');
      if (!ok) offenders.push(`${file} -> ${spec}`);
    }
  }
  assert.deepEqual(offenders, [], 'packages/platform/src must stay isolated from engine and toolkit modules');
});

test('wrapper/toolkit packages neither depend on nor import @dirijen/runtime in src/', async () => {
  const offenders: string[] = [];
  for (const dir of await packageNames()) {
    const pkg = await manifest(dir);
    if (!pkg.name) continue;
    const isWrapperSide =
      pkg.name.startsWith('@dirijen/adapter-') ||
      [
        '@dirijen/platform',
        '@dirijen/adapter-utils',
        '@dirijen/exec',
        '@dirijen/acp',
        '@dirijen/web-sdk',
      ].includes(pkg.name);
    if (!isWrapperSide) continue;
    if (pkg.dependencies?.['@dirijen/runtime']) {
      offenders.push(`${pkg.name} package.json dependencies must not include @dirijen/runtime`);
    }
    for (const file of await filesUnder(join(PKGS, dir, 'src'))) {
      for (const spec of importSpecsOf(await readFile(file, 'utf8'))) {
        if (spec === '@dirijen/runtime' || spec.startsWith('@dirijen/runtime/')) {
          offenders.push(`${file} -> ${spec}`);
        }
      }
    }
  }
  assert.deepEqual(
    offenders,
    [],
    'wrappers, toolkits, platform, and web-sdk must neither depend on nor import @dirijen/runtime in src/',
  );
});

test('runtime hosts (cli, web) carry @dirijen/runtime in production dependencies', async () => {
  for (const name of ['cli', 'web']) {
    const pkg = await manifest(name);
    assert.ok(pkg.dependencies?.['@dirijen/runtime'], `${pkg.name} must depend on @dirijen/runtime`);
  }
});

test('runtime/src and protocol/src import no adapter, cli, or web package', async () => {
  const forbidden = ['adapter-', '@dirijen/cli', '@dirijen/web', 'packages/cli/', 'packages/web/'];
  const offenders: string[] = [];
  for (const name of ['runtime', 'protocol']) {
    for (const file of await filesUnder(join(PKGS, name, 'src'))) {
      for (const spec of importSpecsOf(await readFile(file, 'utf8'))) {
        if (forbidden.some((f) => spec.includes(f))) offenders.push(`${file} -> ${spec}`);
      }
    }
  }
  assert.deepEqual(offenders, []);
});

test('no EventEmitter in runtime/src (async generators instead)', async () => {
  const offenders: string[] = [];
  for (const file of await filesUnder(join(PKGS, 'runtime', 'src'))) {
    if (/EventEmitter/.test(await readFile(file, 'utf8'))) offenders.push(file);
  }
  assert.deepEqual(offenders, []);
});

test('no adapter-id branching inside runtime/src', async () => {
  // `if (adapter.id === '<some harness>')` in the engine is rejected in review.
  // The list below is the guard's own vocabulary — the one place runtime tests name a harness.
  const harnessIds = ['claude', 'codex', 'agy', 'opencode', 'pi'];
  const offenders: string[] = [];
  for (const file of await filesUnder(join(PKGS, 'runtime', 'src'))) {
    const source = await readFile(file, 'utf8');
    for (const id of harnessIds) {
      if (new RegExp(`adapter\\.id\\s*===?\\s*['"]${id}['"]`).test(source)) offenders.push(`${file}: ${id}`);
    }
  }
  assert.deepEqual(offenders, []);
});
