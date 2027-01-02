import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fc from 'fast-check';
import { Window } from 'happy-dom';
import { act, createElement, Fragment, useRef } from 'react';
import type { Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { registerActionContribution } from '../src/client/plugins/actions.ts';
import { registerCommand } from '../src/client/plugins/command-bus.ts';
import { createClientPluginSdk } from '../src/client/plugins/context.ts';
import { createDisplayAdapter } from '../src/display/registry.ts';
import {
  ActionBar,
  ActionMenuItems,
  Alert,
  AlertDescription,
  AttachmentStrip,
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
  Checkbox,
  ChoiceChipGroup,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  CopyButton,
  copyToClipboard,
  Dialog,
  DialogBody,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DisplayNodeView,
  DisplayRenderer,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuPortal,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
  deriveTitleFromText,
  EmptyState,
  FactList,
  Field,
  FolderBrowser,
  folderName,
  formatFileSize,
  formatRelativeTime,
  IconButton,
  Input,
  InspectorSection,
  isImageAttachment,
  Kbd,
  Label,
  OptionListItem,
  Overridable,
  PluginErrorBoundary,
  PluginRecoveryCard,
  Popover,
  PopoverClose,
  PopoverContent,
  PopoverTrigger,
  RadioGroup,
  RadioGroupItem,
  renderFileGlyph,
  resolvePortalContainer,
  SchemaSettingsForm,
  ScrollArea,
  ScrollBar,
  SearchInput,
  SegmentedControl,
  Select,
  SelectItem,
  Separator,
  Sheet,
  SheetBody,
  SheetClose,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  Skeleton,
  Slot,
  StatusBadge,
  StatusDot,
  Switch,
  sessionTone,
  setDisplayRenderEnhancers,
  setPluginUiHandlers,
  shortPath,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Textarea,
  Toast,
  ToastProvider,
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
  useFieldControl,
  useFieldFocus,
  useToast,
} from '../src/ui/index.ts';
import { fcParams } from './setup-fc.ts';

async function withUiDom(
  fn: (win: Window, createRootFn: (container: Element | DocumentFragment) => Root) => Promise<void> | void,
): Promise<void> {
  const keys = [
    'window',
    'document',
    'HTMLElement',
    'HTMLDialogElement',
    'HTMLButtonElement',
    'HTMLInputElement',
    'HTMLTextAreaElement',
    'Node',
    'Element',
    'EventTarget',
    'Event',
    'InputEvent',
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
    '__triggerResizeObservers',
  ] as const;
  const saved = new Map<string, { had: boolean; val: unknown }>();
  for (const k of keys) {
    saved.set(k, { had: k in globalThis, val: (globalThis as Record<string, unknown>)[k] });
  }
  const win = new Window({ url: 'http://localhost/' });
  // Polyfill dialog.showModal / close & popover showPopover / hidePopover on happy-dom HTMLElement
  const proto = win.HTMLElement.prototype as unknown as {
    open?: boolean;
    showModal?: () => void;
    close?: () => void;
    showPopover?: () => void;
    hidePopover?: () => void;
    matches: (sel: string) => boolean;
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
  const origMatches = proto.matches;
  proto.matches = function matches(this: HTMLElement, sel: string): boolean {
    if (sel === ':popover-open') return this.hasAttribute('data-popover-open');
    return origMatches.call(this, sel);
  };
  proto.showPopover = function showPopover(this: HTMLElement) {
    this.setAttribute('data-popover-open', '');
  };
  proto.hidePopover = function hidePopover(this: HTMLElement) {
    this.removeAttribute('data-popover-open');
  };

  const resizeCallbacks = new Set<ResizeObserverCallback>();
  Object.assign(globalThis, {
    __triggerResizeObservers: () => {
      for (const cb of resizeCallbacks) cb([], {} as ResizeObserver);
    },
    IS_REACT_ACT_ENVIRONMENT: true,
    window: win,
    document: win.document,
    HTMLElement: win.HTMLElement,
    HTMLDialogElement: win.HTMLDialogElement ?? win.HTMLElement,
    HTMLButtonElement: win.HTMLButtonElement,
    HTMLInputElement: win.HTMLInputElement,
    HTMLTextAreaElement: win.HTMLTextAreaElement,
    Node: win.Node,
    Element: win.Element,
    EventTarget: win.EventTarget,
    Event: win.Event,
    InputEvent: win.InputEvent,
    CustomEvent: win.CustomEvent,
    KeyboardEvent: win.KeyboardEvent,
    MouseEvent: win.MouseEvent,
    PointerEvent: win.MouseEvent,
    CSS: { escape: (s: string) => s.replace(/[^a-zA-Z0-9_-]/g, '\\$&') },
    requestAnimationFrame: (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0),
    cancelAnimationFrame: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
    getComputedStyle: win.getComputedStyle.bind(win),
    ResizeObserver: class {
      private readonly cb: ResizeObserverCallback;
      constructor(cb: ResizeObserverCallback) {
        this.cb = cb;
        resizeCallbacks.add(cb);
      }
      observe() {}
      disconnect() {
        resizeCallbacks.delete(this.cb);
      }
      unobserve() {}
    },
    MutationObserver: win.MutationObserver,
  });

  const { createRoot } = await import('react-dom/client');
  try {
    await fn(win, createRoot);
  } finally {
    for (const [k, prev] of saved) {
      if (prev.had) (globalThis as Record<string, unknown>)[k] = prev.val;
      else delete (globalThis as Record<string, unknown>)[k];
    }
    await win.close();
  }
}

test('ui/lib/format & utils: pure helpers, clipboard fallback, and portal resolution', async () => {
  assert.equal(folderName('/workspace/repo/app'), 'app');
  assert.equal(folderName(''), '');
  assert.equal(shortPath('/a/b/c/d', 2), '…/c/d');
  assert.equal(shortPath('a/b', 2), 'a/b');
  assert.equal(formatRelativeTime(undefined), '');
  assert.equal(formatRelativeTime(1000, 10_000), 'now');
  assert.equal(formatRelativeTime(1000, 121_000), '2m');
  assert.equal(formatRelativeTime(1000, 7_201_000), '2h');
  assert.equal(formatRelativeTime(1000, 172_801_000), '2d');
  assert.ok(formatRelativeTime(1000, 900_000_000).length > 0);

  assert.equal(deriveTitleFromText('   '), null);
  assert.equal(deriveTitleFromText('\n  Hello World  \nSecond'), 'Hello World');
  assert.equal(deriveTitleFromText('1234567890', 5), '1234…');
  assert.equal(formatFileSize(12), '12 B');
  assert.equal(formatFileSize(2 * 1024 * 1024), '2.0 MB');
  assert.equal(await copyToClipboard('x'), false);

  await fc.assert(
    fc.property(fc.string(), fc.integer({ min: 1, max: 10 }), (cwd, seg) => {
      assert.equal(typeof folderName(cwd), 'string');
      assert.equal(typeof shortPath(cwd, seg), 'string');
    }),
    fcParams,
  );

  await withUiDom(async () => {
    const modal = document.createElement('div');
    modal.setAttribute('data-modal-root', '');
    const inner = document.createElement('span');
    modal.appendChild(inner);
    document.body.appendChild(modal);
    assert.equal(resolvePortalContainer(inner), modal);
    assert.equal(resolvePortalContainer(null), document.body);
  });

  const origNav = globalThis.navigator;
  try {
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        clipboard: {
          async writeText() {},
        },
      },
    });
    assert.equal(await copyToClipboard('ok'), true);
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        clipboard: {
          async writeText() {
            throw new Error('denied');
          },
        },
      },
    });
    assert.equal(await copyToClipboard('fail'), false);
  } finally {
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: origNav });
  }
});

test('ui/runtime/*: Overridable, Slot, PluginErrorBoundary, ActionBar, ActionMenuItems, DisplayRenderer', async () => {
  await withUiDom(async (_win, createRoot) => {
    const errorsLogged: string[] = [];
    const disabledIds: string[] = [];
    setPluginUiHandlers({
      onDisablePlugin: (id) => {
        disabledIds.push(id);
      },
      onPluginError: (e) => errorsLogged.push(e.error.message),
    });

    const sdk = createClientPluginSdk({
      displayAdapter: createDisplayAdapter(),
      pluginId: 'ui-plug',
      capabilities: ['ui:contribute', 'ui:override', 'commands:register'],
    });
    const dCmd = registerCommand({ id: 'cmd.ui', title: 'UI Cmd', handler: () => 'ok' });
    const dAct1 = registerActionContribution({
      id: 'act1',
      location: 'hdr',
      commandId: 'cmd.ui',
      group: 'g1',
      shortcutHint: 'K',
      icon: () => createElement('span', null, 'I'),
      disabled: () => false,
    });
    const dAct2 = registerActionContribution({
      id: 'act2',
      location: 'hdr',
      commandId: 'cmd.ui',
      group: 'g2',
      destructive: true,
      args: () => ({ a: 1 }),
      disabled: () => {
        throw new Error('disabled boom');
      },
    });

    const dWrap1 = sdk.ui.wrap(
      'target.box',
      ({ Original, label }) =>
        createElement(
          'section',
          { 'data-wrap': '1' },
          createElement(Original, { label: `${String(label)}!` }),
        ),
      { priority: 5 },
    );
    const dRepl = sdk.ui.replace('target.box', ({ label }) => createElement('b', null, String(label)), {
      priority: 2,
    });
    const dSlot = sdk.ui.slot('slot.box', {
      id: 'slot-ok',
      order: 2,
      render: () => createElement('span', null, 'slotted'),
    });
    const dSlot2 = sdk.ui.slot('slot.box', {
      id: 'slot-ok-2',
      order: 1,
      render: () => createElement('span', null, 'slotted2'),
    });
    const dSlotBadWhen = sdk.ui.slot('slot.box', {
      id: 'slot-bad-when',
      when: () => {
        throw 'when str err';
      },
      render: () => createElement('span', null, 'never'),
    });

    // biome-ignore lint/correctness/noComponentHookFactories: single-use test component closing over fixtures
    function Thrower(): never {
      throw new Error('render boom');
    }

    setDisplayRenderEnhancers({
      renderMarkdown: (md) => createElement('em', null, md),
      renderCodeLine: (line) => createElement('span', null, line),
      renderDiff: ({ patch }) => createElement('pre', null, patch ?? ''),
    });

    const clickedActions: string[] = [];
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => {
      root.render(
        createElement(
          'div',
          null,
          createElement(
            Overridable,
            {
              id: 'target.box',
              fallback: ({ label }) => createElement('span', null, String(label)),
              props: { label: 'hello' },
            },
            'child',
          ),
          createElement(Slot, { id: 'slot.box' }),
          createElement(Slot, { id: 'slot.empty', alwaysRender: true }),
          createElement(Slot, { id: 'slot.none' }),
          createElement(
            PluginErrorBoundary,
            { key: 'peb-reset', pluginId: 'err-p', resetKey: 'k1' },
            createElement(Thrower),
          ),
          createElement(ActionBar, { location: 'hdr', scope: { workspaceId: 'w1' } }),
          createElement(ActionBar, { location: 'empty.hdr' }),
          createElement(
            DropdownMenu,
            { defaultOpen: true },
            createElement(DropdownMenuTrigger, null, 'Menu'),
            createElement(DropdownMenuContent, null, createElement(ActionMenuItems, { location: 'hdr' })),
          ),
          createElement(DisplayRenderer, {
            unit: {
              id: 'u1',
              domain: 'tool',
              kind: 'unit',
              sourcePluginId: 'builtin',
              title: 'Unit',
              subtitle: 'Sub',
              badge: { label: 'OK', tone: 'success' },
              collapsible: { summary: 'Toggle', defaultOpen: true },
              actions: [
                { id: 'a1', label: 'Run', kind: 'primary', onSelect: () => clickedActions.push('run') },
                {
                  id: 'a2',
                  label: 'Del',
                  kind: 'danger',
                  tone: 'danger',
                  onSelect: () => clickedActions.push('del'),
                },
                { id: 'a3', label: 'Sec', kind: 'secondary' },
              ],
              body: [
                { type: 'text', text: 'hi', mono: true },
                { type: 'markdown', content: 'md' },
                { type: 'code', code: 'a\nb', language: 'ts', filename: 'a.ts' },
                { type: 'diff', patch: '+1', path: 'a.ts' },
                { type: 'facts', items: [{ label: 'K', value: 'V' }] },
                { type: 'table', columns: ['C1'], rows: [['R1']] },
                { type: 'status', tone: 'info', label: 'Running', pulse: true },
                {
                  type: 'card',
                  title: 'Card',
                  description: 'D',
                  children: [{ type: 'text', text: 'in-card' }],
                },
                {
                  type: 'group',
                  direction: 'row',
                  gap: 'sm',
                  children: [
                    { type: 'media', kind: 'image', url: 'https://example.com/a.png', name: 'a.png' },
                  ],
                },
                { type: 'media', kind: 'audio', url: 'https://example.com/a.mp3', name: 'a.mp3' },
                { type: 'media', kind: 'video', url: 'https://example.com/a.mp4', name: 'a.mp4' },
                { type: 'media', kind: 'pdf', url: 'https://example.com/a.pdf', name: 'a.pdf' },
                { type: 'custom', render: () => createElement('span', null, 'custom-node') },
              ],
            },
          }),
        ),
      );
    });

    // Test disabled target, enhancer off (default paths), and recovery card disable button
    await act(async () => {
      const btns = [...host.querySelectorAll('button, [role="menuitem"]')];
      for (const b of btns) {
        const txt = b.textContent ?? '';
        if (txt.includes('Disable plugin') || txt.includes('Run') || txt.includes('UI Cmd')) {
          (b as HTMLElement).click();
        }
      }
      // Radix MenuItem listens on pointer/click
      const menuItem = host.querySelector('[role="menuitem"]');
      menuItem?.dispatchEvent(new window.Event('click', { bubbles: true }));
    });
    assert.ok(disabledIds.includes('err-p'));
    assert.ok(clickedActions.includes('run'));

    // Also test DisplayNodeView exhaustiveness error + PluginErrorBoundary resetKey recovery (resetKey: 'k2')
    let dDis!: () => void;
    await act(async () => {
      dDis = sdk.ui.disable('target.box', { priority: 20 });
      setDisplayRenderEnhancers({
        renderMarkdown: undefined,
        renderCodeLine: undefined,
        renderDiff: undefined,
      });
      root.render(
        createElement(
          'div',
          null,
          createElement(Overridable, { id: 'target.box', fallback: () => createElement('span', null, 'fb') }),
          createElement(Overridable, {
            id: 'target.plain',
            fallback: ({ label }) => createElement('span', null, String(label)),
            props: { label: 'plain' },
          }),
          createElement(
            PluginErrorBoundary,
            { key: 'peb-reset', pluginId: 'err-p', resetKey: 'k2' },
            createElement('span', null, 'recovered'),
          ),
          createElement(
            PluginErrorBoundary,
            { pluginId: 'bad-node', resetKey: 'bn' },
            createElement(DisplayNodeView, {
              node: { type: 'bogus-node' } as never,
              ctx: {
                input: {
                  id: 'i',
                  domain: 'd',
                  kind: 'k',
                  surface: 's',
                  payload: null,
                  context: { compact: false },
                },
                unit: {
                  id: 'u',
                  domain: 'd',
                  kind: 'k',
                  sourcePluginId: 'p',
                  body: { type: 'text', text: '' },
                },
                compact: false,
              },
              renderNodes: () => null,
            }),
          ),
          createElement(DisplayNodeView, {
            node: { type: 'markdown', content: 'plain-md' },
            ctx: {
              input: {
                id: 'i',
                domain: 'd',
                kind: 'k',
                surface: 's',
                payload: null,
                context: { compact: false },
              },
              unit: {
                id: 'u',
                domain: 'd',
                kind: 'k',
                sourcePluginId: 'p',
                body: { type: 'text', text: '' },
              },
              compact: false,
            },
            renderNodes: () => null,
          }),
          createElement(DisplayRenderer, {
            compact: true,
            unit: {
              id: 'u2',
              domain: 'd',
              kind: 'k',
              sourcePluginId: 'user-p',
              body: [
                { type: 'diff', newText: 'new', path: 'x.ts' },
                { type: 'code', code: 'x' },
              ],
            },
          }),
          createElement(PluginRecoveryCard, { errorMessage: 'm' }),
        ),
      );
    });
    assert.ok(errorsLogged.length >= 1);

    await act(async () => {
      root.unmount();
    });
    dDis();
    dWrap1();
    dRepl();
    dSlot();
    dSlot2();
    dSlotBadWhen();
    dAct1();
    dAct2();
    dCmd();
    sdk.disposeAll();
  });
});

test('ui/components/* & ui/components/ui/*: render & exercise all SDK components and primitives', async () => {
  await withUiDom(async (win, createRoot) => {
    const origNav = globalThis.navigator;
    const origSetTimeout = globalThis.setTimeout;
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { clipboard: { async writeText() {} } },
    });
    // Compress >=500ms component UX timers (CopyButton 1500ms, Toast 4000ms, Select typeahead 500ms) during DOM test
    (globalThis as Record<string, unknown>).setTimeout = ((
      cb: (...args: unknown[]) => void,
      ms?: number,
      ...args: unknown[]
    ) => origSetTimeout(cb, typeof ms === 'number' && ms >= 500 ? 12 : ms, ...args)) as typeof setTimeout;
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);

    let pushToast!: {
      push: (
        m: string,
        v?: 'default' | 'info' | 'success' | 'warning' | 'destructive',
        a?: { label: string; onClick: () => void },
      ) => void;
    };
    let searchVal = 'abc';
    let chipVal = 'a';
    let segVal = 'x';
    let checkedState = true;
    let switchState = false;
    let radioVal = 'one';
    let dialogOpen = true;
    let sheetOpen = true;
    let selectVal = 'o1';
    let failLoadOnce = false;
    let failCreateOnce = false;
    let actionClicked = 0;
    const settingsState: Record<string, unknown> = {
      flag: false,
      mode: 'fast',
      tags: ['t1'],
      port: 8080,
      email: 'bad',
    };
    const touched: Record<string, boolean> = { email: true };
    const focusRefs: Array<(id: string) => void> = [];

    // biome-ignore lint/correctness/noComponentHookFactories: single-use test component closing over fixtures
    function OutsideToastProbe() {
      const t = useToast();
      t.push('outside-ignored', 'info');
      return null;
    }

    // biome-ignore lint/correctness/noComponentHookFactories: single-use test component closing over fixtures
    function ToastHarness() {
      const toast = useToast();
      pushToast = toast;
      return createElement('span', null, 'toast-ok');
    }

    // biome-ignore lint/correctness/noComponentHookFactories: single-use test component closing over fixtures
    function FieldProbe() {
      const attrs = useFieldControl();
      return createElement('input', { ...attrs });
    }

    function setInputValue(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
      const proto =
        el instanceof HTMLTextAreaElement
          ? win.HTMLTextAreaElement.prototype
          : win.HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      setter?.call(el, value);
      el.dispatchEvent(new win.Event('input', { bubbles: true }));
    }

    // biome-ignore lint/correctness/noComponentHookFactories: single-use test component closing over fixtures
    function UiPlayground({
      dlgOpen = dialogOpen,
      shOpen = sheetOpen,
      shSide = 'bottom' as 'bottom' | 'left' | 'right' | 'responsive',
      selVal = selectVal,
      chk = checkedState,
      sw = switchState,
      rad = radioVal,
      srch = searchVal,
      chip = chipVal,
      seg = segVal,
    }: {
      readonly dlgOpen?: boolean;
      readonly shOpen?: boolean;
      readonly shSide?: 'bottom' | 'left' | 'right' | 'responsive';
      readonly selVal?: string;
      readonly chk?: boolean;
      readonly sw?: boolean;
      readonly rad?: string;
      readonly srch?: string;
      readonly chip?: string;
      readonly seg?: string;
    }) {
      const formRef = useRef<HTMLFormElement | null>(null);
      focusRefs[0] = useFieldFocus(formRef);
      return createElement(
        Fragment,
        null,
        createElement(OutsideToastProbe),
        createElement('button', { id: 'sheet-anchor', type: 'button' }, 'SheetAnchor'),
        createElement(
          'div',
          { 'data-slot': 'sheet-header' },
          createElement('button', { id: 'sheet-hdr-focus', type: 'button' }, 'HdrFocus'),
        ),
        createElement(
          ToastProvider,
          null,
          createElement(
            TooltipProvider,
            null,
            createElement(ToastHarness),
            // Explicit Toast with action + dismiss for toast.tsx coverage
            createElement(
              Toast,
              {
                variant: 'destructive',
                action: {
                  label: 'Undo',
                  onClick: () => {
                    actionClicked += 1;
                  },
                },
                onDismiss: () => {
                  actionClicked += 1;
                },
              },
              'Direct toast',
            ),
            ...(
              [
                'idle',
                'starting',
                'working',
                'blocked',
                'errored',
                'done',
                'cancelled',
                'unknown',
                'exited',
              ] as const
            ).map((st) => createElement(StatusBadge, { key: st, tone: sessionTone(st) }, st)),
            createElement(StatusDot, { tone: 'success', pulse: true }),
            createElement(AttachmentStrip, { items: [] }),
            createElement(AttachmentStrip, {
              variant: 'composer',
              items: [
                { key: 'c-up', name: 'up.png', previewUrl: '/up.png', uploading: true },
                { key: 'c-err', name: 'er.png', previewUrl: '/er.png', error: 'img fail' },
              ],
              onRemove: () => {},
            }),
            createElement(AttachmentStrip, {
              variant: 'transcript',
              align: 'end',
              resolveUrl: (u) => `${u}?v=1`,
              items: [
                { key: '1', name: 'pic.png', mediaType: 'image/png', size: 2048, previewUrl: '/img.png' },
                { key: '2', name: 'doc.pdf', mediaType: 'application/pdf', size: 512 },
                { key: '3', name: 'data.csv', mediaType: 'text/csv', size: 128 },
                { key: '4', name: 'app.ts', previewUrl: '/app.ts' },
                { key: '5', name: 'notes.txt', mediaType: 'text/plain' },
                { key: '6', name: 'blob', mediaType: 'text/plain; charset=utf-8' },
                { key: '7', name: 'raw', mediaType: '' },
                { key: '8', name: 'bad.csv', mediaType: 'text/csv', error: 'fail', previewUrl: '/d.csv' },
                { key: '9', name: 'up.pdf', mediaType: 'application/pdf', uploading: true },
              ],
            }),
            createElement(AttachmentStrip, {
              variant: 'transcript',
              onRemove: () => {},
              items: [{ key: 'hero', name: 'hero.webp', previewUrl: '/hero.webp' }],
            }),
            createElement(AttachmentStrip, {
              variant: 'composer',
              onRemove: () => {},
              items: [{ key: 'comp-doc', name: 'readme.md', mediaType: 'text/markdown' }],
            }),
            renderFileGlyph({ name: 'x.unknown' }),
            isImageAttachment({ name: 'a.jpg' }) ? null : null,
            createElement(ChoiceChipGroup, {
              'aria-label': 'Chips',
              selectedId: chip,
              showCheckWhenSelected: true,
              density: 'compact',
              onSelect: (id) => {
                chipVal = id;
              },
              items: [
                { id: 'a', label: 'ChipA', icon: createElement('span', null, '*'), badge: '1' },
                { id: 'b', label: 'ChipB', title: 'B', badge: '2' },
              ],
            }),
            createElement(CopyButton, { text: 'copy-this', toastMessage: 'Copied to clipboard' }),
            createElement(EmptyState, {
              variant: 'watermark',
              title: 'Empty',
              hint: 'Nothing yet',
              icon: createElement('span', null, 'I'),
              shortcuts: [{ label: 'New', keys: ['⌘', 'N'] }],
              action: createElement(Button, null, 'Start'),
            }),
            createElement(EmptyState, {
              variant: 'list',
              size: 'compact',
              surface: 'card',
              title: 'List empty',
              hint: 'List hint',
              icon: createElement('span', null, 'I'),
            }),
            createElement(EmptyState, {
              variant: 'sheet',
              title: 'Sheet empty',
              hint: 'Sheet hint',
              icon: createElement('span', null, 'I'),
            }),
            createElement(EmptyState, {
              variant: 'default',
              size: 'compact',
              surface: 'card',
              title: 'Default empty',
              hint: 'Def hint',
              icon: createElement('span', null, 'I'),
            }),
            createElement(FactList, {
              items: [
                { label: 'Repo', value: 'dirijen', mono: false, copyable: true, copyValue: '/w/dirijen' },
              ],
            }),
            createElement(
              InspectorSection,
              { title: 'Section', action: createElement('span', null, 'Act') },
              createElement('span', null, 'body'),
            ),
            createElement(
              Field,
              { label: 'Fld', hint: 'hint', error: 'err', required: true },
              createElement(FieldProbe),
            ),
            createElement(IconButton, { label: 'Act' }, createElement('span', null, '+')),
            createElement(OptionListItem, { selected: true, description: 'desc' }, 'Opt'),
            createElement(SearchInput, {
              value: srch,
              trailingHint: createElement(Kbd, null, '/'),
              onValueChange: (v) => {
                searchVal = v;
              },
              clearLabel: 'Clear search',
            }),
            createElement(SearchInput, {
              value: '',
              trailingHint: createElement(Kbd, null, '/'),
              onValueChange: (v) => {
                searchVal = v;
              },
            }),
            createElement(SegmentedControl, {
              'aria-label': 'Seg',
              fullWidth: true,
              value: seg,
              onValueChange: (v) => {
                segVal = v;
              },
              options: [
                { value: 'x', label: 'X' },
                { value: 'y', label: 'Y' },
              ],
            }),
            createElement(FolderBrowser, {
              initialPath: '/w',
              selectedPaths: ['/w/repo'],
              loadDirs: async (p) => {
                if (failLoadOnce) {
                  failLoadOnce = false;
                  throw new Error('loadDirs failed');
                }
                return {
                  path: p ?? '/w',
                  parent: '/',
                  home: '/home',
                  entries: [
                    { name: 'repo', path: '/w/repo', isGitRepo: true, isWorktree: false },
                    { name: 'wt', path: '/w/wt', isGitRepo: true, isWorktree: true },
                  ],
                };
              },
              createDir: async (parent, name) => {
                if (failCreateOnce) {
                  failCreateOnce = false;
                  throw new Error('createDir failed');
                }
                return {
                  path: `${parent}/${name}`,
                  parent,
                  home: '/home',
                  entries: [],
                };
              },
              onSelect: () => {},
            }),
            createElement(SchemaSettingsForm, {
              entityId: 'p1',
              entries: [
                ['flag', { type: 'boolean', title: 'Flag', description: 'Bool desc' }],
                ['mode', { type: 'string', enum: ['fast', 'slow'], title: 'Mode' }],
                ['tags', { type: 'array', items: { type: 'string' }, title: 'Tags' }],
                ['port', { type: 'integer', minimum: 1, title: 'Port' }],
                ['email', { type: 'string', format: 'email', title: 'Email' }],
              ],
              requiredKeys: ['email'],
              currentSettings: settingsState,
              touchedSettings: touched,
              attempted: true,
              saving: false,
              saved: true,
              onSave: async (focusField) => {
                focusField('p1-setting-email');
              },
              onSettingChange: (_e, k, val) => {
                settingsState[k] = val;
              },
              onSettingTouch: () => {},
            }),
            createElement(Alert, null, createElement(AlertDescription, null, 'D')),
            createElement(Badge, { variant: 'outline' }, 'Bdg'),
            createElement(
              Card,
              null,
              createElement(
                CardHeader,
                null,
                createElement(CardTitle, null, 'T'),
                createElement(CardDescription, null, 'D'),
              ),
              createElement(CardContent, null, 'C'),
              createElement(CardFooter, null, 'F'),
            ),
            createElement(Checkbox, {
              checked: chk,
              indeterminate: true,
              onCheckedChange: (v) => {
                checkedState = v;
              },
            }),
            createElement(Checkbox, {
              checked: true,
              indeterminate: false,
              onCheckedChange: (v) => {
                checkedState = v;
              },
            }),
            createElement(CopyButton, { text: 'copy-fail', label: 'CopyFail' }),
            createElement(
              Collapsible,
              { defaultOpen: true },
              createElement(CollapsibleTrigger, null, 'Col'),
              createElement(CollapsibleContent, null, 'In'),
            ),
            createElement(
              Dialog,
              {
                open: dlgOpen,
                onOpenChange: (o) => {
                  dialogOpen = o;
                },
              },
              createElement(
                DialogHeader,
                null,
                createElement(DialogTitle, null, 'Dlg'),
                createElement(DialogDescription, null, 'D'),
                createElement('button', { id: 'dlg-hdr-btn', type: 'button', autoFocus: true }, 'H'),
                createElement(DialogClose),
              ),
              createElement(DialogBody, null, 'Body'),
              createElement(DialogFooter, null, 'Ft'),
            ),
            createElement(
              Sheet,
              {
                open: shOpen,
                side: shSide,
                onOpenChange: (o) => {
                  sheetOpen = o;
                },
              },
              createElement(
                SheetHeader,
                null,
                createElement(SheetTitle, null, 'Sh'),
                createElement(SheetDescription, null, 'D'),
                createElement('button', { id: 'sh-hdr-btn', type: 'button', autoFocus: true }, 'S'),
                createElement(SheetClose),
              ),
              createElement(SheetBody, null, 'SB'),
              createElement(SheetFooter, null, 'SF'),
            ),
            createElement(
              DropdownMenu,
              { defaultOpen: true },
              createElement(DropdownMenuTrigger, null, 'DD'),
              createElement(
                DropdownMenuPortal,
                null,
                createElement(
                  DropdownMenuContent,
                  null,
                  createElement(DropdownMenuLabel, null, 'Lbl'),
                  createElement(
                    DropdownMenuGroup,
                    null,
                    createElement(DropdownMenuItem, null, 'Item'),
                    createElement(DropdownMenuSeparator),
                    createElement(
                      DropdownMenuSub,
                      null,
                      createElement(DropdownMenuSubTrigger, null, 'Sub'),
                      createElement(
                        DropdownMenuSubContent,
                        null,
                        createElement(DropdownMenuItem, null, 'SI'),
                      ),
                    ),
                  ),
                ),
              ),
            ),
            createElement(Input, { defaultValue: 'in' }),
            createElement(Kbd, null, '⌘'),
            createElement(Label, null, 'Lbl'),
            createElement(
              Popover,
              { defaultOpen: false, align: 'end' } as never,
              createElement(PopoverTrigger, null, 'Pop'),
              createElement(
                PopoverContent,
                { variant: 'menu', side: 'top', align: 'end' },
                createElement(PopoverClose, null, 'ClosePop'),
              ),
            ),
            createElement(
              RadioGroup,
              {
                value: rad,
                onValueChange: (v) => {
                  radioVal = v;
                },
              },
              createElement(RadioGroupItem, { value: 'one', id: 'rg1' }),
              createElement(RadioGroupItem, { value: 'two', id: 'rg2' }),
            ),
            createElement(ScrollArea, null, createElement('div', null, 'Scroll'), createElement(ScrollBar)),
            createElement(SelectItem, { value: 'none' }, 'Plain'),
            createElement(
              Select,
              {
                id: 'select-empty-text',
                defaultValue: 'sym',
                options: [],
              },
              createElement(SelectItem, { value: 'sym' }, Symbol('s') as never),
            ),
            createElement(
              Select,
              {
                id: 'select-all-disabled',
                defaultValue: 'd1',
              },
              createElement(SelectItem, { value: 'd1', disabled: true }, 'OnlyDisabled'),
            ),
            createElement(
              Select,
              {
                id: 'main-select',
                value: selVal,
                placeholder: 'Pick one',
                align: 'end',
                options: [
                  { value: 'opt-arr', label: 'ArrayOpt' },
                  { value: 'opt-dis', label: 'ArrayDis', disabled: true },
                ],
                onValueChange: (v) => {
                  selectVal = v;
                },
              },
              createElement(
                Fragment,
                null,
                createElement(SelectItem, { value: 'o1' }, ['Alpha', 1]),
                createElement(SelectItem, { value: 'o2' }, createElement('span', null, 'Beta')),
              ),
              createElement(SelectItem, { value: 'o3', disabled: true }, 'Gamma'),
            ),
            createElement(Separator),
            createElement(Skeleton),
            createElement(Switch, {
              checked: sw,
              onCheckedChange: (v) => {
                switchState = v;
              },
            }),
            createElement(
              Tabs,
              { defaultValue: 't1' },
              createElement(
                TabsList,
                null,
                createElement(TabsTrigger, { value: 't1' }, 'T1'),
                createElement(TabsTrigger, { value: 't2' }, 'T2'),
              ),
              createElement(TabsContent, { value: 't1' }, 'C1'),
              createElement(TabsContent, { value: 't2' }, 'C2'),
            ),
            createElement(Textarea, { defaultValue: 'ta' }),
            createElement(
              Tooltip,
              { defaultOpen: true },
              createElement(TooltipTrigger, null, 'Tip'),
              createElement(TooltipContent, null, 'TipBody'),
            ),
          ),
        ),
      );
    }

    try {
      await act(async () => {
        root.render(createElement(UiPlayground, { dlgOpen: true, shOpen: false }));
        await new Promise((r) => setTimeout(r, 25));
      });
      // Focus connected button in host before opening Sheet so closing Sheet restores focus cleanly
      const sheetAnchor = host.querySelector('#sheet-anchor') as HTMLButtonElement | null;
      sheetAnchor?.focus();
      await act(async () => {
        root.render(createElement(UiPlayground, { dlgOpen: true, shOpen: true }));
      });

      // Push toasts first so DOM contains their dismiss button on next turn
      await act(async () => {
        pushToast.push('Msg 1', 'info', { label: 'Act', onClick: () => {} });
        pushToast.push('Msg 1', 'info'); // dedupe
        pushToast.push('Msg 2', 'success');
        pushToast.push('Msg 3', 'warning'); // evict
      });

      let restoreCompressedTimers: (() => void) | null = null;
      await act(async () => {
        // Click Toast Undo & Dismiss buttons, ChoiceChip, SegmentedControl, Search clear, Search input, Copy, Remove attachment
        for (const btn of [...host.querySelectorAll('button'), ...document.body.querySelectorAll('button')]) {
          const aria = btn.getAttribute('aria-label') ?? '';
          const text = btn.textContent ?? '';
          if (
            aria === 'Dismiss notification' ||
            text === 'Undo' ||
            text.includes('ChipB') ||
            aria === 'Clear search' ||
            text === 'Y' ||
            aria === 'Copy' ||
            aria.startsWith('Remove ') ||
            text === 'Col' ||
            aria === 'Parent folder' ||
            aria === 'Home folder' ||
            text === 'T2'
          ) {
            btn.click();
          }
        }
        const searchInputs = [
          ...host.querySelectorAll('[data-slot="search-input"] input'),
        ] as HTMLInputElement[];
        for (const si of searchInputs) setInputValue(si, 'typed-q');

        // CopyButton failure branch: force navigator.clipboard.writeText rejection and copyToClipboard=false.
        // Un-compress timers first: at the compressed ~12ms toast lifetime the
        // failure toast can vanish before a loaded React commit renders it.
        const compressedSetTimeout = globalThis.setTimeout;
        (globalThis as Record<string, unknown>).setTimeout = origSetTimeout;
        restoreCompressedTimers = () => {
          (globalThis as Record<string, unknown>).setTimeout = compressedSetTimeout;
        };
        Object.defineProperty(globalThis, 'navigator', {
          configurable: true,
          value: {
            clipboard: {
              async writeText() {
                throw new Error('denied');
              },
            },
          },
        });
        const copyFailBtn = host.querySelector('button[aria-label="CopyFail"]') as HTMLButtonElement | null;
        copyFailBtn?.click();
        await origSetTimeout(() => {}, 0);
        await new Promise((r) => origSetTimeout(r, 2));
      });
      // The failure toast renders async; its compressed timer lifetime makes
      // a fixed-sleep assert flaky under parallel load. Poll inside act.
      {
        let seen = document.body.textContent?.includes('Clipboard unavailable') === true;
        for (let i = 0; !seen && i < 100; i += 1) {
          await act(async () => {
            await new Promise((r) => origSetTimeout(r, 10));
          });
          seen = document.body.textContent?.includes('Clipboard unavailable') === true;
        }
        restoreCompressedTimers?.();
        assert.ok(seen);
      }

      await act(async () => {
        // RadioGroup, Checkbox, all Switches (including SchemaSettingsForm boolean)
        const cbs = [...host.querySelectorAll('[data-slot="checkbox"]')] as HTMLInputElement[];
        for (const cb of cbs) cb.click();
        const swEls = [...host.querySelectorAll('[data-slot="switch"]')] as HTMLButtonElement[];
        for (const swEl of swEls) swEl.click();
        const r2 = host.querySelector('#rg2') as HTMLInputElement | null;
        r2?.click();

        // Trigger ResizeObserver + Dismiss button on ToastViewport toast directly
        pushToast.push('Manual dismiss', 'info');
      });
      await act(async () => {
        const vpDismiss = host.querySelector(
          '[data-slot="toast-viewport"] button[aria-label="Dismiss notification"]',
        ) as HTMLButtonElement | null;
        vpDismiss?.click();
      });

      // Popover: open -> flush -> trigger ResizeObserver -> PopoverClose -> open -> flush -> inside/outside pointerdown -> open -> Escape
      const popTrig = host.querySelector('[data-slot="popover-trigger"]') as HTMLButtonElement | null;
      await act(async () => {
        popTrig?.click();
      });
      await act(async () => {
        (globalThis as unknown as { __triggerResizeObservers?: () => void }).__triggerResizeObservers?.();
        const popClose = document.body.querySelector(
          '[data-slot="popover-close"]',
        ) as HTMLButtonElement | null;
        popClose?.click();
      });
      await act(async () => {
        popTrig?.click();
      });
      await act(async () => {
        const popContent = document.body.querySelector('[data-slot="popover"]') as HTMLElement | null;
        popContent?.dispatchEvent(new win.Event('pointerdown', { bubbles: true }));
        document.body.dispatchEvent(new win.Event('pointerdown', { bubbles: true }));
      });
      await act(async () => {
        popTrig?.click();
      });
      await act(async () => {
        win.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape' }));
      });

      // All-disabled Select: open and press ArrowDown to exercise disabled scan loop
      const disSel = host.querySelector('#select-all-disabled') as HTMLButtonElement | null;
      await act(async () => {
        disSel?.click();
      });
      await act(async () => {
        win.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
        win.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      });

      // Main Select (#main-select): ArrowDown -> navigate -> typeahead -> timer -> Enter -> ArrowUp(last) -> mouseover + click -> open + typeahead + immediate Escape -> pointerdown -> Tab
      const selTrig = host.querySelector('#main-select') as HTMLButtonElement | null;
      await act(async () => {
        selTrig?.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
      });
      await act(async () => {
        win.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
        win.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
        win.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
        win.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'End', bubbles: true }));
        win.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'a', bubbles: true }));
        win.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'r', bubbles: true }));
        await new Promise((r) => origSetTimeout(r, 20));
        win.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      });
      await act(async () => {
        selTrig?.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
      });
      await act(async () => {
        const opt = document.body.querySelector(
          '[data-slot="select-item"][data-value="o2"]',
        ) as HTMLButtonElement | null;
        opt?.dispatchEvent(new win.MouseEvent('mouseover', { bubbles: true }));
        opt?.click();
      });
      await act(async () => {
        selTrig?.click();
      });
      await act(async () => {
        win.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'b', bubbles: true }));
        win.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      });
      await act(async () => {
        selTrig?.click();
      });
      await act(async () => {
        (globalThis as unknown as { __triggerResizeObservers?: () => void }).__triggerResizeObservers?.();
        const menu = document.body.querySelector('[data-slot="select-content"]');
        menu?.dispatchEvent(new win.Event('pointerdown', { bubbles: true }));
        document.body.dispatchEvent(new win.Event('pointerdown', { bubbles: true }));
      });
      await act(async () => {
        selTrig?.click();
      });
      await act(async () => {
        win.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
      });

      // SegmentedControl & TabsList arrow keys (both navigation + non-nav key early return)
      await act(async () => {
        const segGroup = host.querySelector('[data-slot="segmented-control"]');
        for (const k of ['ArrowRight', 'ArrowLeft', 'Home', 'End', 'a']) {
          segGroup?.dispatchEvent(new win.KeyboardEvent('keydown', { key: k, bubbles: true }));
        }
        const tabList = host.querySelector('[role="tablist"]');
        for (const k of ['ArrowRight', 'ArrowLeft', 'Home', 'End', 'a']) {
          tabList?.dispatchEvent(new win.KeyboardEvent('keydown', { key: k, bubbles: true }));
        }

        // SchemaSettingsForm inputs (enum Select inside SchemaSettingsForm, input, textarea focus/input/blur, form submit)
        const modeTrig = host.querySelector('#p1-setting-mode') as HTMLButtonElement | null;
        modeTrig?.click();
        const portIn = host.querySelector('#p1-setting-port') as HTMLInputElement | null;
        if (portIn) {
          setInputValue(portIn, '9090');
          setInputValue(portIn, '');
          portIn.dispatchEvent(new win.Event('blur', { bubbles: true }));
        }
        const emailIn = host.querySelector('#p1-setting-email') as HTMLInputElement | null;
        if (emailIn) {
          setInputValue(emailIn, 'user@example.com');
          emailIn.dispatchEvent(new win.FocusEvent('focusout', { bubbles: true }));
        }
        const tagsArea = host.querySelector('#p1-setting-tags') as HTMLTextAreaElement | null;
        if (tagsArea) {
          tagsArea.dispatchEvent(new win.FocusEvent('focusin', { bubbles: true }));
          setInputValue(tagsArea, 'a\nb');
          tagsArea.dispatchEvent(new win.FocusEvent('focusout', { bubbles: true }));
        }
        const forms = [...host.querySelectorAll('form')];
        for (const f of forms) {
          f.dispatchEvent(new win.Event('submit', { bubbles: true, cancelable: true }));
        }
      });
      // Pick 'slow' in SchemaSettingsForm Select if open
      await act(async () => {
        const slowOpt = document.body.querySelector(
          '[data-slot="select-item"][data-value="slow"]',
        ) as HTMLButtonElement | null;
        slowOpt?.click();
      });

      // FolderBrowser: click folder item, Add button, Add current, open New folder -> submit -> fail create -> reopen -> Escape + filter no match
      const addCurrentBtn = [...host.querySelectorAll('button')].find((b) =>
        b.textContent?.includes('Add current'),
      );
      addCurrentBtn?.click();
      const addWtBtn = host.querySelector('button[aria-label="Add wt"]') as HTMLButtonElement | null;
      addWtBtn?.click();
      const openRepoBtn = host.querySelector('button[title="Open /w/repo"]') as HTMLButtonElement | null;
      await act(async () => {
        openRepoBtn?.click();
        await new Promise((r) => origSetTimeout(r, 15));
      });
      const filterIn = host.querySelector('input[aria-label="Filter subfolders"]') as HTMLInputElement | null;
      await act(async () => {
        if (filterIn) setInputValue(filterIn, 'nomatch');
        const newFolderBtn = [...host.querySelectorAll('button')].find((b) =>
          b.textContent?.includes('New folder'),
        );
        newFolderBtn?.click();
      });
      await act(async () => {
        const nameIn = host.querySelector('input[aria-label="New folder name"]') as HTMLInputElement | null;
        if (nameIn) {
          setInputValue(nameIn, 'sub');
          nameIn.form?.dispatchEvent(new win.Event('submit', { bubbles: true, cancelable: true }));
        }
        await new Promise((r) => setTimeout(r, 20));
      });
      failCreateOnce = true;
      await act(async () => {
        const newFolderBtn = [...host.querySelectorAll('button')].find((b) =>
          b.textContent?.includes('New folder'),
        );
        newFolderBtn?.click();
      });
      await act(async () => {
        const nameIn = host.querySelector('input[aria-label="New folder name"]') as HTMLInputElement | null;
        if (nameIn) {
          setInputValue(nameIn, 'bad');
          nameIn.form?.dispatchEvent(new win.Event('submit', { bubbles: true, cancelable: true }));
          await new Promise((r) => setTimeout(r, 20));
          nameIn.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        }
      });
      // Open lightbox image preview -> next act close AttachmentStrip lightbox dialog via backdrop click & Close dialog
      await act(async () => {
        const previewBtn = [...host.querySelectorAll('button')].find((b) =>
          b.getAttribute('aria-label')?.startsWith('Preview'),
        );
        previewBtn?.click();
        const dlg = host.querySelector('[data-slot="dialog"]') as HTMLDialogElement | null;
        dlg?.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
        dlg?.dispatchEvent(new win.Event('cancel', { cancelable: true }));
        const sh = host.querySelector('[data-slot="sheet"]') as HTMLDialogElement | null;
        sh?.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
        sh?.dispatchEvent(new win.Event('cancel', { cancelable: true }));
      });
      await act(async () => {
        const allDialogs = [...host.querySelectorAll('[data-slot="dialog"]')];
        for (const d of allDialogs) d.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
        const closeBtns = [...document.body.querySelectorAll('button[aria-label="Close dialog"]')];
        for (const cb of closeBtns) (cb as HTMLButtonElement).click();
        await new Promise((r) => origSetTimeout(r, 30));
      });

      // Second render: close Dialog/Sheet (open: false restoration path), fail loadDirs, switch Sheet side, then reopen Sheet with focus inside sheet-header
      failLoadOnce = true;
      await act(async () => {
        root.render(createElement(UiPlayground, { dlgOpen: false, shOpen: false, shSide: 'responsive' }));
        await new Promise((r) => origSetTimeout(r, 25));
      });
      const hdrFocusBtn = host.querySelector('#sheet-hdr-focus') as HTMLButtonElement | null;
      hdrFocusBtn?.focus();
      await act(async () => {
        root.render(createElement(UiPlayground, { dlgOpen: false, shOpen: true, shSide: 'left' }));
      });
      await act(async () => {
        root.render(createElement(UiPlayground, { dlgOpen: false, shOpen: false, shSide: 'left' }));
      });

      assert.ok(actionClicked >= 1);
      await act(async () => {
        root.unmount();
      });
    } finally {
      (globalThis as Record<string, unknown>).setTimeout = origSetTimeout;
      Object.defineProperty(globalThis, 'navigator', { configurable: true, value: origNav });
    }
  });
});

test('T03: Popover Escape inside Dialog closes only Popover, focuses trigger, and merges caller ref', async () => {
  const win = new Window({ url: 'http://localhost/' });
  const g = globalThis as Record<string, unknown>;
  const prevWin = g.window;
  const prevDoc = g.document;
  const prevNode = g.Node;
  const prevEl = g.HTMLElement;
  const prevRaf = g.requestAnimationFrame;
  g.window = win;
  g.document = win.document;
  g.Node = win.Node;
  g.HTMLElement = win.HTMLElement;
  g.requestAnimationFrame = (cb: FrameRequestCallback) => {
    cb(0);
    return 0;
  };
  try {
    const { createRoot } = await import('react-dom/client');
    const { useState } = await import('react');
    const host = win.document.createElement('div');
    win.document.body.appendChild(host);
    let dialogOpenState = true;
    let popoverOpenState = false;
    let triggerNode: HTMLButtonElement | null = null;

    // biome-ignore lint/correctness/noComponentHookFactories: single-use test harness
    function Harness() {
      const [dlgOpen, setDlgOpen] = useState(true);
      const [popOpen, setPopOpen] = useState(true);
      dialogOpenState = dlgOpen;
      popoverOpenState = popOpen;
      return createElement(
        Dialog,
        { open: dlgOpen, onOpenChange: setDlgOpen },
        createElement(
          Popover,
          { open: popOpen, onOpenChange: setPopOpen },
          createElement(
            PopoverTrigger,
            {
              ref: (el: HTMLButtonElement | null) => {
                triggerNode = el;
              },
            },
            'Open Popover',
          ),
          createElement(PopoverContent, null, createElement('span', null, 'Pop Body')),
        ),
      );
    }

    const root: Root = createRoot(host);
    await act(async () => {
      root.render(createElement(Harness));
    });
    assert.ok(triggerNode !== null, 'caller ref should be merged on PopoverTrigger');
    assert.equal(popoverOpenState, true);
    assert.equal(dialogOpenState, true);

    await act(async () => {
      win.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    assert.equal(popoverOpenState, false, 'Escape should close popover');
    assert.equal(dialogOpenState, true, 'Escape on popover should not close parent Dialog');
    assert.equal(win.document.activeElement, triggerNode, 'Focus should return to PopoverTrigger');

    await act(async () => {
      root.unmount();
    });
  } finally {
    g.window = prevWin;
    g.document = prevDoc;
    g.Node = prevNode;
    g.HTMLElement = prevEl;
    g.requestAnimationFrame = prevRaf;
  }
});

test('T04: Dialog and Sheet ignore drag-out backdrop click when pointerdown started inside content', async () => {
  const win = new Window({ url: 'http://localhost/' });
  const g = globalThis as Record<string, unknown>;
  const prevWin = g.window;
  const prevDoc = g.document;
  const prevEl = g.HTMLElement;
  const prevRaf = g.requestAnimationFrame;
  g.window = win;
  g.document = win.document;
  g.HTMLElement = win.HTMLElement;
  g.requestAnimationFrame = (cb: FrameRequestCallback) => {
    cb(0);
    return 0;
  };
  try {
    const { createRoot } = await import('react-dom/client');
    const { useState } = await import('react');
    const host = win.document.createElement('div');
    win.document.body.appendChild(host);
    let dlgOpenState = true;
    let shOpenState = true;

    // biome-ignore lint/correctness/noComponentHookFactories: single-use test harness
    function Harness() {
      const [dlgOpen, setDlgOpen] = useState(true);
      const [shOpen, setShOpen] = useState(true);
      dlgOpenState = dlgOpen;
      shOpenState = shOpen;
      return createElement(
        Fragment,
        null,
        createElement(
          Dialog,
          { open: dlgOpen, onOpenChange: setDlgOpen },
          createElement('div', { id: 'dlg-inner' }, 'Body'),
        ),
        createElement(
          Sheet,
          { open: shOpen, onOpenChange: setShOpen },
          createElement('div', { id: 'sh-inner' }, 'SheetBody'),
        ),
      );
    }

    const root: Root = createRoot(host);
    await act(async () => {
      root.render(createElement(Harness));
    });

    const dlg = host.querySelector('[data-slot="dialog"]') as HTMLDialogElement;
    const dlgInner = host.querySelector('#dlg-inner') as HTMLElement;
    const sh = host.querySelector('[data-slot="sheet"]') as HTMLDialogElement;
    const shInner = host.querySelector('#sh-inner') as HTMLElement;

    // Drag from inner content onto backdrop -> must NOT close
    await act(async () => {
      dlgInner.dispatchEvent(new win.PointerEvent('pointerdown', { bubbles: true }));
      dlg.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
      shInner.dispatchEvent(new win.PointerEvent('pointerdown', { bubbles: true }));
      sh.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
    });
    assert.equal(dlgOpenState, true);
    assert.equal(shOpenState, true);

    // Pointerdown + click directly on backdrop -> MUST close
    await act(async () => {
      dlg.dispatchEvent(new win.PointerEvent('pointerdown', { bubbles: true }));
      dlg.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
      sh.dispatchEvent(new win.PointerEvent('pointerdown', { bubbles: true }));
      sh.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
    });
    assert.equal(dlgOpenState, false);
    assert.equal(shOpenState, false);

    await act(async () => {
      root.unmount();
    });
  } finally {
    g.window = prevWin;
    g.document = prevDoc;
    g.HTMLElement = prevEl;
    g.requestAnimationFrame = prevRaf;
  }
});

test('DisplayRenderer renders facts with compact density when compact context is active', () => {
  const unit = {
    id: 'facts-unit',
    sourcePluginId: 'builtin',
    body: { type: 'facts' as const, items: [{ label: 'Branch', value: 'main' }] },
  };
  const compactHtml = renderToStaticMarkup(createElement(DisplayRenderer, { unit, compact: true }));
  const defaultHtml = renderToStaticMarkup(createElement(DisplayRenderer, { unit }));
  assert.match(compactHtml, /rounded-lg border border-border bg-card\/40/);
  assert.match(compactHtml, /px-2\.5 py-1\.5/);
  assert.match(defaultHtml, /rounded-lg border border-border bg-card\/40/);
  assert.match(defaultHtml, /px-3 py-2/);
});
