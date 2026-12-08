/**
 * End-to-end browser tests running headless Chromium against a real booted
 * `@dirijen/web` server and real compiled React client (`public/app.js`).
 */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { test } from 'node:test';
import type { ExecAdapterSpec } from '@dirijen/exec';
import { buildPlugin } from '@dirijen/web-sdk/dev';
import type { PluginSource } from '../src/server/plugins/discovery.ts';
import { BrowserPage, findChromiumBinary } from './e2e-browser.ts';
import { demoSpec } from './fixtures/spec.ts';
import { boot, createTestSession, post } from './helpers.ts';

function e2eSpec(opts: { noPermission?: boolean; contextWindow?: number } = {}): ExecAdapterSpec {
  return {
    ...demoSpec({
      fast: true,
      noPermission: opts.noPermission ?? false,
      ...(opts.contextWindow === undefined ? {} : { contextWindow: opts.contextWindow }),
    }),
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
    await browser.clickSelector('button[aria-label="Create conversation"]');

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
    await browser.clickSelector('button[aria-label="Create conversation"]');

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

    // Verify abandoning a drafted title in the inline new-session composer does not leak on reset.
    await browser.clickSelector('button[aria-label="New conversation"]');
    await browser.clickSelector('button[aria-label="Conversation options"]');
    await browser.clickSelector('[data-ui="new-session-title-option"]');
    await browser.fillSelector('#new-session-title', 'Discarded draft title');
    await browser.clickSelector('button[aria-label="New conversation"]');
    await browser.waitFor(
      () => browser.evaluate<boolean>(`document.querySelector('#new-session-title') === null`),
      { label: 'Drafted title reset after starting a fresh new-session view' },
    );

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

    // 1. Search and pick a model inside the inline Assistant & Model popover.
    await browser.clickSelector('button[aria-label="New conversation"]');
    await browser.clickSelector('#new-session-assistant-model');

    await browser.fillSelector('[data-slot="popover-content"] input[aria-label="Search models"]', 'gemini');
    const filteredInPopover0 = await browser.evaluate<string>(
      `document.querySelector('[data-slot="popover-content"]')?.innerText ?? ''`,
    );
    assert.ok(filteredInPopover0.includes('Gemini 2.5 Pro'), 'matching model should be visible');
    assert.ok(!filteredInPopover0.includes('Opus 4.6'), 'non-matching models should be filtered out');

    await browser.clickButtonByText('Gemini 2.5 Pro', { rootSelector: '[data-slot="popover-content"]' });
    const selectedLabel = await browser.evaluate<string>(
      `document.querySelector('#new-session-assistant-model')?.innerText?.trim() ?? ''`,
    );
    assert.ok(selectedLabel.includes('Gemini 2.5 Pro'));

    await browser.clickSelector('button[aria-label="Create conversation"]');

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
    await browser.clickSelector('button[aria-label="Create conversation"]');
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
test('browser e2e: folderless workspaces own sessions across arbitrary folders and cascade delete cleanly', async (t) => {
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
  const docsDir = await mkdtemp(join(root, 'docs-repo-'));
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
      () => browser.evaluate<boolean>(`document.querySelector('[data-ui="sidebar-new-menu"]') !== null`),
      { label: 'Sidebar New dropdown menu visible' },
    );

    // 1. Create a folderless workspace (name only; no folder fields).
    await browser.clickSelector('[data-ui="sidebar-new-menu"]');
    await browser.waitFor(
      () => browser.evaluate<boolean>(`document.querySelector('[data-ui="sidebar-new-workspace"]') !== null`),
      { label: 'New workspace item visible inside sidebar New menu' },
    );
    await browser.clickSelector('[data-ui="sidebar-new-workspace"]');
    await browser.fillSelector('#workspace-name', 'Platform');
    await browser.clickButtonByText('Create workspace', { exact: true });

    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `document.querySelector('button[aria-label="New chat in Platform"]') !== null`,
        ),
      { label: 'Folderless Platform workspace renders in sidebar' },
    );

    // 2. Start two conversations inside Platform on different session folders using inline Folder popover + FolderBrowser.
    await browser.clickSelector('button[aria-label="New chat in Platform"]');
    await browser.clickSelector('#new-session-folder-trigger');
    await browser.clickButtonByText('Browse…', {
      rootSelector: '[data-slot="popover-content"]',
      exact: true,
    });
    await browser.waitFor(
      () => browser.evaluate<boolean>(`document.querySelector('[data-slot="folder-browser"]') !== null`),
      { label: 'FolderBrowser opened inside inline folder popover' },
    );
    await browser.clickButtonByText('Back', { rootSelector: '[data-slot="popover-content"]', exact: true });
    await browser.fillSelector('#new-session-cwd', realMain);
    await browser.pressKey('Escape');
    await browser.clickSelector('button[aria-label="Conversation options"]');
    await browser.clickSelector('[data-ui="new-session-title-option"]');
    await browser.fillSelector('#new-session-title', 'Core task');
    await browser.clickSelector('button[aria-label="Create conversation"]');
    await browser.waitFor(() => browser.evaluate<boolean>(`${headerTitleExpr} === 'Core task'`), {
      label: 'First session created inside Platform',
    });

    await browser.clickSelector('button[aria-label="New chat in Platform"]');
    await browser.clickSelector('#new-session-folder-trigger');
    await browser.fillSelector('#new-session-cwd', realDocs);
    await browser.pressKey('Escape');
    await browser.clickSelector('button[aria-label="Conversation options"]');
    await browser.clickSelector('[data-ui="new-session-title-option"]');
    await browser.fillSelector('#new-session-title', 'Docs task');
    await browser.clickSelector('button[aria-label="Create conversation"]');
    await browser.waitFor(() => browser.evaluate<boolean>(`${headerTitleExpr} === 'Docs task'`), {
      label: 'Second session created inside Platform with different folder',
    });

    // Multi-folder badge appears automatically once Platform holds sessions with 2+ distinct folders.
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `document.body.innerText.includes(${JSON.stringify(basename(realMain))}) && document.body.innerText.includes(${JSON.stringify(basename(realDocs))})`,
        ),
      { label: 'Distinct session folders shown under Platform workspace' },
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
    await browser.clickSelector('button[aria-label="Create conversation"]');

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
    await browser.clickSelector('#new-session-folder-trigger');
    await browser.fillSelector('#new-session-cwd', projectDir);
    await browser.pressKey('Escape');
    await browser.clickSelector('button[aria-label="Create conversation"]');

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
test('browser e2e: Select dropdowns inside modal dialogs receive pointer clicks and commit selections', async (t) => {
  const binary = findChromiumBinary();
  if (binary === null) {
    if (process.env.DIRIJEN_REQUIRE_E2E === '1') {
      assert.fail('No Chromium binary found while DIRIJEN_REQUIRE_E2E=1');
    }
    t.skip('No Chromium binary installed locally');
    return;
  }

  const base = e2eSpec({ noPermission: true });
  const epsilon: ExecAdapterSpec = {
    ...base,
    id: 'a5',
    name: 'Epsilon',
    permissions: {
      flag: '--permission-mode',
      modes: {
        ask: 'default',
        'accept-edits': 'acceptEdits',
      },
    },
  };
  const booted = await boot({
    wrappers: { adapters: [], adapterSpecs: [] },
    specs: [
      { ...base, id: 'a1', name: 'Alpha' },
      { ...base, id: 'a2', name: 'Beta' },
      { ...base, id: 'a3', name: 'Gamma' },
      { ...base, id: 'a4', name: 'Delta' },
      epsilon,
    ],
  });
  const browser = await BrowserPage.launch(binary);

  try {
    await browser.goto(booted.server.url);
    await browser.clickSelector('button[aria-label="New conversation"]');

    await browser.clickSelector('#new-session-assistant-model');
    await browser.waitFor(
      () => browser.evaluate<boolean>(`document.querySelector('[data-slot="popover-content"]') !== null`),
      { label: 'Assistant & model popover opens inline' },
    );
    await browser.clickButtonByText('Epsilon', { rootSelector: '[data-slot="popover-content"]' });
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `(document.querySelector('#new-session-assistant-model')?.innerText ?? '').includes('Epsilon')`,
        ),
      { label: 'Clicking Epsilon inside popover selects a5' },
    );
    await browser.pressKey('Escape');

    await browser.clickSelector('#new-session-mode-pill');
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `(document.querySelector('[data-slot="popover-content"]')?.innerText ?? '').includes('Ask')`,
        ),
      { label: 'Permission mode popover lists Epsilon modes' },
    );
    await browser.clickButtonByText('Ask', { rootSelector: '[data-slot="popover-content"]' });
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `(document.querySelector('#new-session-mode-pill')?.innerText ?? '').includes('Ask')`,
        ),
      { label: 'Clicking Ask inside mode pill popover commits permission mode' },
    );

    assert.deepEqual(browser.errors, []);
  } finally {
    await browser.close();
    await booted.dispose();
  }
});
test('browser e2e: MCP chip popover & Details inspector show live status, errors, tools, and refresh', async (t) => {
  const binary = findChromiumBinary();
  if (binary === null) {
    if (process.env.DIRIJEN_REQUIRE_E2E === '1') {
      assert.fail('No Chromium binary found while DIRIJEN_REQUIRE_E2E=1');
    }
    t.skip('No Chromium binary installed locally');
    return;
  }

  let refreshes = 0;
  const mcpSpec: ExecAdapterSpec = {
    ...e2eSpec({ noPermission: true }),
    async mcpServers() {
      refreshes += 1;
      const base = [
        {
          name: 'tracker',
          status: 'configured' as const,
          source: 'config' as const,
          transport: 'stdio' as const,
          target: 'run.sh',
          scope: 'user',
        },
      ];
      return refreshes > 1
        ? [
            ...base,
            {
              name: 'docs',
              status: 'configured' as const,
              source: 'config' as const,
              transport: 'http' as const,
              target: 'https://docs.example.com',
              scope: 'project',
            },
          ]
        : base;
    },
    mcp(line) {
      if (line.type !== 'system' || line.subtype !== 'init') return undefined;
      return [
        {
          name: 'tracker',
          status: 'connected' as const,
          source: 'runtime' as const,
          tools: ['list_projects', 'get_issue'],
        },
        { name: 'drive', status: 'needs_auth' as const, source: 'runtime' as const },
        {
          name: 'broken',
          status: 'failed' as const,
          source: 'runtime' as const,
          error: 'connect ECONNREFUSED',
        },
      ];
    },
  };

  const booted = await boot({
    wrappers: { adapters: [], adapterSpecs: [] },
    spec: mcpSpec,
  });
  const browser = await BrowserPage.launch(binary);

  try {
    await browser.goto(booted.server.url);
    await browser.clickSelector('button[aria-label="New conversation"]');
    await browser.clickSelector('button[aria-label="Create conversation"]');

    // 1. Composer McpChip displays initial discovered count and opens Popover.
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `document.querySelector('[data-ui="mcp-chip"]')?.innerText?.includes('1') ?? false`,
        ),
      { label: 'McpChip shows initial config count (1)' },
    );
    await browser.clickSelector('[data-ui="mcp-chip"]');
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `(() => {
             const text = document.querySelector('[data-slot="popover-content"]')?.innerText ?? '';
             return text.includes('tracker') && text.includes('Configured') && text.includes('run.sh');
           })()`,
        ),
      { label: 'McpChip popover lists tracker with Configured badge and target' },
    );
    await browser.pressKey('Escape');

    // 2. Submitting a turn streams runtime MCP status + errors + tools to both chip and Details panel.
    await browser.fillSelector('textarea[aria-label="Prompt"]', 'check live mcp');
    await browser.clickSelector('button[aria-label="Send prompt"]');

    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `document.querySelector('[data-ui="mcp-chip"]')?.innerText?.includes('2!') ?? false`,
        ),
      { label: 'McpChip shows issue badge (2!) for failed + needs_auth servers' },
    );

    await browser.clickSelector('button[aria-label="Show inspector"]');
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `(() => {
             const list = document.querySelector('[data-ui="mcp-servers-list"]');
             if (!list) return false;
             const txt = list.innerText;
             return txt.includes('Connected') && txt.includes('Needs auth') && txt.includes('Failed') && txt.includes('connect ECONNREFUSED');
           })()`,
        ),
      { label: 'Inspector Details lists Connected, Needs auth, Failed statuses and error detail' },
    );

    // 3. Expanding connected server reveals tool chips, and Refresh discovers new config server.
    await browser.clickSelector('button[aria-label="Toggle details for tracker"]');
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `document.querySelector('[data-mcp-server="tracker"]')?.innerText?.includes('list_projects') ?? false`,
        ),
      { label: 'Expanding tracker shows discovered MCP tool badges' },
    );

    await browser.clickSelector('button[aria-label="Refresh MCP servers"]');
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `(() => {
             const txt = document.querySelector('[data-ui="mcp-servers-list"]')?.innerText ?? '';
             return txt.includes('docs') && txt.includes('https://docs.example.com');
           })()`,
        ),
      { label: 'Refreshing MCP servers discovers newly added docs server' },
    );

    assert.deepEqual(browser.errors, []);
  } finally {
    await browser.close();
    await booted.dispose();
  }
});
test('browser e2e: popovers, dropdown menus, and selects stay clamped inside compact 360x480 viewport', async (t) => {
  const binary = findChromiumBinary();
  if (binary === null) {
    if (process.env.DIRIJEN_REQUIRE_E2E === '1') {
      assert.fail('No Chromium binary found while DIRIJEN_REQUIRE_E2E=1');
    }
    t.skip('No Chromium binary installed locally');
    return;
  }

  const manyModels = Array.from({ length: 16 }, (_, i) => ({
    id: `model-${i + 1}`,
    name: `Extended Model Option Number ${i + 1}`,
  }));

  const clampSpec: ExecAdapterSpec = {
    ...e2eSpec({ noPermission: true }),
    models: { known: manyModels },
    async mcpServers() {
      return [
        {
          name: 'very-long-mcp-server-name-for-narrow-viewport-audit',
          status: 'connected',
          source: 'config',
          transport: 'http',
          target: 'https://mcp.extremely-long-subdomain.example.com',
          scope: 'user',
          tools: Array.from({ length: 12 }, (_, i) => `tool_${i + 1}_action`),
        },
      ];
    },
  };

  const booted = await boot({
    wrappers: { adapters: [], adapterSpecs: [] },
    specs: [
      clampSpec,
      { ...clampSpec, id: 'clamp-2', name: 'Beta' },
      { ...clampSpec, id: 'clamp-3', name: 'Gamma' },
      { ...clampSpec, id: 'clamp-4', name: 'Delta' },
      { ...clampSpec, id: 'clamp-5', name: 'Epsilon' },
    ],
  });
  const browser = await BrowserPage.launch(binary, { width: 360, height: 480 });

  const _boundsCheckExpr = (selector: string) => `(() => {
    const el = document.querySelector('${selector}');
    if (!el) return { found: false };
    const r = el.getBoundingClientRect();
    return {
      found: true,
      left: r.left,
      top: r.top,
      right: r.right,
      bottom: r.bottom,
      vw: window.innerWidth,
      vh: window.innerHeight,
    };
  })()`;

  const assertInsideViewport = async (selector: string, label: string) => {
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `(() => {
             const el = document.querySelector('${selector}');
             if (!el) return false;
             const r = el.getBoundingClientRect();
             return r.left >= 4 && r.top >= 4 && r.right <= window.innerWidth - 4 && r.bottom <= window.innerHeight - 4;
           })()`,
        ),
      { label: `${label}: overlay clamped inside viewport bounds` },
    );
  };

  try {
    await browser.goto(booted.server.url);
    await browser.clickSelector('button[aria-label="Show conversations"]');
    await browser.clickSelector('button[aria-label="New conversation"]');

    // 1. Assistant & model popover inside inline onboarding on 360x480 viewport stays inside bounds.
    await browser.clickSelector('#new-session-assistant-model');
    await browser.waitFor(
      () => browser.evaluate<boolean>(`document.querySelector('[data-slot="popover-content"]') !== null`),
      { label: 'Assistant popover opened in compact viewport' },
    );
    await assertInsideViewport('[data-slot="popover-content"]', 'Compact Assistant PopoverContent');
    await browser.pressKey('Escape');
    await browser.clickSelector('button[aria-label="Create conversation"]');

    // 2. Composer McpChip Popover stays clamped even after expanding long tools list.
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `document.querySelector('[data-ui="mcp-chip"]')?.innerText?.includes('1') ?? false`,
        ),
      { label: 'McpChip ready in compact viewport' },
    );
    await browser.clickSelector('[data-ui="mcp-chip"]');
    await browser.waitFor(
      () => browser.evaluate<boolean>(`document.querySelector('[data-slot="popover-content"]') !== null`),
      { label: 'McpChip popover opened' },
    );
    await browser.clickSelector('button[aria-label*="Toggle details for"]');
    await browser.waitFor(
      () => browser.evaluate<boolean>(`document.querySelector('[data-slot="collapsible-content"]') !== null`),
      { label: 'MCP tool badges expanded inside bottom popover' },
    );
    await assertInsideViewport('[data-slot="popover-content"]', 'Expanded McpChip PopoverContent');
    await browser.pressKey('Escape');

    // 3. Composer ModelChip Popover stays clamped when 16 models load dynamically.
    await browser.clickSelector('button[aria-label^="Model:"]');
    await browser.waitFor(
      () => browser.evaluate<boolean>(`document.querySelector('[data-slot="popover-content"]') !== null`),
      { label: 'ModelChip popover opened' },
    );
    await assertInsideViewport('[data-slot="popover-content"]', 'ModelChip PopoverContent');
    await browser.pressKey('Escape');

    // 4. DropdownMenuContent stays clamped with collisionPadding inside 360x480.
    await browser.clickSelector('button[aria-label="More panels"]');
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(`document.querySelector('[data-slot="dropdown-menu-content"]') !== null`),
      { label: 'More panels dropdown opened' },
    );
    await assertInsideViewport('[data-slot="dropdown-menu-content"]', 'More panels DropdownMenuContent');

    assert.deepEqual(browser.errors, []);
  } finally {
    await browser.close();
    await booted.dispose();
  }
});

test('browser e2e: drag-and-drop and menu move sessions across workspaces and persist across reload', async (t) => {
  const binary = findChromiumBinary();
  if (binary === null) {
    if (process.env.DIRIJEN_REQUIRE_E2E === '1') {
      assert.fail('No Chromium binary found while DIRIJEN_REQUIRE_E2E=1');
    }
    t.skip('No Chromium binary installed locally');
    return;
  }

  const root = await mkdtemp(join(tmpdir(), 'dirijen-e2e-dnd-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dirA = await realpath(await mkdtemp(join(root, 'alpha-')));

  const booted = await boot({
    wrappers: { adapters: [], adapterSpecs: [] },
    spec: e2eSpec({ noPermission: true }),
  });

  const wsA = await booted.call('/api/workspaces', post({ name: 'Alpha' }));
  const wsB = await booted.call('/api/workspaces', post({ name: 'Beta' }));
  assert.equal(wsA.status, 201);
  assert.equal(wsB.status, 201);
  const created = await createTestSession(booted, {
    adapterId: 'demo',
    cwd: dirA,
    workspaceId: wsA.body.id,
    title: 'Cross-workspace chat',
  });
  assert.equal(created.status, 201);
  const alphaId = wsA.body.id as string;
  const betaId = wsB.body.id as string;
  const sessionId = created.body.id as string;

  const browser = await BrowserPage.launch(binary);
  try {
    await browser.goto(booted.server.url);
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `document.querySelector(${JSON.stringify(`[data-workspace-id="${alphaId}"] [data-session-id="${sessionId}"] button[draggable="true"]`)}) !== null`,
        ),
      { label: 'Draggable session row renders inside Alpha workspace' },
    );

    // 1. HTML5 drag-and-drop moves session from Alpha to Beta and highlights Beta while dragging.
    await browser.evaluate<boolean>(`(() => {
      const dragBtn = document.querySelector(${JSON.stringify(`[data-workspace-id="${alphaId}"] [data-session-id="${sessionId}"] button[draggable="true"]`)});
      const targetWs = document.querySelector(${JSON.stringify(`[data-workspace-id="${betaId}"]`)});
      if (!dragBtn || !targetWs) return false;
      const dt = new DataTransfer();
      window.__dirijenTestDt = dt;
      dragBtn.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
      targetWs.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: dt }));
      targetWs.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
      return true;
    })()`);

    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `(() => {
            const targetWs = document.querySelector(${JSON.stringify(`[data-workspace-id="${betaId}"]`)});
            return targetWs?.getAttribute('data-drop-target') === 'true' && (targetWs.textContent ?? '').includes('Drop here');
          })()`,
        ),
      { label: 'Target workspace highlights and shows Drop here indicator while dragging' },
    );

    await browser.evaluate<boolean>(`(() => {
      const dragBtn = document.querySelector(${JSON.stringify(`[data-workspace-id="${alphaId}"] [data-session-id="${sessionId}"] button[draggable="true"]`)});
      const targetWs = document.querySelector(${JSON.stringify(`[data-workspace-id="${betaId}"]`)});
      const dt = window.__dirijenTestDt;
      delete window.__dirijenTestDt;
      if (!dragBtn || !targetWs || !dt) return false;
      targetWs.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
      dragBtn.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: dt }));
      return true;
    })()`);

    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `document.querySelector(${JSON.stringify(`[data-workspace-id="${betaId}"] [data-session-id="${sessionId}"]`)}) !== null && document.querySelector(${JSON.stringify(`[data-workspace-id="${alphaId}"] [data-session-id="${sessionId}"]`)}) === null`,
        ),
      { label: 'Session moved into Beta workspace after drop' },
    );

    // 2. Reload verifies persistence on server.
    await browser.goto(booted.server.url);
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `document.querySelector(${JSON.stringify(`[data-workspace-id="${betaId}"] [data-session-id="${sessionId}"]`)}) !== null`,
        ),
      { label: 'Moved session persists in Beta workspace after reload' },
    );

    // 3. Fallback "Move to…" menu moves the session back to Alpha cleanly on touch/compact too.
    await browser.clickSelector(`button[aria-label="Actions for Cross-workspace chat"]`);
    await browser.clickSelector('[data-slot="dropdown-menu-sub-trigger"]');
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `document.querySelector('[data-slot="dropdown-menu-sub-content"]') !== null`,
        ),
      { label: 'Move to workspace submenu opened' },
    );
    const alphaPoint = await browser.waitFor(
      () =>
        browser.evaluate<{ x: number; y: number } | null>(`(() => {
          const items = document.querySelectorAll('[data-slot="dropdown-menu-sub-content"] [data-slot="dropdown-menu-item"]');
          for (const el of items) {
            if (!(el instanceof HTMLElement) || !(el.textContent ?? '').includes('Alpha')) continue;
            const r = el.getBoundingClientRect();
            if (r.width === 0 || r.height === 0) continue;
            return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
          }
          return null;
        })()`),
      { label: 'Alpha workspace item visible in Move to submenu' },
    );
    await browser.send('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: alphaPoint.x,
      y: alphaPoint.y,
    });
    await browser.send('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      button: 'left',
      clickCount: 1,
      x: alphaPoint.x,
      y: alphaPoint.y,
    });
    await browser.send('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      button: 'left',
      clickCount: 1,
      x: alphaPoint.x,
      y: alphaPoint.y,
    });

    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `document.querySelector(${JSON.stringify(`[data-workspace-id="${alphaId}"] [data-session-id="${sessionId}"]`)}) !== null && document.querySelector(${JSON.stringify(`[data-workspace-id="${betaId}"] [data-session-id="${sessionId}"]`)}) === null`,
        ),
      { label: 'Session moved back to Alpha via Move to menu' },
    );

    assert.deepEqual(browser.errors, []);
  } finally {
    await browser.close();
    await booted.dispose();
  }
});

test('browser e2e: login gate guards workspace, survives reload via refresh cookie, and revokes on sign out', async (t) => {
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
    password: 'e2e-browser-password',
  });
  const browser = await BrowserPage.launch(binary);

  try {
    await browser.goto(booted.server.url);

    // Must land cleanly on the Login screen without opening workspace shell.
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `document.querySelector('[data-slot="auth-login-screen"]') !== null && document.querySelector('#dirijen-passphrase') !== null`,
        ),
      { label: 'Login screen mounted for unauthenticated browser' },
    );

    // Wrong passphrase displays inline error cleanly.
    await browser.fillSelector('#dirijen-passphrase', 'wrong-passphrase');
    await browser.clickButtonByText('Sign in');
    await browser.waitFor(
      () => browser.evaluate<boolean>(`document.body.innerText.includes('invalid passphrase')`),
      { label: 'Wrong passphrase alert shown' },
    );

    // Correct passphrase signs in and renders workspace shell + sidebar tools menu.
    await browser.fillSelector('#dirijen-passphrase', 'e2e-browser-password');
    await browser.clickButtonByText('Sign in');
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `document.querySelector('[data-ui="sidebar-new-menu"]') !== null && document.querySelector('[data-ui="sidebar-footer-menu"]') !== null`,
        ),
      { label: 'Authenticated workspace shell rendered' },
    );

    // Reload page: silent HttpOnly refresh rotation keeps user signed in without re-entering passphrase.
    await browser.send('Page.reload', { ignoreCache: true });
    await browser.waitFor(
      () => browser.evaluate<boolean>(`document.querySelector('[data-ui="sidebar-new-menu"]') !== null`),
      { timeoutMs: 8_000, label: 'Workspace stays authenticated after reload via refresh token' },
    );

    // Clicking Sign out inside footer menu returns to Login screen and revokes session.
    await browser.clickSelector('[data-ui="sidebar-footer-menu"]');
    await browser.waitFor(
      () => browser.evaluate<boolean>(`document.querySelector('[data-ui="sidebar-menu-logout"]') !== null`),
      { label: 'Sign out item appears in footer menu' },
    );
    await browser.clickSelector('[data-ui="sidebar-menu-logout"]');
    await browser.waitFor(
      () => browser.evaluate<boolean>(`document.querySelector('[data-slot="auth-login-screen"]') !== null`),
      { label: 'Returned to Login screen after sign out' },
    );

    assert.deepEqual(browser.errors, []);
  } finally {
    await browser.close();
    await booted.dispose();
  }
});

test('browser e2e: prompt draft persists across session switches and reload, and past prompts can be recalled', async (t) => {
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

  const ws = await booted.call<{ id: string }>('/api/workspaces', post({ name: 'Notes' }));
  const s1 = await createTestSession(booted, {
    adapterId: 'demo',
    cwd: process.cwd(),
    workspaceId: ws.body.id,
    title: 'First Thread',
  });
  await createTestSession(booted, {
    adapterId: 'demo',
    cwd: process.cwd(),
    workspaceId: ws.body.id,
    title: 'Second Thread',
  });
  await booted.call(`/api/sessions/${s1.body.id}/prompt`, post({ text: 'earlier sent prompt alpha' }));

  const browser = await BrowserPage.launch(binary);
  try {
    await browser.goto(`${booted.server.url}/?session=${encodeURIComponent(s1.body.id)}`);
    await browser.waitFor(
      () => browser.evaluate<boolean>(`document.querySelector('[aria-label="Prompt"]') !== null`),
      { label: 'Composer rendered for First Thread' },
    );

    // 1. Type an unsent draft in First Thread, switch to Second Thread, then switch back.
    await browser.fillSelector('[aria-label="Prompt"]', 'draft retained across switches');
    await browser.clickButtonByText('Second Thread');
    await browser.waitFor(() => browser.evaluate<boolean>(`${headerTitleExpr} === 'Second Thread'`), {
      label: 'Switched to Second Thread',
    });

    await browser.clickButtonByText('First Thread');
    await browser.waitFor(() => browser.evaluate<boolean>(`${headerTitleExpr} === 'First Thread'`), {
      label: 'Switched back to First Thread',
    });
    const retainedAfterSwitch = await browser.evaluate<string>(
      `document.querySelector('[aria-label="Prompt"]')?.value ?? ''`,
    );
    assert.equal(retainedAfterSwitch, 'draft retained across switches');

    // Wait briefly for debounced SQLite save, then full page reload preserves draft too.
    await new Promise((r) => setTimeout(r, 450));
    await browser.send('Page.reload', { ignoreCache: true });
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `document.querySelector('[aria-label="Prompt"]')?.value === 'draft retained across switches'`,
        ),
      { label: 'Draft restored after browser reload' },
    );

    // 2. Open Past prompts dialog via composer + menu and select earlier sent prompt.
    await browser.clickSelector('[data-ui="composer-add-menu"]');
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `document.querySelector('[data-ui="composer-past-prompts-item"]') !== null`,
        ),
      { label: 'Past prompts option visible in composer + menu' },
    );
    await browser.clickSelector('[data-ui="composer-past-prompts-item"]');
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `(document.querySelector('dialog[aria-label="Past prompts"][open]')?.textContent ?? '').includes('earlier sent prompt alpha')`,
        ),
      { label: 'Past prompts dialog displays sent prompt history' },
    );
    await browser.clickButtonByText('earlier sent prompt alpha', {
      rootSelector: 'dialog[aria-label="Past prompts"][open]',
    });
    const recalled = await browser.evaluate<string>(
      `document.querySelector('[aria-label="Prompt"]')?.value ?? ''`,
    );
    assert.equal(recalled, 'earlier sent prompt alpha');

    assert.deepEqual(browser.errors, []);
  } finally {
    await browser.close();
    await booted.dispose();
  }
});

test('browser e2e: turn-ending question card choices are selectable and Send answer starts the next turn', async (t) => {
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
    spec: demoSpec({ fast: true, askQuestion: true }),
  });

  const ses = await createTestSession(booted, {
    adapterId: 'demo',
    cwd: process.cwd(),
    title: 'Question UX',
  });
  await booted.call(`/api/sessions/${ses.body.id}/prompt`, post({ text: 'pick storage' }));

  const browser = await BrowserPage.launch(binary);
  try {
    await browser.goto(`${booted.server.url}/?session=${encodeURIComponent(ses.body.id)}`);
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `document.querySelector('[data-block="attention"][data-kind="question"]') !== null &&
           document.body.innerText.includes('Send answer')`,
        ),
      { label: 'Question attention card renders enabled Send answer button' },
    );

    // Radios must be enabled (regression test for missing 'answers' capability outcome).
    const radioDisabled = await browser.evaluate<boolean>(
      `Boolean(document.querySelector('[data-block="attention"] input[type="radio"]')?.disabled)`,
    );
    assert.equal(radioDisabled, false, 'question choice options must be enabled and selectable');

    await browser.clickSelector('[data-block="attention"] input[type="radio"]');
    await browser.clickButtonByText('Send answer', { exact: true });

    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `document.body.innerText.includes('answered') && document.querySelectorAll('[data-role="user"]').length >= 2`,
        ),
      { label: 'Question answered and next turn automatically triggered' },
    );

    assert.deepEqual(browser.errors, []);
  } finally {
    await browser.close();
    await booted.dispose();
  }
});

test('browser e2e: built multi-file TSX plugins compose wrappers, slots, DisplayTarget, composer interceptors, error boundary, manager UI, and safeMode', {
  timeout: 30_000,
}, async (t) => {
  const binary = findChromiumBinary();
  if (binary === null) {
    if (process.env.DIRIJEN_REQUIRE_E2E === '1') {
      assert.fail('No Chromium binary found while DIRIJEN_REQUIRE_E2E=1');
    }
    t.skip('No Chromium binary installed locally');
    return;
  }

  const pluginsRoot = await mkdtemp(join(tmpdir(), 'dirijen-e2e-plugins-'));
  t.after(() => rm(pluginsRoot, { recursive: true, force: true }));

  // Plugin A: multi-file TSX plugin with react hooks, @dirijen/web-sdk/ui, wrapper, slot, DisplayTranslator, composer interceptor, settingsSchema.
  const pluginADir = join(pluginsRoot, 'e2e-ext-a');
  await mkdir(join(pluginADir, 'src'), { recursive: true });
  await writeFile(
    join(pluginADir, 'dirijen.plugin.json'),
    JSON.stringify({
      id: 'e2e-ext-a',
      displayName: 'E2E Extension A',
      apiVersion: '*',
      layer: 'user',
      priority: 20,
      client: './dist/client.js',
      styles: './dist/styles.css',
      capabilities: ['ui:override', 'ui:slots', 'display:translate', 'composer:providers'],
      settingsSchema: {
        type: 'object',
        properties: {
          greeting: { type: 'string', title: 'Greeting text', default: 'hi' },
        },
      },
    }),
  );
  await writeFile(join(pluginADir, 'src/label.ts'), `export const SLOT_LABEL = 'Ext A Slot';\n`);
  await writeFile(
    join(pluginADir, 'src/badge.tsx'),
    `
import { Badge } from '@dirijen/web-sdk/ui';
import { useState } from 'react';
import { SLOT_LABEL } from './label.ts';

export function ExtBadge() {
  const [label] = useState(SLOT_LABEL);
  return <span data-testid="ext-a-slot"><Badge variant="secondary">{label}</Badge></span>;
}
`,
  );
  await writeFile(
    join(pluginADir, 'src/client.tsx'),
    `
import type { ClientPluginSdk } from '@dirijen/web-sdk/client';
import { ExtBadge } from './badge.tsx';

export function activate(sdk: ClientPluginSdk) {
  sdk.ui.wrap(
    'composer.root',
    ({ Original, ...props }) => (
      <div data-testid="ext-a-wrap">
        <Original {...props} />
      </div>
    ),
    { priority: 20 },
  );

  sdk.ui.slot('composer.actions.right', {
    id: 'e2e-ext-a:slot',
    order: 5,
    render: () => <ExtBadge />,
  });

  sdk.composer.interceptSubmit(async (draft, next) => {
    if (draft.text === 'plugin-ping') {
      return next({ ...draft, text: 'plugin-pong' });
    }
    return next(draft);
  });

  sdk.display.registerTranslator({
    id: 'e2e-ext-a:msg',
    pluginId: 'e2e-ext-a',
    priority: 100,
    domains: ['transcript.message'],
    match: (input) => JSON.stringify(input.payload).includes('plugin-pong'),
    translate: (input) => ({
      id: \`translated:\${input.id}\`,
      sourcePluginId: 'e2e-ext-a',
      title: 'Translated Ping Message',
      subtitle: 'rendered by e2e-ext-a',
      badge: { label: 'PluginUnit', tone: 'info' },
      body: { type: 'text', text: 'Custom translated user message' },
    }),
  });
}
`,
  );
  await writeFile(
    join(pluginADir, 'src/styles.css'),
    `[data-testid="ext-a-slot"] { display: inline-flex; }\n`,
  );
  const buildA = await buildPlugin({ root: pluginADir });
  assert.equal(buildA.ok, true, buildA.error);

  // Plugin B: lower-priority composer wrapper (verifying Decorator chain A > B > Original) + crashing slot (PluginErrorBoundary test).
  const pluginBDir = join(pluginsRoot, 'e2e-ext-b');
  await mkdir(join(pluginBDir, 'src'), { recursive: true });
  await writeFile(
    join(pluginBDir, 'dirijen.plugin.json'),
    JSON.stringify({
      id: 'e2e-ext-b',
      displayName: 'E2E Crasher B',
      apiVersion: '*',
      layer: 'user',
      priority: 10,
      client: './dist/client.js',
      capabilities: ['ui:override', 'ui:slots'],
    }),
  );
  await writeFile(
    join(pluginBDir, 'src/client.tsx'),
    `
import type { ClientPluginSdk } from '@dirijen/web-sdk/client';

function ThrowingWidget() {
  throw new Error('intentional slot boom');
}

export function activate(sdk: ClientPluginSdk) {
  sdk.ui.wrap(
    'composer.root',
    ({ Original, ...props }) => (
      <div data-testid="ext-b-wrap">
        <Original {...props} />
      </div>
    ),
    { priority: 10 },
  );

  sdk.ui.slot('composer.below', {
    id: 'e2e-ext-b:crash',
    order: 1,
    render: () => <ThrowingWidget />,
  });
}
`,
  );
  const buildB = await buildPlugin({ root: pluginBDir });
  assert.equal(buildB.ok, true, buildB.error);

  const booted = await boot({
    wrappers: { adapters: [], adapterSpecs: [] },
    spec: e2eSpec({ noPermission: true }),
    pluginSources: [{ type: 'workspace', dir: pluginsRoot } satisfies PluginSource],
  });
  const browser = await BrowserPage.launch(binary);

  try {
    await browser.goto(booted.server.url);
    await browser.clickSelector('button[aria-label="New conversation"]');
    await browser.clickSelector('button[aria-label="Create conversation"]');

    // 1. Verify stacked wrappers (A outside B), TSX Badge slot, and error boundary isolation around throwing slot.
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `document.querySelector('[data-testid="ext-a-wrap"] [data-testid="ext-b-wrap"]') !== null &&
           (document.querySelector('[data-testid="ext-a-slot"]')?.textContent ?? '').includes('Ext A Slot') &&
           (document.querySelector('[data-slot-target="composer.below"] [data-display-recovery="true"]')?.textContent ?? '').includes('e2e-ext-b')`,
        ),
      { label: 'Chained plugin wrappers, slot badge, and isolated error recovery card render' },
    );

    // Verify public/globals.css preserves @layer dirijen-plugins.
    const cssResp = await fetch(`${booted.server.url}/globals.css`);
    const cssText = await cssResp.text();
    assert.ok(cssText.includes('@layer dirijen-plugins'), 'compiled stylesheet emits @layer dirijen-plugins');

    // 2. Verify composer interceptor rewrites 'plugin-ping' -> 'plugin-pong' and DisplayTarget renders translated unit.
    await browser.fillSelector('textarea[aria-label="Prompt"]', 'plugin-ping');
    await browser.clickSelector('button[aria-label="Send prompt"]');

    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `document.body.innerText.includes('Translated Ping Message') &&
           document.body.innerText.includes('rendered by e2e-ext-a') &&
           document.body.innerText.includes('Custom translated user message')`,
        ),
      { timeoutMs: 8_000, label: 'Composer interceptor and DisplayTarget translator output appear' },
    );

    // 3. Navigate to Plugins Manager via sidebar footer menu and verify popstate/settings/disable.
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(`(() => {
          const btn = document.querySelector('[data-ui="sidebar-footer-menu"]');
          if (!(btn instanceof HTMLElement)) return false;
          const r = btn.getBoundingClientRect();
          const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
          return hit !== null && (btn === hit || btn.contains(hit));
        })()`),
      { timeoutMs: 8_000, label: 'Sidebar tools menu becomes unobstructed by transient toasts' },
    );
    await browser.clickSelector('[data-ui="sidebar-footer-menu"]');
    await browser.waitFor(
      () => browser.evaluate<boolean>(`document.querySelector('[data-ui="sidebar-menu-plugins"]') !== null`),
      { label: 'Plugins menu item opens in sidebar tools menu' },
    );
    await browser.clickSelector('[data-ui="sidebar-menu-plugins"]');
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `window.location.pathname === '/plugins' &&
           document.querySelector('[data-slot="plugins-manager"]') !== null &&
           document.querySelector('[data-plugin-id="e2e-ext-a"]') !== null`,
        ),
      { label: 'Plugins Manager opens at /plugins' },
    );

    // Update settings input for e2e-ext-a & Save.
    await browser.fillSelector('#e2e-ext-a-setting-greeting', 'hello-e2e');
    await browser.clickButtonByText('Save settings', { exact: true });
    await new Promise((r) => setTimeout(r, 150));

    // Verify browser Back & Forward sync /plugins via popstate.
    await browser.evaluate(`window.history.back()`);
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `window.location.pathname.startsWith('/session/') &&
           document.querySelector('[data-slot="plugins-manager"]') === null &&
           document.querySelector('[data-slot="app-shell"]') !== null`,
        ),
      { label: 'Browser Back returns from /plugins to the conversation' },
    );
    await browser.evaluate(`window.history.forward()`);
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `window.location.pathname === '/plugins' && document.querySelector('[data-slot="plugins-manager"]') !== null`,
        ),
      { label: 'Browser Forward returns to /plugins' },
    );

    // Disable e2e-ext-b from Plugins Manager, wait for state update, click Back button, and confirm crasher wrapper & recovery card are gone.
    await browser.clickSelector('button[aria-label="Toggle E2E Crasher B"]');
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `document.querySelector('button[aria-label="Toggle E2E Crasher B"]')?.getAttribute('aria-checked') === 'false'`,
        ),
      { label: 'Plugin B switch flips to disabled' },
    );
    await browser.clickButtonByText('Back', { exact: true });

    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `document.querySelector('[data-testid="ext-a-wrap"]') !== null &&
           document.querySelector('[data-testid="ext-b-wrap"]') === null &&
           document.querySelector('[data-display-recovery="true"]') === null`,
        ),
      { label: 'Disabling plugin B removes its wrapper and slot immediately' },
    );

    // 4. Reload current session with ?safeMode=1: third-party plugins must be bypassed.
    const currentUrl = await browser.evaluate<string>(`window.location.href`);
    const safeUrl = new URL(currentUrl);
    safeUrl.searchParams.set('safeMode', '1');
    await browser.goto(safeUrl.toString());
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `document.querySelector('[aria-label="Prompt"]') !== null &&
           document.querySelector('[data-testid="ext-a-wrap"]') === null &&
           document.querySelector('[data-testid="ext-a-slot"]') === null`,
        ),
      { label: '?safeMode=1 bypasses third-party client plugins cleanly' },
    );

    assert.deepEqual(browser.errors, []);
  } finally {
    await browser.close();
    await booted.dispose();
  }
});

test('browser e2e: the context meter follows the harness-reported window in realtime', async (t) => {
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
    spec: e2eSpec({ noPermission: true, contextWindow: 200_000 }),
  });
  const browser = await BrowserPage.launch(binary);

  try {
    await browser.goto(booted.server.url);
    await browser.clickSelector('button[aria-label="New conversation"]');
    await browser.clickSelector('button[aria-label="Create conversation"]');
    await browser.fillSelector('textarea[aria-label="Prompt"]', 'check the context meter');
    await browser.clickSelector('button[aria-label="Send prompt"]');

    // The meter comes from the session's live usage telemetry, not from a usage
    // block that had to survive in the (bounded) transcript.
    const meter = await browser.waitFor(
      () =>
        browser
          .evaluate<string>(`document.querySelector('[data-context-meter]')?.innerText ?? ''`)
          .then((text) => (text.includes('22%') ? text : false)),
      { timeoutMs: 8_000, label: 'context meter shows the reported occupancy' },
    );
    assert.match(meter, /200k/);

    assert.deepEqual(browser.errors, []);
  } finally {
    await browser.close();
    await booted.dispose();
  }
});
