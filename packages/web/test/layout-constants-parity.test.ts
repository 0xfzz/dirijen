/**
 * Shell/coordination layout constants parity: the shell template consumes every
 * split bound from the shared client runtime, and all inspector split views use
 * the same 640px canonical breakpoint.
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import {
  INSPECTOR_SPLIT_MIN_WIDTH as SDK_INSPECTOR_SPLIT_MIN_WIDTH,
  SHELL_LAYOUT_BOUNDS,
  SHELL_LAYOUT_DEFAULT_SIZES,
  SHELL_LAYOUT_PANEL_IDS,
} from '@dirijen/web-sdk/client';
import { INSPECTOR_SPLIT_MIN_WIDTH as RESPONSIVE_INSPECTOR_SPLIT_MIN_WIDTH } from '@dirijen/web-sdk/client/runtime/responsive';
import { DEFAULT_COORD_CHANNEL_SLUG } from '../src/client/coordination/constants.ts';
import { COORD_UPDATE_MESSAGE_KINDS } from '../src/client/coordination/registry-core.ts';
import { CLIENT_STORAGE_PREFIX, STORAGE_KEYS } from '../src/client/lib/storage-keys.ts';
import {
  FALLBACK_VIEWPORT_HEIGHT_PX,
  SPLIT_PANE_DEFAULT_PRIMARY_PCT,
  SPLIT_PANE_MAX_PRIMARY_PCT,
  SPLIT_PANE_MIN_PRIMARY_PCT,
  SPLIT_PANE_MIN_SECONDARY_PCT,
} from '../src/client/lib/ui-geometry.ts';
import { COPY_FEEDBACK_MS } from '../src/client/lib/use-copy-feedback.ts';
import { INSPECTOR_SPLIT_MIN_WIDTH } from '../src/client/lib/viewport-breakpoints.ts';
import {
  DEFAULT_SIZES,
  DETAIL_MAX,
  DETAIL_MIN,
  MAIN_MIN,
  PANEL_IDS,
  resolveGroupLayout,
  SESSIONS_MAX,
  SESSIONS_MIN,
} from '../src/client/shell/shell-layout-math.ts';

const CLIENT = new URL('../src/client/', import.meta.url);

test('shell split bounds have one source and the template imports every bound', async () => {
  assert.deepEqual(PANEL_IDS, SHELL_LAYOUT_PANEL_IDS);
  assert.deepEqual(DEFAULT_SIZES, SHELL_LAYOUT_DEFAULT_SIZES);
  assert.equal(SESSIONS_MIN, SHELL_LAYOUT_BOUNDS.sessions.min);
  assert.equal(SESSIONS_MAX, SHELL_LAYOUT_BOUNDS.sessions.max);
  assert.equal(DETAIL_MIN, SHELL_LAYOUT_BOUNDS.detail.min);
  assert.equal(DETAIL_MAX, SHELL_LAYOUT_BOUNDS.detail.max);
  assert.equal(MAIN_MIN, SHELL_LAYOUT_BOUNDS.main.min);

  assert.deepEqual(resolveGroupLayout({ sessions: 5, detail: 90 }, true, true), {
    sessions: SESSIONS_MIN,
    detail: DETAIL_MAX,
    main: Math.max(MAIN_MIN, 100 - SESSIONS_MIN - DETAIL_MAX),
  });

  const template = await readFile(new URL('templates/workspace-shell-template.tsx', CLIENT), 'utf8');
  for (const bound of ['SESSIONS_MAX', 'DETAIL_MAX', 'SHELL_MIN_SIZES_PX']) {
    assert.ok(template.includes(bound), `workspace shell template must use ${bound}`);
  }
  for (const panel of ['sessions', 'detail', 'main']) {
    assert.ok(
      template.includes(`minSize={SHELL_MIN_SIZES_PX.${panel}}`),
      `workspace shell must enforce the ${panel} hard pixel minimum`,
    );
  }
  assert.doesNotMatch(template, /minSize=\{220\}/);
  assert.doesNotMatch(template, /minSize="22"/);
  assert.doesNotMatch(template, /maxSize="34"/);
  assert.doesNotMatch(template, /maxSize="72"/);
});

test('inspector split views share one 640px breakpoint', async () => {
  assert.equal(SDK_INSPECTOR_SPLIT_MIN_WIDTH, 640);
  assert.equal(RESPONSIVE_INSPECTOR_SPLIT_MIN_WIDTH, SDK_INSPECTOR_SPLIT_MIN_WIDTH);
  assert.equal(INSPECTOR_SPLIT_MIN_WIDTH, SDK_INSPECTOR_SPLIT_MIN_WIDTH);

  const runView = await readFile(new URL('coordination/run-view.tsx', CLIENT), 'utf8');
  assert.ok(runView.includes('useContainerSplit(COORDINATION_TABLE_MIN_WIDTH)'));
  assert.doesNotMatch(runView, /INSPECTOR_SPLIT_MIN_WIDTH\s*=\s*520/);
});

test('web client config covers timing/storage/geometry defaults without changing persisted keys', () => {
  assert.equal(CLIENT_STORAGE_PREFIX, 'dirijen-web:');
  assert.equal(STORAGE_KEYS.animations, 'dirijen-web:animations');
  assert.equal(STORAGE_KEYS.theme, 'dirijen-web:theme');
  assert.equal(STORAGE_KEYS.filesSplit, 'dirijen-web:files-split:v1');
  assert.equal(STORAGE_KEYS.gitSplit, 'dirijen-web:git-split:v1');
  assert.equal(STORAGE_KEYS.promptDrafts, 'dirijen:session-drafts');
  assert.equal(STORAGE_KEYS.pinnedPanels, 'dirijen.pinnedPanels.v1');

  assert.equal(FALLBACK_VIEWPORT_HEIGHT_PX, 600);
  assert.equal(SPLIT_PANE_DEFAULT_PRIMARY_PCT, 32);
  assert.equal(SPLIT_PANE_MIN_PRIMARY_PCT, 20);
  assert.equal(SPLIT_PANE_MAX_PRIMARY_PCT, 55);
  assert.equal(SPLIT_PANE_MIN_SECONDARY_PCT, 35);
  assert.equal(COPY_FEEDBACK_MS, 1_500);
});

test('inbox defaults and update-kind filter derive from coordination metadata', () => {
  assert.equal(DEFAULT_COORD_CHANNEL_SLUG, 'general');
  assert.deepEqual([...COORD_UPDATE_MESSAGE_KINDS].sort(), ['instruction', 'notice', 'progress', 'report']);
});
