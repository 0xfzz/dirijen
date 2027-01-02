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
  shouldSubmitPromptOnEnter,
  TOUCH_OR_COMPACT_MEDIA_QUERY,
} from '@dirijen/web-sdk/client';
import { buttonVariants } from '../../web-sdk/src/ui/components/ui/button.tsx';
import { BOTTOM_SHEET_SURFACE } from '../../web-sdk/src/ui/lib/control-classes.ts';
import { BrowserPage, findChromiumBinary } from './e2e-browser.ts';
import { demoSpec } from './fixtures/spec.ts';
import { boot, createTestSession, post, waitForState } from './helpers.ts';

const execFileAsync = promisify(execFile);

/** Compact chat headers open the drawer from the right-hand header slot, as the mobile design does. */
async function openChatsDrawerFromConversation(browser: BrowserPage): Promise<void> {
  await browser.clickSelector('button[aria-label="Show conversations"]');
}

test('responsive breakpoints stay synchronized between responsive.ts and globals.css', async () => {
  const css = await readFile(new URL('../src/client/styles/globals.css', import.meta.url), 'utf8');
  assert.match(css, new RegExp(`--breakpoint-compact:\\s*${COMPACT_VIEWPORT_WIDTH + 1}px;`));
  assert.match(css, new RegExp(`\\(max-width:\\s*${COMPACT_VIEWPORT_WIDTH}px\\)`));
  assert.match(css, new RegExp(`\\(max-height:\\s*${SHORT_LANDSCAPE_HEIGHT}px\\)`));
  assert.ok(
    css.includes(TOUCH_OR_COMPACT_MEDIA_QUERY),
    `Expected globals.css to include TOUCH_OR_COMPACT_MEDIA_QUERY: ${TOUCH_OR_COMPACT_MEDIA_QUERY}`,
  );

  assert.equal(isCompactViewport(320, 568, 'portrait'), true);
  assert.equal(isCompactViewport(720, 1000, 'portrait'), true);
  assert.equal(isCompactViewport(667, 375, 'landscape'), true);
  assert.equal(isCompactViewport(900, 480, 'landscape'), true);
  assert.equal(isCompactViewport(1023, 900, 'portrait'), true);
  assert.equal(isCompactViewport(1024, 900, 'portrait'), false);
  assert.equal(isCompactViewport(1024, 768, 'landscape'), false);

  // Desktop: Enter submits, Shift+Enter adds newline, IME composing never submits.
  assert.equal(
    shouldSubmitPromptOnEnter({ key: 'Enter', shiftKey: false, metaKey: false, ctrlKey: false }, false),
    true,
  );
  assert.equal(
    shouldSubmitPromptOnEnter({ key: 'Enter', shiftKey: true, metaKey: false, ctrlKey: false }, false),
    false,
  );
  assert.equal(
    shouldSubmitPromptOnEnter(
      { key: 'Enter', shiftKey: false, metaKey: false, ctrlKey: false, isComposing: true },
      false,
    ),
    false,
  );

  // Mobile / touch / compact: plain Enter inserts newline; Cmd/Ctrl+Enter submits.
  assert.equal(
    shouldSubmitPromptOnEnter({ key: 'Enter', shiftKey: false, metaKey: false, ctrlKey: false }, true),
    false,
  );
  assert.equal(
    shouldSubmitPromptOnEnter({ key: 'Enter', shiftKey: false, metaKey: true, ctrlKey: false }, true),
    true,
  );
  assert.equal(
    shouldSubmitPromptOnEnter({ key: 'Enter', shiftKey: false, metaKey: false, ctrlKey: true }, true),
    true,
  );
});

test('bottom sheets lift clear of iOS Safari chrome and never collapse their body', () => {
  // The offset is the larger of the browser-chrome gap (`100% - 100dvh`) and
  // the visual-viewport gap (`100% - --app-viewport-top - --app-viewport-height`).
  // Both primitives compose from this one definition; consumers only use flex-1.
  const { formGuard, bottomOffset, maxHeight, bottom, compact } = BOTTOM_SHEET_SURFACE;
  assert.equal(formGuard, '[&>form]:flex-auto');
  assert.match(bottomOffset, /^max\(calc\(100%-100dvh\),calc\(100%-.+\)\)$/);
  assert.match(maxHeight, /^calc\(var\(--app-viewport-height,100dvh\)-.+\)$/);
  for (const classes of [bottom, compact]) {
    assert.ok(classes.includes(`bottom-[${bottomOffset}]`), 'must lift by the larger chrome/keyboard gap');
    assert.ok(classes.includes(`max-h-[${maxHeight}]`), 'must cap height against the visual viewport');
    assert.doesNotMatch(classes, /bottom-\[calc\(100dvh-/);
    assert.doesNotMatch(classes, /bottom-\[calc\(100%-var\(/);
  }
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
    if (h1) {
      const hs = getComputedStyle(h1);
      const srOnly =
        hs.position === 'absolute' &&
        (hs.clip === 'rect(0px, 0px, 0px, 0px)' || hs.clipPath === 'inset(50%)');
      if (!srOnly && h1.getBoundingClientRect().width < 48) {
        issues.push('title-squished:' + Math.round(h1.getBoundingClientRect().width));
      }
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
    if (dlg.scrollWidth > dlg.clientWidth + 2) {
      issues.push('overlay-overflow:' + dlg.getAttribute('data-slot') + ':' + dlg.scrollWidth + '>' + dlg.clientWidth);
    }
  }
  const launcherBtns = [...document.querySelectorAll('[data-ui="panel-launcher-pin-btn"]')]
    .map((el) => el.getBoundingClientRect())
    .filter((r) => r.width > 0 && r.height > 0);
  if (launcherBtns.length > 1) {
    const heights = launcherBtns.map((r) => Math.round(r.height));
    if (Math.max(...heights) - Math.min(...heights) > 2) {
      issues.push('panel-launcher-height-mismatch:' + heights.join(','));
    }
  }
  const inspectorTabs = document.querySelector('[data-ui="inspector-tabs"]');
  if (inspectorTabs) {
    const ir = inspectorTabs.getBoundingClientRect();
    if (ir.height > 0 && inspectorTabs.scrollHeight > inspectorTabs.clientHeight + 1) {
      issues.push('inspector-tabs-vertical-overflow:' + inspectorTabs.scrollHeight + '>' + inspectorTabs.clientHeight);
    }
    for (const tab of inspectorTabs.querySelectorAll('[data-ui="inspector-tab"]')) {
      const tr = tab.getBoundingClientRect();
      if (ir.height > 0 && tr.height > ir.height + 1) {
        issues.push('inspector-tab-taller-than-strip:' + Math.round(tr.height) + '>' + Math.round(ir.height));
      }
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
        if (br.height > 44) {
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
  const promptInput = document.querySelector('[aria-label="Prompt"]');
  if (promptInput) {
    const fs = parseFloat(getComputedStyle(promptInput).fontSize);
    const isTouchOrCompact = vw <= ${COMPACT_VIEWPORT_WIDTH} || (vh <= 500 && vw > vh);
    if (isTouchOrCompact && fs < 15.5) {
      issues.push('composer-font-too-small-for-ios:' + fs);
    } else if (!isTouchOrCompact && fs > 15) {
      issues.push('composer-font-oversized:' + fs);
    }
  }
  return issues;
})()`;

test('browser e2e: UI stays overflow-free and legible across phones, landscape, tablet, and tight splits', {
  timeout: 90_000,
}, async (t) => {
  const binary = findChromiumBinary();
  if (binary === null) {
    if (process.env['DIRIJEN_REQUIRE_E2E'] === '1') {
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
    const created = await createTestSession(booted, {
      adapterId: 'demo',
      cwd: workDir,
      title: 'Extremely Long Conversation Title Checking Every Responsive Breakpoint',
    });

    await browser.goto(`${booted.server.url}/?session=${encodeURIComponent(created.body.id)}`);
    await assertClean('phone-320 thread');

    // Real computed layout: the shared form guard must override a consumer's
    // `flex-1` inside an auto-height dialog, otherwise WebKit gives the body a
    // zero flex basis and the dialog shows only its header.
    const formGuardLayout = await browser.evaluate<{ basis: string; bodyHeight: number }>(`(() => {
      const dialog = document.createElement('dialog');
      dialog.className = ${JSON.stringify(`m-auto flex flex-col ${BOTTOM_SHEET_SURFACE.formGuard}`)};
      const form = document.createElement('form');
      form.className = 'flex min-h-0 flex-1 flex-col';
      const body = document.createElement('div');
      body.style.height = '120px';
      form.appendChild(body);
      dialog.appendChild(form);
      document.body.appendChild(dialog);
      dialog.showModal();
      const result = {
        basis: getComputedStyle(form).flexBasis,
        bodyHeight: Math.round(body.getBoundingClientRect().height),
      };
      dialog.close();
      dialog.remove();
      return result;
    })()`);
    assert.equal(formGuardLayout.basis, 'auto', 'direct form children must resolve to flex-auto');
    assert.ok(formGuardLayout.bodyHeight >= 100, `dialog body collapsed: ${formGuardLayout.bodyHeight}px`);

    // Phone 390x844 (typical modern phone): title keeps plenty of room and connected dot stays hidden
    await browser.send('Emulation.setDeviceMetricsOverride', {
      width: 390,
      height: 844,
      deviceScaleFactor: 2,
      mobile: true,
    });
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(`(() => {
          const h1 = document.querySelector('[data-ui="thread-header"] h1');
          return h1 !== null && h1.getBoundingClientRect().width >= 140;
        })()`),
      { label: 'phone-390 thread header title has settled' },
    );
    await assertClean('phone-390 thread');
    const phone390Header = await browser.evaluate<{ titleWidth: number; panelPinCount: number }>(`(() => {
      const h1 = document.querySelector('[data-ui="thread-header"] h1');
      const pins = Array.from(document.querySelectorAll('[data-ui="panel-launcher-pin-btn"]')).filter(
        (el) => el.getBoundingClientRect().width > 0,
      );
      return { titleWidth: h1 ? Math.round(h1.getBoundingClientRect().width) : 0, panelPinCount: pins.length };
    })()`);
    assert.ok(
      phone390Header.titleWidth >= 140,
      `Expected phone-390 header title >= 140px, got ${phone390Header.titleWidth}`,
    );
    // A phone chat header has back, the title, and one ⋯ that holds the side panel.
    assert.equal(phone390Header.panelPinCount, 0);
    assert.equal(
      await browser.evaluate<boolean>(
        `document.querySelector('[data-ui="composer-toolbar"] [data-ui="composer-model-trigger"]') !== null &&
         document.querySelector('[data-ui="composer-body"][data-layout="expanded"]') !== null`,
      ),
      true,
      'phone-390 keeps the model picker in the composer, under a full-width prompt',
    );
    // A tap must open the menu and leave it open, not pick the item that lands under the finger.
    await browser.send('Emulation.setTouchEmulationEnabled', { enabled: true });
    await browser.tapSelector('button[aria-label="Add to prompt"]');
    await new Promise((r) => setTimeout(r, 400));
    assert.deepEqual(
      await browser.evaluate<{ menu: boolean; dialog: boolean }>(`({
        menu: document.querySelector('[data-slot="dropdown-menu-content"]') !== null,
        dialog: document.querySelector('dialog[open]') !== null,
      })`),
      { menu: true, dialog: false },
    );
    await browser.pressKey('Escape');
    await browser.send('Emulation.setTouchEmulationEnabled', { enabled: false });
    await browser.openSidePanel();
    await browser.waitFor(
      () => browser.evaluate<boolean>(`document.querySelector('[aria-label="Inspector"]') !== null`),
      { label: 'Side panel opens from the phone ⋯ menu' },
    );
    await browser.pressKey('Escape');
    await browser.waitFor(
      () => browser.evaluate<boolean>(`document.querySelector('dialog[data-slot="sheet"][open]') === null`),
      { label: 'Side panel closes again' },
    );

    // Mobile composer: real Enter keypress inserts a newline instead of submitting
    await browser.clickSelector('[aria-label="Prompt"]');
    await browser.send('Input.insertText', { text: 'first line' });
    await browser.send('Input.dispatchKeyEvent', {
      type: 'keyDown',
      key: 'Enter',
      code: 'Enter',
      windowsVirtualKeyCode: 13,
      nativeVirtualKeyCode: 13,
      text: '\r',
    });
    await browser.send('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: 'Enter',
      code: 'Enter',
      windowsVirtualKeyCode: 13,
      nativeVirtualKeyCode: 13,
    });
    await browser.send('Input.insertText', { text: 'second line' });
    const mobileDraft = await browser.evaluate<{ value: string; enterKeyHint: string }>(`(() => {
      const el = document.querySelector('[aria-label="Prompt"]');
      return el instanceof HTMLElement
        ? {
            value: el instanceof HTMLTextAreaElement ? el.value : (el.getAttribute('data-prompt-text') ?? ''),
            enterKeyHint: el.getAttribute('enterkeyhint') ?? '',
          }
        : { value: '', enterKeyHint: '' };
    })()`);
    assert.equal(mobileDraft.value, 'first line\nsecond line');
    assert.equal(mobileDraft.enterKeyHint, 'enter');
    await browser.fillSelector('[aria-label="Prompt"]', '');

    // iOS virtual keyboard simulation: offsetTop > 0 + shrunk visualViewport keeps shell + composer pinned cleanly
    const vvCheck = await browser.evaluate<{
      shellTop: number;
      shellBottom: number;
      composerBottom: number;
    }>(`(() => {
      const root = document.documentElement;
      const prevTop = root.style.getPropertyValue('--app-viewport-top');
      const prevHeight = root.style.getPropertyValue('--app-viewport-height');
      root.style.setProperty('--app-viewport-top', '240px');
      root.style.setProperty('--app-viewport-height', '400px');
      const shell = document.querySelector('[data-slot="app-shell"]');
      const composer = document.querySelector('section[aria-label="Message composer"]');
      const sr = shell ? shell.getBoundingClientRect() : null;
      const cr = composer ? composer.getBoundingClientRect() : null;
      root.style.setProperty('--app-viewport-top', prevTop || '0px');
      root.style.setProperty('--app-viewport-height', prevHeight || '844px');
      return {
        shellTop: sr ? Math.round(sr.top) : -1,
        shellBottom: sr ? Math.round(sr.bottom) : -1,
        composerBottom: cr ? Math.round(cr.bottom) : -1,
      };
    })()`);
    assert.equal(vvCheck.shellTop, 240);
    assert.equal(vvCheck.shellBottom, 640);
    assert.ok(vvCheck.composerBottom <= 640 && vvCheck.composerBottom > 400);

    // Mobile Conversations drawer: opening does not focus-ring "+ New chat", and row actions never overlap titles
    await openChatsDrawerFromConversation(browser);
    await browser.waitFor(() =>
      browser.evaluate<boolean>(
        `Boolean(document.querySelector('dialog[data-slot="sheet"][open] [data-session-id]'))`,
      ),
    );
    const drawerCheck = await browser.evaluate<{ focusedNewChat: boolean; overlappedRows: number }>(`(() => {
      const activeLabel = document.activeElement?.getAttribute('aria-label') ?? '';
      let overlappedRows = 0;
      for (const row of document.querySelectorAll('dialog[data-slot="sheet"][open] [data-session-id]')) {
        const titleSpan = row.querySelector('button span.truncate');
        const actionBtn = row.querySelector('button[aria-label^="Actions for "]');
        if (titleSpan && actionBtn) {
          const tr = titleSpan.getBoundingClientRect();
          const ar = actionBtn.getBoundingClientRect();
          if (tr.right > ar.left + 1) overlappedRows += 1;
        }
      }
      return { focusedNewChat: activeLabel === 'New conversation', overlappedRows };
    })()`);
    assert.equal(drawerCheck.focusedNewChat, false);
    assert.equal(drawerCheck.overlappedRows, 0);
    await browser.clickSelector('button[aria-label="Close conversations"]');
    await browser.waitFor(() =>
      browser.evaluate<boolean>(`!document.querySelector('dialog[data-slot="sheet"][open]')`),
    );

    // Send a prompt referencing a file link via markdown and verify inline FileChip stays compact (not 44px button bloat)
    await booted.call(
      `/api/sessions/${created.body.id}/prompt`,
      post({ text: 'See [packages/web/README.md](file:///workspace/packages/web/README.md) for setup.' }),
    );
    await browser.waitFor(() =>
      browser.evaluate<boolean>(
        `Boolean(document.querySelector('[data-block="text"] button[title^="Copy path:"]'))`,
      ),
    );
    const fileChipHeight = await browser.evaluate<number>(
      `Math.round(document.querySelector('[data-block="text"] button[title^="Copy path:"]').getBoundingClientRect().height)`,
    );
    assert.ok(
      fileChipHeight <= 28,
      `Expected inline FileChip height <= 28px on mobile, got ${fileChipHeight}`,
    );

    // Long unbroken URLs / @file mentions in user messages must wrap inside the bubble and never overflow off the left edge
    // The chip renders mid-turn, so settle the first turn before queueing the next prompt.
    await waitForState(booted, created.body.id, ['idle', 'done'], 20_000);
    const longPrompt = await booted.call(
      `/api/sessions/${created.body.id}/prompt`,
      post({
        text: 'Check https://example.com/org/group/sub-group/very-long-repository-name/-/merge_requests/1234567890/diffs#da682e14bceaa1234567890abcdef and @packages/web/src/client/thread/very/deeply/nested/path/transcript-view.tsx please.',
      }),
    );
    assert.equal(
      longPrompt.status,
      202,
      `long-URL prompt must be accepted, got ${longPrompt.status}: ${JSON.stringify(longPrompt.body)}`,
    );
    await browser.waitFor(
      async () => {
        const saved = await booted.call(`/api/sessions/${created.body.id}/messages`);
        return JSON.stringify(saved.body).includes('merge_requests/1234567890');
      },
      { timeoutMs: 20_000, label: 'long URL user message persisted' },
    );
    // Let the live SSE frame and React commit settle before measuring the bubble.
    await new Promise((resolve) => setTimeout(resolve, 500));
    const longMessageRendered = (): Promise<boolean> =>
      browser.evaluate<boolean>(
        `Array.from(document.querySelectorAll('[data-role="user"]')).some((el) => (el.textContent ?? '').includes('merge_requests/1234567890'))`,
      );
    try {
      await browser.waitFor(longMessageRendered, {
        timeoutMs: 8_000,
        label: 'long URL user message rendered live',
      });
    } catch {
      // A dropped SSE frame must not hide a server-persisted user turn.
      await browser.goto(`${booted.server.url}/?session=${encodeURIComponent(created.body.id)}`);
      await browser.waitFor(longMessageRendered, {
        timeoutMs: 8_000,
        label: 'long URL user message rendered after reload',
      });
    }
    const userBubbleBounds = await browser.evaluate<{
      leftClippedCount: number;
      rightOverflowCount: number;
      horizontalOverflowPx: number;
    }>(`(() => {
      const vw = window.innerWidth;
      const scroller = document.querySelector('[data-slot="transcript"]');
      let leftClippedCount = 0;
      let rightOverflowCount = 0;
      for (const row of document.querySelectorAll('[data-role="user"]')) {
        for (const el of row.querySelectorAll('.rounded-2xl, [data-block="text"]')) {
          const r = el.getBoundingClientRect();
          if (r.left < -1) leftClippedCount += 1;
          if (r.right > vw + 1) rightOverflowCount += 1;
        }
      }
      const horizontalOverflowPx = scroller ? scroller.scrollWidth - scroller.clientWidth : -1;
      return { leftClippedCount, rightOverflowCount, horizontalOverflowPx };
    })()`);
    assert.equal(userBubbleBounds.leftClippedCount, 0);
    assert.equal(userBubbleBounds.rightOverflowCount, 0);
    assert.ok(
      userBubbleBounds.horizontalOverflowPx <= 1,
      `Expected no horizontal transcript overflow, got ${userBubbleBounds.horizontalOverflowPx}px`,
    );

    // Jump to latest: create overflow, scroll away, verify tap lands at bottom even with queued inertia, and switching sessions resets pin
    const secondary = await createTestSession(booted, {
      adapterId: 'demo',
      cwd: workDir,
      title: 'Short Followup Session',
    });
    await booted.call(
      `/api/sessions/${created.body.id}/prompt`,
      post({
        text: Array.from(
          { length: 40 },
          (_, i) => `Line ${i + 1}: checking transcript overflow on mobile.`,
        ).join('\n\n'),
      }),
    );
    await browser.waitFor(() =>
      browser.evaluate<boolean>(`(() => {
        const el = document.querySelector('[data-slot="transcript"]');
        return Boolean(el && el.scrollHeight > el.clientHeight + 200);
      })()`),
    );
    await browser.evaluate(`(() => {
      const el = document.querySelector('[data-slot="transcript"]');
      el.scrollTop = 0;
      el.dispatchEvent(new Event('scroll'));
    })()`);
    await browser.waitFor(() =>
      browser.evaluate<boolean>(`(() => {
        const btn = Array.from(document.querySelectorAll('button')).find((b) =>
          (b.textContent ?? '').includes('Jump to latest'),
        );
        if (!btn) return false;
        const r = btn.getBoundingClientRect();
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return btn.contains(hit);
      })()`),
    );
    await browser.evaluate(`(() => {
      const el = document.querySelector('[data-slot="transcript"]');
      const btn = Array.from(document.querySelectorAll('button')).find((b) =>
        (b.textContent ?? '').includes('Jump to latest'),
      );
      btn.click();
      // Simulate a delayed WebKit momentum scroll tick fighting the synchronous jump.
      el.scrollTop = 40;
      el.dispatchEvent(new Event('scroll'));
    })()`);
    await browser.waitFor(() =>
      browser.evaluate<boolean>(`(() => {
        const el = document.querySelector('[data-slot="transcript"]');
        const btn = Array.from(document.querySelectorAll('button')).find((b) =>
          (b.textContent ?? '').includes('Jump to latest'),
        );
        const dist = el ? el.scrollHeight - el.scrollTop - el.clientHeight : 999;
        return !btn && dist <= 4;
      })()`),
    );

    // Slight upward scroll near the Copy button row (within PIN_THRESHOLD = 72px) must not snap back to bottom on inner resize
    await new Promise((r) => setTimeout(r, 80));
    await browser.evaluate(`(() => {
      const el = document.querySelector('[data-slot="transcript"]');
      const maxTop = el.scrollHeight - el.clientHeight;
      el.scrollTop = Math.max(0, maxTop - 45);
      el.dispatchEvent(new Event('scroll'));
      const spacer = document.createElement('div');
      spacer.style.height = '12px';
      spacer.dataset.testSpacer = '1';
      el.firstElementChild?.prepend(spacer);
    })()`);
    await new Promise((r) => setTimeout(r, 120));
    const nearBottomDistance = await browser.evaluate<number>(`(() => {
      const el = document.querySelector('[data-slot="transcript"]');
      el.firstElementChild?.querySelector('[data-test-spacer]')?.remove();
      return el ? el.scrollHeight - el.scrollTop - el.clientHeight : 0;
    })()`);
    assert.ok(
      nearBottomDistance >= 30,
      `Expected scrolling near Copy button not to snap back to bottom (distance=${nearBottomDistance}px)`,
    );

    // Switching from a scrolled-up session to a non-overflowing session never leaves Jump to latest stuck
    await new Promise((r) => setTimeout(r, 80));
    await browser.evaluate(`(() => {
      const el = document.querySelector('[data-slot="transcript"]');
      el.scrollTop = 0;
      el.dispatchEvent(new Event('scroll'));
    })()`);
    await browser.waitFor(() =>
      browser.evaluate<boolean>(
        `Boolean(Array.from(document.querySelectorAll('button')).find((b) => (b.textContent ?? '').includes('Jump to latest')))`,
      ),
    );
    await openChatsDrawerFromConversation(browser);
    await browser.waitFor(() =>
      browser.evaluate<boolean>(
        `Boolean(document.querySelector('dialog[data-slot="sheet"][open] [data-session-id]'))`,
      ),
    );
    await browser.clickSelector(
      `dialog[data-slot="sheet"][open] [data-session-id="${secondary.body.id}"] button`,
    );
    await browser.waitFor(() =>
      browser.evaluate<boolean>(`(() => {
        const sheetOpen = Boolean(document.querySelector('dialog[data-slot="sheet"][open]'));
        const el = document.querySelector('[data-slot="transcript"]');
        const btn = Array.from(document.querySelectorAll('button')).find((b) =>
          (b.textContent ?? '').includes('Jump to latest'),
        );
        return !sheetOpen && Boolean(el) && !btn;
      })()`),
    );
    await openChatsDrawerFromConversation(browser);
    await browser.waitFor(() =>
      browser.evaluate<boolean>(
        `Boolean(document.querySelector('dialog[data-slot="sheet"][open] [data-session-id]'))`,
      ),
    );
    await browser.clickSelector(
      `dialog[data-slot="sheet"][open] [data-session-id="${created.body.id}"] button`,
    );
    await browser.waitFor(() =>
      browser.evaluate<boolean>(
        `!document.querySelector('dialog[data-slot="sheet"][open]') && Boolean(document.querySelector('[data-block="text"] button[title^="Copy path:"]'))`,
      ),
    );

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

    // Open Inspector -> Files on phone-320, view source file, ensure gutter isn't bloated & touch mention visible
    await browser.ensureInspectorOpen();
    // The mounted sheet can still be in its off-screen enter transition. Wait
    // for a real visible surface before clicking any tab inside it.
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(`(() => {
          const sheet = document.querySelector('dialog[data-slot="sheet"][open]');
          const tab = sheet?.querySelector('[data-ui="inspector-tab"][data-panel-id="files"]');
          const rect = sheet?.getBoundingClientRect();
          return tab !== null && rect !== undefined && rect.top >= 0 && rect.bottom <= innerHeight + 1;
        })()`),
      { label: 'Compact inspector sheet finishes entering the viewport' },
    );
    await browser.clickSelector(
      'dialog[data-slot="sheet"][open] [data-ui="inspector-tab"][data-panel-id="files"]',
    );
    await browser
      .waitFor(
        () =>
          browser.evaluate<boolean>(
            `Boolean(document.querySelector('[data-ui="files-browser"] button[aria-label^="Mention "]'))`,
          ),
        { label: 'Files directory mention actions become visible' },
      )
      .catch(async (error) => {
        const state = await browser.evaluate<unknown>(`(() => ({
        inspectors: [...document.querySelectorAll('[aria-label="Inspector"]')].map((panel) => ({ tag:panel.tagName, open:panel.hasAttribute('open'), text:panel.textContent?.slice(0, 2400) })),
        tabs: [...document.querySelectorAll('[role="tab"]')].map((tab) => ({ selected:tab.getAttribute('aria-selected'), state:tab.getAttribute('data-state'), text:tab.textContent })),
        fileButtons: [...document.querySelectorAll('[data-ui="files-browser"] button')].map((button) => button.getAttribute('aria-label') || button.textContent),
        bodyEnd:document.body.innerText.slice(-800),
      }))()`);
        throw new Error(`${error instanceof Error ? error.message : String(error)} ${JSON.stringify(state)}`);
      });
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
        `(document.querySelector('[data-ui="composer-input"]')?.textContent ?? '').includes('README.md')`,
      ),
    );
    await browser.clickSelector('button[aria-label="Back to files"]');

    await browser.clickButtonByText('src', { rootSelector: '[data-ui="files-browser"]' });
    await browser.clickButtonByText('long.ts', { rootSelector: '[data-ui="files-browser"]' });
    await browser.waitFor(() =>
      browser.evaluate<boolean>(`Boolean(document.querySelector('[data-ui="code-preview-scroll"]'))`),
    );
    await assertClean('phone-320 files code preview');

    // Code gutter tap + small scroll preserves SelectionMentionPill and adds line mention on mobile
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
        `(document.querySelector('[data-ui="composer-input"]')?.textContent ?? '').includes('long.ts:2')`,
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
    await browser.clickSelector('[data-ui="conversation-actions-trigger"]');
    await new Promise((r) => setTimeout(r, 80));
    await assertClean('phone-landscape actions menu');
    await browser.pressKey('Escape');

    // Narrow desktop at 1040px: the wide inspector takes the sidebar's space
    await browser.send('Emulation.setDeviceMetricsOverride', {
      width: 1040,
      height: 800,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await new Promise((r) => setTimeout(r, 100));
    await browser.clickSelector('button[aria-label="Show inspector"]');
    await browser.waitFor(() =>
      browser.evaluate<boolean>(
        `Boolean(document.querySelector('[data-ui="inspector-tab"][data-panel-id="git"]'))`,
      ),
    );
    await browser.clickSelector('[data-ui="inspector-tab"][data-panel-id="git"]');
    await browser.waitFor(() =>
      browser.evaluate<boolean>(`Boolean(document.querySelector('[data-ui="git-panel"]'))`),
    );
    await assertClean('tight-desktop-1040 git split');

    // Gallery at phone-390 (390x844): verify form primitives stay compact (~36px, not 44px) while inputs keep >= 16px
    await browser.send('Emulation.setDeviceMetricsOverride', {
      width: 390,
      height: 844,
      deviceScaleFactor: 2,
      mobile: true,
    });
    await browser.goto(`${booted.server.url}/__ui-gallery`);
    await browser.waitFor(
      () => browser.evaluate<boolean>(`document.getElementById('gallery-input-default') !== null`),
      { label: 'Gallery inputs mounted' },
    );
    await assertClean('gallery phone-390');
    const mobileFormMetrics = await browser.evaluate<{
      inputHeight: number;
      inputFont: number;
      selectHeight: number;
      selectFont: number;
      textareaFont: number;
      tabHeight: number;
      searchHeight: number;
      searchFont: number;
    }>(`(() => {
      const input = document.getElementById('gallery-input-default');
      const select = document.getElementById('gallery-select');
      const textarea = document.getElementById('gallery-textarea');
      const tab = document.querySelector('[data-slot="tabs-trigger"]');
      const search = document.querySelector('input[aria-label="Filter gallery"]');
      return {
        inputHeight: input ? Math.round(input.getBoundingClientRect().height) : 0,
        inputFont: input ? parseFloat(getComputedStyle(input).fontSize) : 0,
        selectHeight: select ? Math.round(select.getBoundingClientRect().height) : 0,
        selectFont: select ? parseFloat(getComputedStyle(select).fontSize) : 0,
        textareaFont: textarea ? parseFloat(getComputedStyle(textarea).fontSize) : 0,
        tabHeight: tab ? Math.round(tab.getBoundingClientRect().height) : 0,
        searchHeight: search ? Math.round(search.getBoundingClientRect().height) : 0,
        searchFont: search ? parseFloat(getComputedStyle(search).fontSize) : 0,
      };
    })()`);
    assert.ok(
      mobileFormMetrics.inputHeight > 0 && mobileFormMetrics.inputHeight <= 38,
      `Expected mobile Input height <= 38px, got ${mobileFormMetrics.inputHeight}`,
    );
    assert.ok(
      mobileFormMetrics.selectHeight > 0 && mobileFormMetrics.selectHeight <= 38,
      `Expected mobile Select height <= 38px, got ${mobileFormMetrics.selectHeight}`,
    );
    assert.ok(
      mobileFormMetrics.tabHeight > 0 && mobileFormMetrics.tabHeight <= 36,
      `Expected mobile TabsTrigger height <= 36px, got ${mobileFormMetrics.tabHeight}`,
    );
    assert.ok(
      mobileFormMetrics.searchHeight > 0 && mobileFormMetrics.searchHeight <= 38,
      `Expected mobile SearchInput height <= 38px, got ${mobileFormMetrics.searchHeight}`,
    );
    assert.ok(
      mobileFormMetrics.inputFont >= 15.5,
      `Expected mobile Input font >= 16px, got ${mobileFormMetrics.inputFont}`,
    );
    assert.ok(
      mobileFormMetrics.textareaFont >= 15.5,
      `Expected mobile Textarea font >= 16px, got ${mobileFormMetrics.textareaFont}`,
    );
    assert.ok(
      mobileFormMetrics.searchFont >= 15.5,
      `Expected mobile SearchInput font >= 16px, got ${mobileFormMetrics.searchFont}`,
    );
    assert.ok(
      mobileFormMetrics.selectFont <= 14.5,
      `Expected mobile Select font <= 14.5px, got ${mobileFormMetrics.selectFont}`,
    );

    // Verify mobile button type scale: size="xs" must remain smaller than size="default"
    const buttonScale = await browser.evaluate<{ xsFont: number; defaultFont: number }>(`(() => {
      const buttons = [...document.querySelectorAll('[data-slot="button"]')];
      const xsBtn = buttons.find((b) => b.className.includes('h-7'));
      const defaultBtn = buttons.find((b) => b.className.includes('h-9'));
      return {
        xsFont: xsBtn ? parseFloat(getComputedStyle(xsBtn).fontSize) : 0,
        defaultFont: defaultBtn ? parseFloat(getComputedStyle(defaultBtn).fontSize) : 0,
      };
    })()`);
    assert.ok(
      buttonScale.xsFont > 0 && buttonScale.defaultFont > 0 && buttonScale.xsFont < buttonScale.defaultFont,
      `Expected mobile xs button font (${buttonScale.xsFont}px) < default button font (${buttonScale.defaultFont}px)`,
    );

    // Gallery at phone-landscape (667x375)
    await browser.send('Emulation.setDeviceMetricsOverride', {
      width: 667,
      height: 375,
      deviceScaleFactor: 1,
      mobile: true,
    });
    await new Promise((r) => setTimeout(r, 80));
    await assertClean('gallery phone-landscape');

    assert.deepEqual(browser.errors, []);
  } finally {
    await browser.close();
    await booted.dispose();
    await rm(workDir, { recursive: true, force: true });
  }
});

test('buttonVariants include >=44px coarse hit-area insets on every size variant', () => {
  for (const size of ['default', 'sm', 'xs', 'lg', 'icon', 'icon-sm'] as const) {
    const classes = buttonVariants({ size });
    assert.match(classes, /coarse:before:-inset/, `Expected coarse:before:-inset* on size="${size}"`);
  }
});

test('composer overlays are out of document flow and previewer scroll roots guard against swipe', async () => {
  const composerSrc = await readFile(new URL('../src/client/composer/composer.tsx', import.meta.url), 'utf8');
  assert.ok(
    composerSrc.includes('absolute inset-x-0 bottom-full'),
    'Expected composer overlays wrapper to use absolute bottom-full positioning',
  );

  for (const previewer of [
    'archive-preview.tsx',
    'binary-preview.tsx',
    'csv-preview.tsx',
    'image-preview.tsx',
    'markdown-preview.tsx',
    'pdf-preview-lazy.tsx',
    'visual-source-preview.tsx',
  ]) {
    const src = await readFile(
      new URL(`../src/client/files/previewers/${previewer}`, import.meta.url),
      'utf8',
    );
    assert.ok(src.includes('data-no-swipe="true"'), `Expected data-no-swipe="true" in ${previewer}`);
    assert.ok(src.includes('overscroll-x-contain'), `Expected overscroll-x-contain in ${previewer}`);
  }
});
