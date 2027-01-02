/**
 * A change extractor a plugin registers must be the one the transcript uses,
 * both when it reads a tool call and when a card is already on screen.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { registerChangeExtractor } from '@dirijen/web-sdk/client';
import { Window } from 'happy-dom';
import { act, createElement as h } from 'react';
import { createRoot } from 'react-dom/client';
import type { FileChangeEntry } from '../src/client/transcript/change-extractors/types.ts';
import { ToolCallBlockView } from '../src/client/transcript/tool-call-block.tsx';
import type { ToolCallBlock } from '../src/client/transcript/tool-descriptors.ts';
import { toolInputFileChanges } from '../src/client/transcript/tool-input-changes.ts';

const change = (path: string): FileChangeEntry => ({
  path,
  mode: 'edit',
  language: 'typescript',
  diffLines: [{ kind: 'add', text: 'export const added = 1;' }],
  addedLines: 1,
  removedLines: 0,
});

/** A harness spelling the built-ins do not know. */
const vendorCall: ToolCallBlock = {
  type: 'tool_call',
  id: 'tc_vendor',
  name: 'vendor_rewrite',
  kind: 'edit',
  status: 'ok',
  input: { blob: 'opaque' },
};

/** A spelling the built-in `write-file` extractor does know. */
const writeCall: ToolCallBlock = {
  type: 'tool_call',
  id: 'tc_write',
  name: 'Write',
  kind: 'edit',
  status: 'ok',
  input: { file_path: '/workspace/builtin.ts', content: 'export {};' },
};

const paths = (block: ToolCallBlock): string[] => toolInputFileChanges(block).map((entry) => entry.path);

const fixed = (id: string, path: string, priority?: number) => ({
  id,
  ...(priority === undefined ? {} : { priority }),
  extract: () => [change(path)],
});

test('a registered extractor is used, and removing it restores the built-ins', () => {
  assert.deepEqual(paths(vendorCall), []);
  const dispose = registerChangeExtractor(fixed('vendor', '/workspace/vendor.ts'));
  try {
    assert.deepEqual(paths(vendorCall), ['/workspace/vendor.ts']);
    assert.deepEqual(paths(writeCall), ['/workspace/vendor.ts']);
  } finally {
    dispose();
  }
  assert.deepEqual(paths(vendorCall), []);
  assert.deepEqual(paths(writeCall), ['/workspace/builtin.ts']);
});

test('a negative priority runs after the built-ins', () => {
  const dispose = registerChangeExtractor(fixed('last-resort', '/workspace/fallback.ts', -1));
  try {
    assert.deepEqual(paths(writeCall), ['/workspace/builtin.ts']);
    assert.deepEqual(paths(vendorCall), ['/workspace/fallback.ts']);
  } finally {
    dispose();
  }
});

test('reusing a built-in id replaces that built-in', () => {
  const dispose = registerChangeExtractor({ id: 'write-file', extract: () => [] });
  try {
    assert.deepEqual(paths(writeCall), []);
  } finally {
    dispose();
  }
});

test('an extractor that throws is skipped instead of breaking the transcript', (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const dispose = registerChangeExtractor({
    id: 'broken',
    priority: 10,
    extract: () => {
      throw new Error('boom');
    },
  });
  try {
    assert.deepEqual(paths(writeCall), ['/workspace/builtin.ts']);
    assert.match(String(warn.mock.calls[0]?.arguments[0]), /broken/);
  } finally {
    dispose();
  }
});

test('a card already on screen updates when a plugin registers late', async () => {
  const win = new Window({ url: 'http://example.com/', width: 1280, height: 800 });
  const globals = {
    window: win,
    document: win.document,
    navigator: win.navigator,
    localStorage: win.localStorage,
    HTMLElement: win.HTMLElement,
    Element: win.Element,
    Node: win.Node,
    Event: win.Event,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  const previous = Object.keys(globals).map(
    (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  );
  Object.assign(globalThis, globals);
  let dispose = (): void => {};
  try {
    const container = win.document.createElement('div');
    win.document.body.append(container);
    const root = createRoot(container as unknown as Element);
    await act(async () => root.render(h(ToolCallBlockView, { block: vendorCall, autoOpenFailed: false })));
    assert.doesNotMatch(container.textContent ?? '', /late\.ts/);
    await act(async () => {
      dispose = registerChangeExtractor(fixed('late', '/workspace/late.ts'));
    });
    assert.match(container.textContent ?? '', /late\.ts/);
    await act(async () => root.unmount());
  } finally {
    dispose();
    await win.close();
    for (const [key, descriptor] of previous) {
      if (descriptor === undefined) delete (globalThis as Record<string, unknown>)[key];
      else Object.defineProperty(globalThis, key, descriptor);
    }
  }
});
