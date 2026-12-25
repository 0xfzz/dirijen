/**
 * Unified Display adapter runtime tests — the chain-of-responsibility is the one
 * piece of real runtime logic in Phase 2, so it gets direct coverage rather than
 * relying on a consumer. Kept as pure `.ts`: `bun test` runs it without a JSX
 * transform, and the registry itself never touches React.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  createDisplayAdapter,
  createDisplayNodeRendererRegistry,
  orderTranslators,
} from '../src/display/registry.ts';
import type {
  DisplayErrorEvent,
  DisplayInput,
  DisplayNodeRenderer,
  DisplayTranslator,
  DisplayUnit,
} from '../src/display/types.ts';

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

test('translator failures are reported through onError with pluginId and still fall through', () => {
  const events: DisplayErrorEvent[] = [];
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

  const adapter = createDisplayAdapter([builtIn, exploding], {
    onError: (event) => events.push(event),
  });
  const result = adapter.translate(input());
  assert.equal(result?.title, 'safe');
  assert.equal(events.length, 1);
  assert.equal(events[0]?.pluginId, 'my-plugin');
  assert.equal(events[0]?.error.message, 'plugin blew up');
});

test('adapter error listeners are unsubscribeable, isolated from throwing hooks, and explicit reporters also fire', () => {
  const first: string[] = [];
  const second: string[] = [];
  const explicit: string[] = [];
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
      throw 'not an Error';
    },
  };
  const adapter = createDisplayAdapter([builtIn, exploding]);
  const addListener = adapter.addErrorListener;
  assert.ok(addListener !== undefined);
  const stopFirst = addListener.call(adapter, (event) => {
    first.push(`${event.pluginId ?? ''}:${event.error.message}`);
    throw new Error('listener failed');
  });
  const stopSecond = addListener.call(adapter, (event) => {
    second.push(event.error.message);
  });

  assert.equal(
    adapter.translate(input(), undefined, (event) => explicit.push(event.error.message))?.title,
    'safe',
  );
  assert.deepEqual(first, ['my-plugin:not an Error']);
  assert.deepEqual(second, ['not an Error']);
  assert.deepEqual(explicit, ['not an Error']);

  stopFirst();
  stopSecond();
  explicit.length = 0;
  adapter.translate(input(), undefined, (event) => explicit.push(event.error.message));
  assert.equal(first.length, 1);
  assert.equal(second.length, 1);
  assert.deepEqual(explicit, ['not an Error']);
});

test('node-renderer registry resolves by type, supports string/object registration, and restores prior renderers on unregister', () => {
  const base: DisplayNodeRenderer = () => null;
  const override: DisplayNodeRenderer = () => null;
  const sparkline: DisplayNodeRenderer = () => null;
  const registry = createDisplayNodeRendererRegistry({
    text: { renderer: base, pluginId: 'builtin' },
  });
  assert.equal(registry.has('text'), true);
  assert.equal(registry.get('text'), base);
  assert.equal(registry.resolve('text')?.pluginId, 'builtin');
  assert.equal(registry.has('missing'), false);
  assert.equal(registry.get('missing'), undefined);
  assert.deepEqual(registry.listTypes(), ['text']);

  let notifications = 0;
  const unsubscribe = registry.subscribe(() => {
    notifications += 1;
  });
  const startVersion = registry.getSnapshot();
  const stopSparkline = registry.register('sparkline', sparkline, {
    pluginId: 'plugin-custom',
  });
  assert.equal(registry.has('sparkline'), true);
  assert.equal(registry.get('sparkline'), sparkline);
  assert.equal(registry.resolve('sparkline')?.pluginId, 'plugin-custom');
  assert.equal(registry.getSnapshot(), startVersion + 1);
  assert.equal(notifications, 1);
  assert.deepEqual(registry.listTypes().sort(), ['sparkline', 'text']);

  const stopOverride = registry.register('text', override, { pluginId: 'plugin-override' });
  assert.equal(registry.get('text'), override);
  assert.equal(registry.resolve('text')?.pluginId, 'plugin-override');
  stopOverride();
  stopOverride(); // Idempotent.
  assert.equal(registry.get('text'), base);

  stopSparkline();
  stopSparkline();
  assert.equal(registry.has('sparkline'), false);
  assert.equal(notifications, 4);
  unsubscribe();
  const versionAfterUnsubscribe = registry.getSnapshot();
  registry.register({ type: 'object-form', renderer: sparkline, pluginId: 'plugin-object' });
  assert.equal(registry.resolve('object-form')?.pluginId, 'plugin-object');
  assert.equal(registry.getSnapshot(), versionAfterUnsubscribe + 1);
});

test('node-renderer registries and their initial arrays are isolated from one another', () => {
  const renderer: DisplayNodeRenderer = () => null;
  const a = createDisplayNodeRendererRegistry([{ type: 'sparkline', renderer, pluginId: 'plugin-a' }]);
  const b = createDisplayNodeRendererRegistry();
  assert.equal(a.has('sparkline'), true);
  assert.equal(b.has('sparkline'), false);
  b.register('sparkline', renderer, { pluginId: 'plugin-b' });
  assert.equal(a.resolve('sparkline')?.pluginId, 'plugin-a');
  assert.equal(b.resolve('sparkline')?.pluginId, 'plugin-b');
});
