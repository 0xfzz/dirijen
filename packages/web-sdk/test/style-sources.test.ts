/**
 * Style source libraries (plan T-07, gap G-07): a plugin build scans the UI libraries it depends on
 * when they opt in, and only inside their own package.
 */

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { ModuleLoaderPort } from '../src/dev/ports.ts';
import { resolveStyleSourceDirs } from '../src/dev/style-sources.ts';

function world(libs: Record<string, Record<string, unknown>>, deps: readonly string[]) {
  const root = mkdtempSync(join(tmpdir(), 'dirijen-style-sources-'));
  const plugin = join(root, 'plugin');
  mkdirSync(plugin, { recursive: true });
  writeFileSync(
    join(plugin, 'package.json'),
    JSON.stringify({ name: 'p', dependencies: Object.fromEntries(deps.map((d) => [d, '*'])) }),
  );
  for (const [name, pkg] of Object.entries(libs)) {
    const dir = join(root, 'libs', name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name, ...pkg }));
  }
  const loader: ModuleLoaderPort = {
    resolve(spec) {
      const name = spec.replace(/\/package\.json$/, '');
      if (!(name in libs)) throw new Error(`cannot resolve ${spec}`);
      return join(root, 'libs', name, 'package.json');
    },
  } as ModuleLoaderPort;
  return { plugin, root, loader, done: () => rmSync(root, { recursive: true, force: true }) };
}

test('a dependency that declares a style source is scanned; one that does not is ignored', () => {
  const w = world({ 'ui-lib': { dirijenStyleSource: 'src' }, 'plain-lib': {} }, ['ui-lib', 'plain-lib']);
  try {
    assert.deepEqual(resolveStyleSourceDirs(w.plugin, w.loader), [join(w.root, 'libs', 'ui-lib', 'src')]);
  } finally {
    w.done();
  }
});

test('a declaration that escapes the package, or is not a path, is refused', () => {
  const w = world(
    {
      escape: { dirijenStyleSource: '../../etc' },
      absolute: { dirijenStyleSource: '/etc' },
      blank: { dirijenStyleSource: '  ' },
      number: { dirijenStyleSource: 7 },
    },
    ['escape', 'absolute', 'blank', 'number'],
  );
  try {
    assert.deepEqual(resolveStyleSourceDirs(w.plugin, w.loader), []);
  } finally {
    w.done();
  }
});

test('an unresolvable dependency, or a plugin with no package.json, yields nothing and never throws', () => {
  const w = world({}, ['missing-lib']);
  try {
    assert.deepEqual(resolveStyleSourceDirs(w.plugin, w.loader), []);
    assert.deepEqual(resolveStyleSourceDirs(join(w.root, 'no-such-plugin'), w.loader), []);
  } finally {
    w.done();
  }
});
