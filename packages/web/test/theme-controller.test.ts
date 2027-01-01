/**
 * Theme contract/controller parity: one option table, one generated prepaint
 * script, and one store shared by Settings and ThemeControl surfaces.
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { registerTheme } from '@dirijen/web-sdk/client';
import { Window } from 'happy-dom';
import { act, createElement as h } from 'react';
import { createRoot } from 'react-dom/client';
import { ANIMATIONS_ATTRIBUTE, ANIMATIONS_STORAGE_KEY } from '../src/client/lib/motion-preference.ts';
import { initTheme } from '../src/client/theme/index.ts';
import { renderPrepaintScript } from '../src/client/theme/prepaint-source.ts';
import {
  DEFAULT_THEME_PREFERENCE,
  PREPAINT_CONTRACT,
  REGISTERED_THEME_STORAGE_KEY,
  THEME_OPTIONS,
  THEME_STORAGE_KEY,
  themeOptionLabel,
} from '../src/client/theme/theme-contract.ts';
import { type ThemeController, useThemeController } from '../src/client/theme/theme-controller.ts';

const HERE = new URL('.', import.meta.url).pathname;
const PREPAINT_SCRIPT = join(HERE, '..', 'src', 'client', 'theme', 'prepaint.js');

function ThemeProbe({
  slot,
  controllers,
}: {
  readonly slot: number;
  readonly controllers: Array<ThemeController | undefined>;
}) {
  const controller = useThemeController();
  controllers[slot] = controller;
  return h(
    'span',
    { 'data-probe': String(slot) },
    `${controller.preference}|${controller.registeredThemeId ?? 'none'}|${controller.registeredThemes.map((theme) => theme.id).join(',')}`,
  );
}

type WindowKey =
  | 'window'
  | 'document'
  | 'navigator'
  | 'localStorage'
  | 'MutationObserver'
  | 'HTMLElement'
  | 'Element'
  | 'Node'
  | 'Event'
  | 'IS_REACT_ACT_ENVIRONMENT';

const GLOBAL_KEYS: readonly WindowKey[] = [
  'window',
  'document',
  'navigator',
  'localStorage',
  'MutationObserver',
  'HTMLElement',
  'Element',
  'Node',
  'Event',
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
    localStorage: win.localStorage,
    MutationObserver: win.MutationObserver,
    HTMLElement: win.HTMLElement,
    Element: win.Element,
    Node: win.Node,
    Event: win.Event,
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

function installMatchMedia(win: Window): { setPrefersLight(value: boolean): void } {
  let prefersLight = true;
  const listeners = new Set<() => void>();
  Object.defineProperty(win, 'matchMedia', {
    configurable: true,
    value: (query: string) => ({
      get matches() {
        return query === '(prefers-color-scheme: light)' ? prefersLight : false;
      },
      media: query,
      addEventListener: (_type: string, listener: () => void) => {
        listeners.add(listener);
      },
      removeEventListener: (_type: string, listener: () => void) => {
        listeners.delete(listener);
      },
    }),
  });
  return {
    setPrefersLight(value: boolean) {
      prefersLight = value;
      for (const listener of [...listeners]) listener();
    },
  };
}

test('theme option table and generated prepaint script stay in parity with the contract', async () => {
  assert.deepEqual(
    THEME_OPTIONS.map((option) => option.value),
    ['light', 'dark', 'system'],
  );
  assert.equal(themeOptionLabel('system', 'settings'), 'System');
  assert.equal(themeOptionLabel('system', 'menu'), 'System');
  assert.equal(themeOptionLabel('light'), 'Light');
  assert.equal(themeOptionLabel('dark'), 'Dark');

  const script = await readFile(PREPAINT_SCRIPT, 'utf8');
  assert.equal(script, renderPrepaintScript());
  for (const value of [
    PREPAINT_CONTRACT.themeStorageKey,
    PREPAINT_CONTRACT.animationsStorageKey,
    PREPAINT_CONTRACT.lightQuery,
    PREPAINT_CONTRACT.darkClass,
    PREPAINT_CONTRACT.animationsAttribute,
  ]) {
    assert.ok(script.includes(value), `prepaint script includes ${value}`);
  }
  assert.equal(PREPAINT_CONTRACT.themeStorageKey, THEME_STORAGE_KEY);
  assert.equal(PREPAINT_CONTRACT.animationsStorageKey, ANIMATIONS_STORAGE_KEY);
  assert.equal(PREPAINT_CONTRACT.animationsAttribute, ANIMATIONS_ATTRIBUTE);
  assert.equal(DEFAULT_THEME_PREFERENCE, 'system');
  assert.equal(PREPAINT_CONTRACT.animationsOnValue, 'on');
  assert.equal(PREPAINT_CONTRACT.animationsOffValue, 'off');
});

test('prepaint script applies the shared theme and animation contract before hydration', async () => {
  const script = await readFile(PREPAINT_SCRIPT, 'utf8');
  const run = (
    storedTheme: string | null,
    storedAnimations: string | null,
    prefersLight: boolean,
  ): { readonly dark: boolean; readonly animations: string | null } => {
    const win = new Window({ url: 'http://example.com/' });
    const light = prefersLight;
    Object.defineProperty(win, 'matchMedia', {
      configurable: true,
      value: (query: string) => ({
        get matches() {
          return query === PREPAINT_CONTRACT.lightQuery ? light : false;
        },
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      }),
    });
    if (storedTheme !== null) win.localStorage.setItem(THEME_STORAGE_KEY, storedTheme);
    if (storedAnimations !== null) win.localStorage.setItem(ANIMATIONS_STORAGE_KEY, storedAnimations);
    new Function('window', 'document', 'localStorage', script)(win, win.document, win.localStorage);
    const result = {
      dark: win.document.documentElement.classList.contains(PREPAINT_CONTRACT.darkClass),
      animations: win.document.documentElement.getAttribute(PREPAINT_CONTRACT.animationsAttribute),
    };
    void win.close();
    return result;
  };

  assert.deepEqual(run('dark', 'off', true), { dark: true, animations: 'off' });
  assert.deepEqual(run('light', 'on', false), { dark: false, animations: 'on' });
  assert.deepEqual(run(null, null, true), { dark: false, animations: 'on' });
  assert.deepEqual(run(null, null, false), { dark: true, animations: 'on' });
});

test('useThemeController keeps dialog and control theme state in sync', async () => {
  await withDom(async (win) => {
    installMatchMedia(win);
    win.localStorage.removeItem(THEME_STORAGE_KEY);
    win.localStorage.removeItem(REGISTERED_THEME_STORAGE_KEY);
    initTheme();
    const unregister = registerTheme(
      { id: 'sepia', name: 'Sepia', className: 'theme-sepia' },
      { pluginId: 'test-theme' },
    );
    const host = win.document.createElement('div');
    win.document.body.appendChild(host as never);
    const root = createRoot(host as unknown as Parameters<typeof createRoot>[0]);
    try {
      const controllers: Array<ThemeController | undefined> = [];
      await act(async () => {
        root.render(
          h('div', null, h(ThemeProbe, { slot: 0, controllers }), h(ThemeProbe, { slot: 1, controllers })),
        );
      });
      assert.match(host.innerHTML, /system\|none\|sepia/);
      const first = controllers[0];
      assert.ok(first !== undefined);

      await act(async () => {
        first.setPreference('dark');
        await Promise.resolve();
      });
      assert.equal(controllers[1]?.preference, 'dark');
      assert.equal(win.localStorage.getItem(THEME_STORAGE_KEY), 'dark');
      assert.equal(win.document.documentElement.classList.contains('dark'), true);
      assert.match(host.innerHTML, /data-probe="1"[^>]*>dark\|none\|sepia/);

      await act(async () => {
        controllers[1]?.setRegisteredTheme('sepia');
        await Promise.resolve();
      });
      assert.equal(controllers[0]?.registeredThemeId, 'sepia');
      assert.equal(win.localStorage.getItem(REGISTERED_THEME_STORAGE_KEY), 'sepia');
      assert.equal(win.document.documentElement.classList.contains('theme-sepia'), true);
      assert.match(host.innerHTML, /data-probe="0"[^>]*>dark\|sepia\|sepia/);

      await act(async () => {
        controllers[0]?.setPreference('system');
        await Promise.resolve();
      });
      assert.equal(controllers[1]?.preference, 'system');
      assert.equal(win.localStorage.getItem(THEME_STORAGE_KEY), null);
      assert.equal(win.document.documentElement.classList.contains('dark'), false);
    } finally {
      await act(async () => {
        root.unmount();
      });
      host.remove();
      unregister();
    }
  });
});
