import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  ANNOTATION_CANVAS_CLASS,
  clampNumber,
  createPluginApi,
  createRefCountedRegistration,
  DEFAULT_ANNOTATION_COLOR,
  DEFAULT_ANNOTATION_STROKE_WIDTH,
  DEFAULT_ANNOTATION_TOOL,
  DEFAULT_HIT_TOLERANCE,
  IdleController,
  MAX_PLUGIN_IDLE_MINUTES,
  pluginApiBase,
} from '../src/index.ts';

test('shared annotation defaults and canvas class have one exported source', () => {
  assert.equal(DEFAULT_HIT_TOLERANCE, 8);
  assert.equal(DEFAULT_ANNOTATION_TOOL, 'arrow');
  assert.equal(DEFAULT_ANNOTATION_COLOR, 'red');
  assert.equal(DEFAULT_ANNOTATION_STROKE_WIDTH, 4);
  assert.equal(ANNOTATION_CANVAS_CLASS, 'dirijen-annotation-canvas');
});

test('clampNumber rejects non-finite values and supports integer clamping', () => {
  assert.equal(clampNumber(undefined, 10, 0, 1440), 10);
  assert.equal(clampNumber(Number.NaN, 10, 0, 1440), 10);
  assert.equal(clampNumber('5', 10, 0, 1440), 10);
  assert.equal(clampNumber(-5, 10, 0, MAX_PLUGIN_IDLE_MINUTES), 0);
  assert.equal(clampNumber(9999, 10, 0, MAX_PLUGIN_IDLE_MINUTES), 1440);
  assert.equal(clampNumber(2.6, 10, 0, 10, { integer: true }), 3);
  assert.equal(clampNumber(0.25, 1, 0.2, 3), 0.25);
});

test('IdleController arms, resets, disables, and disposes host idle timers', () => {
  interface Task {
    readonly callback: () => void;
    readonly delayMs: number;
    readonly unref: boolean | undefined;
    cancelled: boolean;
  }
  const tasks: Task[] = [];
  const scheduler = {
    setTimeout(callback: () => void, delayMs: number, options?: { readonly unref?: boolean }) {
      const task: Task = { callback, delayMs, unref: options?.unref, cancelled: false };
      tasks.push(task);
      return {
        cancel() {
          task.cancelled = true;
        },
        unref() {},
      };
    },
  };
  let idleCalls = 0;
  const controller = new IdleController({
    scheduler,
    idleMinutes: 5,
    onIdle: () => {
      idleCalls += 1;
    },
  });

  assert.equal(controller.active, false);
  controller.touch();
  assert.equal(controller.active, true);
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0]?.delayMs, 5 * 60_000);
  assert.equal(tasks[0]?.unref, true);

  controller.touch();
  assert.equal(tasks[0]?.cancelled, true, 'activity cancels the prior timer');
  assert.equal(tasks.length, 2);
  assert.equal(controller.active, true);

  tasks[1]?.callback();
  assert.equal(idleCalls, 1);
  assert.equal(controller.active, false);

  controller.configure(0);
  controller.touch();
  assert.equal(tasks.length, 2, 'zero idle minutes disables scheduling');

  controller.configure(1);
  controller.touch();
  assert.equal(tasks.length, 3);
  controller.dispose();
  assert.equal(tasks[2]?.cancelled, true);
  assert.equal(controller.active, false);
});

test('createRefCountedRegistration activates once and migrates ownership', () => {
  const activeKeys: string[] = [];
  let activations = 0;
  const register = createRefCountedRegistration<string>((key) => {
    activations += 1;
    activeKeys.push(key);
    return () => {
      const index = activeKeys.indexOf(key);
      if (index >= 0) activeKeys.splice(index, 1);
    };
  });

  const first = register('a');
  const second = register('b');
  assert.equal(activations, 1);
  assert.deepEqual(activeKeys, ['a']);

  first();
  assert.equal(activations, 2);
  assert.deepEqual(activeKeys, ['b']);

  const third = register('c');
  assert.equal(activations, 2, 'joining while active does not re-activate');
  second();
  assert.equal(activations, 3, 'ownership migrates to the next active caller');
  assert.deepEqual(activeKeys, ['c']);

  third();
  assert.deepEqual(activeKeys, []);
  third();
  assert.deepEqual(activeKeys, []);
});

test('createPluginApi derives the plugin base, forwards calls, and surfaces missing-host errors', async () => {
  assert.equal(pluginApiBase('sample-plugin'), '/api/plugins/sample-plugin');
  assert.equal(pluginApiBase('a/b'), '/api/plugins/a%2Fb');

  const calls: Array<{ method: string; path: string; body: unknown }> = [];
  const openStream = async () => new Response();
  const api = createPluginApi('demo', {
    async call<T>(method: string, path: string, body?: unknown): Promise<T> {
      calls.push({ method, path, body });
      return { ok: true } as T;
    },
    openStream,
  });
  assert.equal(api.pluginId, 'demo');
  assert.equal(api.apiBase, '/api/plugins/demo');
  assert.equal(api.openStream, openStream);
  assert.deepEqual(await api.apiCall('POST', `${api.apiBase}/open`, { url: 'http://localhost' }), {
    ok: true,
  });
  assert.deepEqual(calls, [
    { method: 'POST', path: '/api/plugins/demo/open', body: { url: 'http://localhost' } },
  ]);

  const missing = createPluginApi('demo', undefined);
  assert.equal(missing.openStream, undefined);
  await assert.rejects(() => missing.apiCall('GET', '/status'), /Plugin API is unavailable in this host/);
});
