import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validatePluginManifest } from '@dirijen/web-sdk';
import {
  EXAMPLE_STATS_SETTINGS_SPEC,
  PLUGIN_ID,
  readExampleStatsSlotContext,
} from '../src/shared.ts';

const PLUGIN_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

describe('example-stats plugin', () => {
  test('manifest validates and declares no settings schema to match the typed spec', () => {
    const manifest = JSON.parse(
      readFileSync(join(PLUGIN_ROOT, 'dirijen.plugin.json'), 'utf8'),
    ) as { id: unknown; settingsSchema?: unknown };
    expect(validatePluginManifest(manifest)).toEqual([]);
    expect(manifest.id).toBe(PLUGIN_ID);
    expect(manifest.settingsSchema).toBeUndefined();
    expect(Object.keys(EXAMPLE_STATS_SETTINGS_SPEC)).toEqual([]);
  });

  test('slot context decoder reads showStats and drops malformed payloads', () => {
    expect(readExampleStatsSlotContext({ showStats: true })).toEqual({ showStats: true });
    expect(readExampleStatsSlotContext({ showStats: 'yes' })).toEqual({});
    expect(readExampleStatsSlotContext(null)).toEqual({});
  });
});
