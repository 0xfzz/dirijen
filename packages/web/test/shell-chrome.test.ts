/**
 * Shell chrome/drawer controller and settings-navigation contract.
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { createClientRuntime, ShellActionCapabilityToken } from '@dirijen/web-sdk/client';
import { ClientRuntimeProvider } from '@dirijen/web-sdk/client/plugins/react';
import { Window } from 'happy-dom';
import { act, createElement as h } from 'react';
import { createRoot } from 'react-dom/client';
import { DEFAULT_SETTINGS_SECTION_ID, SETTINGS_SECTION_IDS } from '../src/client/lib/settings-sections.ts';
import { openSettings } from '../src/client/settings/settings-navigation.ts';
import { CLOSED_SHELL_DRAWERS, shouldDismissShellDrawers } from '../src/client/shell/shell-chrome-policy.ts';
import type { ShellDomAdapter } from '../src/client/shell/shell-dom.ts';
import { useShellCapabilities } from '../src/client/shell/use-shell-capabilities.ts';
import { type ShellChromeController, useShellChrome } from '../src/client/shell/use-shell-chrome.ts';

type WindowKey =
  | 'window'
  | 'document'
  | 'navigator'
  | 'HTMLElement'
  | 'Element'
  | 'Node'
  | 'Event'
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
  'requestAnimationFrame',
  'cancelAnimationFrame',
  'IS_REACT_ACT_ENVIRONMENT',
];

async function withDom(fn: (win: Window) => Promise<void> | void): Promise<void> {
  const prev: Record<string, PropertyDescriptor | undefined> = {};
  for (const key of GLOBAL_KEYS) prev[key] = Object.getOwnPropertyDescriptor(globalThis, key);
  const win = new Window({ url: 'http://example.com/', width: 1280, height: 800 });
  Object.assign(globalThis, {
    window: win,
    document: win.document,
    navigator: win.navigator,
    HTMLElement: win.HTMLElement,
    Element: win.Element,
    Node: win.Node,
    Event: win.Event,
    requestAnimationFrame: (callback: (time: number) => void) => {
      callback(0);
      return 0;
    },
    cancelAnimationFrame: () => {},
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

const rememberNoop = (): void => {};

function fakeDomAdapter(): ShellDomAdapter & { readonly calls: number } {
  let calls = 0;
  const adapter = {
    restoreFocusFallback: () => {
      calls += 1;
      return true;
    },
    get calls() {
      return calls;
    },
  };
  return adapter;
}

interface ChromeProps {
  readonly compact: boolean;
  readonly paneDialogOpen?: boolean;
  readonly initialSettingsTab?: string | undefined;
  readonly dom: ShellDomAdapter;
  readonly capture: { current: ShellChromeController | undefined };
}

function ChromeHarness(props: ChromeProps) {
  const chrome = useShellChrome({
    sidebarOverlay: props.compact,
    inspectorOverlay: props.compact,
    layout: null,
    remember: rememberNoop,
    initialSettingsTab: props.initialSettingsTab,
    paneDialogOpen: props.paneDialogOpen ?? false,
    dom: props.dom,
  });
  props.capture.current = chrome;
  return h('div', { 'data-shell-state': `${String(chrome.sessionsOpen)}|${String(chrome.detailOpen)}` });
}

test('drawer dismissal rules have one pure owner for compact transition and dialog opening', () => {
  assert.equal(shouldDismissShellDrawers(false, true, true), false);
  assert.equal(shouldDismissShellDrawers(true, true, false), false);
  assert.equal(shouldDismissShellDrawers(true, false, false), true);
  assert.equal(shouldDismissShellDrawers(true, true, true), true);
  assert.deepEqual(CLOSED_SHELL_DRAWERS, {
    sessionsOpen: false,
    detailOpen: false,
    detailMaximized: false,
  });
});

test('useShellChrome owns compact drawer dismissal, dialog dismissal, focus restore, and settings navigation', async () => {
  await withDom(async (win) => {
    const host = win.document.createElement('div');
    win.document.body.appendChild(host as never);
    const root = createRoot(host as unknown as Parameters<typeof createRoot>[0]);
    const capture: { current: ShellChromeController | undefined } = { current: undefined };
    const dom = fakeDomAdapter();
    try {
      const render = async (props: Partial<ChromeProps> = {}) => {
        await act(async () => {
          root.render(
            h(ChromeHarness, {
              compact: false,
              dom,
              capture,
              ...props,
            }),
          );
        });
      };

      await render({ compact: false });
      assert.equal(capture.current?.sessionsOpen, true);
      assert.equal(capture.current?.detailOpen, false);

      await act(async () => {
        capture.current?.openDetailDrawer('files');
        capture.current?.setDetailMaximized(true);
      });
      assert.equal(capture.current?.detailOpen, true);
      assert.equal(capture.current?.detailTab, 'files');
      assert.equal(capture.current?.detailMaximized, true);

      await render({ compact: true });
      assert.equal(capture.current?.sessionsOpen, false);
      assert.equal(capture.current?.detailOpen, false);
      assert.equal(capture.current?.detailMaximized, false);
      assert.equal(dom.calls, 1, 'focus restored when the compact transition dismissed drawers');

      await act(async () => {
        capture.current?.openSessionsDrawer();
      });
      assert.equal(capture.current?.sessionsOpen, true);
      assert.equal(dom.calls, 1);

      await render({ compact: true, paneDialogOpen: true });
      assert.equal(capture.current?.sessionsOpen, false);
      assert.equal(capture.current?.detailOpen, false);
      assert.equal(dom.calls, 2, 'opening a dialog dismisses compact drawers');

      await act(async () => {
        capture.current?.openSessionsDrawer();
        capture.current?.openSettingsSection();
      });
      assert.equal(capture.current?.sessionsOpen, false);
      assert.deepEqual(capture.current?.settingsDialog, {
        open: true,
        tab: DEFAULT_SETTINGS_SECTION_ID,
      });
      assert.equal(capture.current?.dialogsEverOpened, true);

      await act(async () => {
        capture.current?.setSettingsDialog({ open: false, tab: DEFAULT_SETTINGS_SECTION_ID });
      });
      assert.equal(capture.current?.dialogsEverOpened, true);

      await render({ compact: false });
      assert.equal(capture.current?.sessionsOpen, true, 'the docked sidebar preference survives compact');
      assert.equal(capture.current?.detailOpen, true, 'the docked inspector preference survives compact');
    } finally {
      await act(async () => {
        root.unmount();
      });
      host.remove();
    }
  });
});

function CapabilityHarness({
  capture,
  dom,
}: {
  readonly capture: { current: ShellChromeController | undefined };
  readonly dom: ShellDomAdapter;
}) {
  const chrome = useShellChrome({
    sidebarOverlay: true,
    inspectorOverlay: true,
    layout: null,
    remember: rememberNoop,
    initialSettingsTab: undefined,
    paneDialogOpen: false,
    dom,
  });
  capture.current = chrome;
  useShellCapabilities({
    client: {} as never,
    toast: { push: () => {} } as never,
    sessionById: new Map(),
    commitPaneState: () => {},
    upsertPane: () => {},
    handleOpenInPane: () => {},
    onSelect: () => {},
    openDetailDrawer: chrome.openDetailDrawer,
    inspectorStateRef: chrome.inspectorStateRef,
    openSettingsSection: chrome.openSettingsSection,
  });
  return null;
}

test('shell capabilities route openSettings(section) through the single chrome settings state', async () => {
  await withDom(async (win) => {
    const runtime = createClientRuntime();
    const host = win.document.createElement('div');
    win.document.body.appendChild(host as never);
    const root = createRoot(host as unknown as Parameters<typeof createRoot>[0]);
    const capture: { current: ShellChromeController | undefined } = { current: undefined };
    const dom = fakeDomAdapter();
    try {
      await act(async () => {
        root.render(h(ClientRuntimeProvider, { runtime }, h(CapabilityHarness, { capture, dom })));
      });
      const capability = runtime.scopes.resolve(ShellActionCapabilityToken, {});
      assert.ok(capability !== undefined, 'shell capability is registered');
      await act(async () => {
        capability.openSettingsSection(SETTINGS_SECTION_IDS.harnesses);
      });
      assert.deepEqual(capture.current?.settingsDialog, {
        open: true,
        tab: SETTINGS_SECTION_IDS.harnesses,
      });

      await act(async () => {
        assert.equal(openSettings(SETTINGS_SECTION_IDS.policy, capability), true);
      });
      assert.deepEqual(capture.current?.settingsDialog, {
        open: true,
        tab: SETTINGS_SECTION_IDS.policy,
      });

      await act(async () => {
        capability.openSettingsSection('');
      });
      assert.deepEqual(capture.current?.settingsDialog, {
        open: true,
        tab: DEFAULT_SETTINGS_SECTION_ID,
      });
    } finally {
      await act(async () => {
        root.unmount();
      });
      host.remove();
    }
  });
});

test('drawer dismissal and settings literals are owned in one chrome module', async () => {
  const [shellSource, dialogsSource, layoutSource, regionSource, capabilitiesSource, footerSource] =
    await Promise.all([
      readFile(new URL('../src/client/shell.tsx', import.meta.url), 'utf8'),
      readFile(new URL('../src/client/shell/use-shell-dialogs.ts', import.meta.url), 'utf8'),
      readFile(new URL('../src/client/shell/use-shell-layout.ts', import.meta.url), 'utf8'),
      readFile(new URL('../src/client/shell/use-shell-region-actions.ts', import.meta.url), 'utf8'),
      readFile(new URL('../src/client/shell/use-shell-capabilities.ts', import.meta.url), 'utf8'),
      readFile(new URL('../src/client/sidebar/sidebar-footer-menu.tsx', import.meta.url), 'utf8'),
    ]);

  assert.ok(shellSource.includes('useShellChrome'));
  assert.ok(!shellSource.includes('prevCompactRef'), 'shell component has no duplicate drawer effect');
  assert.ok(!dialogsSource.includes('setSessionsOpen'), 'dialogs hook has no drawer dismissal effect');
  assert.ok(!dialogsSource.includes('dialogsEverOpenedRef'), 'no render-phase ever-opened ref writes');
  assert.ok(!layoutSource.includes('dialogsOpen'), 'dead dialogsOpen option is removed');
  for (const source of [shellSource, dialogsSource, regionSource, capabilitiesSource, footerSource]) {
    assert.ok(!source.includes("'general'"));
    assert.ok(!source.includes("'policy'"));
    assert.ok(!source.includes("'plugins'"));
    assert.ok(!source.includes("'harnesses'"));
  }
  assert.ok(regionSource.includes('openSettings('));
  assert.ok(capabilitiesSource.includes('openSettingsSection'));
});
