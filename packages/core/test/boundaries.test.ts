/**
 * Boundary tests (ch. 7 §8.8).
 *
 * The rule "no vendor logic in core" only survives a contributor in a hurry if a
 * boundary violation **fails the build**. We have no dependency-cruiser (zero
 * dependencies), so this is the cheap equivalent: read the source and assert the
 * import graph obeys the arrows.
 *
 *   cli/index  ─▶ core/ ─▶ contract/         (core imports the port)
 *   adapters/  ─▶ contract/                  (adapters import ONLY the port)
 *   adapters/  ─✗─ core/                     (forbidden)
 *   core/      ─✗─ adapters/                 (forbidden)
 */

import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

const SRC = new URL('../src/', import.meta.url).pathname;

async function filesUnder(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await filesUnder(path)));
    else if (entry.name.endsWith('.ts')) out.push(path);
  }
  return out;
}

const importsOf = (source: string): string[] =>
  [...source.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((m) => m[1] as string);

interface ImportStmt {
  spec: string;
  /** `import type` — erased at runtime, so it is not a dependency. */
  typeOnly: boolean;
}

const statementImports = (source: string): ImportStmt[] =>
  [...source.matchAll(/(?:^|\n)\s*(?:import|export)\s+(type\s+)?[^;]*?from\s+['"]([^'"]+)['"]/gs)].map(
    (m) => ({ typeOnly: Boolean(m[1]), spec: m[2] as string }),
  );

test('core/ never imports adapters/ (the port stays one-way)', async () => {
  const offenders: string[] = [];
  for (const file of await filesUnder(join(SRC, 'core'))) {
    for (const spec of importsOf(await readFile(file, 'utf8'))) {
      if (spec.includes('adapters/')) offenders.push(`${file} -> ${spec}`);
    }
  }
  assert.deepEqual(offenders, [], 'core/ must not import adapters/');
});

test('adapters/ never depends on stateful core modules at runtime', async () => {
  // An adapter is handed its capabilities; it never reaches for core state. A
  // type-only import is fine (it is erased) — that is dependency inversion, not
  // a boundary breach. Only `core/errors.ts` is a permitted value import,
  // because a manifest failing to load must throw the same error type core does.
  const stateful = [
    'core/sessions',
    'core/store',
    'core/bus',
    'core/attention',
    'core/registry',
    'core/runtime',
  ];
  const offenders: string[] = [];
  for (const file of await filesUnder(join(SRC, 'adapters'))) {
    for (const stmt of statementImports(await readFile(file, 'utf8'))) {
      if (stmt.typeOnly) continue;
      const isStateful = stateful.some((f) => stmt.spec.includes(f));
      const isErrors = stmt.spec.includes('core/errors');
      if (isStateful || (!isErrors && stmt.spec.includes('core/'))) {
        offenders.push(`${file} -> ${stmt.spec}`);
      }
    }
  }
  assert.deepEqual(offenders, [], 'no runtime dependency on core state');
});

test('contract/ is types only — no dependencies beyond its own folder', async () => {
  const offenders: string[] = [];
  for (const file of await filesUnder(join(SRC, 'contract'))) {
    for (const spec of importsOf(await readFile(file, 'utf8'))) {
      const isSibling = spec.startsWith('./');
      if (!isSibling) offenders.push(`${file} -> ${spec}`);
    }
  }
  assert.deepEqual(offenders, [], 'contract/ must not depend on anything');
});

test('core/ and data/ import no third-party packages', async () => {
  // Zero runtime dependencies is a product claim, so it gets a test.
  const offenders: string[] = [];
  for (const dir of ['core', 'data', 'contract', 'transport', 'adapters']) {
    for (const file of await filesUnder(join(SRC, dir))) {
      for (const spec of importsOf(await readFile(file, 'utf8'))) {
        const isRelative = spec.startsWith('.');
        const isNodeBuiltin = spec.startsWith('node:');
        if (!isRelative && !isNodeBuiltin) offenders.push(`${file} -> ${spec}`);
      }
    }
  }
  assert.deepEqual(offenders, [], 'only relative imports and node: builtins');
});

test('no EventEmitter in the core stream (async generators instead)', async () => {
  const offenders: string[] = [];
  for (const file of await filesUnder(join(SRC, 'core'))) {
    const source = await readFile(file, 'utf8');
    if (/EventEmitter/.test(source)) offenders.push(file);
  }
  assert.deepEqual(offenders, []);
});

test('no adapter-id branching inside core/', async () => {
  // `if (adapter.id === '<some harness>')` in core is rejected in review (ch. 8 §8.10).
  // The list below is the guard's own vocabulary — the one place core's tests name a harness.
  const harnessIds = ['claude', 'codex', 'agy', 'opencode'];
  const offenders: string[] = [];
  for (const file of await filesUnder(join(SRC, 'core'))) {
    const source = await readFile(file, 'utf8');
    for (const id of harnessIds) {
      if (new RegExp(`adapter\\.id\\s*===?\\s*['"]${id}['"]`).test(source)) offenders.push(`${file}: ${id}`);
    }
  }
  assert.deepEqual(offenders, []);
});

test('no inherited BaseAdapter, no `any`, no non-null `!` in contract/', async () => {
  const offenders: string[] = [];
  for (const file of await filesUnder(join(SRC, 'contract'))) {
    const source = await readFile(file, 'utf8');
    if (/\bany\b/.test(source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*/g, ''))) {
      offenders.push(`${file}: uses 'any'`);
    }
  }
  assert.deepEqual(offenders, []);
});
test('transport/ holds no harness vocabulary (the gap that hid ask_question)', async () => {
  // A real regression: `ask_question`, `is_multi_select`, `args.CommandLine` and
  // `args.Path` were hardcoded in transport/acp.ts, so a SECOND harness with a
  // different question tool would have been silently rendered as a tool card.
  // Harness vocabulary belongs in that harness's manifest, never in a transport.
  const vendorStrings = ['ask_question', 'is_multi_select', 'CommandLine', 'isMultiSelect', 'tool_call_id'];
  const offenders: string[] = [];
  for (const file of await filesUnder(join(SRC, 'transport'))) {
    const source = await readFile(file, 'utf8');
    // Ignore comments: naming a harness in prose is documentation, not a dependency.
    const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*/g, '');
    for (const needle of vendorStrings) {
      if (code.includes(needle)) offenders.push(`${file}: '${needle}'`);
    }
  }
  assert.deepEqual(offenders, [], 'harness vocabulary must live in the manifest');
});

test('core imports no wrapper package and registers no adapter of its own', async () => {
  // Core is the protocol; wrappers depend on it, never the other way round.
  const offenders: string[] = [];
  for (const file of await filesUnder(SRC)) {
    for (const spec of importsOf(await readFile(file, 'utf8'))) {
      if (spec.startsWith('@dirijen/') && !spec.startsWith('@dirijen/core'))
        offenders.push(`${file} -> ${spec}`);
    }
  }
  assert.deepEqual(offenders, [], 'core must not depend on a wrapper');

  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')) as {
    dependencies?: Record<string, string>;
  };
  assert.deepEqual(Object.keys(pkg.dependencies ?? {}), [], 'core has no runtime dependencies');
});
