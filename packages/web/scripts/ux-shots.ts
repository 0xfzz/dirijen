#!/usr/bin/env bun
/**
 * Repeatable live-Chromium UX verification harness (T-19).
 *
 * Captures a light/dark × desktop/mobile screenshot matrix into gitignored
 * `.dirijen/ux-shots/`, then runs real hit-testing, ARIA dangling-ID, and
 * signal-budget assertions against the mounted app.
 *
 * Usage:
 *   bun packages/web/scripts/ux-shots.ts            # capture + check
 *   bun packages/web/scripts/ux-shots.ts --check    # check only (no PNG writes)
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { STATE_DIR_NAME } from '@dirijen/platform/config';
import { BrowserPage, findChromiumBinary } from '../test/e2e-browser.ts';
import { boot, createTestSession } from '../test/helpers.ts';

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

const OUTPUT_DIR = join(import.meta.dirname, '..', '..', STATE_DIR_NAME, 'ux-shots');

interface CheckIssue {
  readonly kind: 'dangling-aria' | 'hit-target' | 'hit-overlap' | 'hit-clip' | 'signal-budget';
  readonly detail: string;
}

const PAGE_CHECK = `(() => {
  const issues = [];
  const minSize = __MIN_SIZE__;
  const coarse = __COARSE__;

  // 1. Dangling ARIA references.
  const refAttrs = ['aria-labelledby', 'aria-describedby', 'aria-controls', 'aria-activedescendant'];
  for (const el of document.querySelectorAll('[' + refAttrs.join('],[') + ']')) {
    for (const attr of refAttrs) {
      const value = el.getAttribute(attr);
      if (!value) continue;
      // aria-controls on a closed disclosure may legitimately point to an unmounted region;
      // only require targets when the owner is expanded, or when the target is mounted.
      const expanded = el.getAttribute('aria-expanded');
      if (attr === 'aria-controls' && expanded === 'false') continue;
      for (const id of value.split(/\\s+/).filter(Boolean)) {
        const target = document.getElementById(id);
        if (!target) {
          issues.push({ kind: 'dangling-aria', detail: attr + '="' + id + '" on ' + el.tagName.toLowerCase() + ' (no target)' });
        } else if ((attr === 'aria-labelledby' || attr === 'aria-describedby') && !target.textContent?.trim() && !target.getAttribute('aria-label')) {
          issues.push({ kind: 'dangling-aria', detail: attr + '="' + id + '" points to an empty element' });
        }
      }
    }
  }

  // 2. Effective hit areas including coarse::before expanders.
  const isVisible = (el) => {
    const style = getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  };
  const selector = 'button, a[href], input:not([type="hidden"]), select, textarea, [role="button"], [role="tab"], [role="switch"], [role="checkbox"], [role="combobox"], [role="menuitem"], [role="option"]';
  const boxes = [];
  for (const el of document.querySelectorAll(selector)) {
    if (!isVisible(el)) continue;
    if (el.closest('[aria-hidden="true"], [inert], [hidden]')) continue;
    if (el.matches('a[href^="#"]') && el.classList.contains('sr-only')) continue;
    const rect = el.getBoundingClientRect();
    if (rect.right < 0 || rect.bottom < 0 || rect.left > window.innerWidth || rect.top > window.innerHeight) continue;
    let left = rect.left, top = rect.top, right = rect.right, bottom = rect.bottom;
    if (coarse) {
      const pseudo = getComputedStyle(el, '::before');
      if (pseudo.content && pseudo.content !== 'none' && pseudo.content !== 'normal' && pseudo.position === 'absolute') {
        const parseInset = (v) => (v === 'auto' || !v ? 0 : Number.parseFloat(v) || 0);
        // Negative insets expand the hit box; positive insets shrink it.
        const insetLeft = parseInset(pseudo.left);
        const insetTop = parseInset(pseudo.top);
        const insetRight = parseInset(pseudo.right);
        const insetBottom = parseInset(pseudo.bottom);
        left = Math.min(left, rect.left - insetLeft);
        top = Math.min(top, rect.top - insetTop);
        right = Math.max(right, rect.right + insetRight);
        bottom = Math.max(bottom, rect.bottom + insetBottom);
      }
    }
    const width = right - left, height = bottom - top;
    const label = (el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 40) || el.tagName.toLowerCase();
    if (width + 1 < minSize || height + 1 < minSize) {
      issues.push({ kind: 'hit-target', detail: label + ' (' + el.tagName.toLowerCase() + ') ' + Math.round(width) + 'x' + Math.round(height) + ' < ' + minSize });
    }
    // 3. Clip detection for coarse expanders inside overflow-hidden ancestors.
    if (coarse && (width > rect.width + 1 || height > rect.height + 1)) {
      for (let ancestor = el.parentElement; ancestor && ancestor !== document.body; ancestor = ancestor.parentElement) {
        const style = getComputedStyle(ancestor);
        if (style.overflow !== 'hidden' && style.overflowX !== 'hidden' && style.overflowY !== 'hidden') continue;
        const ar = ancestor.getBoundingClientRect();
        if (left < ar.left - 1 || top < ar.top - 1 || right > ar.right + 1 || bottom > ar.bottom + 1) {
          issues.push({ kind: 'hit-clip', detail: label + ' expander clipped by <' + ancestor.tagName.toLowerCase() + '> ' + ancestor.className.toString().slice(0, 60) });
        }
        break;
      }
    }
    boxes.push({ el, label, left, top, right, bottom });
  }

  // 4. Overlap detection for adjacent non-nested controls.
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i], b = boxes[j];
      if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
      const overlapX = Math.min(a.right, b.right) - Math.max(a.left, b.left);
      const overlapY = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      if (overlapX > 2 && overlapY > 2) {
        issues.push({ kind: 'hit-overlap', detail: a.label + ' overlaps ' + b.label + ' by ' + Math.round(overlapX) + 'x' + Math.round(overlapY) });
      }
    }
  }

  // 5. Signal budget: no duplicate visible permission alerts or working pills.
  const alerts = Array.from(document.querySelectorAll('[data-slot="alert"], [role="alert"], [role="status"]'))
    .filter((el) => isVisible(el) && /permission|action needed/i.test(el.textContent || ''));
  if (alerts.length > 1) {
    issues.push({ kind: 'signal-budget', detail: alerts.length + ' simultaneous permission/attention alerts' });
  }
  const working = Array.from(document.querySelectorAll('[data-ui="working-pill"], [data-ui="header-working"]'))
    .filter((el) => isVisible(el));
  if (working.length > 1) {
    issues.push({ kind: 'signal-budget', detail: working.length + ' header working indicators' });
  }

  return issues;
})()`;

async function captureView(
  binary: string,
  url: string,
  view: MatrixCase,
  checkOnly: boolean,
  allIssues: Array<{ view: string; issue: CheckIssue }>,
): Promise<void> {
  const browser = await BrowserPage.launch(binary, { width: view.width, height: view.height });
  try {
    await browser.send('Emulation.setEmulatedMedia', {
      features: [
        { name: 'prefers-color-scheme', value: view.dark ? 'dark' : 'light' },
        { name: 'pointer', value: view.coarse ? 'coarse' : 'fine' },
        { name: 'hover', value: view.coarse ? 'none' : 'hover' },
      ],
    });
    if (view.coarse) {
      await browser.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    }
    await browser.goto(url);
    await browser.waitFor(
      () => browser.evaluate<boolean>(`Boolean(document.querySelector('[data-slot="button"]'))`),
      { label: `app shell for ${view.name}` },
    );
    await new Promise((resolve) => setTimeout(resolve, 350));

    const expression = PAGE_CHECK.replace('__MIN_SIZE__', String(view.coarse ? 44 : 24)).replace(
      '__COARSE__',
      String(view.coarse),
    );
    const issues = await browser.evaluate<CheckIssue[]>(expression);
    for (const issue of issues) allIssues.push({ view: view.name, issue });

    if (!checkOnly) {
      const shot = await browser.send('Page.captureScreenshot', {
        format: 'png',
        captureBeyondViewport: false,
      });
      const data = shot['data'];
      if (typeof data === 'string') {
        await writeFile(join(OUTPUT_DIR, `${view.name}.png`), Buffer.from(data, 'base64'));
      }
    }
  } finally {
    await browser.close();
  }
}

async function main(): Promise<void> {
  const checkOnly = process.argv.includes('--check');
  const binary = findChromiumBinary();
  if (binary === null) {
    throw new Error(
      'No headless Chromium binary found; set CHROME_PATH or PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH.',
    );
  }
  const booted = await boot();
  if (!checkOnly) await mkdir(OUTPUT_DIR, { recursive: true });
  const allIssues: Array<{ view: string; issue: CheckIssue }> = [];

  try {
    const created = await createTestSession(booted, { title: 'UX verification' });
    if (created.status !== 201)
      throw new Error(`Failed to create fixture session: ${JSON.stringify(created.body)}`);
    const url = `${booted.server.url}/?session=${encodeURIComponent(created.body.id)}`;

    for (const view of MATRIX) {
      await captureView(binary, url, view, checkOnly, allIssues);
    }
  } finally {
    await booted.dispose();
  }

  if (allIssues.length > 0) {
    const grouped = new Map<string, number>();
    for (const { issue } of allIssues) grouped.set(issue.kind, (grouped.get(issue.kind) ?? 0) + 1);
    process.stderr.write(
      `ux-shots --check failed (${allIssues.length} issue(s): ${[...grouped].map(([k, v]) => `${k}=${v}`).join(', ')})\n`,
    );
    for (const { view, issue } of allIssues.slice(0, 60)) {
      process.stderr.write(`  ${view} [${issue.kind}] ${issue.detail}\n`);
    }
    process.exit(1);
  }
  process.stdout.write(
    `ux-shots passed (${MATRIX.length} viewports, 0 dangling ARIA, 0 undersized/overlapping/clipped targets, 0 signal-budget violations)\n`,
  );
}

await main();
