/**
 * End-to-end browser tests running headless Chromium against a real booted
 * `@dirijen/web` server and real compiled React client (`public/app.js`).
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ExecAdapterSpec } from '@dirijen/exec';
import { BrowserPage, findChromiumBinary } from './e2e-browser.ts';
import { demoSpec } from './fixtures/spec.ts';
import { boot } from './helpers.ts';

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

    // Open the right-side Inspector directly to its Logs tab via the header shortcut.
    await browser.clickSelector('button[aria-label="Web logs"]');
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
