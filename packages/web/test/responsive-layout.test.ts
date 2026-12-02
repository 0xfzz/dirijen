import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import {
  COMPACT_VIEWPORT_WIDTH,
  isCompactViewport,
  SHORT_LANDSCAPE_HEIGHT,
} from '../src/client/lib/responsive.ts';
import { BrowserPage, findChromiumBinary } from './e2e-browser.ts';
import { demoSpec } from './fixtures/spec.ts';
import { boot, post } from './helpers.ts';

const execFileAsync = promisify(execFile);

test('responsive breakpoints stay synchronized between responsive.ts and globals.css', async () => {
  const css = await readFile(new URL('../src/client/styles/globals.css', import.meta.url), 'utf8');
  assert.match(css, new RegExp(`--breakpoint-compact:\\s*${COMPACT_VIEWPORT_WIDTH + 1}px;`));
  assert.match(css, new RegExp(`\\(max-width:\\s*${COMPACT_VIEWPORT_WIDTH}px\\)`));
  assert.match(css, new RegExp(`\\(max-height:\\s*${SHORT_LANDSCAPE_HEIGHT}px\\)`));

  assert.equal(isCompactViewport(320, 568, 'portrait'), true);
  assert.equal(isCompactViewport(720, 1000, 'portrait'), true);
  assert.equal(isCompactViewport(667, 375, 'landscape'), true);
  assert.equal(isCompactViewport(900, 480, 'landscape'), true);
  assert.equal(isCompactViewport(721, 900, 'portrait'), false);
  assert.equal(isCompactViewport(1024, 768, 'landscape'), false);
});

const CHECK_LAYOUT_EXPR = `(() => {
  const issues = [];
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  if (document.documentElement.scrollWidth > document.documentElement.clientWidth + 1) {
    issues.push('doc-overflow:' + (document.documentElement.scrollWidth - document.documentElement.clientWidth));
  }
  for (const header of document.querySelectorAll('header')) {
    const hr = header.getBoundingClientRect();
    if (hr.width === 0) continue;
    if (header.scrollWidth > header.clientWidth + 2 || hr.right > vw + 1) {
      issues.push('header-overflow:' + header.scrollWidth + '>' + header.clientWidth);
    }
    const h1 = header.querySelector('h1');
    if (h1 && h1.getBoundingClientRect().width < 48) {
      issues.push('title-squished:' + Math.round(h1.getBoundingClientRect().width));
    }
    const buttons = [];
    for (const btn of header.querySelectorAll('button, a')) {
      const r = btn.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      if (r.right > hr.right + 1 || r.left < hr.left - 1) {
        issues.push('header-control-clipped:' + (btn.getAttribute('aria-label') || btn.textContent?.trim()));
      }
      buttons.push({ el: btn, r, name: btn.getAttribute('aria-label') || btn.textContent?.trim() || 'btn' });
    }
    for (let i = 0; i < buttons.length; i++) {
      for (let j = i + 1; j < buttons.length; j++) {
        const a = buttons[i], b = buttons[j];
        if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
        const xOv = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left);
        const yOv = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top);
        if (xOv > 2 && yOv > 2) issues.push('header-overlap:' + a.name + '&' + b.name);
      }
    }
  }
  for (const dlg of document.querySelectorAll('dialog[open], [data-slot="dropdown-menu-content"][data-state="open"], [data-slot="popover-content"][data-state="open"]')) {
    const r = dlg.getBoundingClientRect();
    if (r.right > vw + 1 || r.left < -1 || r.bottom > vh + 1 || r.top < -1) {
      issues.push('overlay-offscreen:' + dlg.getAttribute('data-slot'));
    }
  }
  const codeLineBtn = document.querySelector('[data-line-number="2"] button');
  if (codeLineBtn && codeLineBtn.getBoundingClientRect().height > 28) {
    issues.push('code-line-bloated:' + Math.round(codeLineBtn.getBoundingClientRect().height));
  }
  const toolbar = document.querySelector('[data-ui="composer-toolbar"]');
  if (toolbar) {
    const tr = toolbar.getBoundingClientRect();
    if (tr.width > 0) {
      if (toolbar.scrollWidth > toolbar.clientWidth + 2 || tr.right > vw + 1) {
        issues.push('composer-toolbar-overflow:' + toolbar.scrollWidth + '>' + toolbar.clientWidth);
      }
      for (const btn of toolbar.querySelectorAll('button')) {
        const br = btn.getBoundingClientRect();
        if (br.width === 0 || br.height === 0) continue;
        if (br.height > 36) {
          issues.push('composer-btn-bloated:' + (btn.getAttribute('aria-label') || btn.textContent?.trim()) + ':' + Math.round(br.height));
        }
      }
      const plusBtn = toolbar.querySelector('button[aria-label="Add to prompt"]');
      const sendBtn = toolbar.querySelector('button[aria-label="Send prompt"]');
      if (plusBtn && sendBtn) {
        const pr = plusBtn.getBoundingClientRect();
        const sr = sendBtn.getBoundingClientRect();
        if (Math.abs(pr.top - sr.top) > 6) {
          issues.push('composer-actions-misaligned:' + Math.round(pr.top) + '!=' + Math.round(sr.top));
        }
      }
    }
  }
  const promptInput = document.querySelector('textarea[aria-label="Prompt"]');
  if (promptInput) {
    const fs = parseFloat(getComputedStyle(promptInput).fontSize);
    if (fs > 14.5) {
      issues.push('composer-font-oversized:' + fs);
    }
  }
  return issues;
})()`;

test('browser e2e: UI stays overflow-free and legible across phones, landscape, tablet, and tight splits', async (t) => {
  const binary = findChromiumBinary();
  if (binary === null) {
    if (process.env.DIRIJEN_REQUIRE_E2E === '1') {
      assert.fail('No Chromium binary found while DIRIJEN_REQUIRE_E2E=1');
    }
    t.skip('No Chromium binary installed locally');
    return;
  }

  const workDir = await mkdtemp(join(tmpdir(), 'dirijen-resp-'));
  await execFileAsync('git', ['-C', workDir, 'init']);
  await execFileAsync('git', ['-C', workDir, 'config', 'user.email', 'test@example.com']);
  await execFileAsync('git', ['-C', workDir, 'config', 'user.name', 'Test User']);
  await mkdir(join(workDir, 'src'), { recursive: true });
  await writeFile(
    join(workDir, 'README.md'),
    '# Responsive Audit\n\nHighlight this markdown sentence on mobile.\n',
    'utf8',
  );
  await writeFile(
    join(workDir, 'src', 'long.ts'),
    `export const line = "a long token string that wraps inside narrow panes without horizontal overflow";\nexport const two = 2;\n${Array.from({ length: 22 }, (_, i) => `export const v${i + 3} = ${i + 3};`).join('\n')}\n`,
    'utf8',
  );
  await execFileAsync('git', ['-C', workDir, 'add', '.']);
  await execFileAsync('git', ['-C', workDir, 'commit', '-m', 'Initial commit']);
  await writeFile(
    join(workDir, 'src', 'long.ts'),
    `export const line = "updated long string";\nexport const two = 22;\n${Array.from({ length: 22 }, (_, i) => `export const v${i + 3} = ${i + 3};`).join('\n')}\n`,
    'utf8',
  );

  const booted = await boot({
    wrappers: { adapters: [], adapterSpecs: [] },
    spec: demoSpec({ fast: true, noPermission: true }),
  });
  const browser = await BrowserPage.launch(binary, { width: 320, height: 568 });

  async function assertClean(contextLabel: string): Promise<void> {
    const issues = await browser.evaluate<string[]>(CHECK_LAYOUT_EXPR);
    assert.deepEqual(issues, [], `${contextLabel}: ${issues.join(', ')}`);
  }

  try {
    const created = await booted.call<{ id: string }>(
      '/api/sessions',
      post({
        adapterId: 'demo',
        cwd: workDir,
        title: 'Extremely Long Conversation Title Checking Every Responsive Breakpoint',
      }),
    );

    await browser.goto(`${booted.server.url}/?session=${encodeURIComponent(created.body.id)}`);
    await assertClean('phone-320 thread');

    // Phone 390x844 (typical modern phone): title keeps plenty of room and connected dot stays hidden
    await browser.send('Emulation.setDeviceMetricsOverride', {
      width: 390,
      height: 844,
      deviceScaleFactor: 2,
      mobile: true,
    });
    await new Promise((r) => setTimeout(r, 80));
    await assertClean('phone-390 thread');
    const phone390Header = await browser.evaluate<{ titleWidth: number; panelPinCount: number }>(`(() => {
      const h1 = document.querySelector('header h1');
      const pins = Array.from(document.querySelectorAll('[data-ui="panel-launcher-pin-btn"]')).filter(
        (el) => el.getBoundingClientRect().width > 0,
      );
      return { titleWidth: h1 ? Math.round(h1.getBoundingClientRect().width) : 0, panelPinCount: pins.length };
    })()`);
    assert.ok(
      phone390Header.titleWidth >= 140,
      `Expected phone-390 header title >= 140px, got ${phone390Header.titleWidth}`,
    );
    assert.equal(phone390Header.panelPinCount, 1);

    await browser.send('Emulation.setDeviceMetricsOverride', {
      width: 320,
      height: 568,
      deviceScaleFactor: 1,
      mobile: true,
    });
    await new Promise((r) => setTimeout(r, 80));

    // Visual viewport CSS vars synced for mobile sheets/dialogs
    const vpHeight = await browser.evaluate<string>(
      `getComputedStyle(document.documentElement).getPropertyValue('--app-viewport-height').trim()`,
    );
    assert.equal(vpHeight, '568px');

    // Open Files on phone-320, view source file, ensure gutter isn't bloated & touch mention visible
    await browser.clickSelector('[data-ui="panel-launcher-pin-btn"][data-panel-id="files"]');
    await browser.waitFor(() =>
      browser.evaluate<boolean>(
        `Boolean(document.querySelector('[data-ui="files-browser"] button[aria-label^="Mention "]'))`,
      ),
    );
    const touchMentionOpacity = await browser.evaluate<string>(
      `(() => {
        const btn = document.querySelector('[data-ui="files-browser"] button[aria-label^="Mention "]');
        return btn ? getComputedStyle(btn).opacity : '';
      })()`,
    );
    assert.equal(touchMentionOpacity, '1');

    // Highlight text inside rendered README.md in mobile Sheet and verify Mention button sits in the modal top-layer and works
    await browser.clickButtonByText('README.md', { rootSelector: '[data-ui="files-browser"]' });
    await browser.waitFor(() =>
      browser.evaluate<boolean>(`Boolean(document.querySelector('[data-ui="files-markdown-rendered"] p'))`),
    );
    await browser.evaluate(`(() => {
      const p = document.querySelector('[data-ui="files-markdown-rendered"] p');
      const range = document.createRange();
      range.selectNodeContents(p);
      const sel = document.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      document.dispatchEvent(new Event('selectionchange'));
    })()`);
    await browser.waitFor(() =>
      browser.evaluate<boolean>(`Boolean(document.querySelector('[data-ui="selection-mention"]'))`),
    );
    const mdMentionHittable = await browser.evaluate<boolean>(`(() => {
      const sheet = document.querySelector('dialog[data-slot="sheet"][open]');
      const btn = document.querySelector('[data-ui="selection-mention"]');
      if (!sheet || !btn) return false;
      const r = btn.getBoundingClientRect();
      const topEl = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return sheet.contains(btn) && btn.contains(topEl);
    })()`);
    assert.equal(mdMentionHittable, true, 'SelectionMentionAction must render inside open mobile sheet');
    await browser.clickSelector('[data-ui="selection-mention"]');
    await browser.waitFor(() =>
      browser.evaluate<boolean>(
        `(document.querySelector('[data-ui="composer-references"]')?.textContent ?? '').includes('README.md')`,
      ),
    );
    await browser.clickButtonByText('Directory');

    await browser.clickButtonByText('src', { rootSelector: '[data-ui="files-browser"]' });
    await browser.clickButtonByText('long.ts', { rootSelector: '[data-ui="files-browser"]' });
    await browser.waitFor(() =>
      browser.evaluate<boolean>(`Boolean(document.querySelector('[data-ui="code-preview-scroll"]'))`),
    );
    await assertClean('phone-320 files code preview');

    // Code gutter tap + small scroll preserves FloatingMentionPill and adds line mention on mobile
    await browser.clickSelector('button[aria-label="Select line 2"]');
    await browser.waitFor(() =>
      browser.evaluate<boolean>(`Boolean(document.querySelector('[data-ui="code-mention-pill"]'))`),
    );
    await browser.evaluate(`document.querySelector('[data-ui="code-preview-scroll"]').scrollTop = 20`);
    await new Promise((r) => setTimeout(r, 80));
    await browser.waitFor(() =>
      browser.evaluate<boolean>(`Boolean(document.querySelector('[data-ui="code-mention-pill"]'))`),
    );
    await browser.clickButtonByText('Mention', { rootSelector: '[data-ui="code-mention-pill"]' });
    await browser.waitFor(() =>
      browser.evaluate<boolean>(
        `(document.querySelector('[data-ui="composer-references"]')?.textContent ?? '').includes('long.ts:2')`,
      ),
    );
    await browser.clickSelector('button[aria-label="Close inspector"]');

    // Phone landscape (short height <= 500px)
    await browser.send('Emulation.setDeviceMetricsOverride', {
      width: 667,
      height: 375,
      deviceScaleFactor: 1,
      mobile: true,
    });
    await new Promise((r) => setTimeout(r, 80));
    await assertClean('phone-landscape thread');
    await browser.clickSelector('[data-ui="panel-launcher-more"]');
    await new Promise((r) => setTimeout(r, 80));
    await assertClean('phone-landscape launcher menu');
    await browser.pressKey('Escape');

    // Tight 3-column desktop split at 1040px
    await browser.send('Emulation.setDeviceMetricsOverride', {
      width: 1040,
      height: 800,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await new Promise((r) => setTimeout(r, 100));
    await browser.clickSelector('[data-ui="panel-launcher-pin-btn"][data-panel-id="git"]');
    await browser.waitFor(() =>
      browser.evaluate<boolean>(`Boolean(document.querySelector('[data-ui="git-panel"]'))`),
    );
    await assertClean('tight-desktop-1040 git split');

    // Gallery at phone-landscape (667x375)
    await browser.send('Emulation.setDeviceMetricsOverride', {
      width: 667,
      height: 375,
      deviceScaleFactor: 1,
      mobile: true,
    });
    await browser.goto(`${booted.server.url}/__ui-gallery`);
    await assertClean('gallery phone-landscape');

    assert.deepEqual(browser.errors, []);
  } finally {
    await browser.close();
    await booted.dispose();
    await rm(workDir, { recursive: true, force: true });
  }
});
