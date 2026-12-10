import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validatePluginManifest } from '@dirijen/web-sdk';
import { lintPluginUi } from '@dirijen/web-sdk/dev';
import {
  DEFAULT_PICKAXE_SETTINGS,
  isRunningSessionState,
  isSessionRunningContext,
  MAX_CRACK_STAGE,
  nextCrackStage,
  resolvePickaxeSettings,
} from '../src/shared.ts';

const PLUGIN_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

describe('pickaxe-hammer plugin', () => {
  test('manifest validates cleanly and UI lint passes', () => {
    const manifestRaw = JSON.parse(readFileSync(join(PLUGIN_ROOT, 'dirijen.plugin.json'), 'utf8'));
    expect(validatePluginManifest(manifestRaw)).toEqual([]);

    const lint = lintPluginUi({ root: PLUGIN_ROOT });
    expect(lint).toEqual({ ok: true, violations: [] });
  });

  test('bundles client and styles into dist/ without binary assets', () => {
    expect(existsSync(join(PLUGIN_ROOT, 'dist', 'client.js'))).toBe(true);
    expect(existsSync(join(PLUGIN_ROOT, 'dist', 'styles.css'))).toBe(true);
    // The pickaxe is inline SVG, so the plugin ships no image binaries at all.
    expect(existsSync(join(PLUGIN_ROOT, 'assets'))).toBe(false);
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
});
