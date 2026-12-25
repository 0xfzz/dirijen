import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createComposerAttachmentRuntime } from '../src/client/plugins/composer-attachments-core.ts';
import {
  createComposerInterceptorExtensionPoint,
  createComposerInterceptRuntime,
} from '../src/client/plugins/composer-intercept-core.ts';
import { createHostStore } from '../src/client/plugins/host-store-core.ts';
import { createScopeRuntime, defineCapability } from '../src/client/plugins/scope-tree-core.ts';
import {
  createSessionExtensionRuntime,
  createSessionFilterExtensionPoint,
  createSessionSortExtensionPoint,
} from '../src/client/plugins/session-ext-core.ts';
import { createPluginSettingsStore } from '../src/client/plugins/storage-core.ts';
import { createExtensionPointRegistry } from '../src/shared/extension-registry.ts';
import { createPluginUiRegistry } from '../src/ui/runtime/plugin-runtime-registry-core.ts';

test('host store preserves reset/dispose semantics, dedupe, and listener isolation', () => {
  const store = createHostStore();
  let ticks = 0;
  const listener = () => {
    ticks += 1;
  };
  const unsubA = store.subscribe(listener);
  const unsubB = store.subscribe(listener);
  store.update({ serverCwd: '/w' });
  assert.equal(ticks, 1, 'duplicate listener subscription is deduped');
  assert.equal(store.getState().serverCwd, '/w');

  const same = store.getState();
  store.update(() => same);
  assert.equal(ticks, 1, 'unchanged snapshot ref is a no-op');
  store.update({});
  assert.equal(ticks, 2, 'plain patch always creates a new snapshot');

  let afterThrow = 0;
  const unsubThrow = store.subscribe(() => {
    throw new Error('boom');
  });
  const unsubAfter = store.subscribe(() => {
    afterThrow += 1;
  });
  store.update({ loading: true });
  assert.equal(afterThrow, 1, 'throwing listener does not block fan-out');
  assert.equal(ticks, 3);

  store.dispose();
  assert.equal(store.getState().serverCwd, '');
  assert.equal(store.getState().loading, false);
  assert.equal(ticks, 3, 'dispose clears listeners without notifying');
  store.update({ serverCwd: '/after' });
  assert.equal(store.getState().serverCwd, '/after', 'controller remains usable after dispose');
  assert.equal(ticks, 3);

  let resetTicks = 0;
  store.subscribe(() => {
    resetTicks += 1;
  });
  store.reset();
  store.reset();
  assert.equal(resetTicks, 2, 'reset notifies even when restoring the initial snapshot');

  unsubA();
  unsubB();
  unsubThrow();
  unsubAfter();
});

test('session extension runtime drops shadow version state and preserves notify/cleanup parity', () => {
  const registry = createExtensionPointRegistry();
  const filterPoint = createSessionFilterExtensionPoint(registry);
  const sortPoint = createSessionSortExtensionPoint(registry);
  const runtime = createSessionExtensionRuntime(filterPoint, sortPoint);

  let ticks = 0;
  const listener = () => {
    ticks += 1;
  };
  const unsubA = runtime.subscribe(listener);
  const unsubB = runtime.subscribe(listener);
  const base = runtime.getSnapshot();

  const disposeFilter = runtime.registerFilter({ id: 'f1', pluginId: 'p', filter: () => true });
  assert.equal(runtime.getSnapshot(), base + 1);
  assert.equal(ticks, 1, 'duplicate listener subscription is deduped');

  let afterThrow = 0;
  runtime.subscribe(() => {
    throw new Error('boom');
  });
  runtime.subscribe(() => {
    afterThrow += 1;
  });
  const disposeSort = runtime.registerSort({ id: 's1', pluginId: 'p', sort: () => 0 });
  assert.equal(runtime.getSnapshot(), base + 2);
  assert.equal(ticks, 2);
  assert.equal(afterThrow, 1, 'throwing listener does not block fan-out');

  disposeFilter();
  disposeFilter();
  disposeSort();
  assert.equal(runtime.getSnapshot(), base + 4, 'each effective contribution change bumps once');
  assert.equal(ticks, 4);

  const beforeDispose = runtime.getSnapshot();
  runtime.dispose();
  runtime.dispose();
  const lateDispose = runtime.registerFilter({ id: 'late', pluginId: 'p', filter: () => true });
  assert.equal(runtime.getSnapshot(), beforeDispose, 'disposed runtime stops tracking point changes');
  assert.equal(ticks, 4);
  lateDispose();
  unsubA();
  unsubB();
});

test('scope runtime preserves versioning, isolation, and silent dispose cleanup', () => {
  const scopes = createScopeRuntime();
  const token = defineCapability<string>('scope.test');
  let ticks = 0;
  const listener = () => {
    ticks += 1;
  };
  const unsubA = scopes.subscribe(listener);
  const unsubB = scopes.subscribe(listener);
  const base = scopes.getSnapshot();

  scopes.setActive({ workspaceId: 'w1' });
  assert.equal(scopes.getSnapshot(), base + 1);
  assert.equal(ticks, 1, 'duplicate listener subscription is deduped');
  scopes.setActive({ workspaceId: 'w1' });
  assert.equal(scopes.getSnapshot(), base + 1);
  assert.equal(ticks, 1);

  const release = scopes.provide(token, { workspaceId: 'w1' }, 'cap');
  assert.equal(scopes.getSnapshot(), base + 2);
  assert.equal(ticks, 2);

  let afterThrow = 0;
  scopes.subscribe(() => {
    throw new Error('boom');
  });
  scopes.subscribe(() => {
    afterThrow += 1;
  });
  release();
  release();
  assert.equal(scopes.getSnapshot(), base + 3);
  assert.equal(ticks, 3);
  assert.equal(afterThrow, 1, 'throwing listener does not block fan-out');

  const beforeDispose = scopes.getSnapshot();
  scopes.dispose();
  assert.deepEqual(scopes.active(), {});
  assert.equal(scopes.resolve(token), undefined);
  assert.equal(scopes.getSnapshot(), beforeDispose + 1, 'dispose bumps version silently');
  assert.equal(ticks, 3, 'dispose clears listeners without notifying');

  let afterDispose = 0;
  const unsubAfterDispose = scopes.subscribe(() => {
    afterDispose += 1;
  });
  scopes.setActive({ workspaceId: 'w2' });
  assert.equal(scopes.getSnapshot(), beforeDispose + 2);
  assert.equal(afterDispose, 1);
  unsubAfterDispose();
  unsubA();
  unsubB();
});

test('plugin UI registry preserves dispose/reset version behavior and listener isolation', () => {
  const ui = createPluginUiRegistry();
  let ticks = 0;
  const listener = () => {
    ticks += 1;
  };
  const unsubA = ui.subscribe(listener);
  const unsubB = ui.subscribe(listener);

  const unregister = ui.registerComponentOverride({
    id: 'override',
    targetId: 'target',
    mode: 'replace',
    priority: 1,
    pluginId: 'p',
    component: () => null,
  });
  assert.equal(ticks, 1, 'duplicate listener subscription is deduped');

  let afterThrow = 0;
  ui.subscribe(() => {
    throw new Error('boom');
  });
  ui.subscribe(() => {
    afterThrow += 1;
  });
  ui.registerSlotItem({
    id: 'slot',
    slotId: 'slot',
    order: 1,
    pluginId: 'p',
    render: () => null,
  });
  assert.equal(ticks, 2);
  assert.equal(afterThrow, 1, 'throwing listener does not block fan-out');
  unregister();
  assert.equal(ticks, 3);
  assert.equal(afterThrow, 2);

  const beforeDispose = ui.getSnapshot();
  ui.dispose();
  assert.equal(ui.getSnapshot(), beforeDispose + 1, 'dispose bumps version silently');
  assert.equal(ui.getComponentOverrides('target').length, 0);
  assert.equal(ui.getSlotItems('slot', undefined).length, 0);
  assert.equal(ticks, 3, 'dispose clears listeners without notifying');
  assert.equal(afterThrow, 2);

  ui.registerSlotItem({
    id: 'slot2',
    slotId: 'slot',
    order: 1,
    pluginId: 'p',
    render: () => null,
  });
  assert.equal(ui.getSnapshot(), beforeDispose + 2, 'runtime remains usable after dispose');
  unsubA();
  unsubB();
});

test('composer attachment runtime preserves cleanup, dedupe, and listener isolation', () => {
  const runtime = createComposerAttachmentRuntime({ clock: () => 100 });
  let ticks = 0;
  const listener = () => {
    ticks += 1;
  };
  const unsubA = runtime.subscribe(listener);
  const unsubB = runtime.subscribe(listener);
  let afterThrow = 0;
  runtime.subscribe(() => {
    throw new Error('boom');
  });
  const unsubAfter = runtime.subscribe(() => {
    afterThrow += 1;
  });

  const id = runtime.enqueue({ blob: new Blob(['x']), fileName: 'x.txt' }, 100);
  assert.equal(ticks, 1, 'duplicate listener subscription is deduped');
  assert.equal(afterThrow, 1, 'throwing listener does not block fan-out');
  assert.equal(runtime.discard('missing'), false);
  assert.equal(runtime.discard(id), true);
  assert.equal(ticks, 2);
  assert.equal(afterThrow, 2);
  runtime.enqueue({ blob: new Blob(['y']), fileName: 'y.txt' }, 100);
  runtime.clear();
  assert.equal(ticks, 4);
  assert.equal(afterThrow, 4);

  runtime.dispose();
  assert.equal(runtime.count(100), 0);
  runtime.enqueue({ blob: new Blob(['z']), fileName: 'z.txt' }, 100);
  assert.equal(ticks, 4, 'dispose clears listeners');
  assert.equal(afterThrow, 4);
  let afterDispose = 0;
  const unsubAfterDispose = runtime.subscribe(() => {
    afterDispose += 1;
  });
  runtime.clear();
  assert.equal(afterDispose, 1, 'runtime remains usable after dispose');
  unsubAfterDispose();
  unsubA();
  unsubB();
  unsubAfter();
});

test('composer intercept runtime preserves dispatch guards, dedupe, and cleanup', () => {
  const registry = createExtensionPointRegistry();
  const point = createComposerInterceptorExtensionPoint(registry);
  const runtime = createComposerInterceptRuntime(point);
  const received: string[] = [];
  const listener = (request: { readonly text: string }) => {
    received.push(request.text);
  };
  const unsubA = runtime.subscribePromptDispatch(listener);
  const unsubB = runtime.subscribePromptDispatch(listener);
  let afterThrow = 0;
  runtime.subscribePromptDispatch(() => {
    throw new Error('boom');
  });
  runtime.subscribePromptDispatch(() => {
    afterThrow += 1;
  });

  assert.equal(runtime.dispatchPrompt({ text: '   ', mode: 'replace' }), false);
  assert.equal(runtime.dispatchPrompt({ text: 'hello', mode: 'replace' }), true);
  assert.deepEqual(received, ['hello'], 'duplicate listener subscription is deduped');
  assert.equal(afterThrow, 1, 'throwing listener does not block fan-out');

  unsubA();
  unsubA();
  unsubB();
  assert.equal(runtime.dispatchPrompt({ text: 'again', mode: 'append' }), true);
  assert.deepEqual(received, ['hello']);
  assert.equal(afterThrow, 2);

  runtime.dispose();
  runtime.dispose();
  assert.equal(runtime.dispatchPrompt({ text: 'none', mode: 'replace' }), false);
  let afterDispose = 0;
  const unsubAfterDispose = runtime.subscribePromptDispatch(() => {
    afterDispose += 1;
  });
  assert.equal(runtime.dispatchPrompt({ text: 'after', mode: 'replace' }), true);
  assert.equal(afterDispose, 1, 'runtime remains usable after dispose');
  unsubAfterDispose();
});

test('plugin settings store preserves always-versioned hydration and dispose cleanup', () => {
  const settings = createPluginSettingsStore();
  const pluginId = 'plugin';
  let ticks = 0;
  const listener = () => {
    ticks += 1;
  };
  const unsubA = settings.subscribe(pluginId, listener);
  const unsubB = settings.subscribe(pluginId, listener);

  const value = { theme: 'dark' };
  settings.hydrate(pluginId, value);
  assert.equal(settings.getSnapshot(pluginId), 1);
  assert.equal(settings.getValue(pluginId), value);
  assert.equal(ticks, 1, 'duplicate listener subscription is deduped');
  settings.hydrate(pluginId, value);
  assert.equal(settings.getSnapshot(pluginId), 2, 'hydrate bumps version even for the same ref');
  assert.equal(ticks, 2);
  assert.deepEqual(settings.getRecord(pluginId), { value, version: 2 });

  let afterThrow = 0;
  settings.subscribe(pluginId, () => {
    throw new Error('boom');
  });
  settings.subscribe(pluginId, () => {
    afterThrow += 1;
  });
  settings.hydrate(pluginId, { theme: 'light' });
  assert.equal(settings.getSnapshot(pluginId), 3);
  assert.equal(ticks, 3);
  assert.equal(afterThrow, 1, 'throwing listener does not block fan-out');
  assert.equal(settings.getSnapshot('other'), 0);

  settings.dispose();
  assert.deepEqual(settings.getValue(pluginId), {});
  assert.equal(settings.getSnapshot(pluginId), 0);
  assert.equal(ticks, 3, 'dispose clears listeners');
  settings.hydrate(pluginId, { fresh: true });
  assert.equal(settings.getSnapshot(pluginId), 1);
  assert.equal(ticks, 3);

  unsubA();
  unsubB();
});
