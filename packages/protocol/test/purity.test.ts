/**
 * Purity tests for `@dirijen/protocol`.
 *
 * The protocol is the pure contract: zero I/O, zero state, zero dependencies.
 * These tests fail the build if that boundary erodes — a `node:` import, a
 * timer, a stateful class, or runtime logic creeping back in.
 *
 *   protocol/src  ─✗─  node:*, bun:*, any package import, timers/fetch/process
 *   protocol/src  ─✗─  classes (except DirijenError and subclasses in errors.ts)
 *   protocol      ─✗─  production dependencies in package.json
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const PKG = join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = join(PKG, 'src');

async function filesUnder(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await filesUnder(path)));
    else if (entry.name.endsWith('.ts')) out.push(path);
  }
  return out;
}

const importSpecsOf = (source: string): string[] =>
  [
    ...source.matchAll(/(?:from|import)\s+['"]([^'"]+)['"]/g),
    ...source.matchAll(/import\s*\(\s*['"]([^'"]+)['"]\s*\)/g),
  ].map((m) => m[1] as string);

const stripComments = (source: string): string =>
  source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*/g, '');

test('src/ typechecks with zero Node/Bun types (types: [])', () => {
  const candidates = [
    join(PKG, '..', '..', 'node_modules', '.bin', 'tsc'),
    join(PKG, 'node_modules', '.bin', 'tsc'),
  ];
  const tsc = candidates.find((c) => existsSync(c));
  const result = tsc
    ? spawnSync(tsc, ['-p', 'tsconfig.src.json'], { cwd: PKG, encoding: 'utf8' })
    : spawnSync('bunx', ['tsc', '-p', 'tsconfig.src.json'], { cwd: PKG, encoding: 'utf8' });
  assert.equal(
    result.status,
    0,
    `tsc -p tsconfig.src.json failed:\n${result.stdout ?? ''}${result.stderr ?? ''}`,
  );
});

test('src/ has no node:/bun: or package imports — relative only', async () => {
  const offenders: string[] = [];
  for (const file of await filesUnder(SRC)) {
    for (const spec of importSpecsOf(await readFile(file, 'utf8'))) {
      if (!spec.startsWith('.')) offenders.push(`${file} -> ${spec}`);
    }
  }
  assert.deepEqual(offenders, [], 'protocol src must import only relative paths');
});

test('src/ uses no runtime side-effect globals', async () => {
  const banned = [
    /\bsetTimeout\s*\(/,
    /\bsetInterval\s*\(/,
    /\bfetch\s*\(/,
    /\bprocess\s*\./,
    /\bBun\s*\./,
    /\bglobalThis\s*\./,
    /\bwindow\s*\./,
    /\bdocument\s*\./,
  ];
  const offenders: string[] = [];
  for (const file of await filesUnder(SRC)) {
    const source = stripComments(await readFile(file, 'utf8'));
    for (const pattern of banned) {
      if (pattern.test(source)) offenders.push(`${file}: ${pattern.source}`);
    }
  }
  assert.deepEqual(offenders, []);
});

test('no stateful classes outside errors.ts (DirijenError family only)', async () => {
  const offenders: string[] = [];
  for (const file of await filesUnder(SRC)) {
    if (file.endsWith(join('src', 'errors.ts'))) continue;
    const source = stripComments(await readFile(file, 'utf8'));
    if (/class\s+[A-Za-z_$]/.test(source)) offenders.push(file);
  }
  assert.deepEqual(offenders, []);
});

test('no EventEmitter, and no any in contract/', async () => {
  const offenders: string[] = [];
  for (const file of await filesUnder(SRC)) {
    const source = stripComments(await readFile(file, 'utf8'));
    if (/EventEmitter/.test(source)) offenders.push(`${file}: EventEmitter`);
    if (file.includes(join('contract')) && /\bany\b/.test(source)) {
      offenders.push(`${file}: uses 'any'`);
    }
  }
  assert.deepEqual(offenders, []);
});

test('src/ stays a contract, not an engine (LOC ceiling 4900)', async () => {
  let lines = 0;
  for (const file of await filesUnder(SRC)) {
    lines += (await readFile(file, 'utf8')).split('\n').length;
  }
  // The ceiling covers the pure prompt-block builder/guard and canonical
  // tool-activity contract that live in this package by design.
  assert.ok(
    lines <= 4900,
    `protocol src is ${lines} lines (ceiling 4900) — runtime logic belongs in @dirijen/runtime`,
  );
});

test('package has no production dependencies', async () => {
  const pkg = JSON.parse(await readFile(join(PKG, 'package.json'), 'utf8')) as {
    dependencies?: Record<string, string>;
  };
  assert.deepEqual(Object.keys(pkg.dependencies ?? {}), [], '@dirijen/protocol must have zero dependencies');
});
