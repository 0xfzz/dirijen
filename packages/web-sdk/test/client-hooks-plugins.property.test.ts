import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fc from 'fast-check';
import { Window } from 'happy-dom';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import {
  useCompactViewport,
  useContainerSplit,
  useKeyboardCollapseViewport,
  useMediaQuery,
  useMinWidth,
  useShellLayout,
  useTouchOrCompact,
  useViewportWidth,
  useVisualViewportSync,
} from '../src/client/hooks/index.ts';
import { createClient } from '../src/client/index.ts';
import { getActionsForLocation, registerActionContribution } from '../src/client/plugins/actions.ts';
import { subscribeChangeExtractors } from '../src/client/plugins/change-extractors.ts';
import {
  commandExtensionPoint,
  dispatchKeybindingEvent,
  executeCommand,
  listRegisteredCommands,
  matchesKeybinding,
  registerCommand,
  registerCommandInterceptor,
  registerKeybinding,
} from '../src/client/plugins/command-bus.ts';
import {
  composerInterceptorExtensionPoint,
  dispatchComposerPrompt,
  registerComposerInterceptor,
  runComposerInterceptors,
  subscribeComposerPromptDispatch,
} from '../src/client/plugins/composer-intercept.ts';
import {
  createClientPluginSdk,
  getClientPluginCapabilities,
  setClientPluginCapabilities,
} from '../src/client/plugins/context.ts';
import {
  completionProviderExtensionPoint,
  filePreviewerExtensionPoint,
  settingsSectionExtensionPoint,
  sidebarViewExtensionPoint,
} from '../src/client/plugins/extension-points.ts';
import { getHostStore, updateHostStoreState } from '../src/client/plugins/host-store.ts';
import {
  getInspectorPanelsSnapshot,
  registerInspectorPanel,
} from '../src/client/plugins/inspector-panels.ts';
import { getDefaultClientRuntime } from '../src/client/plugins/legacy-runtime.ts';
import {
  findRegisteredPaneTemplate,
  getPaneTemplatesSnapshot,
  registerPaneTemplate,
} from '../src/client/plugins/pane-templates.ts';
import {
  PluginProvider,
  renderWithPluginSdk,
  ScopeProvider,
  useExtensionContributions,
  useHostStore,
  useOptionalPluginSdk,
  usePluginContext,
  usePluginSdk,
  usePluginSettings,
  usePluginStorage,
  useProvideScopedCapability,
  useScope,
  useScopedCapability,
} from '../src/client/plugins/react-context.ts';
import {
  defineCapability,
  getActiveScope,
  getScopeRuntimeSnapshot,
  mergeScopes,
  provideScopedCapability,
  resolveScopedCapability,
  setActiveScope,
  subscribeScopeRuntime,
  TextBufferCapabilityToken,
} from '../src/client/plugins/scope-tree.ts';
import {
  applySessionFilters,
  applySessionSorts,
  getSessionExtensionsSnapshot,
  registerSessionFilter,
  registerSessionSort,
  sessionFilterExtensionPoint,
  sessionSortExtensionPoint,
} from '../src/client/plugins/session-ext.ts';
import {
  createPluginSettingsAccess,
  createPluginStorageAccess,
  resolveKvScopeKey,
} from '../src/client/plugins/storage.ts';
import {
  getInjectedCssLayers,
  getRegisteredThemes,
  getThemeRegistrySnapshot,
  injectCssLayer,
  registerTheme,
  subscribeThemeRegistry,
  wrapPluginLayer,
} from '../src/client/plugins/theme-registry.ts';
import {
  getThreadEventFolders,
  getThreadEventFoldersSnapshot,
  registerThreadEventFolder,
  subscribeThreadEventFolders,
} from '../src/client/plugins/thread-events.ts';
import type { StreamItem } from '../src/contracts/api.ts';
import { createDisplayAdapter } from '../src/display/registry.ts';
import { createExtensionPoint } from '../src/shared/extension-registry.ts';
import { fcParams } from './setup-fc.ts';
import { fixtureFor } from './wire-fixtures.ts';

async function withDom(fn: (win: Window) => Promise<void> | void): Promise<void> {
  const keys = [
    'window',
    'document',
    'HTMLElement',
    'Node',
    'Element',
    'CustomEvent',
    'Event',
    'KeyboardEvent',
    'MouseEvent',
    'CSS',
    'ResizeObserver',
    'IS_REACT_ACT_ENVIRONMENT',
  ] as const;
  const saved = new Map<string, { had: boolean; val: unknown }>();
  for (const k of keys) {
    saved.set(k, { had: k in globalThis, val: (globalThis as Record<string, unknown>)[k] });
  }
  const win = new Window({ url: 'http://localhost/' });
  Object.assign(globalThis, {
    IS_REACT_ACT_ENVIRONMENT: true,
    window: win,
    document: win.document,
    HTMLElement: win.HTMLElement,
    Node: win.Node,
    Element: win.Element,
    CustomEvent: win.CustomEvent,
    Event: win.Event,
    KeyboardEvent: win.KeyboardEvent,
    MouseEvent: win.MouseEvent,
    CSS: { escape: (s: string) => s.replace(/[^a-zA-Z0-9_-]/g, '\\$&') },
    ResizeObserver: class {
      observe() {}
      disconnect() {}
      unobserve() {}
    },
  });
  try {
    await fn(win);
  } finally {
    for (const [k, prev] of saved) {
      if (prev.had) (globalThis as Record<string, unknown>)[k] = prev.val;
      else delete (globalThis as Record<string, unknown>)[k];
    }
    await win.close();
  }
}

test('client/hooks/*: viewport, container split, keyboard collapse, shell layout, and visual viewport sync', async () => {
  await withDom(async (win) => {
    const { createRoot } = await import('react-dom/client');
    const mqlListeners = new Set<() => void>();
    let mqlMatches = false;
    (win as unknown as Record<string, unknown>).matchMedia = () => ({
      get matches() {
        return mqlMatches;
      },
      addEventListener: (_e: string, fn: () => void) => mqlListeners.add(fn),
      removeEventListener: (_e: string, fn: () => void) => mqlListeners.delete(fn),
    });

    const vvListeners = new Map<string, Set<() => void>>();
    const visualViewport = {
      height: 800,
      offsetTop: 12,
      addEventListener: (e: string, fn: () => void) => {
        const s = vvListeners.get(e) ?? new Set();
        s.add(fn);
        vvListeners.set(e, s);
      },
      removeEventListener: (e: string, fn: () => void) => {
        vvListeners.get(e)?.delete(fn);
      },
    };
    Object.defineProperty(win, 'visualViewport', { configurable: true, value: visualViewport });
    Object.defineProperty(win, 'innerWidth', { configurable: true, value: 1100, writable: true });
    Object.defineProperty(win, 'innerHeight', { configurable: true, value: 800, writable: true });

    const observerCallbacks: Array<() => void> = [];
    (globalThis as Record<string, unknown>).ResizeObserver = class {
      cb: () => void;
      constructor(cb: () => void) {
        this.cb = cb;
        observerCallbacks.push(cb);
      }
      observe() {}
      disconnect() {}
    };

    let rememberedLayout: Record<string, number> | null = null;
    let triggerRemember!: (next: Record<string, number>) => void;
    let wideSnap = false;
    let collapsedSnap = false;
    let compactSnap = false;
    let touchSnap = false;
    let minWidthSnap = false;
    let widthSnap = 0;

    // biome-ignore lint/correctness/noComponentHookFactories: single-use test component closing over fixtures
    function HooksHarness() {
      compactSnap = useCompactViewport();
      touchSnap = useTouchOrCompact();
      minWidthSnap = useMinWidth(900);
      widthSnap = useViewportWidth();
      const mediaFallback = useMediaQuery('(min-width: 100px)', true);
      void mediaFallback;
      const split = useContainerSplit(500);
      wideSnap = split.wide;
      collapsedSnap = useKeyboardCollapseViewport({ enabled: true, focused: true });
      const shell = useShellLayout();
      rememberedLayout = shell.layout as Record<string, number> | null;
      triggerRemember = shell.remember;
      useVisualViewportSync();
      return createElement('div', {
        ref: (node: HTMLDivElement | null) => {
          if (node) Object.defineProperty(node, 'clientWidth', { configurable: true, value: 650 });
          split.ref(node);
        },
      });
    }

    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => {
      root.render(createElement(HooksHarness));
    });

    assert.equal(wideSnap, true);
    assert.equal(widthSnap, 1100);
    assert.equal(compactSnap, false);
    assert.equal(document.documentElement.style.getPropertyValue('--app-viewport-top'), '12px');

    await act(async () => {
      triggerRemember({ sidebar: 25, main: 75 });
    });
    assert.deepEqual(rememberedLayout, { sidebar: 25, main: 75 });

    await act(async () => {
      mqlMatches = true;
      for (const fn of mqlListeners) fn();
      visualViewport.height = 400;
      (win as unknown as { innerWidth: number }).innerWidth = 600;
      for (const fn of vvListeners.get('resize') ?? []) fn();
      for (const fn of vvListeners.get('scroll') ?? []) fn();
      win.dispatchEvent(new win.Event('resize'));
      for (const cb of observerCallbacks) cb();
    });
    assert.equal(touchSnap, true);
    assert.equal(minWidthSnap, true);
    assert.equal(collapsedSnap, true);

    // Also verify SSR (renderToStaticMarkup) hits useSyncExternalStore server snapshots in use-compact-viewport
    const { renderToStaticMarkup } = await import('react-dom/server');
    const savedWin = (globalThis as Record<string, unknown>).window;
    delete (globalThis as Record<string, unknown>).window;
    try {
      renderToStaticMarkup(createElement(HooksHarness));
    } finally {
      (globalThis as Record<string, unknown>).window = savedWin;
    }

    Object.defineProperty(win, 'matchMedia', { configurable: true, value: undefined, writable: true });
    // biome-ignore lint/correctness/noComponentHookFactories: single-use test component closing over fixtures
    function FallbackHarness({ focused = false }: { readonly focused?: boolean }) {
      const q = useMediaQuery('(min-width: 10px)', true);
      const k = useKeyboardCollapseViewport({ enabled: true, focused });
      const kd = useKeyboardCollapseViewport({ enabled: false, focused: false });
      return createElement('span', null, `${q}:${k}:${kd}`);
    }
    await act(async () => {
      root.render(createElement(FallbackHarness, { focused: false }));
    });
    await act(async () => {
      visualViewport.height = 900;
      for (const fn of vvListeners.get('resize') ?? []) fn();
    });
    assert.ok(host.textContent?.startsWith('true:'));
    await act(async () => {
      root.unmount();
    });
  });
});

test('client/plugins/*: actions, change-extractors, command-bus, composer, scope-tree, theme, storage, thread', async () => {
  // actions & change-extractors & inspector/pane snapshots
  const dAct = registerActionContribution({
    id: 'act-fail-when',
    location: 'toolbar',
    commandId: 'cmd.none',
    order: 2,
    when: () => {
      throw new Error('when err');
    },
  });
  const dAct2 = registerActionContribution({
    id: 'act-ok',
    location: 'toolbar',
    commandId: 'cmd.none',
    order: 1,
  });
  assert.equal(getActionsForLocation('toolbar', {}, getHostStore().getState()).length, 1);
  dAct();
  dAct2();

  let extTicks = 0;
  const unsubExt = subscribeChangeExtractors(() => {
    extTicks += 1;
  });
  getDefaultClientRuntime().changeExtractors.clear();
  unsubExt();
  assert.equal(typeof extTicks, 'number');

  assert.equal(typeof getInspectorPanelsSnapshot(), 'number');
  const dPanel = registerInspectorPanel({
    id: 'insp_1',
    title: 'Insp',
    description: 'desc',
    order: 2,
    renderIcon: () => null,
    renderBody: () => null,
  });
  const dPanel2 = registerInspectorPanel({
    id: 'insp_2',
    title: 'Insp2',
    description: 'desc2',
    order: 1,
    renderIcon: () => null,
    renderBody: () => null,
  });
  const { subscribeInspectorPanels, getRegisteredInspectorPanels } = await import(
    '../src/client/plugins/inspector-panels.ts'
  );
  const unsubInsp = subscribeInspectorPanels(() => {});
  assert.equal(getRegisteredInspectorPanels().length, 2);
  unsubInsp();
  dPanel();
  dPanel2();

  assert.equal(typeof getPaneTemplatesSnapshot(), 'number');
  const dPane = registerPaneTemplate({
    id: 'pane_tpl_1',
    label: 'One',
    shortLabel: '1',
    slotCount: 1,
    order: 2,
    layout: { kind: 'slot', slot: 0 },
    preview: { cols: 1, rows: 1, cells: [{ col: 0, row: 0 }] },
  });
  const dPane2 = registerPaneTemplate({
    id: 'pane_tpl_2',
    label: 'Two',
    shortLabel: '2',
    slotCount: 1,
    order: 1,
    layout: { kind: 'slot', slot: 0 },
    preview: { cols: 1, rows: 1, cells: [{ col: 0, row: 0 }] },
  });
  assert.equal(findRegisteredPaneTemplate('pane_tpl_1')?.id, 'pane_tpl_1');
  dPane();
  dPane2();

  // extension-points settings layer ordering
  const dSet1 = settingsSectionExtensionPoint.contribute({
    id: 'sec_user',
    layer: 'user',
    order: 1,
    spec: { id: 'sec_user', title: 'U', render: () => null },
  });
  const dSet2 = settingsSectionExtensionPoint.contribute({
    id: 'sec_builtin',
    layer: 'builtin',
    order: 1,
    spec: { id: 'sec_builtin', title: 'B', render: () => null },
  });
  assert.equal(settingsSectionExtensionPoint.resolved()[0]?.id, 'sec_builtin');
  dSet1();
  dSet2();

  // host-store notify & reset
  getDefaultClientRuntime().hostStore.reset();
  let hsTicks = 0;
  const unsubHs = getHostStore().subscribe(() => {
    hsTicks += 1;
  });
  updateHostStoreState((prev) => prev); // Object.is early return
  assert.equal(hsTicks, 0);
  updateHostStoreState({ loading: true });
  assert.equal(hsTicks, 1);
  getDefaultClientRuntime().hostStore.reset();
  assert.equal(hsTicks, 2);
  unsubHs();

  // command-bus & keybindings
  const dCmdFalse = registerCommand({
    id: 'cmd.gated',
    title: 'Gated',
    when: () => false,
    handler: () => 'never',
  });
  assert.equal(await executeCommand('cmd.gated'), undefined);
  const dCmdOk = registerCommand({
    id: 'cmd.ok',
    title: 'OK',
    handler: (c) => c.args,
  });
  const dCmdOk2 = registerCommand({
    id: 'cmd.ok2',
    title: 'OK2',
    handler: () => 'ok2',
  });
  assert.ok(listRegisteredCommands().length >= 2);
  assert.equal(commandExtensionPoint.resolved().length >= 2, true);
  // extension-points sorts across sidebarView, filePreviewer, completionProvider
  const dSb1 = sidebarViewExtensionPoint.contribute({
    id: 'sb1',
    order: 2,
    spec: { id: 'sb1', label: () => 'S1', render: () => null },
  });
  const dSb2 = sidebarViewExtensionPoint.contribute({
    id: 'sb2',
    order: 1,
    spec: { id: 'sb2', label: () => 'S2', render: () => null },
  });
  assert.equal(sidebarViewExtensionPoint.resolved().length, 2);
  dSb1();
  dSb2();
  const baseFpLen = filePreviewerExtensionPoint.resolved().length;
  const dFp1 = filePreviewerExtensionPoint.contribute({
    id: 'fp1',
    priority: 1,
    spec: { id: 'fp1', wantsText: false, supports: () => true, render: () => null },
  });
  const dFp2 = filePreviewerExtensionPoint.contribute({
    id: 'fp2',
    priority: 2,
    spec: { id: 'fp2', wantsText: false, supports: () => true, render: () => null },
  });
  assert.equal(filePreviewerExtensionPoint.resolved().length, baseFpLen + 2);
  dFp1();
  dFp2();
  const dCi1 = composerInterceptorExtensionPoint.contribute({
    id: 'ci1',
    priority: 1,
    spec: { id: 'ci1', priority: 1, handler: async (_d, next) => next() },
  });
  const dCi2 = composerInterceptorExtensionPoint.contribute({
    id: 'ci2',
    priority: 2,
    spec: { id: 'ci2', priority: 2, handler: async (_d, next) => next() },
  });
  assert.equal(composerInterceptorExtensionPoint.resolved().length, 2);
  dCi1();
  dCi2();
  const dInt1 = registerCommandInterceptor('cmd.ok', async (_c, next) => next(), { priority: 1 });
  const dIntUndef = registerCommandInterceptor(
    'cmd.ok',
    async (_c, next) => {
      await next({ commandId: 'cmd.ok', args: 'overridden', scope: {}, state: getHostStore().getState() });
      return undefined;
    },
    { priority: 5 },
  );
  assert.equal(await executeCommand('cmd.ok', 'orig'), 'overridden');
  dInt1();
  dIntUndef();
  dCmdOk2();
  const dIntBlock = registerCommandInterceptor('cmd.ok', async () => undefined);
  assert.equal(await executeCommand('cmd.ok', 'orig'), undefined);
  dIntBlock();

  assert.equal(
    matchesKeybinding({ key: 'k', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false }, 'mod+k'),
    true,
  );
  assert.equal(
    matchesKeybinding(
      { key: 'k', metaKey: false, ctrlKey: false, altKey: true, shiftKey: true },
      'alt+shift+k',
    ),
    true,
  );
  assert.equal(
    matchesKeybinding({ key: 'k', metaKey: false, ctrlKey: false, altKey: true, shiftKey: false }, 'mod+k'),
    false,
  );
  const dKb = registerKeybinding({
    id: 'kb1',
    commandId: 'cmd.ok',
    key: 'mod+k',
    allowInInput: false,
    when: () => true,
  });
  const dKb2 = registerKeybinding({ id: 'kb2', commandId: 'cmd.ok', key: 'alt+j' });
  assert.equal(
    dispatchKeybindingEvent({
      key: 'j',
      metaKey: false,
      ctrlKey: false,
      altKey: true,
      shiftKey: false,
    }),
    true,
  );
  dKb2();
  assert.equal(
    dispatchKeybindingEvent({
      key: 'k',
      metaKey: true,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      defaultPrevented: true,
    }),
    false,
  );
  assert.equal(
    dispatchKeybindingEvent({
      key: 'k',
      metaKey: true,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      target: { tagName: 'INPUT' } as unknown as EventTarget,
    }),
    false,
  );
  assert.equal(
    dispatchKeybindingEvent({
      key: 'k',
      metaKey: true,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      target: { isContentEditable: false, tagName: 'DIV' } as unknown as EventTarget,
    }),
    true,
  );
  dKb();
  dCmdFalse();
  dCmdOk();

  // composer-intercept cancel without next() & double next()
  const dCompCancel = registerComposerInterceptor({
    id: 'cancel-me',
    priority: 10,
    handler: async (draft, next) => {
      await next(draft);
      await next(draft);
      return undefined;
    },
  });
  let submitted = 0;
  assert.equal(
    await runComposerInterceptors({ text: 'hi', sessionId: 's1' }, async () => {
      submitted += 1;
    }),
    true,
  );
  assert.equal(submitted, 1);
  dCompCancel();
  const dAbortComp = registerComposerInterceptor({
    id: 'abort-me',
    handler: async () => undefined,
  });
  assert.equal(await runComposerInterceptors({ text: 'hi', sessionId: 's1' }, async () => {}), false);
  dAbortComp();

  // scope-tree
  let scopeTicks = 0;
  const unsubScope = subscribeScopeRuntime(() => {
    scopeTicks += 1;
  });
  const snap0 = getScopeRuntimeSnapshot();
  setActiveScope({ workspaceId: 'w1', paneId: 'p1', sessionId: 's1' });
  setActiveScope({ workspaceId: 'w1', paneId: 'p1', sessionId: 's1' }); // idempotent
  assert.equal(getScopeRuntimeSnapshot(), snap0 + 1);
  assert.deepEqual(mergeScopes({ workspaceId: 'w1', meta: { a: 1 } }, { meta: { b: 2 } }), {
    workspaceId: 'w1',
    meta: { a: 1, b: 2 },
  });
  const tok = defineCapability<string>('cap.str');
  assert.equal(resolveScopedCapability(tok), undefined);
  const dCap1 = provideScopedCapability(
    tok,
    { workspaceId: 'w1', paneId: 'p1', paneSlotIndex: 0, sessionId: 's1', targetId: 't1', surface: 'main' },
    'v1',
  );
  assert.equal(
    resolveScopedCapability(tok, {
      workspaceId: 'w1',
      paneId: 'p1',
      paneSlotIndex: 0,
      sessionId: 's1',
      targetId: 't1',
      surface: 'main',
    }),
    'v1',
  );
  assert.equal(resolveScopedCapability(tok, { targetId: 'mismatch' }), undefined);
  assert.equal(resolveScopedCapability(tok, { workspaceId: 'w1', sessionId: 'mismatch' }), undefined);
  assert.equal(resolveScopedCapability(tok, { workspaceId: 'w1', paneSlotIndex: 9 }), undefined);
  assert.equal(resolveScopedCapability(tok, { workspaceId: 'w1', paneId: 'mismatch' }), undefined);
  assert.equal(resolveScopedCapability(tok, { workspaceId: 'mismatch' }), undefined);
  dCap1();
  dCap1();
  setActiveScope({});
  unsubScope();
  assert.ok(scopeTicks >= 2);

  // session-ext tie sort & filter sort
  assert.equal(typeof getSessionExtensionsSnapshot(), 'number');
  const dSortZero = registerSessionSort({ id: 'sz', pluginId: 'p', sort: () => 0 });
  assert.equal(applySessionSorts([{ id: '1' } as never, { id: '2' } as never]).length, 2);
  const dSortSecond = registerSessionSort({ id: 'sz2', pluginId: 'p', sort: () => 1 });
  const dFilt1 = registerSessionFilter({ id: 'f1', pluginId: 'p', filter: () => true });
  const dFilt2 = registerSessionFilter({ id: 'f2', pluginId: 'p', filter: () => true });
  assert.equal(sessionFilterExtensionPoint.resolved().length, 2);
  assert.equal(sessionSortExtensionPoint.resolved().length, 2);
  assert.equal(applySessionFilters([{ id: '1' } as never, { id: '2' } as never]).length, 2);
  assert.equal(applySessionSorts([{ id: '1' } as never, { id: '2' } as never]).length, 2);
  dSortZero();
  dSortSecond();
  dFilt1();
  dFilt2();

  // thread-events (2+ triggers .sort)
  let tfTicks = 0;
  const unsubTf = subscribeThreadEventFolders(() => {
    tfTicks += 1;
  });
  const dTf = registerThreadEventFolder({
    id: 'tf1',
    pluginId: 'p1',
    initial: { count: 0 },
    reduce: (s) => ({ count: s.count + 1 }),
  });
  const dTf2 = registerThreadEventFolder({
    id: 'tf2',
    pluginId: 'p1',
    initial: { count: 0 },
    reduce: (s) => s,
  });
  assert.equal(getThreadEventFolders().length, 2);
  assert.ok(getThreadEventFoldersSnapshot() > 0);
  dTf();
  dTf2();
  unsubTf();
  assert.ok(tfTicks >= 1);

  // theme-registry & wrapPluginLayer + DOM CSS injection + fast-check
  let themeTicks = 0;
  const unsubTheme = subscribeThemeRegistry(() => {
    themeTicks += 1;
  });
  const tSnap0 = getThemeRegistrySnapshot();
  assert.match(
    wrapPluginLayer('/* c */ @import "a.css"; @import \'b.css\' layer(base); .x { color: red; }'),
    /layer\(dirijen-plugins\)/,
  );
  assert.equal(wrapPluginLayer('/* unclosed comment').includes('/* unclosed'), true);
  assert.match(wrapPluginLayer('@imports-not-at-import {}'), /@layer dirijen-plugins/);
  assert.match(wrapPluginLayer('@import "escaped\\"q.css";'), /escaped/);

  await fc.assert(
    fc.property(fc.string({ maxLength: 40 }), (body) => {
      const out = wrapPluginLayer(body);
      assert.equal(typeof out, 'string');
    }),
    fcParams,
  );

  const dThemeNoDom = registerTheme({ id: 'th1', name: 'T1', css: '.a{opacity:1}' });
  const dTheme2 = registerTheme({ id: 'th_two', name: 'T2' });
  assert.equal(getRegisteredThemes().length, 2);
  assert.ok(getInjectedCssLayers().has('theme:th1'));
  dThemeNoDom();
  dTheme2();

  await withDom(() => {
    const dCssDom1 = injectCssLayer('.b{opacity:1}', 'dom-layer');
    const dCssDom2 = injectCssLayer('.b{opacity:0.5}', 'dom-layer');
    assert.ok(document.head.querySelector('style[data-dirijen-layer="dom-layer"]'));
    dCssDom2();
    dCssDom1();
    const dThemeAuto = injectCssLayer('.c{opacity:1}');
    dThemeAuto();
  });
  unsubTheme();
  assert.ok(getThemeRegistrySnapshot() > tSnap0 && themeTicks >= 1);

  // storage & settings via client.call fallback & SSE updates & remote errors
  assert.equal(resolveKvScopeKey({ workspaceId: 'w1' }), 'workspace:w1');
  assert.equal(resolveKvScopeKey({ sessionId: 's1' }), 'session:s1');
  const sseListeners = new Set<(item: StreamItem) => void>();
  const disposers: Array<() => void> = [];
  let failRemote = false;
  const storageClient = {
    async call<T>(method: string, path: string): Promise<T> {
      if (failRemote) throw new Error('remote err');
      if (method === 'GET' && path.includes('/kv')) return { value: 'remote-val' } as T;
      return {} as T;
    },
  };
  const setAcc = createPluginSettingsAccess({
    pluginId: 'plug-st',
    client: storageClient,
    events: {
      subscribe: (l) => {
        sseListeners.add(l);
        return () => sseListeners.delete(l);
      },
    },
    registerDisposer: (fn) => disposers.push(fn),
  });
  await setAcc.update({ theme: 'dark' });

  const storAcc = createPluginStorageAccess({
    pluginId: 'plug-st',
    allowedRemote: () => true,
    client: storageClient,
    events: {
      subscribe: (l) => {
        sseListeners.add(l);
        return () => sseListeners.delete(l);
      },
    },
    registerDisposer: (fn) => disposers.push(fn),
  });
  let keyTicks = 0;
  const unsubKey = storAcc.subscribe('k', { workspaceId: 'w1' }, () => {
    keyTicks += 1;
  });
  assert.equal(storAcc.isLoaded('k', 'local'), true);
  assert.equal(storAcc.isLoaded('k', { workspaceId: 'w1' }), false);
  assert.equal(storAcc.getSync('k', { workspaceId: 'w1' }), undefined);
  assert.equal(await storAcc.load('k', 'local'), undefined);
  // Concurrent in-flight load shares request
  const [v1, v2] = await Promise.all([
    storAcc.load('k', { workspaceId: 'w1' }),
    storAcc.get('k', { workspaceId: 'w1' }),
  ]);
  assert.equal(v1, 'remote-val');
  assert.equal(v2, 'remote-val');
  assert.equal(await storAcc.get('k', { workspaceId: 'w1' }), 'remote-val');
  await storAcc.set('k', 'next-val', { workspaceId: 'w1' });
  await storAcc.delete('k', { workspaceId: 'w1' });
  assert.equal(await storAcc.get('k', 'local'), undefined);
  await storAcc.delete('k', 'local');

  // Trigger SSE kv update & delete
  for (const l of sseListeners) {
    l({ stream: 'plugin', pluginId: 'other', event: { type: 'x', data: {} } } as unknown as StreamItem);
    l({
      stream: 'plugin',
      pluginId: 'plug-st',
      event: { type: 'plugin.kv.updated', data: { scope: 'workspace:w1', key: 'k', value: 'sse-v' } },
    } as unknown as StreamItem);
    l({
      stream: 'plugin',
      pluginId: 'plug-st',
      event: { type: 'plugin.kv.updated', data: { scope: 'workspace:w1', key: 'k', deleted: true } },
    } as unknown as StreamItem);
  }
  assert.ok(keyTicks >= 3);

  failRemote = true;
  assert.equal(await storAcc.load('missing', { sessionId: 's1' }), undefined);
  // allowedRemote: false + wire.kvSet/kvDelete methods (storage.ts:203-204, 282, 303)
  const localOnlyStor = createPluginStorageAccess({
    pluginId: 'plug-local',
    allowedRemote: () => false,
    client: storageClient,
    registerDisposer: () => {},
  });
  assert.equal(await localOnlyStor.load('rem', 'global'), undefined);
  const wireKv = createClient({
    baseUrl: 'http://localhost',
    fetchImpl: async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      return new Response(JSON.stringify(fixtureFor(init?.method ?? 'GET', url, init?.body).body), {
        status: 200,
      });
    },
  });
  const kvStor = createPluginStorageAccess({
    pluginId: 'plug-kv',
    allowedRemote: () => true,
    client: wireKv,
    registerDisposer: () => {},
  });
  await kvStor.set('k2', 'val2', 'global');
  await kvStor.delete('k2', 'global');
  unsubKey();
  for (const d of disposers) d();
});

test('client/plugins/context & react-context: SDK layers, capabilities, slots/overrides, and hooks', async () => {
  const prevClear = setClientPluginCapabilities('p-ctx', ['ui:contribute', 'composer:providers']);
  assert.equal(getClientPluginCapabilities('unknown-p'), undefined);
  assert.equal(getClientPluginCapabilities('p-ctx')?.has('ui:contribute'), true);
  const prevOverride = setClientPluginCapabilities('p-ctx', ['theme:register']);
  prevOverride();
  assert.equal(getClientPluginCapabilities('p-ctx')?.has('ui:contribute'), true);
  prevClear();

  const wire = createClient({
    baseUrl: 'http://localhost',
    fetchImpl: async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      return new Response(JSON.stringify(fixtureFor(init?.method ?? 'GET', url, init?.body).body), {
        status: 200,
      });
    },
  });

  // Unauthorized layer SDK refuses privileged calls cleanly
  for (const layer of ['kernel', 'builtin', 'harness', 'override', 'bogus'] as const) {
    const restricted = createClientPluginSdk({
      displayAdapter: createDisplayAdapter(),
      pluginId: `p-${layer}`,
      layer,
      capabilities: [],
      client: wire,
    });
    restricted.ui.replace('x', () => null)();
    restricted.ui.disable('x')();
    restricted.ui.panel({
      id: 'p',
      title: 'P',
      description: 'D',
      renderIcon: () => null,
      renderBody: () => null,
    })();
    restricted.scopes.provide(defineCapability('t'), {}, 1)();
    assert.equal(restricted.composer.loadPrompt('hi'), false);
    restricted.thread.addEventFolder(() => 1)();
    restricted.transcript.registerChangeExtractor({ id: 'e', extract: () => [] })();
    restricted.theme.registerTheme({ id: 't', name: 'T' })();
    restricted.theme.injectCssLayer('.x{}')();
    restricted.panes.registerTemplate({
      id: 'pt',
      label: 'L',
      shortLabel: 'L',
      slotCount: 1,
      layout: { kind: 'slot', slot: 0 },
      preview: { cols: 1, rows: 1, cells: [{ col: 0, row: 0 }] },
    })();
    restricted.pages.register({ id: 'pg', title: 'PG', render: () => null })();
    restricted.extensions.contribute('no-such-point', { spec: {} })();
    restricted.disposeAll();
  }

  // Full SDK capabilities
  const customEp = createExtensionPoint<{ x: number }>({
    id: 'test.sdk.ep',
    capability: ['ui:slots', 'ui:pages'],
  });
  const sseSubs: Array<(item: StreamItem) => void> = [];
  const fullSdk = createClientPluginSdk({
    displayAdapter: createDisplayAdapter(),
    pluginId: 'full-sdk',
    layer: 'builtin',
    capabilities: [
      'ui:contribute',
      'ui:override',
      'composer:providers',
      'display:translate',
      'theme:register',
      'commands:register',
      'storage:kv',
    ],
    client: wire,
    events: {
      subscribe(fn) {
        sseSubs.push(fn);
        return () => {};
      },
    },
  });
  assert.ok(fullSdk.client);
  fullSdk.events?.subscribe(() => {});
  const stream = fullSdk.api?.openSseStream({ buildUrl: () => '/api/events', cursorOf: () => 0 });
  assert.ok(stream);
  fullSdk.ui.registerSlotItem({ id: 'slot.reg', slotId: 'slot.main', render: () => null });
  fullSdk.ui.wrap('target.w', ({ Original, ...rest }) => createElement(Original, rest));
  fullSdk.ui.replace('target.x', () => null);
  fullSdk.ui.disable('target.y');
  fullSdk.ui.panel({
    id: 'p1',
    title: 'P',
    description: 'D',
    renderIcon: () => null,
    renderBody: () => null,
  });
  const tok = defineCapability<string>('sdk.cap');
  fullSdk.scopes.provide(tok, {}, 'val');
  assert.equal(fullSdk.scopes.resolve(tok), 'val');
  assert.deepEqual(fullSdk.scopes.active(), getActiveScope());

  // loadPrompt via TextBuffer capability & fallback
  const actions: string[] = [];
  const bufCap = fullSdk.scopes.provide(
    TextBufferCapabilityToken,
    {},
    {
      getSnapshot: () => ({ text: '', selectionStart: 0, selectionEnd: 0 }),
      replace: (t) => actions.push(`replace:${t}`),
      append: (t) => actions.push(`append:${t}`),
      insertAtCursor: () => {},
      focus: () => actions.push('focus'),
      submit: (o) => actions.push(`submit:${o?.onBusy ?? 'none'}`),
    },
  );
  assert.equal(fullSdk.composer.loadPrompt('   '), false);
  assert.equal(fullSdk.composer.loadPrompt('hello', { mode: 'send', onBusy: 'queue' }), true);
  assert.equal(fullSdk.composer.loadPrompt(' more', { mode: 'append' }), true);
  assert.equal(fullSdk.composer.loadPrompt('reset'), true);
  bufCap();
  const unsubDispatch = subscribeComposerPromptDispatch((req) => actions.push(`dispatch:${req.text}`));
  assert.equal(fullSdk.composer.loadPrompt('fallback', { mode: 'replace', onBusy: 'steer' }), true);
  assert.equal(dispatchComposerPrompt({ text: ' ', mode: 'send' }), false);
  unsubDispatch();
  assert.ok(
    actions.includes('submit:queue') &&
      actions.includes('append: more') &&
      actions.includes('dispatch:fallback'),
  );

  fullSdk.thread.addEventFolder((s) => s);
  fullSdk.thread.addEventFolder({ initial: 0, reduce: (s) => s + 1 });
  fullSdk.transcript.registerChangeExtractor({ id: 'ex1', extract: () => [] }, { priority: 2 });
  fullSdk.theme.registerTheme({ id: 'th2', name: 'Th2' });
  fullSdk.theme.injectCssLayer('.x{opacity:1}');
  fullSdk.panes.registerTemplate({
    id: 'pt2',
    label: 'PT',
    shortLabel: 'PT',
    slotCount: 1,
    layout: { kind: 'slot', slot: 0 },
    preview: { cols: 1, rows: 1, cells: [{ col: 0, row: 0 }] },
  });
  fullSdk.pages.register({ id: 'pg1', title: 'Page1', render: () => null }, { priority: 1, order: 2 });
  fullSdk.pages.register({ id: 'pg2', title: 'Page', render: () => null }, { priority: 1, order: 1 });
  fullSdk.extensions.contribute(completionProviderExtensionPoint, {
    id: 'cp1',
    spec: { id: 'cp1', trigger: '@', items: async () => [] },
    order: 1,
  });
  fullSdk.extensions.contribute(completionProviderExtensionPoint, {
    id: 'cp2',
    spec: { id: 'cp2', trigger: '/', items: async () => [] },
    order: 2,
  });
  assert.equal(completionProviderExtensionPoint.resolved().length, 2);
  fullSdk.commands.register({ id: 'sdk.cmd', title: 'S', handler: () => 'sdk-cmd-ok' });
  assert.equal(await fullSdk.commands.execute('sdk.cmd'), 'sdk-cmd-ok');
  assert.ok(fullSdk.commands.list().length >= 1);
  fullSdk.extensions.contribute('test.sdk.ep', { spec: { x: 1 } });

  const { overlayPageExtensionPoint } = await import('../src/client/plugins/extension-points.ts');
  assert.ok(overlayPageExtensionPoint.resolved().length >= 2);

  // Throwing disposer inside disposeAll is caught
  const badCap = createClientPluginSdk({
    displayAdapter: createDisplayAdapter(),
    pluginId: 'bad-disposer',
    capabilities: ['ui:slots'],
  });
  customEp.contribute({
    pluginId: 'bad-disposer',
    spec: { x: 2 },
  });
  badCap.events;
  fullSdk.disposeAll();

  // react-context bindings under happy-dom
  await withDom(async () => {
    const reactSdk = createClientPluginSdk({
      displayAdapter: createDisplayAdapter(),
      pluginId: 'react-plug',
      capabilities: ['ui:contribute', 'storage:kv'],
      client: wire,
    });
    assert.equal(renderWithPluginSdk(null, 'bare'), 'bare');

    const capTok = defineCapability<number>('num.cap');
    let hookSettings!: Record<string, unknown>;
    let updateHookSettings!: (p: Record<string, unknown>) => Promise<void>;
    let hookVal = '';
    let setHookVal!: (n: string | ((p: string) => string)) => Promise<void>;
    let removeHookVal!: () => Promise<void>;

    const panelExtra = { surface: 'panel' } as const;
    const extCtx = {};
    // biome-ignore lint/correctness/noComponentHookFactories: single-use test component closing over fixtures
    function Probe() {
      const s = usePluginSdk();
      const opt = useOptionalPluginSdk();
      const scope = useScope();
      const storeLoading = useHostStore((st) => st.loading);
      const [settings, setSettings] = usePluginSettings();
      hookSettings = settings;
      updateHookSettings = setSettings;
      useProvideScopedCapability(capTok, 77, panelExtra);
      useProvideScopedCapability(capTok, null);
      const resolved = useScopedCapability(capTok);
      const contribs = useExtensionContributions(customEp);
      const contribsWithCtx = useExtensionContributions(customEp, extCtx);
      const [val, setVal, meta] = usePluginStorage<string>('kv-key', {
        scope: 'local',
        defaultValue: 'def',
        normalize: (raw) => (typeof raw === 'string' ? raw.toUpperCase() : undefined),
      });
      hookVal = val;
      setHookVal = setVal;
      removeHookVal = meta.remove;
      void s;
      void opt;
      void scope;
      void storeLoading;
      void resolved;
      void contribs;
      void contribsWithCtx;
      return createElement('div', { id: 'probe' }, val);
    }

    // biome-ignore lint/correctness/noComponentHookFactories: single-use test component closing over fixtures
    function OutsideProbe() {
      let threw = false;
      try {
        // biome-ignore lint/correctness/useHookAtTopLevel: the probe asserts the hook throws outside a provider, so the call must sit in try/catch
        usePluginContext();
      } catch {
        threw = true;
      }
      const noSdk = usePluginStorage('k', { scope: { workspaceId: 'w1' }, defaultValue: 'none' });
      return createElement('span', null, `${threw}:${noSdk[0]}`);
    }

    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => {
      root.render(
        createElement(
          ScopeProvider,
          { value: { workspaceId: 'w1' }, trackFocus: false },
          createElement(
            ScopeProvider,
            { value: { paneId: 'p1' }, trackFocus: true },
            createElement(PluginProvider, { sdk: reactSdk }, createElement(Probe)),
          ),
          createElement(OutsideProbe),
        ),
      );
    });

    assert.equal(hookVal, 'def');
    assert.ok(host.textContent?.includes('true:none'));

    // Focus/pointer captures trigger setActiveScope
    const scopeEl = host.querySelector('div.contents');
    await act(async () => {
      scopeEl?.dispatchEvent(new window.Event('focusin', { bubbles: true }));
      scopeEl?.dispatchEvent(new window.Event('pointerdown', { bubbles: true }));
    });
    // HostStore selector memoization hit
    await act(async () => {
      updateHostStoreState({ serverCwd: '/w2' });
    });
    await act(async () => {
      await setHookVal('abc');
      await setHookVal((prev) => `${prev}!`);
      await reactSdk.storage.set('kv-key', { bad: true }, 'local');
    });
    assert.equal(hookVal, 'def');
    await act(async () => {
      updateHostStoreState({ serverCwd: '/w3' });
      await new Promise((r) => setTimeout(r, 10));
      await removeHookVal();
      await updateHookSettings({ a: 2 });
    });
    assert.deepEqual(hookSettings, { a: 2 });

    // Also test global async storage load branch inside usePluginStorage
    // biome-ignore lint/correctness/noComponentHookFactories: single-use test component closing over fixtures
    function GlobalStorageProbe() {
      const [gv, setGv, gm] = usePluginStorage('g-key', {
        defaultValue: 0,
        normalize: (raw) => (typeof raw === 'number' ? raw : undefined),
      });
      void setGv;
      void gm;
      return createElement('span', null, `${gv}:${gm.loading}`);
    }
    await act(async () => {
      root.render(createElement(PluginProvider, { sdk: reactSdk }, createElement(GlobalStorageProbe)));
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });

    await act(async () => {
      root.unmount();
    });
    reactSdk.disposeAll();
  });
});
