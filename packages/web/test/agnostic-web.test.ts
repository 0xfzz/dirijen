/**
 * Client-side harness agnosticism — the claim, mechanically enforced.
 *
 * A harness is a package the host discovers: it brings its own id, label, glyph,
 * settings schema, and capabilities. The web client therefore must not know any
 * concrete harness by name. If this test fails, someone has reintroduced a vendor
 * table, a vendor icon path, or a vendor branch — which is exactly the coupling
 * that made "bring your own harness" impossible before.
 *
 * Comments are stripped before matching: prose that documents a wire format a
 * parser supports is documentation, not coupling. What is forbidden is an
 * identity the client ACTS on.
 */

import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const PACKAGE_ROOT = fileURLToPath(new URL('..', import.meta.url));
const SRC_ROOT = join(PACKAGE_ROOT, 'src');

/** Concrete harness ids/labels that must never appear as client-side identity. */
const HARNESS_IDS = [
  'claude',
  'codex',
  'opencode',
  'agy',
  'antigravity',
  'gemini',
  'qwen',
  'kimi',
  'copilot',
  'cursor',
  'pi',
  'commandcode',
] as const;

const HARNESS_LABELS = [
  'Claude',
  'Codex',
  'OpenCode',
  'Antigravity',
  'Gemini',
  'Anthropic',
  'OpenAI',
  // Vendor model families are identity too: a gallery fixture naming one is coupling.
  'Sonnet',
  'Opus',
  'Haiku',
  'GPT',
  'Command Code',
] as const;

/**
 * Drop comments so documentation prose is not mistaken for coupling, while keeping
 * the newline structure intact: reported line numbers must still point at the real
 * source line.
 */
function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (match) => match.replace(/[^\n]/g, ' '))
    .split('\n')
    .map((line) => {
      const trimmed = line.trimStart();
      if (!(trimmed.startsWith('//') || trimmed.startsWith('*'))) return line;
      return ' '.repeat(line.length);
    })
    .join('\n');
}

async function sourceFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules') continue;
      files.push(...(await sourceFiles(path)));
      continue;
    }
    if (entry.name.endsWith('.test.ts') || entry.name.endsWith('.test.tsx')) continue;
    if (/\.(ts|tsx|mjs|js)$/.test(entry.name)) files.push(path);
  }
  return files;
}

/** One regex per shape of coupling, each reported with the offending line. */
const VIOLATIONS: ReadonlyArray<{ readonly why: string; readonly pattern: RegExp }> = [
  {
    why: 'a concrete harness id as a literal',
    pattern: new RegExp(`['"\`](${HARNESS_IDS.join('|')})['"\`]`, 'i'),
  },
  {
    why: 'a vendor display name',
    pattern: new RegExp(`\\b(${HARNESS_LABELS.join('|')})\\b`),
  },
  {
    why: 'a statically imported wrapper package',
    pattern: /@dirijen\/adapter-/,
  },
  {
    why: 'a vendor icon asset path',
    pattern: new RegExp(`(${HARNESS_IDS.join('|')})-(light|dark)\\.svg`, 'i'),
  },
  {
    why: 'a vendor-named helper',
    pattern: /\b(parse|looksLike)(Claude|Codex|OpenCode|Gemini|Agy)\w*/,
  },
];

test('no client source knows a concrete harness by name', async () => {
  const files = await sourceFiles(SRC_ROOT);
  assert.ok(files.length > 50, 'the scan must actually see the client tree');

  const offences: string[] = [];
  for (const file of files) {
    const source = stripComments(await readFile(file, 'utf8'));
    for (const { why, pattern } of VIOLATIONS) {
      const match = pattern.exec(source);
      if (match === null) continue;
      const line = source.slice(0, match.index).split('\n').length;
      offences.push(`${file}:${line} has ${why}: ${JSON.stringify(match[0])}`);
    }
  }

  assert.deepEqual(offences, [], `client harness coupling found:\n${offences.join('\n')}`);
});

test('the build pipeline imports no concrete wrapper either', async () => {
  const source = stripComments(await readFile(join(PACKAGE_ROOT, 'build.mjs'), 'utf8'));
  for (const { why, pattern } of VIOLATIONS) {
    assert.equal(pattern.test(source), false, `build.mjs has ${why}`);
  }
});

test('harness identity is a registry, not a closed table', async () => {
  // The registry class was extracted into its own module; harness-meta.tsx
  // re-exports it and owns the shared instance. Check each rule where it lives.
  const meta = await readFile(join(SRC_ROOT, 'client', 'lib', 'harness-meta.tsx'), 'utf8');
  const registry = await readFile(join(SRC_ROOT, 'client', 'lib', 'adapter-meta-registry.ts'), 'utf8');

  assert.match(registry, /export class AdapterMetaRegistry/, 'the client renders from a registry');
  assert.match(meta, /export const adapterMetaRegistry/, 'one shared registry instance');
  assert.match(registry, /hydrate\(/, 'the registry is hydrated from the host, not hardcoded');
  assert.match(registry, /agent-light\.svg/, 'an unknown harness falls back to the neutral mark');
  assert.match(registry, /agent-dark\.svg/, 'the neutral mark has a dark variant');

  // A closed lookup table is the exact shape this class replaced.
  for (const source of [meta, registry]) {
    assert.doesNotMatch(source, /Record<string,\s*HarnessMeta>\s*=\s*\{/, 'no hand-written id → icon table');
  }
});
