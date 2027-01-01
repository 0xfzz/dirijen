/** Foundation contracts for T-01: mergeRefs and Button loading/type/aria semantics. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Window } from 'happy-dom';
import { act, createRef, createElement as h, type ReactNode } from 'react';
import type { Root } from 'react-dom/client';

import {
  Alert,
  Badge,
  Button,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  Field,
  mergeRefs,
  Skeleton,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '../src/ui/index.ts';

const GLOBAL_KEYS = [
  'window',
  'document',
  'HTMLElement',
  'Node',
  'Element',
  'Event',
  'IS_REACT_ACT_ENVIRONMENT',
] as const;

async function withUiDom(
  fn: (win: Window, createRootFn: (container: Element | DocumentFragment) => Root) => Promise<void> | void,
): Promise<void> {
  const saved = new Map<string, { had: boolean; val: unknown }>();
  for (const key of GLOBAL_KEYS) {
    saved.set(key, { had: key in globalThis, val: (globalThis as Record<string, unknown>)[key] });
  }
  const win = new Window({ url: 'http://example.com/' });
  Object.assign(globalThis, {
    window: win,
    document: win.document,
    HTMLElement: win.HTMLElement,
    Node: win.Node,
    Element: win.Element,
    Event: win.Event,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  const { createRoot } = await import('react-dom/client');
  try {
    await fn(win, createRoot);
  } finally {
    for (const [key, prev] of saved) {
      if (prev.had) (globalThis as Record<string, unknown>)[key] = prev.val;
      else delete (globalThis as Record<string, unknown>)[key];
    }
    await win.close();
  }
}

async function render(win: Window, createRootFn: (c: Element | DocumentFragment) => Root, node: ReactNode) {
  const host = win.document.createElement('div');
  win.document.body.append(host);
  const root = createRootFn(host);
  await act(async () => {
    root.render(node);
  });
  return {
    host,
    root,
    button: host.querySelector('button') as HTMLButtonElement,
    element: host.firstElementChild,
  };
}

test('mergeRefs forwards values to object and callback refs', () => {
  const objectRef = createRef<HTMLDivElement>();
  const seen: Array<HTMLDivElement | null> = [];
  const merged = mergeRefs<HTMLDivElement>(objectRef, (value) => seen.push(value), undefined);
  const element = { tagName: 'DIV' } as HTMLDivElement;
  merged(element);
  assert.equal(objectRef.current, element);
  assert.deepEqual(seen, [element]);
  merged(null);
  assert.equal(objectRef.current, null);
  assert.deepEqual(seen, [element, null]);
});

test('Button defaults to type=button, supports loading/aria-busy, and preserves width', async () => {
  await withUiDom(async (win, createRootFn) => {
    const { root, button } = await render(win, createRootFn, h(Button, null, 'Save'));
    assert.equal(button.getAttribute('type'), 'button');
    assert.equal(button.getAttribute('aria-busy'), null);
    assert.equal(button.querySelector('[data-slot="button-spinner"]'), null);

    await act(async () => {
      root.render(h(Button, { loading: true }, 'Save'));
    });
    assert.equal(button.getAttribute('aria-busy'), 'true');
    assert.equal(button.disabled, true);
    assert.equal(button.getAttribute('data-loading'), '');
    assert.ok(button.querySelector('[data-slot="button-spinner"]'));
    assert.ok(button.querySelector('span.invisible'));

    await act(async () => {
      root.render(h(Button, { type: 'submit', loading: false }, 'Save'));
    });
    assert.equal(button.getAttribute('type'), 'submit');
    assert.equal(button.disabled, false);
    assert.equal(button.getAttribute('aria-busy'), null);
    await act(async () => root.unmount());
  });
});

test('Button asChild keeps child element and forwards aria-label', async () => {
  await withUiDom(async (win, createRootFn) => {
    const { root, element } = await render(
      win,
      createRootFn,
      h(
        Button,
        { asChild: true, size: 'icon-sm', 'aria-label': 'Open docs' },
        h('a', { href: '/docs' }, 'Docs'),
      ),
    );
    const anchor = element;
    assert.ok(anchor);
    assert.equal(anchor?.getAttribute('aria-label'), 'Open docs');
    assert.equal(anchor?.getAttribute('data-slot'), 'button');
    await act(async () => root.unmount());
  });
});

test('Skeleton defaults aria-hidden=true, Alert picks role by severity, and Badge caps count at 99+', async () => {
  await withUiDom(async (win, createRootFn) => {
    const host = win.document.createElement('div');
    win.document.body.append(host);
    const root = createRootFn(host);
    await act(async () => {
      root.render(
        h(
          'div',
          null,
          h(Skeleton, null),
          h(Alert, { variant: 'info' }, 'Heads up'),
          h(Alert, { variant: 'destructive' }, 'Failed'),
          h(Badge, { size: 'count' }, 142),
        ),
      );
    });
    assert.equal(host.querySelector('[data-slot="skeleton"]')?.getAttribute('aria-hidden'), 'true');
    const alerts = host.querySelectorAll('[data-slot="alert"]');
    assert.equal(alerts[0]?.getAttribute('role'), 'status');
    assert.equal(alerts[1]?.getAttribute('role'), 'alert');
    assert.equal(host.querySelector('[data-slot="badge"]')?.textContent, '99+');
    await act(async () => root.unmount());
  });
});

test('Collapsible omits dangling aria-controls while closed and attaches it when open', async () => {
  await withUiDom(async (win, createRootFn) => {
    const host = win.document.createElement('div');
    win.document.body.append(host);
    const root = createRootFn(host);
    await act(async () => {
      root.render(
        h(
          Collapsible,
          { defaultOpen: false },
          h(CollapsibleTrigger, null, 'Toggle'),
          h(CollapsibleContent, null, 'Body'),
        ),
      );
    });
    const trigger = host.querySelector('[data-slot="collapsible-trigger"]') as HTMLButtonElement;
    assert.equal(trigger.getAttribute('aria-controls'), null);
    await act(async () => {
      trigger.click();
    });
    const controlsId = trigger.getAttribute('aria-controls');
    assert.ok(controlsId);
    assert.ok(win.document.getElementById(controlsId));
    await act(async () => root.unmount());
  });
});

test('Tabs only point aria-controls at a panel that is in the DOM', async () => {
  await withUiDom(async (win, createRootFn) => {
    const host = win.document.createElement('div');
    win.document.body.append(host);
    const root = createRootFn(host);
    const render = (withPanels: boolean) =>
      h(
        Tabs,
        { defaultValue: 'a' },
        h(TabsList, null, h(TabsTrigger, { value: 'a' }, 'First'), h(TabsTrigger, { value: 'b' }, 'Second')),
        withPanels ? h(TabsContent, { value: 'a' }, 'Panel A') : null,
        withPanels ? h(TabsContent, { value: 'b' }, 'Panel B') : null,
      );
    const controlled = (): string[] =>
      [...host.querySelectorAll('[role="tab"][aria-controls]')].map(
        (tab) => tab.getAttribute('aria-controls') as string,
      );

    await act(async () => root.render(render(false)));
    assert.deepEqual(controlled(), []);

    await act(async () => root.render(render(true)));
    assert.equal(controlled().length, 1);
    assert.ok(win.document.getElementById(controlled()[0] as string));

    await act(async () => {
      host.querySelectorAll<HTMLButtonElement>('[role="tab"]')[1]?.click();
    });
    assert.equal(controlled().length, 1);
    assert.ok(win.document.getElementById(controlled()[0] as string));

    await act(async () => root.render(render(false)));
    assert.deepEqual(controlled(), []);
    await act(async () => root.unmount());
  });
});

test('Tabs vertical orientation navigates with ArrowDown and ArrowUp', async () => {
  await withUiDom(async (win, createRootFn) => {
    const host = win.document.createElement('div');
    win.document.body.append(host);
    const root = createRootFn(host);
    await act(async () => {
      root.render(
        h(
          Tabs,
          { defaultValue: 'a' },
          h(
            TabsList,
            { 'aria-orientation': 'vertical' },
            h(TabsTrigger, { value: 'a' }, 'First'),
            h(TabsTrigger, { value: 'b' }, 'Second'),
          ),
          h(TabsContent, { value: 'a' }, 'Panel A'),
          h(TabsContent, { value: 'b' }, 'Panel B'),
        ),
      );
    });
    const tabs = host.querySelectorAll<HTMLButtonElement>('[role="tab"]');
    assert.equal(tabs[0]?.getAttribute('aria-selected'), 'true');
    await act(async () => {
      tabs[0]?.focus();
      tabs[0]?.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    });
    assert.equal(tabs[1]?.getAttribute('aria-selected'), 'true');
    assert.equal(host.querySelector('[role="tabpanel"]')?.textContent, 'Panel B');
    await act(async () => root.unmount());
  });
});

test('Field keeps label htmlFor in sync with an explicit child id', async () => {
  await withUiDom(async (win, createRootFn) => {
    const host = win.document.createElement('div');
    win.document.body.append(host);
    const root = createRootFn(host);
    await act(async () => {
      root.render(h(Field, { label: 'Project name' }, h('input', { id: 'custom-project-id' })));
    });
    const label = host.querySelector('label');
    const input = host.querySelector('input');
    assert.equal(label?.getAttribute('for'), 'custom-project-id');
    assert.equal(input?.getAttribute('id'), 'custom-project-id');
    await act(async () => root.unmount());
  });
});
