/**
 * Layout regression coverage for the shared plugin workbench shell.
 *
 * Builds the real virtual-browser and virtual-android plugins into a temp
 * workspace, boots the real host client, and asserts the measured invariants:
 * full-page roots fill the viewport, no document scroll, usable address/device
 * control widths, planned two-row narrow toolbars, one primary CTA, and panel
 * bodies that fill the inspector height.
 */

import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildPlugin } from '@dirijen/web-sdk/dev';
import { BrowserPage, requireChromium } from './e2e-browser.ts';
import { boot } from './helpers.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../../..');

async function stagePlugin(tmpRoot: string, pluginName: string): Promise<string> {
  const sourceRoot = join(REPO_ROOT, 'plugins', pluginName);
  const destRoot = join(tmpRoot, pluginName);
  await mkdir(destRoot, { recursive: true });
  await cp(join(sourceRoot, 'src'), join(destRoot, 'src'), { recursive: true });
  await cp(join(sourceRoot, 'dirijen.plugin.json'), join(destRoot, 'dirijen.plugin.json'));
  await cp(join(sourceRoot, 'package.json'), join(destRoot, 'package.json'));
  const build = await buildPlugin({ root: destRoot });
  assert.equal(build.ok, true, build.error);
  return destRoot;
}

interface OverlayMetrics {
  rootHeight: number;
  rootWidth: number;
  docScrollWidth: number;
  docClientWidth: number;
  docScrollHeight: number;
  docClientHeight: number;
  inputWidth: number | null;
  selectWidth: number | null;
  toolbarHeight: number | null;
  submitButtons: number;
  running: boolean;
  startButtons: number;
  h1: string | null;
  main: boolean;
  skipLink: boolean;
}

const MEASURE_OVERLAY = (slot: string): string => `(() => {
  const root = document.querySelector('[data-slot="${slot}"]');
  const rect = root?.getBoundingClientRect();
  const addr = root?.querySelector('input[aria-label="Address"]');
  const select = root?.querySelector('[data-slot="select"]');
  const toolbar = root?.querySelector('[data-slot="workbench-toolbar"]');
  const text = (el) => (el?.textContent ?? '').trim();
  return {
    rootHeight: rect ? Math.round(rect.height) : 0,
    rootWidth: rect ? Math.round(rect.width) : 0,
    docScrollWidth: document.documentElement.scrollWidth,
    docClientWidth: document.documentElement.clientWidth,
    docScrollHeight: document.documentElement.scrollHeight,
    docClientHeight: document.documentElement.clientHeight,
    inputWidth: addr ? Math.round(addr.getBoundingClientRect().width) : null,
    selectWidth: select ? Math.round(select.getBoundingClientRect().width) : null,
    toolbarHeight: toolbar ? Math.round(toolbar.getBoundingClientRect().height) : null,
    submitButtons: root ? root.querySelectorAll('form button[type="submit"]').length : 0,
    running: root?.querySelector('[data-running="true"]') != null,
    startButtons: root
      ? [...root.querySelectorAll('button')].filter((b) =>
          /^(Start mirror|Restart mirror|Switch device)$/.test(text(b)),
        ).length
      : 0,
    h1: document.querySelector('h1')?.textContent?.trim() ?? null,
    main: document.querySelector('main#virtual-browser-main, main#virtual-android-main') !== null,
    skipLink: document.querySelector('a[href^="#virtual-"]') !== null,
  };
})()`;

test('plugin workbench layout: full-page overlays fill viewport and controls stay usable', async (t) => {
  const binary = requireChromium(t);
  if (binary === null) return;

  const tmpRoot = await mkdtemp(join(HERE, '.workbench-layout-'));
  t.after(() => rm(tmpRoot, { recursive: true, force: true }));
  const browserDir = await stagePlugin(tmpRoot, 'virtual-browser');
  const androidDir = await stagePlugin(tmpRoot, 'virtual-android');
  const booted = await boot({
    noAuth: true,
    wrappers: { adapters: [], adapterSpecs: [] },
    pluginSources: [
      { type: 'workspace', dir: browserDir },
      { type: 'workspace', dir: androidDir },
    ],
  });
  const browser = await BrowserPage.launch(binary, { width: 1440, height: 900 });

  try {
    for (const path of ['/browser', '/android'] as const) {
      const slot = path === '/browser' ? 'virtual-browser' : 'virtual-android';
      for (const viewport of [
        { width: 1440, height: 900 },
        { width: 390, height: 844 },
      ]) {
        await browser.send('Emulation.setDeviceMetricsOverride', {
          ...viewport,
          deviceScaleFactor: 1,
          mobile: false,
        });
        await browser.goto(`${booted.server.url}${path}`);
        await browser.waitFor(
          () =>
            browser.evaluate<boolean>(
              `document.querySelector('[data-slot="${slot}"]') !== null && (document.querySelector('input[aria-label="Address"]') !== null || document.querySelector('[data-slot="select"]') !== null)`,
            ),
          { label: `${path} workbench rendered at ${viewport.width}px` },
        );
        const metrics = await browser.evaluate<OverlayMetrics>(MEASURE_OVERLAY(slot));

        assert.ok(
          Math.abs(metrics.rootHeight - viewport.height) <= 1,
          `${path} root height ${metrics.rootHeight} should equal viewport ${viewport.height}`,
        );
        assert.ok(
          metrics.docScrollWidth <= metrics.docClientWidth + 1,
          `${path}: horizontal document overflow at ${viewport.width}px`,
        );
        assert.ok(
          metrics.docScrollHeight <= metrics.docClientHeight + 1,
          `${path}: vertical document overflow at ${viewport.width}px (${metrics.docScrollHeight} > ${metrics.docClientHeight})`,
        );
        assert.ok(
          metrics.toolbarHeight !== null && metrics.toolbarHeight <= 96,
          `${path} toolbar should wrap into at most two planned rows (got ${String(metrics.toolbarHeight)}px)`,
        );
        if (path === '/browser') {
          assert.ok(
            metrics.inputWidth !== null && metrics.inputWidth >= 192,
            `browser address input should stay >= 12rem (got ${String(metrics.inputWidth)}px at ${viewport.width}px)`,
          );
          // The full-page route starts Chromium by itself, and the Open button
          // only exists while it is stopped, so the expectation follows the state.
          assert.equal(
            metrics.submitButtons,
            metrics.running ? 0 : 1,
            `browser has one Open submit CTA when stopped and none when running (running: ${metrics.running})`,
          );
        } else {
          assert.ok(
            metrics.selectWidth !== null && metrics.selectWidth >= 192,
            `android device selector should stay >= 12rem (got ${String(metrics.selectWidth)}px at ${viewport.width}px)`,
          );
          assert.ok(
            metrics.startButtons <= 1,
            `android should not duplicate Start mirror controls (got ${metrics.startButtons})`,
          );
        }
        assert.ok(metrics.h1 !== null && metrics.h1.length > 0, `${path} page exposes an h1`);
        assert.ok(metrics.main, `${path} workbench exposes a main landmark`);
        assert.ok(metrics.skipLink, `${path} workbench exposes a skip link`);
      }
    }

    // The full-page browser route auto-opens Chromium; stop it so the inspector
    // panel checks exercise the stopped/empty surface.
    const stopPath = ['api', 'plugins', ['virtual', 'browser'].join('-'), 'stop'].join('/');
    const stopResponse = await fetch(`${booted.server.url}/${stopPath}`, {
      method: 'POST',
    });
    assert.equal(stopResponse.ok, true, `browser stop failed with ${stopResponse.status}`);

    // Inspector panels fill the host panel body at the narrow audit width.
    await browser.send('Emulation.setDeviceMetricsOverride', {
      width: 1024,
      height: 768,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await browser.goto(booted.server.url);
    await browser.clickSelector('button[aria-label="Show inspector"]');

    for (const slot of ['virtual-browser', 'virtual-android'] as const) {
      const panelId = slot === 'virtual-browser' ? 'virtual-browser:panel' : 'virtual-android:panel';
      await browser.waitFor(
        () =>
          browser.evaluate<boolean>(
            `document.querySelector('[data-ui="inspector-tab"][data-panel-id="${panelId}"]') !== null`,
          ),
        { label: `${slot} inspector tab` },
      );
      await browser.clickSelector(`[data-ui="inspector-tab"][data-panel-id="${panelId}"]`);
      await browser.waitFor(
        () =>
          browser.evaluate<boolean>(
            `document.querySelector('aside[aria-label="Inspector"] [data-slot="${slot}"]') !== null`,
          ),
        { label: `${slot} inspector panel body` },
      );
      const panel = await browser.evaluate<{
        rootBottom: number;
        rootHeight: number;
        rootWidth: number;
        rootScrollWidth: number;
        rootClientWidth: number;
        asideBottom: number;
        asideHeight: number;
        inputWidth: number | null;
        selectWidth: number | null;
        toolbarHeight: number;
        emptyStateWidth: number | null;
        deviceListWidth: number | null;
        duplicateHeader: number;
        stoppedStateCard: boolean;
      }>(`(() => {
        const root = document.querySelector('aside[aria-label="Inspector"] [data-slot="${slot}"]');
        const aside = document.querySelector('aside[aria-label="Inspector"]');
        const rr = root.getBoundingClientRect();
        const ar = aside.getBoundingClientRect();
        const addr = root.querySelector('input[aria-label="Address"]');
        const sel = root.querySelector('[data-slot="select"]');
        const toolbar = root.querySelector('[data-slot="workbench-toolbar"]');
        // The stopped panels show FigCraft state cards (browser) or the phone placeholder (android), not a toolbar row.
        const empty = root.querySelector('[data-slot="empty-state"], [data-slot="android-phone"]');
        const list = root.querySelector('[data-slot="list-frame"]');
        return {
          rootBottom: rr.bottom,
          rootHeight: rr.height,
          rootWidth: rr.width,
          rootScrollWidth: root.scrollWidth,
          rootClientWidth: root.clientWidth,
          asideBottom: ar.bottom,
          asideHeight: ar.height,
          inputWidth: addr ? Math.round(addr.getBoundingClientRect().width) : null,
          selectWidth: sel ? Math.round(sel.getBoundingClientRect().width) : null,
          toolbarHeight: toolbar ? Math.round(toolbar.getBoundingClientRect().height) : 0,
          emptyStateWidth: empty ? Math.round(empty.getBoundingClientRect().width) : null,
          deviceListWidth: list ? Math.round(list.getBoundingClientRect().width) : null,
          duplicateHeader: root.querySelectorAll('h1').length,
          stoppedStateCard:
            root.querySelector('[data-slot="browser-panel-state"], [data-slot="android-panel-state"]') !== null,
        };
      })()`);
      assert.ok(
        Math.abs(panel.rootBottom - panel.asideBottom) <= 2,
        `${slot} panel body should reach the inspector bottom`,
      );
      assert.ok(
        panel.rootHeight >= panel.asideHeight - 80,
        `${slot} panel body should fill the inspector height`,
      );
      assert.ok(
        panel.rootScrollWidth <= panel.rootClientWidth + 1,
        `${slot} panel body should not overflow horizontally`,
      );
      assert.equal(panel.duplicateHeader, 0, `${slot} panel should not add a second page header`);
      assert.ok(
        panel.toolbarHeight <= 96,
        `${slot} narrow stopped panel toolbar should stay within two rows when shown (got ${panel.toolbarHeight}px)`,
      );
      assert.ok(
        panel.emptyStateWidth !== null && panel.emptyStateWidth > 0,
        `${slot} stopped panel should render a centered empty state or phone placeholder`,
      );
      if (slot === 'virtual-browser') {
        // A stopped browser panel shows the FigCraft state card with quick picks; the address field is live-only.
        assert.ok(
          panel.inputWidth === null ? panel.stoppedStateCard : panel.inputWidth >= 192,
          `browser panel address input should stay usable when shown (got ${String(panel.inputWidth)}px)`,
        );
      } else {
        // With no device the android panel shows its state card instead of the device picker.
        assert.ok(
          panel.selectWidth === null ? panel.stoppedStateCard : panel.selectWidth >= 192,
          `android panel device selector should stay usable when shown (got ${String(panel.selectWidth)}px)`,
        );
      }
    }

    // At the wider inspector (~546px) the stopped panel toolbar fits one row and
    // the Android empty state + device list share a single aligned column.
    await browser.send('Emulation.setDeviceMetricsOverride', {
      width: 1440,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false,
    });
    for (const slot of ['virtual-browser', 'virtual-android'] as const) {
      const panelId = slot === 'virtual-browser' ? 'virtual-browser:panel' : 'virtual-android:panel';
      await browser.waitFor(
        () =>
          browser.evaluate<boolean>(
            `document.querySelector('[data-ui="inspector-tab"][data-panel-id="${panelId}"]') !== null`,
          ),
        { label: `${slot} wide inspector tab` },
      );
      await browser.clickSelector(`[data-ui="inspector-tab"][data-panel-id="${panelId}"]`);
      await browser.waitFor(
        () =>
          browser.evaluate<boolean>(
            `document.querySelector('aside[aria-label="Inspector"] [data-slot="${slot}"]') !== null`,
          ),
        { label: `${slot} wide inspector panel body` },
      );
      const panel = await browser.evaluate<{
        panelWidth: number;
        toolbarHeight: number;
        emptyStateWidth: number | null;
        deviceListWidth: number | null;
      }>(`(() => {
        const root = document.querySelector('aside[aria-label="Inspector"] [data-slot="${slot}"]');
        const aside = document.querySelector('aside[aria-label="Inspector"]');
        const toolbar = root.querySelector('[data-slot="workbench-toolbar"]');
        const empty = root.querySelector('[data-slot="empty-state"]');
        const list = root.querySelector('[data-slot="list-frame"]');
        return {
          panelWidth: Math.round(aside.getBoundingClientRect().width),
          toolbarHeight: toolbar ? Math.round(toolbar.getBoundingClientRect().height) : 0,
          emptyStateWidth: empty ? Math.round(empty.getBoundingClientRect().width) : null,
          deviceListWidth: list ? Math.round(list.getBoundingClientRect().width) : null,
        };
      })()`);
      assert.ok(
        panel.toolbarHeight <= 56,
        `${slot} wide panel toolbar should stay one row at ${panel.panelWidth}px when shown (got ${panel.toolbarHeight}px)`,
      );
      if (slot === 'virtual-android' && panel.deviceListWidth !== null) {
        assert.ok(
          panel.emptyStateWidth !== null && Math.abs(panel.emptyStateWidth - panel.deviceListWidth) <= 2,
          `android empty state and device list should share one column width (got ${String(panel.emptyStateWidth)} and ${String(panel.deviceListWidth)})`,
        );
      }
    }

    assert.deepEqual(browser.errors, []);
  } finally {
    await browser.close();
    await booted.dispose();
    await rm(tmpRoot, { recursive: true, force: true });
  }
});
