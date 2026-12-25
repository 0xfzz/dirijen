/**
 * Shared sidebar dialog form scaffold: reset/refusal/focus behavior and the
 * refactored PaneDialog caller (ref focus, no document.getElementById).
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { Window } from 'happy-dom';
import {
  act,
  type ComponentProps,
  type ComponentType,
  type FormEvent,
  createElement as h,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from 'react';
import { createRoot } from 'react-dom/client';
import { AppProvider } from '../src/client/hooks/app-context.tsx';
import { PaneDialog } from '../src/client/sidebar/pane-dialog.tsx';
import { type DialogFormController, useDialogForm } from '../src/client/sidebar/use-dialog-form.ts';

type WindowKey =
  | 'window'
  | 'document'
  | 'navigator'
  | 'HTMLElement'
  | 'Element'
  | 'Node'
  | 'Event'
  | 'MouseEvent'
  | 'PointerEvent'
  | 'requestAnimationFrame'
  | 'cancelAnimationFrame'
  | 'IS_REACT_ACT_ENVIRONMENT';

const GLOBAL_KEYS: readonly WindowKey[] = [
  'window',
  'document',
  'navigator',
  'HTMLElement',
  'Element',
  'Node',
  'Event',
  'MouseEvent',
  'PointerEvent',
  'requestAnimationFrame',
  'cancelAnimationFrame',
  'IS_REACT_ACT_ENVIRONMENT',
];

async function withDom(fn: (win: Window) => Promise<void> | void): Promise<void> {
  const prev: Record<string, PropertyDescriptor | undefined> = {};
  for (const key of GLOBAL_KEYS) prev[key] = Object.getOwnPropertyDescriptor(globalThis, key);
  const win = new Window({ url: 'http://example.com/', width: 1280, height: 800 });
  const proto = win.HTMLElement.prototype as unknown as {
    open?: boolean;
    showModal?: () => void;
    close?: () => void;
  };
  if (typeof proto.showModal !== 'function') {
    proto.showModal = function showModal(this: HTMLElement) {
      this.setAttribute('open', '');
      (this as unknown as { open: boolean }).open = true;
    };
  }
  if (typeof proto.close !== 'function') {
    proto.close = function close(this: HTMLElement) {
      this.removeAttribute('open');
      (this as unknown as { open: boolean }).open = false;
    };
  }
  Object.assign(globalThis, {
    window: win,
    document: win.document,
    navigator: win.navigator,
    HTMLElement: win.HTMLElement,
    Element: win.Element,
    Node: win.Node,
    Event: win.Event,
    MouseEvent: win.MouseEvent,
    PointerEvent: win.PointerEvent ?? win.MouseEvent,
    requestAnimationFrame: win.requestAnimationFrame.bind(win),
    cancelAnimationFrame: win.cancelAnimationFrame.bind(win),
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  try {
    await fn(win);
  } finally {
    await win.close();
    for (const key of GLOBAL_KEYS) {
      const desc = prev[key];
      if (desc === undefined) delete (globalThis as Record<string, unknown>)[key];
      else Object.defineProperty(globalThis, key, desc);
    }
  }
}

interface FormProbeApi {
  form?: DialogFormController<'name'>;
}

function DialogFormProbe({ api }: { readonly api: FormProbeApi }) {
  const form: DialogFormController<'name'> = useDialogForm<'name'>();
  api.form = form;
  const [value, setValue] = useState('initial');
  const reset = form.reset;
  useEffect(() => {
    reset();
    setValue('initial');
  }, [reset]);
  const rawError = value.trim() === '' ? 'Name required' : null;
  return h(
    'div',
    null,
    h('button', { type: 'button', onClick: () => setValue('') }, 'clear'),
    h('span', { 'data-ui': 'field-error' }, form.fieldError('name', rawError) ?? ''),
    h('span', { 'data-ui': 'refusal' }, form.refusal?.message ?? ''),
    h('span', { 'data-ui': 'pending' }, String(form.pending)),
    h('span', { 'data-ui': 'attempted' }, String(form.attempted)),
  );
}

const fakeEvent = (): FormEvent<HTMLFormElement> =>
  ({ preventDefault: () => {} }) as unknown as FormEvent<HTMLFormElement>;

test('useDialogForm centralizes validation focus, pending guard, refusal capture, and reset', async () => {
  await withDom(async () => {
    const host = document.createElement('div');
    document.body.appendChild(host as never);
    const root = createRoot(host as unknown as Parameters<typeof createRoot>[0]);
    const api: FormProbeApi = {};
    try {
      await act(async () => {
        root.render(h(DialogFormProbe, { api }));
      });
      const form = api.form;
      assert.ok(form !== undefined);
      assert.equal(form.attempted, false);

      await act(async () => {
        host.querySelector('button')?.click();
        api.form?.markTouched('name');
      });

      let focused = 0;
      let calls = 0;
      await act(async () => {
        form.submit(
          fakeEvent(),
          [{ error: 'Name required', focus: () => (focused += 1) }],
          async () => {
            calls += 1;
            return 'saved';
          },
          () => {},
        );
      });
      assert.equal(focused, 1, 'first invalid field receives focus');
      assert.equal(calls, 0, 'invalid submit does not call the server');
      assert.equal(api.form?.attempted, true);
      assert.equal(host.querySelector('[data-ui="field-error"]')?.textContent, 'Name required');

      await act(async () => {
        api.form?.submit(
          fakeEvent(),
          [{ error: null }],
          async () => {
            calls += 1;
            throw new Error('Server refused');
          },
          () => {},
        );
        await Promise.resolve();
      });
      assert.equal(calls, 1);
      assert.equal(api.form?.refusal?.message, 'Server refused');
      assert.equal(host.querySelector('[data-ui="refusal"]')?.textContent, 'Server refused');
      assert.equal(host.querySelector('[data-ui="pending"]')?.textContent, 'false');

      await act(async () => {
        api.form?.reset();
      });
      assert.equal(api.form?.attempted, false);
      assert.equal(api.form?.refusal, null);
      assert.equal(host.querySelector('[data-ui="field-error"]')?.textContent, '');
      assert.equal(host.querySelector('[data-ui="refusal"]')?.textContent, '');

      let saved: string | null = null;
      await act(async () => {
        api.form?.submit(
          fakeEvent(),
          [{ error: null }],
          async () => {
            calls += 1;
            return 'saved';
          },
          (result) => {
            saved = result;
          },
        );
        await Promise.resolve();
      });
      assert.equal(calls, 2);
      assert.equal(saved, 'saved');
      assert.equal(api.form?.refusal, null);
    } finally {
      await act(async () => {
        root.unmount();
      });
      host.remove();
    }
  });
});

interface PaneHarnessApi {
  open?: (open: boolean) => void;
  lastRequest?: () => unknown;
}

function PaneDialogHarness({
  api,
  pane = null,
  createPane,
  updatePane,
}: {
  readonly api: PaneHarnessApi;
  readonly pane?: { readonly id: string; readonly name: string; readonly sessionIds: string[] } | null;
  readonly createPane?: ((input: unknown) => Promise<never>) | undefined;
  readonly updatePane?: ((id: string, input: unknown) => Promise<never>) | undefined;
}) {
  const [open, setOpen] = useState(true);
  api.open = setOpen;
  const client = useRef({
    createPane: (input: unknown) => {
      api.lastRequest = () => input;
      return createPane ? createPane(input) : Promise.reject(new Error('unexpected create'));
    },
    updatePane: (id: string, input: unknown) => {
      api.lastRequest = () => ({ id, input });
      return updatePane ? updatePane(id, input) : Promise.reject(new Error('unexpected update'));
    },
  });
  const services = {
    client: client.current,
    events: {},
  } as unknown as ComponentProps<typeof AppProvider>['services'];
  const Provider = AppProvider as unknown as ComponentType<{
    readonly services: ComponentProps<typeof AppProvider>['services'];
    readonly children?: ReactNode;
  }>;
  return h(
    Provider,
    { services },
    h(PaneDialog, {
      open,
      onOpenChange: setOpen,
      pane: pane as never,
      existingPaneCount: 0,
    }),
  );
}

test('PaneDialog uses ref focus and resets refusal/state when closed and reopened', async () => {
  await withDom(async (win) => {
    const host = win.document.createElement('div');
    win.document.body.appendChild(host as never);
    const root = createRoot(host as unknown as Parameters<typeof createRoot>[0]);
    const api: PaneHarnessApi = {};
    let calls = 0;
    const createPane = async (): Promise<never> => {
      calls += 1;
      throw new Error('Duplicate pane name');
    };
    try {
      await act(async () => {
        root.render(h(PaneDialogHarness, { api, createPane }));
      });
      const dialogHost = host as unknown as ParentNode;
      const input = dialogHost.querySelector('#pane-name') as HTMLInputElement | null;
      assert.ok(input !== null);
      assert.equal(input.value, 'Pane A');

      const form = dialogHost.querySelector('form');
      assert.ok(form !== null);
      await act(async () => {
        form.dispatchEvent(new win.Event('submit', { bubbles: true, cancelable: true }) as unknown as Event);
        await Promise.resolve();
      });
      assert.equal(calls, 1);
      assert.match(dialogHost.textContent ?? '', /Duplicate pane name/);

      await act(async () => {
        api.open?.(false);
      });
      assert.equal(dialogHost.querySelector('#pane-name'), null);

      await act(async () => {
        api.open?.(true);
      });
      const reopened = dialogHost.querySelector('#pane-name') as HTMLInputElement | null;
      assert.ok(reopened !== null);
      assert.equal(reopened.value, 'Pane A');
      assert.doesNotMatch(dialogHost.textContent ?? '', /Duplicate pane name/);
    } finally {
      await act(async () => {
        root.unmount();
      });
      host.remove();
    }
  });
});

test('PaneDialog focuses an invalid pane name through its ref without calling updatePane', async () => {
  await withDom(async (win) => {
    const host = win.document.createElement('div');
    win.document.body.appendChild(host as never);
    const root = createRoot(host as unknown as Parameters<typeof createRoot>[0]);
    const api: PaneHarnessApi = {};
    let updateCalls = 0;
    try {
      await act(async () => {
        root.render(
          h(PaneDialogHarness, {
            api,
            pane: { id: 'pane_x', name: '', sessionIds: [] },
            updatePane: async () => {
              updateCalls += 1;
              throw new Error('should not be called');
            },
          }),
        );
      });
      const dialogHost = host as unknown as ParentNode;
      const input = dialogHost.querySelector('#pane-name') as HTMLInputElement | null;
      assert.ok(input !== null);
      const form = dialogHost.querySelector('form');
      assert.ok(form !== null);
      await act(async () => {
        form.dispatchEvent(new win.Event('submit', { bubbles: true, cancelable: true }) as unknown as Event);
      });
      assert.equal(updateCalls, 0);
      assert.match(dialogHost.textContent ?? '', /Pane name is required/);
      assert.equal(win.document.activeElement, input);
    } finally {
      await act(async () => {
        root.unmount();
      });
      host.remove();
    }
  });
});

test('sidebar dialogs share the form shell and avoid direct document lookups', async () => {
  const [workspace, worktree, pane, shell] = await Promise.all([
    readFile(new URL('../src/client/sidebar/workspace-dialog.tsx', import.meta.url), 'utf8'),
    readFile(new URL('../src/client/sidebar/worktree-dialog.tsx', import.meta.url), 'utf8'),
    readFile(new URL('../src/client/sidebar/pane-dialog.tsx', import.meta.url), 'utf8'),
    readFile(new URL('../src/client/sidebar/form-dialog.tsx', import.meta.url), 'utf8'),
  ]);
  for (const source of [workspace, worktree, pane]) {
    assert.ok(source.includes('useDialogForm'));
    assert.ok(source.includes('FormDialog'));
    assert.ok(!source.includes('getElementById'));
    assert.ok(!source.includes('document.querySelector'));
  }
  assert.ok(shell.includes('RefusalNotice'));
});
