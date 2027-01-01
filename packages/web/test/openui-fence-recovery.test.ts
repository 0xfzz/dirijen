/**
 * The OpenUI fence must recover from errors reported for a half-written block: the
 * rest of the text can land after the block already stopped being `isStreaming`.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Window } from 'happy-dom';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { OpenUiFence, type OpenUiFenceProps } from '../src/client/transcript/openui-fence.tsx';

const GLOBAL_KEYS = ['window', 'document', 'navigator', 'IS_REACT_ACT_ENVIRONMENT'] as const;

const FULL = [
  'root = Stack([header, links])',
  'header = CardHeader("Sprint Health")',
  'links = Stack([docs], "row")',
  'docs = TextContent("[Release notes](https://example.com/notes)")',
].join('\n');
/** Cut inside the second `Stack`, before its children arrive. */
const PARTIAL = FULL.slice(0, FULL.indexOf('[docs]'));

const INTERACTIVE = [
  'root = Stack([form, next])',
  'form = Form("release", buttons, [version])',
  'buttons = Buttons([Button("Draft the release")])',
  'version = FormControl("Version", Input("version", "x.y.z", "text", null, $version))',
  '$version = "1.4.0"',
  'next = FollowUpBlock([FollowUpItem("Fix the failing lint check")])',
].join('\n');

interface Harness {
  readonly text: () => string;
  /** Click the element whose own text is `label`. */
  readonly click: (label: string) => Promise<void>;
  readonly render: (props: Partial<OpenUiFenceProps> & { code: string }) => Promise<void>;
}

/** Let the lazy engine chunk load and the renderer report its errors. */
async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
  }
}

async function withFence(fn: (harness: Harness) => Promise<void>): Promise<void> {
  const prev: Record<string, PropertyDescriptor | undefined> = {};
  for (const key of GLOBAL_KEYS) prev[key] = Object.getOwnPropertyDescriptor(globalThis, key);
  const win = new Window({ url: 'http://example.com/', width: 1280, height: 800 });
  Object.assign(globalThis, {
    window: win,
    document: win.document,
    navigator: win.navigator,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await fn({
      text: () => host.textContent ?? '',
      async click(label) {
        const target = [...host.querySelectorAll('*')].findLast((el) => el.textContent === label);
        assert.ok(target, `nothing to click: ${label}`);
        act(() => {
          target.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
        });
        await settle();
      },
      async render(props) {
        act(() => {
          root.render(
            React.createElement(OpenUiFence, {
              language: 'openui',
              fallback: React.createElement('pre', null, 'RAW SOURCE'),
              ...props,
            }),
          );
        });
        await settle();
      },
    });
  } finally {
    act(() => root.unmount());
    await win.close();
    for (const key of GLOBAL_KEYS) {
      const desc = prev[key];
      if (desc === undefined) delete (globalThis as Record<string, unknown>)[key];
      else Object.defineProperty(globalThis, key, desc);
    }
  }
}

test('a block that errored while half-written renders once the rest arrives', () =>
  withFence(async (fence) => {
    await fence.render({ code: PARTIAL, isStreaming: false });
    assert.match(fence.text(), /Could not render/);
    assert.match(fence.text(), /RAW SOURCE/);

    await fence.render({ code: FULL, isStreaming: false });
    assert.doesNotMatch(fence.text(), /Fallback|Could not render|RAW SOURCE/);
    assert.match(fence.text(), /Release notes/);
  }));

test('a drawn block sits in the reply with no frame or toolbar', () =>
  withFence(async (fence) => {
    await fence.render({ code: FULL });
    assert.doesNotMatch(fence.text(), /OpenUI|Source|Copy|RAW SOURCE/);
  }));

test('a finished block that is really broken keeps showing its source', () =>
  withFence(async (fence) => {
    await fence.render({ code: PARTIAL, isStreaming: true });
    assert.doesNotMatch(fence.text(), /Fallback/);
    await fence.render({ code: PARTIAL, isStreaming: false });
    assert.match(fence.text(), /Could not render/);
    assert.match(fence.text(), /missing required field/);
    assert.match(fence.text(), /RAW SOURCE/);
  }));

test('follow-ups and form buttons draft a message for the person to review', () =>
  withFence(async (fence) => {
    const drafts: string[] = [];
    await fence.render({ code: INTERACTIVE, onAction: (action) => drafts.push(action.prompt) });
    assert.doesNotMatch(fence.text(), /Could not render/);
    await fence.click('Fix the failing lint check');
    await fence.click('Draft the release');
    assert.equal(drafts[0], 'Fix the failing lint check');
    assert.match(drafts[1] ?? '', /^Draft the release/);
  }));
