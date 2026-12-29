import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { watchPlugin } from '../src/dev/bundler.ts';
import type { TimerPort } from '../src/dev/ports.ts';

interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
}

function deferred<T = void>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function manualTimers(): TimerPort & { fireLatest: () => void } {
  let nextId = 1;
  const pending = new Map<number, () => void>();
  return {
    setTimeout(callback) {
      const id = nextId++;
      pending.set(id, callback);
      return id;
    },
    clearTimeout(handle) {
      pending.delete(handle as number);
    },
    fireLatest() {
      const latest = [...pending.entries()].at(-1);
      assert.ok(latest, 'a rebuild debounce is pending');
      pending.delete(latest[0]);
      latest[1]();
    },
  };
}

async function flushMicrotasks(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

async function waitForBuilds(current: () => number, expected: number): Promise<void> {
  const deadline = Date.now() + 1_000;
  while (current() < expected && Date.now() < deadline) await flushMicrotasks();
}

async function createPluginRoot(t: TestContext): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'dirijen-bundler-operation-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'src'), { recursive: true });
  await writeFile(join(root, 'src', 'server.ts'), 'export const synthetic = true;\n');
  return root;
}

test('watch rebuilds are single-flight with one coalesced trailing build and awaitable close', async (t) => {
  const root = await createPluginRoot(t);
  const timers = manualTimers();
  const gates = new Map<number, Deferred<void>>();
  let builds = 0;
  let active = 0;
  let maxActive = 0;
  let onChange: (() => void) | undefined;
  let watcherCloses = 0;
  const handle = await watchPlugin({
    root,
    timers,
    fileWatcher: {
      watch(_directory, callback) {
        onChange = callback;
        return {
          close: () => {
            watcherCloses += 1;
          },
        };
      },
    },
    bundler: {
      async build() {
        builds += 1;
        if (builds === 1) return;
        active += 1;
        maxActive = Math.max(maxActive, active);
        const gate = deferred<void>();
        gates.set(builds, gate);
        try {
          await gate.promise;
        } finally {
          active -= 1;
        }
      },
      async resolveExportNames() {
        return [];
      },
    },
  });
  assert.equal(builds, 1, 'initial build completed');
  assert.ok(onChange);

  try {
    onChange();
    timers.fireLatest();
    await waitForBuilds(() => builds, 2);
    assert.equal(builds, 2);
    onChange();
    timers.fireLatest();
    await flushMicrotasks();
    assert.equal(builds, 2, 'a source event during a build only marks the next generation dirty');
    assert.equal(maxActive, 1, 'no overlapping compiler invocation');

    gates.get(2)?.resolve();
    await waitForBuilds(() => builds, 3);
    assert.equal(builds, 3, 'one trailing build covers all changes received during the previous build');
    assert.equal(maxActive, 1);

    let closed = false;
    const closing = Promise.resolve(handle.close()).then(() => {
      closed = true;
    });
    await flushMicrotasks();
    assert.equal(closed, false, 'close waits for the active trailing build');
    gates.get(3)?.resolve();
    await closing;
    assert.equal(watcherCloses, 1);
    await handle.close();
    assert.equal(watcherCloses, 1, 'close is idempotent');
  } finally {
    for (const gate of gates.values()) gate.resolve();
    await handle.close();
  }
});

test('close waits for watcher-owned asynchronous shutdown before resolving', async (t) => {
  const root = await createPluginRoot(t);
  const watcherGate = deferred<void>();
  let closed = false;
  const handle = await watchPlugin({
    root,
    fileWatcher: {
      watch() {
        return { close: () => watcherGate.promise };
      },
    },
    bundler: {
      async build() {},
      async resolveExportNames() {
        return [];
      },
    },
  });
  const closing = Promise.resolve(handle.close()).then(() => {
    closed = true;
  });
  await flushMicrotasks();
  assert.equal(closed, false);
  watcherGate.resolve();
  await closing;
  assert.equal(closed, true);
});
