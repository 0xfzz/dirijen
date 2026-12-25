/**
 * Boundary tests for `@dirijen/runtime` and the package dependency DAG.
 *
 *   protocol/          ─▶ (nothing)
 *   platform/          ─▶ protocol                    (only)
 *   harness-kit/       ─▶ protocol, platform          (no engine, no exec)
 *   exec/              ─▶ protocol, platform, harness-kit
 *   acp/               ─▶ protocol, platform, harness-kit   (never exec)
 *   runtime/           ─▶ protocol, platform, effect, valibot  (only)
 *   adapter-* / src    ─✗─ @dirijen/runtime (deps & src)
 *   runtime/src        ─✗─ adapter-* / cli / web
 */

import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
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

test('layer dependency DAG holds across protocol, platform, harness-kit, acp, exec, and runtime', async () => {
  assert.deepEqual(Object.keys((await manifest('protocol')).dependencies ?? {}), []);
  assert.deepEqual(Object.keys((await manifest('platform')).dependencies ?? {}).sort(), [
    '@dirijen/protocol',
    '@napi-rs/canvas',
  ]);
  assert.deepEqual(Object.keys((await manifest('harness-kit')).dependencies ?? {}).sort(), [
    '@dirijen/platform',
    '@dirijen/protocol',
    'diff',
    'effect',
    'valibot',
  ]);
  assert.deepEqual(Object.keys((await manifest('runtime')).dependencies ?? {}).sort(), [
    '@dirijen/platform',
    '@dirijen/protocol',
    'effect',
    'valibot',
  ]);
  const acpDeps = Object.keys((await manifest('acp')).dependencies ?? {});
  assert.equal(acpDeps.includes('@dirijen/exec'), false, '@dirijen/acp must not depend on @dirijen/exec');
});

test('acp and exec keep runtime out of production dependency fields', async () => {
  for (const name of ['acp', 'exec']) {
    const pkg = await manifest(name);
    for (const field of ['dependencies', 'optionalDependencies', 'peerDependencies'] as const) {
      const deps = (pkg as Record<string, unknown>)[field];
      if (deps === null || typeof deps !== 'object' || Array.isArray(deps)) continue;
      assert.equal(
        Object.hasOwn(deps, '@dirijen/runtime'),
        false,
        `${pkg.name} ${field} must not include @dirijen/runtime`,
      );
    }
  }
});

test('platform/src stays a pure OS/SQLite seam without engine imports', async () => {
  const offenders: string[] = [];
  const platformDir = join(PKGS, 'platform', 'src');
  for (const file of await filesUnder(platformDir)) {
    for (const spec of importSpecsOf(await readFile(file, 'utf8'))) {
      const relativeInside =
        spec.startsWith('.') && !relative(platformDir, resolve(dirname(file), spec)).startsWith('..');
      // The image codec is an optional platform adapter behind `ImageTranscoderPort`
      // and is imported lazily from `media.ts` only.
      const isLazyMediaCodec = spec === '@napi-rs/canvas' && relative(platformDir, file) === 'media.ts';
      const ok =
        spec === '@dirijen/protocol' || spec.startsWith('node:') || relativeInside || isLazyMediaCodec;
      if (!ok) offenders.push(`${file} -> ${spec}`);
    }
  }
  assert.deepEqual(offenders, [], 'packages/platform/src must stay isolated from engine and toolkit modules');
});

test('wrapper/toolkit packages do not import the runtime engine', async () => {
  const offenders: string[] = [];
  for (const dir of await packageNames()) {
    const pkg = await manifest(dir);
    if (!pkg.name) continue;
    const isWrapperSide =
      pkg.name.startsWith('@dirijen/adapter-') ||
      [
        '@dirijen/platform',
        '@dirijen/harness-kit',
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
    'wrappers, toolkits, platform, and web-sdk must not import the runtime engine',
  );
});

test('web-sdk, platform, plugins, and adapters stay Effect-free', async () => {
  const offenders: string[] = [];
  const checkedPackages = ['web-sdk', 'platform'];
  for (const entry of await readdir(join(PKGS, '..', 'plugins'), { withFileTypes: true })) {
    if (entry.isDirectory()) checkedPackages.push(`../plugins/${entry.name}`);
  }
  for (const entry of await packageNames()) {
    const pkg = await manifest(entry);
    if (pkg.name?.startsWith('@dirijen/adapter-')) checkedPackages.push(entry);
  }
  const scan = async (root: string, label: string): Promise<void> => {
    const pkgPath = join(PKGS, root, 'package.json');
    let pkg: Manifest;
    try {
      pkg = JSON.parse(await readFile(pkgPath, 'utf8')) as Manifest;
    } catch {
      return;
    }
    for (const field of ['dependencies', 'optionalDependencies', 'peerDependencies'] as const) {
      const deps = (pkg as Record<string, unknown>)[field];
      if (deps && typeof deps === 'object' && !Array.isArray(deps) && Object.hasOwn(deps, 'effect')) {
        offenders.push(`${label} package.json ${field} must not include effect`);
      }
    }
    for (const file of await sourceFilesUnder(join(PKGS, root, 'src'))) {
      for (const spec of importSpecsOf(await readFile(file, 'utf8'))) {
        if (spec === 'effect' || spec.startsWith('effect/')) offenders.push(`${file} -> ${spec}`);
      }
    }
  };
  for (const pkg of checkedPackages) await scan(pkg, pkg);
  assert.deepEqual(offenders, [], 'boundary packages must stay Effect-free');
});

test('plugins depend only on SDK/contracts and never import the runtime engine', async () => {
  const pluginsRoot = join(PKGS, '..', 'plugins');
  const offenders: string[] = [];
  for (const entry of await readdir(pluginsRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const pluginDir = join(pluginsRoot, entry.name);
    const pkgPath = join(pluginDir, 'package.json');
    let pkg: Manifest;
    try {
      pkg = JSON.parse(await readFile(pkgPath, 'utf8')) as Manifest;
    } catch {
      continue;
    }
    for (const dep of Object.keys(pkg.dependencies ?? {})) {
      if (
        dep === '@dirijen/runtime' ||
        dep === '@dirijen/web' ||
        dep === '@dirijen/cli' ||
        dep === '@dirijen/coordination' ||
        dep === '@dirijen/exec'
      ) {
        offenders.push(`${pkg.name ?? entry.name} dependency -> ${dep}`);
      }
    }
    for (const file of await sourceFilesUnder(join(pluginDir, 'src'))) {
      for (const spec of importSpecsOf(await readFile(file, 'utf8'))) {
        if (
          spec === '@dirijen/runtime' ||
          spec.startsWith('@dirijen/runtime/') ||
          spec === '@dirijen/web' ||
          spec === '@dirijen/cli' ||
          spec === '@dirijen/coordination' ||
          spec === '@dirijen/exec'
        ) {
          offenders.push(`${file} -> ${spec}`);
        }
      }
    }
  }
  assert.deepEqual(offenders, [], 'plugins must stay free of engine/server packages');
});

async function sourceFilesUnder(dir: string): Promise<string[]> {
  const out: string[] = [];
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);

  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await sourceFilesUnder(path)));
    else if (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx')) out.push(path);
  }
  return out;
}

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
  const harnessIds = ['claude', 'codex', 'agy', 'opencode', 'pi', 'commandcode'];
  const offenders: string[] = [];
  for (const file of await filesUnder(join(PKGS, 'runtime', 'src'))) {
    const source = await readFile(file, 'utf8');
    for (const id of harnessIds) {
      if (new RegExp(`adapter\\.id\\s*===?\\s*['"]${id}['"]`).test(source)) offenders.push(`${file}: ${id}`);
    }
  }
  assert.deepEqual(offenders, []);
});
