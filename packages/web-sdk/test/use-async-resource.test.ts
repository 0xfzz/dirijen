import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Window } from 'happy-dom';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import {
  type AsyncResourceLoadContext,
  type AsyncResourceState,
  useAsyncResource,
} from '../src/client/hooks/use-async-resource.ts';

const GLOBAL_KEYS = [
  'window',
  'document',
  'navigator',
  'IS_REACT_ACT_ENVIRONMENT',
  'HTMLElement',
  'Element',
  'Node',
] as const;

async function withDom(fn: () => Promise<void>): Promise<void> {
  const prev: Record<string, PropertyDescriptor | undefined> = {};
  for (const key of GLOBAL_KEYS) prev[key] = Object.getOwnPropertyDescriptor(globalThis, key);
  const win = new Window({ url: 'http://example.com/' });
  Object.assign(globalThis, {
    window: win,
    document: win.document,
    navigator: win.navigator,
    IS_REACT_ACT_ENVIRONMENT: true,
    HTMLElement: win.HTMLElement,
    Element: win.Element,
    Node: win.Node,
  });
  try {
    await fn();
  } finally {
    await win.close();
    for (const key of GLOBAL_KEYS) {
      const desc = prev[key];
      if (desc === undefined) delete (globalThis as Record<string, unknown>)[key];
      else Object.defineProperty(globalThis, key, desc);
    }
  }
}

function deferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason: unknown) => void;
} {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

interface HarnessProps {
  readonly load: (context: AsyncResourceLoadContext) => Promise<string>;
  readonly deps: readonly unknown[];
  readonly enabled?: boolean;
  readonly onState: (state: AsyncResourceState<string>) => void;
}

function Harness({ load, deps, enabled, onState }: HarnessProps) {
  const state = useAsyncResource<string>({
    load,
    deps,
    enabled,
    initialData: 'initial',
    formatError: (caught) => (caught instanceof Error ? caught.message : String(caught)),
  });
  onState(state);
  return React.createElement('span', null, state.error ?? state.data ?? '');
}

test('useAsyncResource loads, surfaces errors, and clears them on retry', async () => {
  await withDom(async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host as unknown as Parameters<typeof createRoot>[0]);
    let state: AsyncResourceState<string> | undefined;
    const onState = (next: AsyncResourceState<string>) => {
      state = next;
    };
    let currentLoad: () => Promise<string> = async () => 'loaded';
    const load = () => currentLoad();
    try {
      await act(async () => {
        root.render(React.createElement(Harness, { load, deps: ['a'], onState }));
        await Promise.resolve();
        await Promise.resolve();
      });
      assert.equal(state?.data, 'loaded');
      assert.equal(state?.error, null);
      assert.equal(state?.loading, false);

      currentLoad = async () => {
        throw new Error('boom');
      };
      await act(async () => {
        root.render(React.createElement(Harness, { load, deps: ['b'], onState }));
        await Promise.resolve();
        await Promise.resolve();
      });
      assert.equal(state?.error, 'boom');
      assert.equal(state?.loading, false);

      currentLoad = async () => 'recovered';
      await act(async () => {
        state?.retry();
        await Promise.resolve();
        await Promise.resolve();
      });
      assert.equal(state?.data, 'recovered');
      assert.equal(state?.error, null);
      assert.equal(state?.loading, false);
    } finally {
      act(() => root.unmount());
    }
  });
});

test('useAsyncResource cancels stale responses and aborts on dependency change or unmount', async () => {
  await withDom(async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host as unknown as Parameters<typeof createRoot>[0]);
    let state: AsyncResourceState<string> | undefined;
    const onState = (next: AsyncResourceState<string>) => {
      state = next;
    };
    const first = deferred<string>();
    const second = deferred<string>();
    const signals: AbortSignal[] = [];
    const loadA = (context: AsyncResourceLoadContext) => {
      signals[0] = context.signal;
      return first.promise;
    };
    const loadB = (context: AsyncResourceLoadContext) => {
      signals[1] = context.signal;
      return second.promise;
    };
    try {
      await act(async () => {
        root.render(React.createElement(Harness, { load: loadA, deps: ['a'], onState }));
        await Promise.resolve();
      });
      await act(async () => {
        root.render(React.createElement(Harness, { load: loadB, deps: ['b'], onState }));
        await Promise.resolve();
      });
      assert.equal(signals[0]?.aborted, true);
      await act(async () => {
        first.resolve('stale');
        await Promise.resolve();
        await Promise.resolve();
      });
      assert.notEqual(state?.data, 'stale');
      await act(async () => {
        second.resolve('current');
        await Promise.resolve();
        await Promise.resolve();
      });
      assert.equal(state?.data, 'current');

      await act(async () => {
        root.render(React.createElement(Harness, { load: loadA, deps: ['c'], onState }));
        await Promise.resolve();
      });
      const signalIndex = signals.length;
      assert.equal(signals[1]?.aborted, true);
      await act(() => {
        root.unmount();
      });
      assert.equal(signals[signalIndex - 1]?.aborted, true);
    } finally {
      act(() => root.unmount());
    }
  });
});
