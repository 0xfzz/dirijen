#!/usr/bin/env bun
/**
 * Repeatable live-Chromium UX verification harness.
 *
 * Opens every scene (sign-in, a session, each inspector tab, each settings pane,
 * the command palette, the plugins page and each gallery tab) on light/dark ×
 * desktop/phone, runs the assertions in `ux-page-check.ts`, and captures a PNG
 * of each into gitignored `.dirijen/ux-shots/<view>/`.
 *
 * Usage:
 *   bun packages/web/scripts/ux-shots.ts                   # capture + check
 *   bun packages/web/scripts/ux-shots.ts --check           # check only (no PNG writes)
 *   bun packages/web/scripts/ux-shots.ts --only=settings   # scenes whose name contains "settings"
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { STATE_DIR_NAME } from '@dirijen/platform/config';
import { BrowserPage, findChromiumBinary } from '../test/e2e-browser.ts';
import { boot, createTestSession } from '../test/helpers.ts';
import { type CheckIssue, pageCheckExpression } from './ux-page-check.ts';

type MatrixCase = {
  readonly name: string;
  readonly width: number;
  readonly height: number;
  readonly dark: boolean;
  readonly coarse: boolean;
};

const MATRIX: readonly MatrixCase[] = [
  { name: 'desktop-light', width: 1440, height: 900, dark: false, coarse: false },
  { name: 'desktop-dark', width: 1440, height: 900, dark: true, coarse: false },
  { name: 'mobile-dark', width: 390, height: 844, dark: true, coarse: true },
  { name: 'mobile-light', width: 390, height: 844, dark: false, coarse: true },
];

const OUTPUT_DIR = join(import.meta.dirname, '..', '..', '..', STATE_DIR_NAME, 'ux-shots');

interface Scene {
  readonly name: string;
  readonly url: string;
  /** Selector that must exist before the scene counts as loaded. */
  readonly ready: string;
  /** Page expressions run in order after load; each waits for its target to exist. */
  readonly steps?: readonly string[];
}

const chord = (key: string): string =>
  `(window.dispatchEvent(new KeyboardEvent('keydown', { key: '${key}', ctrlKey: true, bubbles: true })), true)`;
const click = (selector: string): string =>
  `(() => { const el = document.querySelector('${selector}'); el?.click(); return el !== null; })()`;

const INSPECTOR_PANELS = ['overview', 'files', 'git', 'agents', 'logs'] as const;
const SETTINGS_SECTIONS = [
  'general',
  'appearance',
  'harnesses',
  'coordination-catalog',
  'coordination-recipes',
  'policy',
  'recall',
  'plugins',
  'shortcuts',
] as const;
const GALLERY_TABS = ['Foundations', 'Primitives', 'Reusable', 'Composed', 'Templates', 'Workspace'] as const;

function scenes(appUrl: string, sessionId: string, loginUrl: string): readonly Scene[] {
  const session = `${appUrl}/?session=${encodeURIComponent(sessionId)}`;
  const shell = '[data-slot="button"]';
  return [
    { name: 'login', url: loginUrl, ready: 'input[type="password"]' },
    { name: 'home', url: `${appUrl}/`, ready: shell },
    { name: 'session', url: session, ready: shell },
    ...INSPECTOR_PANELS.map((panel) => ({
      name: `inspector-${panel}`,
      url: session,
      ready: shell,
      steps: [chord('i'), click(`[data-ui="inspector-tab"][data-panel-id="${panel}"]`)],
    })),
    ...SETTINGS_SECTIONS.map((section) => ({
      name: `settings-${section}`,
      url: session,
      ready: shell,
      steps: [chord(','), click(`[data-ui="settings-nav-${section}"]`)],
    })),
    { name: 'command-palette', url: session, ready: shell, steps: [chord('k')] },
    { name: 'plugins', url: `${appUrl}/plugins`, ready: '[data-slot="plugins-manager"]' },
    ...GALLERY_TABS.map((tab) => ({
      name: `gallery-${tab.toLowerCase()}`,
      url: `${appUrl}/gallery`,
      ready: '[data-slot="ui-gallery"]',
      steps: [
        `(() => { const el = [...document.querySelectorAll('[role="tab"]')].find((tab) => tab.textContent.startsWith('${tab}')); el?.click(); return el !== undefined; })()`,
      ],
    })),
  ];
}

const settle = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function openScene(browser: BrowserPage, scene: Scene): Promise<void> {
  await browser.goto(scene.url);
  await browser.waitFor(
    () => browser.evaluate<boolean>(`document.querySelector('${scene.ready}') !== null`),
    { label: `${scene.name} ready` },
  );
  await settle(350);
  for (const step of scene.steps ?? []) {
    await browser.waitFor(() => browser.evaluate<boolean>(step), { label: `${scene.name} step` });
    await settle(300);
  }
  await settle(300);
}

async function captureView(
  binary: string,
  view: MatrixCase,
  list: readonly Scene[],
  checkOnly: boolean,
): Promise<Array<{ where: string; issue: CheckIssue }>> {
  const found: Array<{ where: string; issue: CheckIssue }> = [];
  const browser = await BrowserPage.launch(binary, { width: view.width, height: view.height });
  try {
    await browser.send('Emulation.setEmulatedMedia', {
      features: [
        { name: 'prefers-color-scheme', value: view.dark ? 'dark' : 'light' },
        { name: 'pointer', value: view.coarse ? 'coarse' : 'fine' },
        { name: 'hover', value: view.coarse ? 'none' : 'hover' },
        { name: 'prefers-reduced-motion', value: 'reduce' },
      ],
    });
    if (view.coarse) {
      await browser.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    }
    if (!checkOnly) await mkdir(join(OUTPUT_DIR, view.name), { recursive: true });
    for (const scene of list) {
      await openScene(browser, scene);
      const issues = await browser.evaluate<CheckIssue[]>(pageCheckExpression(view.coarse));
      for (const issue of issues) found.push({ where: `${view.name} ${scene.name}`, issue });
      if (checkOnly) continue;
      const shot = await browser.send('Page.captureScreenshot', {
        format: 'png',
        captureBeyondViewport: false,
      });
      const data = shot['data'];
      if (typeof data === 'string') {
        await writeFile(join(OUTPUT_DIR, view.name, `${scene.name}.png`), Buffer.from(data, 'base64'));
      }
    }
  } finally {
    await browser.close();
  }
  return found;
}

async function main(): Promise<void> {
  const checkOnly = process.argv.includes('--check');
  const only = process.argv.find((arg) => arg.startsWith('--only='))?.slice('--only='.length);
  const binary = findChromiumBinary();
  if (binary === null) {
    throw new Error(
      'No headless Chromium binary found; set CHROME_PATH or PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH.',
    );
  }
  const booted = await boot();
  // A second server with auth on, so the sign-in screen is a real scene.
  const locked = await boot({ password: 'ux-shots-passphrase' });
  const allIssues: Array<{ where: string; issue: CheckIssue }> = [];
  let sceneCount = 0;

  try {
    const created = await createTestSession(booted, { title: 'UX verification' });
    if (created.status !== 201)
      throw new Error(`Failed to create fixture session: ${JSON.stringify(created.body)}`);
    const list = scenes(booted.server.url, created.body.id, `${locked.server.url}/`).filter(
      (scene) => only === undefined || scene.name.includes(only),
    );
    sceneCount = list.length;
    for (const view of MATRIX) allIssues.push(...(await captureView(binary, view, list, checkOnly)));
  } finally {
    await booted.dispose();
    await locked.dispose();
  }

  if (allIssues.length > 0) {
    const grouped = new Map<string, number>();
    for (const { issue } of allIssues) grouped.set(issue.kind, (grouped.get(issue.kind) ?? 0) + 1);
    process.stderr.write(
      `ux-shots --check failed (${allIssues.length} issue(s): ${[...grouped].map(([k, v]) => `${k}=${v}`).join(', ')})\n`,
    );
    for (const { where, issue } of allIssues) {
      process.stderr.write(`  ${where} [${issue.kind}] ${issue.detail}\n`);
    }
    process.exit(1);
  }
  process.stdout.write(
    `ux-shots passed (${MATRIX.length} viewports × ${sceneCount} scenes, 0 dangling ARIA, 0 undersized/overlapping/clipped targets, 0 sub-11px text, 0 sideways overflow, 0 signal-budget violations)\n`,
  );
}

await main();
