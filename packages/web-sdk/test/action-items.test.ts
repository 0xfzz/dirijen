import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Window } from 'happy-dom';
import { act, createElement, Fragment } from 'react';
import { createClientRuntime, createMemoryStorage } from '../src/client/index.ts';
import { ClientRuntimeProvider, ScopeProvider } from '../src/client/plugins/react-context.ts';
import {
  ActionBar,
  ActionMenuItems,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
  useActionItems,
} from '../src/ui/index.ts';

async function withDom(fn: (win: Window) => Promise<void>): Promise<void> {
  const keys = [
    'window',
    'document',
    'HTMLElement',
    'HTMLButtonElement',
    'Node',
    'Element',
    'EventTarget',
    'Event',
    'CustomEvent',
    'KeyboardEvent',
    'MouseEvent',
    'PointerEvent',
    'CSS',
    'requestAnimationFrame',
    'cancelAnimationFrame',
    'getComputedStyle',
    'ResizeObserver',
    'MutationObserver',
    'IS_REACT_ACT_ENVIRONMENT',
  ] as const;
  const saved = new Map<string, { had: boolean; val: unknown }>();
  for (const key of keys)
    saved.set(key, { had: key in globalThis, val: (globalThis as Record<string, unknown>)[key] });
  const win = new Window({ url: 'http://localhost/' });
  Object.assign(globalThis, {
    IS_REACT_ACT_ENVIRONMENT: true,
    window: win,
    document: win.document,
    HTMLElement: win.HTMLElement,
    HTMLButtonElement: win.HTMLButtonElement,
    Node: win.Node,
    Element: win.Element,
    EventTarget: win.EventTarget,
    Event: win.Event,
    CustomEvent: win.CustomEvent,
    KeyboardEvent: win.KeyboardEvent,
    MouseEvent: win.MouseEvent,
    PointerEvent: win.MouseEvent,
    CSS: { escape: (s: string) => s },
    requestAnimationFrame: (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0),
    cancelAnimationFrame: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
    getComputedStyle: win.getComputedStyle.bind(win),
    ResizeObserver: class {
      observe() {}
      disconnect() {}
      unobserve() {}
    },
    MutationObserver: win.MutationObserver,
  });
  try {
    await fn(win);
  } finally {
    for (const [key, prev] of saved) {
      if (prev.had) (globalThis as Record<string, unknown>)[key] = prev.val;
      else delete (globalThis as Record<string, unknown>)[key];
    }
    await win.close();
  }
}

test('ActionBar, ActionMenuItems, and useActionItems share scope, host-store, and when filtering', async () => {
  await withDom(async (win) => {
    const { createRoot } = await import('react-dom/client');
    const runtime = createClientRuntime({ storage: createMemoryStorage() });
    runtime.commands.register({ id: 'cmd.act', title: 'Act', handler: () => 'ok' });
    runtime.actions.register({
      id: 'ambient',
      location: 'bar',
      commandId: 'cmd.act',
      label: 'Ambient',
      when: (scope) => scope.workspaceId === 'w1',
    });
    runtime.actions.register({
      id: 'scoped',
      location: 'bar',
      commandId: 'cmd.act',
      label: 'Scoped',
      when: (scope, state) => scope.paneId === 'p2' && state.serverCwd === '/work',
    });

    let hookLabels = '';
    // biome-ignore lint/correctness/noComponentHookFactories: single-use test probe
    function HookProbe() {
      const { items } = useActionItems('bar', { paneId: 'p2' });
      hookLabels = items.map((entry) => entry.spec.label ?? '').join(',');
      return null;
    }

    const host = win.document.createElement('div');
    win.document.body.appendChild(host);
    const root = createRoot(host);
    try {
      await act(async () => {
        root.render(
          createElement(
            ClientRuntimeProvider,
            { runtime },
            createElement(
              ScopeProvider,
              { value: { workspaceId: 'w1' }, trackFocus: false },
              createElement(
                Fragment,
                null,
                createElement(HookProbe),
                createElement(ActionBar, { location: 'bar', scope: { paneId: 'p2' } }),
                createElement(
                  DropdownMenu,
                  { defaultOpen: true },
                  createElement(DropdownMenuTrigger, null, 'Menu'),
                  createElement(
                    DropdownMenuContent,
                    null,
                    createElement(ActionMenuItems, { location: 'bar', scope: { paneId: 'p2' } }),
                  ),
                ),
              ),
            ),
          ),
        );
        await Promise.resolve();
      });
      assert.equal(hookLabels, 'Ambient');
      assert.match(host.textContent ?? '', /Ambient/);
      assert.doesNotMatch(host.textContent ?? '', /Scoped/);

      await act(async () => {
        runtime.hostStore.update({ serverCwd: '/work' });
        await Promise.resolve();
      });
      assert.equal(hookLabels, 'Ambient,Scoped');
      const scopedHits = (win.document.body.textContent ?? '').match(/Scoped/g)?.length ?? 0;
      assert.ok(
        scopedHits >= 2,
        `expected both ActionBar and ActionMenuItems to render Scoped, got ${scopedHits}`,
      );
    } finally {
      act(() => root.unmount());
      runtime.dispose();
    }
  });
});
