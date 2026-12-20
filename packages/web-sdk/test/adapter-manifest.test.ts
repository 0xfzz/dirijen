/**
 * The adapter-harness contract surface: manifest validation, discovery
 * precedence, and the change-extractor registry a plugin contributes to.
 *
 * These are the pieces of Phase 3 that are real runtime logic, so they get
 * direct coverage rather than relying on a host to exercise them.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  ADAPTER_SOURCE_RANK,
  defineDirijenAdapterManifest,
  validateAdapterManifest,
} from '../src/adapters/manifest.ts';
import {
  listRegisteredChangeExtractors,
  registerChangeExtractor,
} from '../src/client/plugins/change-extractors.ts';

test('validateAdapterManifest accepts a manifest and every field a host needs', () => {
  const manifest = defineDirijenAdapterManifest({
    id: 'my-agent',
    displayName: 'My Agent',
    description: 'Drives my-agent over NDJSON.',
    contractVersion: 2,
    entry: './src/index.ts',
    icons: { light: './assets/icon-light.svg', dark: './assets/icon-dark.svg' },
    settingsSchema: {
      type: 'object',
      properties: {
        binary: { type: 'string', title: 'Executable path' },
        extraArgs: { type: 'array', items: { type: 'string' }, title: 'Additional arguments' },
      },
    },
  });
  assert.deepEqual(validateAdapterManifest(manifest), []);
});

test('validateAdapterManifest reports every problem, not just the first', () => {
  const problems = validateAdapterManifest({
    id: 'My Agent',
    displayName: '',
    contractVersion: 1, // stale on purpose: one of the six problems
    entry: '/abs/path/index.ts',
    icons: { light: '../escape.svg' },
    settingsSchema: { type: 'object', properties: { bad: { type: 'date' } } },
  });
  assert.ok(problems.length >= 6, problems.join('\n'));
  assert.ok(problems.some((problem) => problem.includes('lowercase slug')));
  assert.ok(problems.some((problem) => problem.includes('displayName')));
  assert.ok(problems.some((problem) => problem.includes('contractVersion must be 2')));
  assert.ok(problems.some((problem) => problem.includes('entry must be relative')));
  assert.ok(problems.some((problem) => problem.includes('icons.light must not escape')));
  assert.ok(problems.some((problem) => problem.includes('not a supported setting type')));
});

test('validateAdapterManifest rejects a non-object and an array-shaped schema', () => {
  assert.deepEqual(validateAdapterManifest(null), ['manifest must be an object']);
  assert.ok(
    validateAdapterManifest({ id: 'ok', displayName: 'Ok', contractVersion: 2, entry: 'x.ts' }).length === 0,
  );
  const problems = validateAdapterManifest({
    id: 'ok',
    displayName: 'Ok',
    contractVersion: 2,
    entry: 'x.ts',
    settingsSchema: { type: 'array' as never },
  });
  assert.ok(problems.some((problem) => problem.includes("settingsSchema.type must be 'object'")));
});

test('ADAPTER_SOURCE_RANK lets a local BYO harness outrank an installed wrapper', () => {
  assert.ok(ADAPTER_SOURCE_RANK.cli < ADAPTER_SOURCE_RANK.workspace);
  assert.ok(ADAPTER_SOURCE_RANK.workspace < ADAPTER_SOURCE_RANK.user);
  assert.ok(ADAPTER_SOURCE_RANK.user < ADAPTER_SOURCE_RANK.plugin);
  assert.ok(ADAPTER_SOURCE_RANK.plugin < ADAPTER_SOURCE_RANK.builtin);
  assert.equal(ADAPTER_SOURCE_RANK.npm, ADAPTER_SOURCE_RANK.user, 'an installed package is a user install');
});

test('change extractors are a registry: priority order, replacement, disposal', () => {
  const seen: string[] = [];
  const low = registerChangeExtractor({ id: 'test:low', priority: 0, extract: () => [] });
  const high = registerChangeExtractor({ id: 'test:high', priority: 10, extract: () => [] });

  assert.deepEqual(
    listRegisteredChangeExtractors()
      .map((extractor) => extractor.id)
      .filter((id) => id.startsWith('test:')),
    ['test:high', 'test:low'],
  );

  // Re-registering the same id replaces it, and the OLD disposer must not remove the new one.
  const replacement = registerChangeExtractor({ id: 'test:high', priority: 1, extract: () => [] });
  low();
  high();
  assert.deepEqual(
    listRegisteredChangeExtractors()
      .map((extractor) => extractor.id)
      .filter((id) => id.startsWith('test:')),
    ['test:high'],
  );

  replacement();
  assert.deepEqual(
    listRegisteredChangeExtractors()
      .map((extractor) => extractor.id)
      .filter((id) => id.startsWith('test:')),
    [],
  );
  seen.push('done');
  assert.deepEqual(seen, ['done']);
});

test('registerChangeExtractor refuses an unusable extractor', () => {
  assert.throws(() => registerChangeExtractor({ id: '  ', extract: () => [] }), /id must be a non-empty/);
  assert.throws(
    () => registerChangeExtractor({ id: 'test:noop', extract: undefined as never }),
    /extract must be a function/,
  );
});
