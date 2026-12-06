/**
 * Unified Display adapter runtime tests — the chain-of-responsibility is the one
 * piece of real runtime logic in Phase 2, so it gets direct coverage rather than
 * relying on a consumer. Kept as pure `.ts`: `node --test` runs it without a JSX
 * transform, and the registry itself never touches React.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createDisplayAdapter, orderTranslators } from '../src/display/registry.ts';
import type { DisplayInput, DisplayTranslator, DisplayUnit } from '../src/display/types.ts';

function unit(sourcePluginId: string, title: string): DisplayUnit {
  return { id: `u:${sourcePluginId}`, sourcePluginId, title, body: { type: 'text', text: title } };
}

function input(overrides: Partial<DisplayInput> = {}): DisplayInput {
  return {
    id: 'display-1',
    domain: 'transcript.block',
    kind: 'text',
    surface: 'transcript',
    payload: { type: 'text', text: 'hi' },
    context: { compact: false },
    ...overrides,
  };
}

test('orderTranslators sorts by priority descending, then id ascending for a deterministic tie-break', () => {
  const low: DisplayTranslator = {
    id: 'z-low',
    pluginId: 'p',
    priority: 0,
    translate: () => null,
  };
  const high: DisplayTranslator = {
    id: 'a-high',
    pluginId: 'p',
    priority: 50,
    translate: () => null,
  };
  const tieB: DisplayTranslator = { id: 'b', pluginId: 'p', priority: 10, translate: () => null };
  const tieA: DisplayTranslator = { id: 'a', pluginId: 'p', priority: 10, translate: () => null };

  assert.deepEqual(
    orderTranslators([low, tieB, high, tieA]).map((t) => t.id),
    ['a-high', 'a', 'b', 'z-low'],
  );
});

test('a plugin translator at priority > 0 runs first and can wrap the built-in via next()', () => {
  const builtIn: DisplayTranslator = {
    id: 'builtin',
    pluginId: 'builtin',
    priority: 0,
    domains: ['transcript.block'],
    translate: () => unit('builtin', 'base'),
  };
  const plugin: DisplayTranslator = {
    id: 'plugin',
    pluginId: 'my-plugin',
    priority: 100,
    domains: ['transcript.block'],
    translate: (_input, next) => {
      const base = next();
      assert.ok(base !== null, 'plugin should reach the built-in');
      return { ...base, title: `wrapped:${base.title ?? ''}`, sourcePluginId: 'my-plugin' };
    },
  };

  const adapter = createDisplayAdapter([builtIn, plugin]);
  const result = adapter.translate(input());
  assert.equal(result?.title, 'wrapped:base');
  assert.equal(result?.sourcePluginId, 'my-plugin');
});

test('a higher-priority translator can override a built-in without ever calling next()', () => {
  let builtInCalls = 0;
  const builtIn: DisplayTranslator = {
    id: 'builtin',
    pluginId: 'builtin',
    priority: 0,
    translate: () => {
      builtInCalls += 1;
      return unit('builtin', 'base');
    },
  };
  const override: DisplayTranslator = {
    id: 'override',
    pluginId: 'my-plugin',
    priority: 10,
    translate: () => unit('my-plugin', 'override'),
  };

  const result = createDisplayAdapter([builtIn, override]).translate(input());
  assert.equal(result?.title, 'override');
  assert.equal(builtInCalls, 0);
});

test('a throwing translator degrades to the next link instead of taking the render down', () => {
  const builtIn: DisplayTranslator = {
    id: 'builtin',
    pluginId: 'builtin',
    priority: 0,
    translate: () => unit('builtin', 'safe'),
  };
  const exploding: DisplayTranslator = {
    id: 'exploding',
    pluginId: 'my-plugin',
    priority: 10,
    translate: () => {
      throw new Error('plugin blew up');
    },
  };

  const result = createDisplayAdapter([builtIn, exploding]).translate(input());
  assert.equal(result?.title, 'safe');
});

test('a translator that returns null delegates to the next link, and translate() returns null when nobody claims it', () => {
  const declining: DisplayTranslator = {
    id: 'declining',
    pluginId: 'my-plugin',
    priority: 10,
    translate: (_input, next) => next(),
  };
  const builtIn: DisplayTranslator = {
    id: 'builtin',
    pluginId: 'builtin',
    priority: 0,
    translate: () => unit('builtin', 'base'),
  };

  assert.equal(createDisplayAdapter([builtIn, declining]).translate(input())?.title, 'base');
  assert.equal(createDisplayAdapter([declining]).translate(input()), null);
});

test('translators are filtered by domains, kinds, surfaces, and a custom match()', () => {
  const calls: string[] = [];
  const scoped: DisplayTranslator = {
    id: 'scoped',
    pluginId: 'p',
    priority: 10,
    domains: ['attention.request'],
    kinds: ['question'],
    surfaces: ['attention'],
    match: (i) => i.payload !== null,
    translate: () => {
      calls.push('scoped');
      return unit('scoped', 'scoped');
    },
  };

  assert.equal(createDisplayAdapter([scoped]).translate(input()), null);
  assert.equal(
    createDisplayAdapter([scoped]).translate(
      input({ domain: 'attention.request', kind: 'question', surface: 'attention', payload: {} }),
    )?.title,
    'scoped',
  );
  assert.equal(calls.length, 1);
});

test('register() returns a working unsubscribe that leaves no translator behind', () => {
  const builtIn: DisplayTranslator = {
    id: 'builtin',
    pluginId: 'builtin',
    priority: 0,
    translate: () => unit('builtin', 'base'),
  };
  const adapter = createDisplayAdapter([builtIn]);
  const plugin: DisplayTranslator = {
    id: 'plugin',
    pluginId: 'my-plugin',
    priority: 100,
    translate: () => unit('my-plugin', 'override'),
  };

  const unsubscribe = adapter.register(plugin);
  assert.equal(adapter.translators.length, 2);
  assert.equal(adapter.translate(input())?.title, 'override');

  unsubscribe();
  assert.equal(adapter.translators.length, 1);
  assert.equal(adapter.translate(input())?.title, 'base');

  // Unsubscribing twice is harmless.
  unsubscribe();
  assert.equal(adapter.translate(input())?.title, 'base');
});
