import assert from 'node:assert/strict';
import { test } from 'node:test';
import React from 'react';
import {
  COLLAPSIBLE_UNMOUNT_MS,
  COMPACTION_RECOVERY_MAX_TOKENS,
  COPY_FEEDBACK_MS,
  DEFAULT_REQUEST_TIMEOUT_MS,
  DEFAULT_SSE_BASE_DELAY_MS,
  DEFAULT_SSE_MAX_ATTEMPT_EXPONENT,
  DEFAULT_SSE_MAX_BACKOFF_MS,
  DEFAULT_UPLOAD_TIMEOUT_MS,
  GIT_PANEL_POLL_INTERVAL_MS,
  MAX_VISIBLE_TOASTS,
  PWA_UPDATE_INTERVAL_MS,
  RECALL_DEFAULT_MAX_TOKENS,
  RECALL_MIN_MAX_TOKENS,
  RECALL_TOKEN_BUDGETS,
  SELECT_TYPEAHEAD_TIMEOUT_MS,
  SHELL_LAYOUT_BOUNDS,
  SHELL_LAYOUT_DEFAULT_SIZES,
  SHELL_LAYOUT_MIN_SIZES_PX,
  SHELL_LAYOUT_PANEL_IDS,
  TOAST_AUTO_DISMISS_MS,
} from '../src/client/runtime/client-config.ts';
import { describeError } from '../src/client/runtime/errors.ts';
import {
  COMPACT_VIEWPORT_WIDTH,
  INSPECTOR_SPLIT_MIN_WIDTH,
  SHORT_LANDSCAPE_HEIGHT,
  SPLIT_PANEL_VIEWPORT_WIDTH,
  TABLET_VIEWPORT_WIDTH,
  WIDE_VIEWPORT_WIDTH,
} from '../src/client/runtime/responsive.ts';
import { loadShellLayout, saveShellLayout } from '../src/client/runtime/shell-layout.ts';
import { createMemoryStorage } from '../src/client/runtime/storage.ts';
import {
  CLIENT_STORAGE_PREFIX,
  clientStorageKey,
  DEFAULT_AUTH_CHANNEL_NAME,
  DEFAULT_AUTH_LOCK_NAME,
  PLUGIN_STORAGE_PREFIX,
  pluginStorageKey,
  SHELL_LAYOUT_STORAGE_KEY,
} from '../src/client/runtime/storage-keys.ts';
import { WireError } from '../src/client/runtime/wire-error.ts';
import { APP_NAME, APP_THEME_COLORS, APP_VERSION } from '../src/contracts/version.ts';
import {
  attachmentFileKind,
  isImageAttachment,
  renderFileGlyph,
} from '../src/ui/components/composed/attachment-strip.tsx';
import { BOTTOM_SHEET_SURFACE } from '../src/ui/lib/control-classes.ts';
import { computeFloatingGeometry } from '../src/ui/lib/floating-geometry.ts';
import {
  DIALOG_SIZE_CLASSES,
  DIALOG_SIZE_GEOMETRY,
  FLOATING_MIN_HEIGHT_PX,
  BOTTOM_SHEET_SURFACE as GEOMETRY_BOTTOM_SHEET_SURFACE,
  MODAL_VIEWPORT_GAP_PX,
  SELECT_FALLBACK_HEIGHT_PX,
  SELECT_MAX_HEIGHT_PX,
  SELECT_MAX_WIDTH_PX,
  SELECT_SIDE_OFFSET_PX,
  SHEET_RESPONSIVE_MAX_HEIGHT_PX,
  SHEET_SIDE_CLASSES,
  SHEET_SIDE_WIDTH_PX,
} from '../src/ui/lib/ui-geometry.ts';

test('client config, storage keys, and viewport constants preserve existing values', () => {
  assert.equal(DEFAULT_REQUEST_TIMEOUT_MS, 30_000);
  assert.equal(DEFAULT_UPLOAD_TIMEOUT_MS, 120_000);
  assert.equal(DEFAULT_SSE_BASE_DELAY_MS, 250);
  assert.equal(DEFAULT_SSE_MAX_BACKOFF_MS, 10_000);
  assert.equal(DEFAULT_SSE_MAX_ATTEMPT_EXPONENT, 6);
  assert.equal(TOAST_AUTO_DISMISS_MS, 4_000);
  assert.equal(MAX_VISIBLE_TOASTS, 2);
  assert.equal(COPY_FEEDBACK_MS, 1_500);
  assert.equal(COLLAPSIBLE_UNMOUNT_MS, 200);
  assert.equal(SELECT_TYPEAHEAD_TIMEOUT_MS, 500);
  assert.equal(GIT_PANEL_POLL_INTERVAL_MS, 30_000);
  assert.equal(PWA_UPDATE_INTERVAL_MS, 60_000);
  assert.equal(RECALL_DEFAULT_MAX_TOKENS, 1_200);
  assert.equal(RECALL_MIN_MAX_TOKENS, 120);
  assert.deepEqual(RECALL_TOKEN_BUDGETS, [600, 1_200, 2_400, 4_000]);
  assert.equal(COMPACTION_RECOVERY_MAX_TOKENS, 700);
  assert.equal(INSPECTOR_SPLIT_MIN_WIDTH, 640);

  assert.deepEqual(SHELL_LAYOUT_PANEL_IDS, { sessions: 'sessions', main: 'main', detail: 'detail' });
  // FigCraft desktop split at 1440px (sidebar 248px, inspector 340.5px).
  assert.deepEqual(SHELL_LAYOUT_DEFAULT_SIZES, { sessions: 17.2, detail: 23.7 });
  assert.deepEqual(SHELL_LAYOUT_BOUNDS, {
    sessions: { min: 14, max: 34 },
    detail: { min: 20, max: 72 },
    main: { min: 20 },
  });

  assert.equal(CLIENT_STORAGE_PREFIX, 'dirijen-web:');
  assert.equal(clientStorageKey('x'), 'dirijen-web:x');
  assert.equal(SHELL_LAYOUT_STORAGE_KEY, 'dirijen-web:shell-layout:v2');
  assert.equal(DEFAULT_AUTH_CHANNEL_NAME, 'dirijen-web:auth');
  assert.equal(DEFAULT_AUTH_LOCK_NAME, 'dirijen-web:auth-refresh');
  assert.equal(PLUGIN_STORAGE_PREFIX, 'dirijen:plugin:');
  assert.equal(pluginStorageKey('aquarium', 'world-state-v1'), 'dirijen:plugin:aquarium:kv:world-state-v1');

  assert.equal(APP_VERSION, '0.1.0');
  assert.equal(APP_NAME, 'Dirijen');
  assert.deepEqual(APP_THEME_COLORS, { light: '#ffffff', dark: '#17171a' });

  const storage = createMemoryStorage();
  saveShellLayout(storage, { sessions: 42 });
  assert.equal(storage.getItem(SHELL_LAYOUT_STORAGE_KEY), '{"version":1,"sizes":{"sessions":42}}');
  assert.deepEqual(loadShellLayout(storage), { sessions: 42 });

  assert.equal(COMPACT_VIEWPORT_WIDTH, 1023);
  assert.equal(SHORT_LANDSCAPE_HEIGHT, 500);
  assert.equal(TABLET_VIEWPORT_WIDTH, 768);
  assert.equal(WIDE_VIEWPORT_WIDTH, 900);
  assert.equal(SPLIT_PANEL_VIEWPORT_WIDTH, 1_200);
  assert.deepEqual(SHELL_LAYOUT_MIN_SIZES_PX, { sessions: 240, detail: 320, main: 440 });
});

test('describeError preserves WireError hints and delegates other values to the protocol fallback', () => {
  assert.equal(describeError(new WireError(400, 'BAD', 'bad request', 'fix it')), 'bad request — fix it');
  assert.equal(describeError(new WireError(400, 'BAD', 'bad request')), 'bad request');
  assert.equal(describeError(new WireError(400, 'BAD', 'bad request', '')), 'bad request');
  assert.equal(describeError(new Error('boom')), 'boom');
  assert.equal(describeError(undefined, 'fallback'), 'fallback');
  assert.equal(describeError('raw'), 'raw');
});

test('UI geometry matches dialog classes and shared floating math', () => {
  assert.deepEqual(BOTTOM_SHEET_SURFACE, GEOMETRY_BOTTOM_SHEET_SURFACE);
  assert.equal(DIALOG_SIZE_GEOMETRY.default.width, 560);
  assert.equal(DIALOG_SIZE_GEOMETRY.default.maxHeight, 640);
  assert.equal(DIALOG_SIZE_GEOMETRY.wide.width, 780);
  assert.equal(DIALOG_SIZE_GEOMETRY.wide.maxHeight, 720);
  assert.ok(DIALOG_SIZE_CLASSES.default.includes(`${DIALOG_SIZE_GEOMETRY.default.width}px`));
  assert.ok(DIALOG_SIZE_CLASSES.default.includes(`${DIALOG_SIZE_GEOMETRY.default.maxHeight}px`));
  assert.ok(DIALOG_SIZE_CLASSES.wide.includes(`${DIALOG_SIZE_GEOMETRY.wide.width}px`));
  assert.ok(DIALOG_SIZE_CLASSES.wide.includes(`${DIALOG_SIZE_GEOMETRY.wide.maxHeight}px`));

  const viewport = { top: 0, left: 0, width: 800, height: 600 };
  const below = computeFloatingGeometry({
    anchor: { top: 100, bottom: 130, left: 200, right: 280 },
    content: { width: 300, height: 200 },
    viewport,
    align: 'start',
    side: 'auto',
    sideOffset: 6,
    margin: 8,
    minHeight: FLOATING_MIN_HEIGHT_PX,
  });
  assert.deepEqual(below, { top: 136, left: 200, minWidth: 0, maxWidth: 784, maxHeight: 456 });

  const above = computeFloatingGeometry({
    anchor: { top: 400, bottom: 430, left: 200, right: 280 },
    content: { width: 300, height: 300 },
    viewport,
    align: 'start',
    side: 'auto',
    sideOffset: 6,
    margin: 8,
    minHeight: FLOATING_MIN_HEIGHT_PX,
  });
  assert.equal(above.top, 94);
  assert.equal(above.maxHeight, 386);

  const select = computeFloatingGeometry({
    anchor: { top: 100, bottom: 130, left: 650, right: 750 },
    content: { width: 200, height: 300 },
    viewport,
    align: 'end',
    sideOffset: SELECT_SIDE_OFFSET_PX,
    minWidth: 128,
    maxWidth: SELECT_MAX_WIDTH_PX,
    maxHeight: SELECT_MAX_HEIGHT_PX,
    defaultHeight: SELECT_FALLBACK_HEIGHT_PX,
    preferAboveOnTie: false,
    constrainHeightToViewport: false,
  });
  assert.deepEqual(select, { top: 134, left: 550, minWidth: 128, maxWidth: 480, maxHeight: 264 });

  const selectAbove = computeFloatingGeometry({
    anchor: { top: 400, bottom: 430, left: 650, right: 750 },
    content: { width: 200, height: 300 },
    viewport,
    align: 'end',
    sideOffset: SELECT_SIDE_OFFSET_PX,
    minWidth: 128,
    maxWidth: SELECT_MAX_WIDTH_PX,
    maxHeight: SELECT_MAX_HEIGHT_PX,
    defaultHeight: SELECT_FALLBACK_HEIGHT_PX,
    preferAboveOnTie: false,
    constrainHeightToViewport: false,
  });
  assert.equal(selectAbove.top, 132);

  assert.equal(SHEET_RESPONSIVE_MAX_HEIGHT_PX, 640);
  assert.equal(MODAL_VIEWPORT_GAP_PX, 32);
  assert.deepEqual(SHEET_SIDE_WIDTH_PX, { left: 320, right: 640 });
  assert.ok(
    SHEET_SIDE_CLASSES.responsive.includes(
      `max-h-[min(${SHEET_RESPONSIVE_MAX_HEIGHT_PX}px,calc(var(--app-viewport-height,100dvh)-${MODAL_VIEWPORT_GAP_PX}px))]`,
    ),
  );
  assert.ok(SHEET_SIDE_CLASSES.right.includes(`w-[min(${SHEET_SIDE_WIDTH_PX.right}px,100vw)]`));
  assert.ok(SHEET_SIDE_CLASSES.left.includes(`w-[min(${SHEET_SIDE_WIDTH_PX.left}px,86vw)]`));
});

test('AttachmentStrip classification uses canonical file-kind helpers', () => {
  assert.equal(attachmentFileKind({ name: 'photo.tiff' }), 'image');
  assert.equal(attachmentFileKind({ name: 'photo.heic' }), 'image');
  // Regression: an SVG with an image MIME must render as a thumbnail, not a code-file icon.
  assert.equal(attachmentFileKind({ name: 'diagram.svg' }), 'image');
  assert.equal(attachmentFileKind({ name: 'diagram.svg', mediaType: 'image/svg+xml' }), 'image');
  assert.equal(attachmentFileKind({ name: 'diagram.svg', mediaType: 'text/plain' }), 'text');
  assert.equal(attachmentFileKind({ name: 'app.ts', mediaType: 'text/plain' }), 'text');
  assert.equal(attachmentFileKind({ name: 'data.tsv' }), 'csv');
  assert.equal(attachmentFileKind({ name: 'blob', mediaType: 'image/png' }), 'image');
  assert.equal(attachmentFileKind({ name: 'blob', mediaType: 'text/plain; charset=utf-8' }), 'text');
  assert.equal(isImageAttachment({ name: 'photo.jxl' }), true);
  assert.equal(isImageAttachment({ name: 'diagram.svg' }), true);
  assert.equal(isImageAttachment({ name: 'blob', mediaType: 'image/jpeg' }), true);
  assert.equal(React.isValidElement(renderFileGlyph({ name: 'photo.tiff' })), true);
  assert.equal(React.isValidElement(renderFileGlyph({ name: 'doc.pdf' })), true);
  assert.equal(React.isValidElement(renderFileGlyph({ name: 'data.csv' })), true);
  assert.equal(React.isValidElement(renderFileGlyph({ name: 'app.ts' })), true);
  assert.equal(React.isValidElement(renderFileGlyph({ name: 'notes.txt' })), true);
  assert.equal(React.isValidElement(renderFileGlyph({ name: 'blob' })), true);
});
