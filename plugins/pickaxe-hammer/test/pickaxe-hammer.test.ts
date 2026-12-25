import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Window } from 'happy-dom';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { validatePluginManifest } from '@dirijen/web-sdk';
import { createClientRuntime, createMemoryStorage } from '@dirijen/web-sdk/client';
import { ClientRuntimeProvider } from '@dirijen/web-sdk/client/plugins/react';
import { lintPluginUi } from '@dirijen/web-sdk/dev';
import { ENCHANTED_DIAMOND_PICKAXE_GIF_DATA_URI } from '../src/enchanted-pickaxe-data.ts';
import {
  DEFAULT_PICKAXE_SETTINGS,
  isRunningSessionState,
  isSessionRunningContext,
  MAX_CRACK_STAGE,
  nextCrackStage,
  PICKAXE_SETTINGS_SPEC,
  readSidebarSessionContext,
  readTranscriptSlotContext,
  resolvePickaxeSettings,
} from '../src/shared.ts';
import { type PickaxeSwing, usePickaxeSwing } from '../src/use-pickaxe-swing.ts';

const PLUGIN_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

describe('pickaxe-hammer plugin', () => {
  test('manifest validates cleanly and UI lint passes', () => {
    const manifestRaw = JSON.parse(readFileSync(join(PLUGIN_ROOT, 'dirijen.plugin.json'), 'utf8'));
    expect(validatePluginManifest(manifestRaw)).toEqual([]);

    const lint = lintPluginUi({ root: PLUGIN_ROOT });
    expect(lint).toEqual({ ok: true, violations: [] });
  });

  test('bundles client and styles cleanly with the optimized pickaxe GIF asset', () => {
    expect(existsSync(join(PLUGIN_ROOT, 'dist', 'client.js'))).toBe(true);
    expect(existsSync(join(PLUGIN_ROOT, 'dist', 'styles.css'))).toBe(true);

    const gifPath = join(PLUGIN_ROOT, 'assets', 'enchanted-diamond-pickaxe.gif');
    expect(existsSync(gifPath)).toBe(true);
    expect(statSync(gifPath).size).toBeLessThanOrEqual(16 * 1024);

    const expectedUri = `data:image/gif;base64,${readFileSync(gifPath).toString('base64')}`;
    expect(ENCHANTED_DIAMOND_PICKAXE_GIF_DATA_URI).toBe(expectedUri);
  });

  test('detects running sessions accurately from slot context until finished', () => {
    expect(isSessionRunningContext(null)).toBe(false);
    expect(isSessionRunningContext({})).toBe(false);
    expect(isSessionRunningContext({ session: { id: 's1', state: 'working' } })).toBe(true);
    expect(isSessionRunningContext({ session: { id: 's1', state: 'starting' } })).toBe(true);
    expect(isSessionRunningContext({ session: { id: 's1', state: 'working' }, busy: true })).toBe(true);

    // Finished / paused states stop hammering
    expect(isSessionRunningContext({ session: { id: 's1', state: 'done' }, busy: false })).toBe(false);
    expect(isSessionRunningContext({ session: { id: 's1', state: 'idle' } })).toBe(false);
    expect(isSessionRunningContext({ session: { id: 's1', state: 'blocked' } })).toBe(false);
    expect(isSessionRunningContext({ session: { id: 's1', state: 'cancelled' } })).toBe(false);
    expect(isSessionRunningContext({ session: { id: 's1', state: 'errored' } })).toBe(false);
    expect(isSessionRunningContext({ session: { id: 's1', state: 'exited' } })).toBe(false);
    expect(isRunningSessionState('starting')).toBe(true);
    expect(isRunningSessionState('working')).toBe(true);
    expect(isRunningSessionState('done')).toBe(false);
    expect(isRunningSessionState(undefined)).toBe(false);
  });

  test('manifest settings schema matches typed spec and slot contexts decode safely', () => {
    const manifest = JSON.parse(readFileSync(join(PLUGIN_ROOT, 'dirijen.plugin.json'), 'utf8')) as {
      settingsSchema: { properties: Record<string, Record<string, unknown>> };
    };
    expect(Object.keys(manifest.settingsSchema.properties).sort()).toEqual(
      Object.keys(PICKAXE_SETTINGS_SPEC).sort(),
    );
    for (const [key, spec] of Object.entries(PICKAXE_SETTINGS_SPEC)) {
      const property = manifest.settingsSchema.properties[key];
      expect(property?.['type']).toBe(spec.type);
      expect(property?.['default']).toBe(spec.default);
      if (spec.type === 'number') {
        expect(property?.['minimum']).toBe(spec.minimum);
        expect(property?.['maximum']).toBe(spec.maximum);
      }
      if ('enum' in spec) expect(property?.['enum']).toEqual([...spec.enum]);
    }
    expect(
      readTranscriptSlotContext({ session: { id: 's1', state: 'working', title: 'Work' }, busy: true }),
    ).toEqual({ session: { id: 's1', state: 'working', title: 'Work' }, busy: true });
    expect(readTranscriptSlotContext({ session: { state: 'working' } })).toEqual({});
    expect(readTranscriptSlotContext('bad')).toEqual({});
    expect(readSidebarSessionContext({ session: { id: 's2', state: 'starting' }, workspace: { id: 'w1' } })).toEqual(
      { session: { id: 's2', state: 'starting' }, workspace: { id: 'w1' } },
    );
    expect(readSidebarSessionContext({ session: { id: '' } })).toEqual({});
  });

  test('progresses cracks up to MAX_CRACK_STAGE without ever breaking completely', () => {
    let stage = 0;
    for (let i = 0; i < 20; i++) {
      stage = nextCrackStage(stage);
    }
    expect(stage).toBe(MAX_CRACK_STAGE);
  });

  test('clamps and normalizes plugin settings safely', () => {
    expect(resolvePickaxeSettings(undefined)).toEqual(DEFAULT_PICKAXE_SETTINGS);
    expect(
      resolvePickaxeSettings({
        enabled: false,
        hammerTarget: 'sidebar',
        swingIntervalMs: 100,
        pickaxeSizePx: 999,
        sidebarPickaxeSizePx: 500,
      }),
    ).toEqual({
      enabled: false,
      hammerTarget: 'sidebar',
      swingIntervalMs: 350,
      pickaxeSizePx: 320,
      sidebarPickaxeSizePx: 96,
    });
    expect(resolvePickaxeSettings({ hammerTarget: 'nonsense' }).hammerTarget).toBe('session');
    expect(resolvePickaxeSettings({ sidebarPickaxeSizePx: 10 }).sidebarPickaxeSizePx).toBe(24);
  });

  test('styles honor the host animations-off setting without hardcoded colors', () => {
    const css = readFileSync(join(PLUGIN_ROOT, 'src', 'styles.css'), 'utf8');
    const declarations = css.replace(/\/\*[\s\S]*?\*\//g, '');
    expect(declarations).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(declarations).not.toMatch(/rgba?\(/);
    expect(declarations).toContain('html[data-animations="off"]');
    expect(declarations).toContain('var(--foreground)');
  });

  test('pickaxe swing follows the host motion setting reactively', async () => {
    const keys = [
      'window',
      'document',
      'Node',
      'Element',
      'HTMLElement',
      'MutationObserver',
      'IS_REACT_ACT_ENVIRONMENT',
    ] as const;
    const previous = new Map<string, PropertyDescriptor | undefined>();
    for (const key of keys) previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    const win = new Window({ url: 'http://example.com/' });
    Object.assign(globalThis, {
      window: win,
      document: win.document,
      Node: win.Node,
      Element: win.Element,
      HTMLElement: win.HTMLElement,
      MutationObserver: win.MutationObserver,
      IS_REACT_ACT_ENVIRONMENT: true,
    });
    const runtime = createClientRuntime({ storage: createMemoryStorage() });
    const container = win.document.createElement('div');
    win.document.body.appendChild(container);
    let latest: PickaxeSwing | null = null;
    const readLatest = (): PickaxeSwing | null => latest;
    function Probe() {
      latest = usePickaxeSwing({ sessionId: 's1', running: true, swingIntervalMs: 1000 });
      return null;
    }
    const root = createRoot(container as unknown as Element);
    const settle = async (): Promise<void> => {
      await act(async () => {
        await new Promise((resolveDelay) => setTimeout(resolveDelay, 0));
      });
    };
    try {
      act(() => {
        root.render(createElement(ClientRuntimeProvider, { runtime }, createElement(Probe)));
      });
      expect(readLatest()?.phase).toBe('windup');

      act(() => {
        win.document.documentElement.setAttribute('data-animations', 'off');
      });
      await settle();
      expect(readLatest()?.phase).toBe('rebound');

      act(() => {
        win.document.documentElement.removeAttribute('data-animations');
      });
      await settle();
      expect(readLatest()?.phase).toBe('windup');
    } finally {
      act(() => root.unmount());
      runtime.dispose();
      for (const key of keys) {
        const descriptor = previous.get(key);
        if (descriptor === undefined) Reflect.deleteProperty(globalThis, key);
        else Object.defineProperty(globalThis, key, descriptor);
      }
    }
  });
});
