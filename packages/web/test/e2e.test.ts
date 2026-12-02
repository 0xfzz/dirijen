/**
 * End-to-end browser tests running headless Chromium against a real booted
 * `@dirijen/web` server and real compiled React client (`public/app.js`).
 */

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import type { ExecAdapterSpec } from '@dirijen/exec';
import { BrowserPage, findChromiumBinary } from './e2e-browser.ts';
import { demoSpec } from './fixtures/spec.ts';
import { boot } from './helpers.ts';

const execFileAsync = promisify(execFile);

function e2eSpec(opts: { noPermission?: boolean } = {}): ExecAdapterSpec {
  return {
    ...demoSpec({ fast: true, noPermission: opts.noPermission ?? false }),
    models: {
      known: [
        { id: 'claude-sonnet-4-6', name: 'Sonnet 4.6' },
        { id: 'claude-opus-4-6', name: 'Opus 4.6' },
        { id: 'gpt-5-codex', name: 'GPT-5 Codex' },
        { id: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro' },
      ],
    },
  };
}

const headerTitleExpr = `(document.querySelector('button[title="Click to rename conversation"]')?.innerText?.trim() ?? '')`;

test('browser e2e: new session does not inherit previous session title & realtime turn completes cleanly', async (t) => {
  const binary = findChromiumBinary();
  if (binary === null) {
    if (process.env.DIRIJEN_REQUIRE_E2E === '1') {
      assert.fail('No Chromium binary found while DIRIJEN_REQUIRE_E2E=1');
    }
    t.skip('No Chromium binary installed locally');
    return;
  }

  const booted = await boot({
    wrappers: { adapters: [], adapterSpecs: [] },
    spec: e2eSpec({ noPermission: false }),
  });
  const browser = await BrowserPage.launch(binary);

  try {
    await browser.goto(booted.server.url);

    // Create Session A with no explicit title.
    await browser.clickSelector('button[aria-label="New conversation"]');
    await browser.clickButtonByText('Create conversation');

    // Submit a prompt in Session A; wait for realtime permission card & approve it live.
    await browser.fillSelector('textarea[aria-label="Prompt"]', 'Refactor telemetry pipeline');
    await browser.clickSelector('button[aria-label="Send prompt"]');

    await browser.waitFor(
      () => browser.evaluate<boolean>(`document.body.innerText.includes('Run a command?')`),
      { label: 'live permission card to appear without page reload' },
    );
    await browser.clickButtonByText('Allow once');

    await browser.waitFor(
      () => browser.evaluate<boolean>(`document.body.innerText.includes('The tree has 42 TypeScript files')`),
      { timeoutMs: 8_000, label: 'streamed final reply after permission approval' },
    );

    // Header and sidebar must show Session A's derived title.
    const titleA = await browser.waitFor(
      () =>
        browser
          .evaluate<string>(`${headerTitleExpr}`)
          .then((val) => (val === 'Refactor telemetry pipeline' ? val : false)),
      { label: 'Session A derived header title' },
    );
    assert.equal(titleA, 'Refactor telemetry pipeline');

    // Now create Session B immediately while Session A is selected.
    await browser.clickSelector('button[aria-label="New conversation"]');
    await browser.clickButtonByText('Create conversation');

    // Wait until the active header displays Session B's clean fallback title, never Session A's title.
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `document.querySelector('[aria-label="Prompt"]') !== null && ${headerTitleExpr} === 'Untitled conversation'`,
        ),
      { label: 'Session B header to start as Untitled conversation' },
    );

    // Ensure Session B never leaked Session A's messages or poisoned localStorage title cache.
    const stateCheck = await browser.evaluate<{
      headerTitle: string;
      bodyText: string;
      storedTitles: Record<string, string>;
      sessionCount: number;
    }>(`(() => {
      let stored = {};
      try {
        stored = JSON.parse(window.localStorage.getItem('dirijen:session-titles:v1') || '{}');
      } catch {}
      return {
        headerTitle: ${headerTitleExpr},
        bodyText: document.body.innerText,
        storedTitles: stored,
        sessionCount: document.querySelectorAll('aside button').length,
      };
    })()`);

    assert.equal(stateCheck.headerTitle, 'Untitled conversation');
    assert.ok(
      !stateCheck.bodyText.includes('The tree has 42 TypeScript files'),
      'Session B should not render Session A transcript',
    );
    assert.equal(
      Object.values(stateCheck.storedTitles).filter((v) => v === 'Refactor telemetry pipeline').length,
      1,
      'only Session A should cache "Refactor telemetry pipeline"',
    );

    // Verify abandoning a drafted title in NewSessionDialog does not leak to the next dialog open.
    await browser.clickSelector('button[aria-label="New conversation"]');
    await browser.fillSelector('#new-session-title', 'Discarded draft title');
    await browser.clickButtonByText('Cancel');
    await browser.waitFor(() => browser.evaluate<boolean>(`document.querySelector('dialog') === null`), {
      label: 'NewSessionDialog closed after Cancel',
    });
    await browser.clickSelector('button[aria-label="New conversation"]');
    await browser.waitFor(
      () => browser.evaluate<boolean>(`document.querySelector('#new-session-title') !== null`),
      { label: 'NewSessionDialog reopened' },
    );
    const reopenedTitle = await browser.evaluate<string>(
      `document.querySelector('#new-session-title')?.value ?? 'missing'`,
    );
    assert.equal(reopenedTitle, '');

    assert.deepEqual(browser.errors, []);
  } finally {
    await browser.close();
    await booted.dispose();
  }
});

test('browser e2e: model picker can search catalogue and select custom model id in dialog and composer', async (t) => {
  const binary = findChromiumBinary();
  if (binary === null) {
    if (process.env.DIRIJEN_REQUIRE_E2E === '1') {
      assert.fail('No Chromium binary found while DIRIJEN_REQUIRE_E2E=1');
    }
    t.skip('No Chromium binary installed locally');
    return;
  }

  const booted = await boot({
    wrappers: { adapters: [], adapterSpecs: [] },
    spec: e2eSpec({ noPermission: true }),
  });
  const browser = await BrowserPage.launch(binary);

  try {
    await browser.goto(booted.server.url);

    // 1. Search and pick a model inside NewSessionDialog (native top-layer <dialog>).
    await browser.clickSelector('button[aria-label="New conversation"]');
    await browser.clickSelector('#new-session-model');

    await browser.fillSelector('dialog input[aria-label="Search models"]', 'gemini');
    const filteredInDialog = await browser.evaluate<string>(
      `document.querySelector('dialog')?.innerText ?? ''`,
    );
    assert.ok(filteredInDialog.includes('Gemini 2.5 Pro'), 'matching model should be visible');
    assert.ok(!filteredInDialog.includes('Opus 4.6'), 'non-matching models should be filtered out');

    await browser.clickButtonByText('Gemini 2.5 Pro', { rootSelector: 'dialog' });
    const selectedLabel = await browser.evaluate<string>(
      `document.querySelector('#new-session-model')?.innerText?.trim() ?? ''`,
    );
    assert.equal(selectedLabel, 'Gemini 2.5 Pro');

    await browser.clickButtonByText('Create conversation');

    // 2. Search and switch model from the composer ModelChip popover.
    await browser.waitFor(
      () => browser.evaluate<boolean>(`document.body.innerText.includes('gemini-2.5-pro')`),
      { label: 'ModelChip displaying selected session model' },
    );

    await browser.clickButtonByText('gemini-2.5-pro');
    await browser.fillSelector('[data-slot="popover-content"] input[aria-label="Search models"]', 'opus');

    const filteredInPopover = await browser.evaluate<string>(
      `document.querySelector('[data-slot="popover-content"]')?.innerText ?? ''`,
    );
    assert.ok(filteredInPopover.includes('Opus 4.6'), 'matching model in popover should be shown');
    assert.ok(!filteredInPopover.includes('GPT-5 Codex'), 'non-matching models in popover should be hidden');

    // Enter selects the unique filtered match.
    await browser.pressKey('Enter');
    await browser.waitFor(
      () => browser.evaluate<boolean>(`document.body.innerText.includes('claude-opus-4-6')`),
      { label: 'ModelChip updated via search Enter shortcut' },
    );

    // 3. Typing an unlisted model id offers one-click custom selection.
    await browser.clickButtonByText('claude-opus-4-6');
    await browser.fillSelector(
      '[data-slot="popover-content"] input[aria-label="Search models"]',
      'custom-fast-model',
    );
    await browser.clickButtonByText('custom-fast-model', { rootSelector: '[data-slot="popover-content"]' });

    await browser.waitFor(
      () => browser.evaluate<boolean>(`document.body.innerText.includes('custom-fast-model')`),
      { label: 'ModelChip updated to typed custom model id' },
    );

    assert.deepEqual(browser.errors, []);
  } finally {
    await browser.close();
    await booted.dispose();
  }
});

test('browser e2e: inspector right panel Logs tab streams live core runtime logs and core events', async (t) => {
  const binary = findChromiumBinary();
  if (binary === null) {
    if (process.env.DIRIJEN_REQUIRE_E2E === '1') {
      assert.fail('No Chromium binary found while DIRIJEN_REQUIRE_E2E=1');
    }
    t.skip('No Chromium binary installed locally');
    return;
  }

  const booted = await boot({
    wrappers: { adapters: [], adapterSpecs: [] },
    spec: e2eSpec({ noPermission: false }),
  });
  const browser = await BrowserPage.launch(binary);

  try {
    await browser.goto(booted.server.url);

    // Open the right-side Inspector directly to its Logs view via the top-bar ⋯ launcher menu.
    await browser.clickSelector('button[aria-label="More panels"]');
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `document.querySelector('[data-ui="panel-launcher-open"][data-panel-id="logs"]') !== null`,
        ),
      { label: 'Logs item rendered in ⋯ panels menu' },
    );
    await browser.clickSelector('[data-ui="panel-launcher-open"][data-panel-id="logs"]');
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `document.querySelector('aside[aria-label="Inspector"]')?.innerText?.includes('dirijen web listening') ?? false`,
        ),
      { label: 'startup web log inside right Inspector Logs panel' },
    );

    // Emit a live core diagnostic log while the panel is open and verify SSE streams it live.
    process.stderr.write('[dirijen:warn] {"msg":"live e2e core warning","component":"test"}\n');
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `document.querySelector('aside[aria-label="Inspector"]')?.innerText?.includes('live e2e core warning') ?? false`,
        ),
      { label: 'live core log streamed over SSE into Inspector panel' },
    );

    // Switch to Core events while keeping the side panel open, then create a session and watch session.created stream live.
    await browser.clickButtonByText('Core events', { rootSelector: 'aside[aria-label="Inspector"]' });
    await browser.clickSelector('button[aria-label="New conversation"]');
    await browser.clickButtonByText('Create conversation');
    await browser.waitFor(
      () => browser.evaluate<boolean>(`document.querySelector('textarea[aria-label="Prompt"]') !== null`),
      { label: 'created session composer ready' },
    );

    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `document.querySelector('aside[aria-label="Inspector"]')?.innerText?.includes('session.created') ?? false`,
        ),
      { label: 'core event log streaming session.created live inside Inspector panel' },
    );

    assert.deepEqual(browser.errors, []);
  } finally {
    await browser.close();
    await booted.dispose();
  }
});

test('browser e2e: component gallery covers all primitives and accessibility landmarks are present', async (t) => {
  const binary = findChromiumBinary();
  if (binary === null) {
    if (process.env.DIRIJEN_REQUIRE_E2E === '1') {
      assert.fail('No Chromium binary found while DIRIJEN_REQUIRE_E2E=1');
    }
    t.skip('No Chromium binary installed locally');
    return;
  }

  const booted = await boot({
    wrappers: { adapters: [], adapterSpecs: [] },
    spec: e2eSpec({ noPermission: false }),
  });
  const browser = await BrowserPage.launch(binary);

  try {
    await browser.goto(`${booted.server.url}/__ui-gallery`);
    await browser.waitFor(
      () => browser.evaluate<boolean>(`document.querySelector('[data-slot="ui-gallery"]') !== null`),
      { label: 'UI Component Gallery root rendered' },
    );

    await browser.clickButtonByText('Open Popover');
    await browser.waitFor(
      () => browser.evaluate<boolean>(`document.querySelector('[data-slot="popover-content"]') !== null`),
      { label: 'Gallery Popover open' },
    );
    await browser.clickButtonByText('Close');

    await browser.clickButtonByText('Trigger success toast');
    await browser.waitFor(
      () => browser.evaluate<boolean>(`document.body.innerText.includes('Triggered success toast')`),
      { label: 'Gallery Toast rendered' },
    );

    assert.equal(await browser.evaluate<string>(`document.title`), 'UI Component Gallery · Dirijen');
    await browser.evaluate(
      `document.querySelector('[data-slot="segmented-control"] [role="radio"]')?.focus()`,
    );
    await browser.pressKey('ArrowRight');
    const selectedRadio = await browser.evaluate<string>(
      `document.querySelector('[data-slot="segmented-control"] [role="radio"][aria-checked="true"]')?.textContent?.trim() ?? ''`,
    );
    assert.notEqual(selectedRadio, '');

    await browser.evaluate(`document.querySelector('[data-slot="tabs-list"] [role="tab"]')?.focus()`);
    await browser.pressKey('ArrowRight');
    const selectedTab = await browser.evaluate<string>(
      `document.querySelector('[data-slot="tabs-list"] [role="tab"][aria-selected="true"]')?.textContent?.trim() ?? ''`,
    );
    assert.equal(selectedTab, 'Foundations');

    await browser.clickButtonByText('Back to workspace');
    await browser.waitFor(
      () => browser.evaluate<boolean>(`document.querySelector('[data-slot="ui-gallery"]') === null`),
      { label: 'Return from Gallery back to workspace shell' },
    );

    const a11yLandmarks = await browser.evaluate<boolean>(`
      document.querySelector('main#main-content') !== null &&
      document.querySelector('aside[aria-label="Conversations"]') !== null &&
      document.querySelector('nav[aria-label="Conversation history"]') !== null &&
      document.querySelector('a[href="#main-content"]') !== null &&
      document.querySelector('h1') !== null &&
      document.querySelector('output[aria-live="polite"]') !== null
    `);
    assert.ok(
      a11yLandmarks,
      'workspace must render main, aside, nav, h1, skip link, and polite status region',
    );

    assert.deepEqual(browser.errors, []);
  } finally {
    await browser.close();
    await booted.dispose();
  }
});

test('browser e2e: multi-folder workspace and git worktree subworkspaces group cleanly in sidebar', async (t) => {
  const binary = findChromiumBinary();
  if (binary === null) {
    if (process.env.DIRIJEN_REQUIRE_E2E === '1') {
      assert.fail('No Chromium binary found while DIRIJEN_REQUIRE_E2E=1');
    }
    t.skip('No Chromium binary installed locally');
    return;
  }

  const root = await mkdtemp(join(tmpdir(), 'dirijen-e2e-ws-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const mainDir = await mkdtemp(join(root, 'core-repo-'));
  const worktreeDir = join(root, 'core-wt');
  const docsDir = await mkdtemp(join(root, 'docs-repo-'));
  await execFileAsync('git', ['init', '-b', 'main', mainDir]);
  await execFileAsync('git', ['-C', mainDir, 'config', 'user.email', 'test@example.com']);
  await execFileAsync('git', ['-C', mainDir, 'config', 'user.name', 'Test User']);
  await writeFile(join(mainDir, 'README.md'), 'workspace\n', 'utf8');
  await execFileAsync('git', ['-C', mainDir, 'add', 'README.md']);
  await execFileAsync('git', ['-C', mainDir, 'commit', '-m', 'init']);
  await execFileAsync('git', ['-C', mainDir, 'worktree', 'add', '-b', 'feat/e2e', worktreeDir]);

  const realMain = await realpath(mainDir);
  const realDocs = await realpath(docsDir);
  const booted = await boot({
    wrappers: { adapters: [], adapterSpecs: [] },
    spec: e2eSpec({ noPermission: true }),
  });
  const browser = await BrowserPage.launch(binary);

  try {
    await browser.goto(booted.server.url);
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(`document.querySelector('button[aria-label="New workspace"]') !== null`),
      { label: 'New workspace button visible' },
    );

    await browser.clickSelector('button[aria-label="New workspace"]');
    await browser.fillSelector('#workspace-name', 'Platform');
    await browser.clickButtonByText('Browse', { rootSelector: 'dialog', exact: true });
    await browser.waitFor(
      () => browser.evaluate<boolean>(`document.querySelector('[data-slot="folder-browser"]') !== null`),
      { label: 'FolderBrowser opened inside WorkspaceDialog' },
    );
    await browser.fillSelector('#workspace-add-folder', realMain);
    await browser.clickButtonByText('Add', { rootSelector: 'dialog', exact: true });
    await browser.fillSelector('#workspace-add-folder', realDocs);
    await browser.clickButtonByText('Create workspace', { exact: true });

    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `document.querySelector('button[aria-label="Platform folder filter"]') !== null`,
        ),
      { label: 'Multi-folder workspace and git worktree filter dropdown rendered in sidebar' },
    );

    // Open the custom dropdown for Platform, verify worktree + extra folder items render, then pick feat/e2e.
    await browser.clickSelector('button[aria-label="Platform folder filter"]');
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(`(() => {
          const menu = document.querySelector('[data-slot="select-content"]');
          const text = menu?.textContent ?? '';
          return text.includes('feat/e2e') && text.includes(${JSON.stringify(basename(realDocs))});
        })()`),
      { label: 'Custom Select listbox displays workspace folders and git worktrees' },
    );
    await browser.clickButtonByText('feat/e2e', { rootSelector: '[data-slot="select-content"]' });
    await browser.clickSelector('button[aria-label="New chat in feat/e2e"]');
    await browser.fillSelector('#new-session-title', 'Worktree feature work');
    await browser.clickButtonByText('Create conversation', { exact: true });

    await browser.waitFor(() => browser.evaluate<boolean>(`${headerTitleExpr} === 'Worktree feature work'`), {
      label: 'Session created inside git worktree subworkspace',
    });

    // Open Inspector Overview and confirm Worktree fact is shown.
    await browser.clickSelector('button[aria-label="Show inspector"]');
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `document.querySelector('aside[aria-label="Inspector"]')?.innerText.includes('feat/e2e') ?? false`,
        ),
      { label: 'Inspector displays git worktree subworkspace' },
    );

    assert.deepEqual(browser.errors, []);
  } finally {
    await browser.close();
    await booted.dispose();
  }
});

test('browser e2e: attach image in composer, preview card, send, view lightbox & persist across reload', async (t) => {
  const binary = findChromiumBinary();
  if (binary === null) {
    if (process.env.DIRIJEN_REQUIRE_E2E === '1') {
      assert.fail('No Chromium binary found while DIRIJEN_REQUIRE_E2E=1');
    }
    t.skip('No Chromium binary installed locally');
    return;
  }

  const base = e2eSpec({ noPermission: true });
  const attachSpec: ExecAdapterSpec = {
    ...base,
    launch: {
      ...base.launch,
      attach: { flag: '--image', repeat: true },
    },
  };

  const booted = await boot({
    wrappers: { adapters: [], adapterSpecs: [] },
    spec: attachSpec,
  });
  const browser = await BrowserPage.launch(binary);

  try {
    await browser.goto(booted.server.url);
    await browser.clickSelector('button[aria-label="New conversation"]');
    await browser.clickButtonByText('Create conversation');

    // Attach menu item inside the + dropdown is enabled for image-capable adapters.
    await browser.clickSelector('button[aria-label="Add to prompt"]');
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(`(() => {
          const item = Array.from(document.querySelectorAll('[role="menuitem"]'))
            .find((el) => (el.textContent ?? '').includes('Attach files or images'));
          return item !== undefined && item.getAttribute('aria-disabled') !== 'true';
        })()`),
      { label: 'Attach menu item enabled in + dropdown' },
    );
    await browser.pressKey('Escape');

    // Stage a real PNG via the hidden file input inside the composer.
    await browser.evaluate(`(() => {
      const b64 = 'iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAYAAACp8Z5+AAAAD0lEQVR42mP8z8BQz0AEAAMBAgJ6aU2XAAAAAElFTkSuQmCC';
      const raw = atob(b64);
      const bytes = new Uint8Array(raw.length);
      for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
      const file = new File([bytes], 'wireframe-mock.png', { type: 'image/png' });
      const input = document.querySelector('section[aria-label="Message composer"] input[type="file"]');
      if (!(input instanceof HTMLInputElement)) throw new Error('missing composer file input');
      const dt = new DataTransfer();
      dt.items.add(file);
      Object.defineProperty(input, 'files', { value: dt.files, configurable: true });
      input.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);

    // Wait for composer preview card & upload completion (spinner gone, Send button enabled).
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(`(() => {
          const strip = document.querySelector('[data-slot="attachment-strip"][data-variant="composer"]');
          const sendBtn = document.querySelector('button[aria-label="Send prompt"]');
          return (
            strip !== null &&
            strip.querySelector('img[alt="wireframe-mock.png"]') !== null &&
            sendBtn !== null &&
            !sendBtn.hasAttribute('disabled')
          );
        })()`),
      { label: 'Composer shows uploaded image preview and enables send' },
    );

    await browser.fillSelector('textarea[aria-label="Prompt"]', 'Review this mockup');
    await browser.clickSelector('button[aria-label="Send prompt"]');

    // Wait for transcript strip and loaded image in user message bubble, plus reply.
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(`(() => {
          const img = document.querySelector('[data-slot="attachment-strip"][data-variant="transcript"] img[alt="wireframe-mock.png"]');
          return (
            img instanceof HTMLImageElement &&
            img.complete &&
            img.naturalWidth > 0 &&
            document.body.innerText.includes('Review this mockup') &&
            document.body.innerText.includes('The tree has 42 TypeScript files')
          );
        })()`),
      { timeoutMs: 8_000, label: 'User attachment image rendered cleanly in transcript with reply' },
    );

    // Click thumbnail to open the Lightbox Dialog, verify filename badge, and close.
    await browser.clickSelector(
      '[data-slot="attachment-strip"][data-variant="transcript"] button[aria-label="Preview wireframe-mock.png"]',
    );
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(`(() => {
          const dlg = document.querySelector('dialog[open]');
          return dlg !== null && (dlg.textContent ?? '').includes('wireframe-mock.png');
        })()`),
      { label: 'Attachment lightbox opens on image click' },
    );
    await browser.clickSelector('dialog[open] button[data-slot="dialog-close"]');

    // Reload the session URL and verify the attached image persists in the transcript.
    const currentUrl = await browser.evaluate<string>('window.location.href');
    await browser.goto(currentUrl);
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(`(() => {
          const img = document.querySelector('[data-slot="attachment-strip"][data-variant="transcript"] img[alt="wireframe-mock.png"]');
          return img instanceof HTMLImageElement && img.complete && img.naturalWidth > 0;
        })()`),
      { timeoutMs: 8_000, label: 'User attachment persists across full page reload' },
    );

    assert.deepEqual(browser.errors, []);
  } finally {
    await browser.close();
    await booted.dispose();
  }
});

test('browser e2e: @ mention picker searches workspace files, inserts mention, and styles badge in transcript', async (t) => {
  const binary = findChromiumBinary();
  if (binary === null) {
    if (process.env.DIRIJEN_REQUIRE_E2E === '1') {
      assert.fail('No Chromium binary found while DIRIJEN_REQUIRE_E2E=1');
    }
    t.skip('No Chromium binary installed locally');
    return;
  }

  const projectDir = await mkdtemp(join(tmpdir(), 'dirijen-e2e-mention-'));
  t.after(() => rm(projectDir, { recursive: true, force: true }));
  await mkdir(join(projectDir, 'src', 'client'), { recursive: true });
  await writeFile(join(projectDir, 'README.md'), '# Demo repo\n', 'utf8');
  await writeFile(join(projectDir, 'src', 'client', 'composer-demo.tsx'), 'export const demo = 1;\n', 'utf8');

  const booted = await boot({
    wrappers: { adapters: [], adapterSpecs: [] },
    spec: e2eSpec({ noPermission: true }),
  });
  const browser = await BrowserPage.launch(binary);

  try {
    await browser.goto(booted.server.url);
    await browser.clickSelector('button[aria-label="New conversation"]');
    await browser.fillSelector('#new-session-cwd', projectDir);
    await browser.clickButtonByText('Create conversation');

    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(`document.querySelector('button[aria-label="Add to prompt"]') !== null`),
      { label: 'Composer + menu button visible' },
    );

    // Open + dropdown and click "Mention file" to insert `@`, focus the textarea, and open the file list.
    await browser.clickSelector('button[aria-label="Add to prompt"]');
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(`(() => {
          const items = document.querySelectorAll('[role="menuitem"]');
          return Array.from(items).some((el) => (el.textContent ?? '').includes('Mention file'));
        })()`),
      { label: 'Mention file item rendered in + dropdown' },
    );
    await browser.clickSelector('[data-slot="dropdown-menu-content"] [role="menuitem"]:nth-of-type(2)');
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(`(() => {
          const menu = document.querySelector('[role="listbox"][aria-label="Workspace files"]');
          const ta = document.querySelector('textarea[aria-label="Prompt"]');
          return menu !== null && (menu.textContent ?? '').includes('README.md') && document.activeElement === ta;
        })()`),
      { label: 'Workspace files listbox opens cleanly from + Mention file action' },
    );

    // Filter down with `@demo` and verify nested file appears.
    await browser.fillSelector('textarea[aria-label="Prompt"]', 'Inspect @demo');
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(`(() => {
          const menu = document.querySelector('[role="listbox"][aria-label="Workspace files"]');
          const text = menu?.textContent ?? '';
          return (
            menu?.getAttribute('data-query') === 'demo' &&
            text.includes('composer-demo.tsx') &&
            text.includes('src/client') &&
            !text.includes('README.md')
          );
        })()`),
      { label: 'Mention menu filters workspace files by query' },
    );

    // Click the filtered option via real mouse click and confirm `@src/client/composer-demo.tsx` is inserted.
    await browser.clickSelector('[role="listbox"][aria-label="Workspace files"] [role="option"]');

    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(`(() => {
          const ta = document.querySelector('textarea[aria-label="Prompt"]');
          return ta instanceof HTMLTextAreaElement && ta.value.includes('@src/client/composer-demo.tsx');
        })()`),
      { label: 'Selected file path inserted cleanly at cursor' },
    );

    await browser.clickSelector('button[aria-label="Send prompt"]');
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(`(() => {
          const chip = document.querySelector('[data-file-mention="src/client/composer-demo.tsx"]');
          return chip !== null && document.body.innerText.includes('The tree has 42 TypeScript files');
        })()`),
      { timeoutMs: 8_000, label: 'Sent file mention renders as styled pill in transcript' },
    );

    assert.deepEqual(browser.errors, []);
  } finally {
    await browser.close();
    await booted.dispose();
  }
});
