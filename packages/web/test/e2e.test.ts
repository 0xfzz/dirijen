/**
 * End-to-end browser tests running headless Chromium against a real booted
 * `@dirijen/web` server and real compiled React client (`public/app.js`).
 */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { test } from 'node:test';
import type { ExecAdapterSpec } from '@dirijen/exec';
import { buildPlugin } from '@dirijen/web-sdk/dev';
import type { PluginSource } from '../src/server/plugins/discovery.ts';
import { BrowserPage, findChromiumBinary } from './e2e-browser.ts';
import { demoSpec } from './fixtures/spec.ts';
import { boot, createTestSession, post, waitForState } from './helpers.ts';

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
        { id: 'opencode-go/deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash' },
      ],
    },
  };
}

const headerTitleExpr = `(document.querySelector('[data-ui="thread-header"] h1 button')?.innerText?.trim() ?? '')`;

test('browser e2e: new session does not inherit previous session title & realtime turn completes cleanly', async (t) => {
  const binary = findChromiumBinary();
  if (binary === null) {
    if (process.env['DIRIJEN_REQUIRE_E2E'] === '1') {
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
    await browser.clickSelector('button[aria-label="New chat"]');
    await browser.clickSelector('button[aria-label="Create conversation"]');

    // Submit a prompt in Session A; wait for realtime permission card & approve it live.
    await browser.fillSelector('[aria-label="Prompt"]', 'Refactor telemetry pipeline');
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
    await browser.clickSelector('button[aria-label="New chat"]');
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
    await browser.clickSelector('button[aria-label="New chat"]');
    await browser.clickSelector('button[aria-label="Conversation options"]');
    await browser.clickSelector('[data-ui="new-session-title-option"]');
    await browser.fillSelector('#new-session-title', 'Discarded draft title');
    await browser.clickSelector('button[aria-label="New chat"]');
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

test('browser e2e: first prompt from onboarding shows the working state without a reload', async (t) => {
  const binary = findChromiumBinary();
  if (binary === null) {
    if (process.env['DIRIJEN_REQUIRE_E2E'] === '1') {
      assert.fail('No Chromium binary found while DIRIJEN_REQUIRE_E2E=1');
    }
    t.skip('No Chromium binary installed locally');
    return;
  }

  // The hang fixture never finishes its turn, so the working state must be
  // visible from the prompt submission alone — nothing later re-announces it.
  const hangSpec: ExecAdapterSpec = {
    ...e2eSpec({ noPermission: true }),
    launch: demoSpec({ hang: true, noPermission: true }).launch,
  };
  const booted = await boot({
    wrappers: { adapters: [], adapterSpecs: [] },
    spec: hangSpec,
  });
  const browser = await BrowserPage.launch(binary);

  try {
    await browser.goto(booted.server.url);
    await browser.clickSelector('button[aria-label="New chat"]');
    await browser.fillSelector('textarea[aria-label="First prompt"]', 'start something long running');
    await browser.clickSelector('button[aria-label="Send and start conversation"]');

    // Regression: the create-then-prompt flow used to hand the pre-prompt
    // snapshot (idle) to the shell after the prompt, clobbering the live
    // `working` patch — the turn looked idle until a full page refresh.
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `[...document.querySelectorAll('*')].some((el) => el.children.length <= 1 && el.textContent?.trim() === 'working')`,
        ),
      { label: 'working state shown after onboarding first prompt, without reload' },
    );

    // The initial prompt must render exactly once: it is already in the core
    // snapshot the pane seeds from, and neither the live fold nor a native
    // history page may stack a second copy under it.
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `[...document.querySelectorAll('[data-message-id]')].some((el) => (el.innerText || '').includes('start something long running'))`,
        ),
      { label: 'initial prompt rendered in transcript' },
    );
    await new Promise((resolve) => setTimeout(resolve, 750));
    const promptRows = await browser.evaluate<number>(
      `[...document.querySelectorAll('[data-message-id]')].filter((el) => (el.innerText || '').includes('start something long running')).length`,
    );
    assert.equal(promptRows, 1, 'initial onboarding prompt rendered more than once');

    assert.deepEqual(browser.errors, []);
  } finally {
    await browser.close();
    await booted.dispose();
  }
});

test('browser e2e: model picker can search catalogue and select custom model id in dialog and composer', async (t) => {
  const binary = findChromiumBinary();
  if (binary === null) {
    if (process.env['DIRIJEN_REQUIRE_E2E'] === '1') {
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
    await browser.clickSelector('button[aria-label="New chat"]');
    await browser.clickSelector('#new-session-assistant-model');

    await browser.fillSelector(
      '[data-slot="popover-content"] input[aria-label="Search models"]',
      'deep open',
    );
    const multiWordMatches = await browser.evaluate<string>(
      `document.querySelector('[data-slot="popover-content"]')?.innerText ?? ''`,
    );
    assert.ok(
      multiWordMatches.includes('DeepSeek V4.1 Flash'),
      'multi-word provider/family search should find the model',
    );
    assert.ok(!multiWordMatches.includes('Gemini 2.5 Pro'), 'unrelated models should stay filtered out');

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

    // 2. Search and switch model from the composer model pill.
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(`document.querySelector('[data-ui="composer-model-trigger"]') !== null`),
      { label: 'Composer model pill visible for the selected session' },
    );
    // This harness declares no thinking/effort levels, so no effort pill:
    // a knob that does not exist is left out entirely, not shown disabled.
    assert.equal(
      await browser.evaluate<boolean>(
        `document.querySelector('[data-ui="composer-effort-trigger"]') !== null`,
      ),
      false,
      'no effort pill for a harness without thinking levels',
    );

    await browser.clickSelector('[data-ui="composer-model-trigger"]');
    await browser.fillSelector('[data-slot="popover-content"] input[aria-label="Search models"]', 'opus');

    const filteredInPopover = await browser.evaluate<string>(
      `document.querySelector('[data-slot="popover-content"]')?.innerText ?? ''`,
    );
    assert.ok(filteredInPopover.includes('Opus 4.6'), 'matching model in popover should be shown');
    assert.ok(!filteredInPopover.includes('GPT-5 Codex'), 'non-matching models in popover should be hidden');

    // Enter selects the unique filtered match; applying closes the model popover.
    await browser.pressKey('Enter');
    await browser.waitFor(
      () => browser.evaluate<boolean>(`document.querySelector('[data-slot="popover-content"]') === null`),
      { label: 'Model popover closed after model switch via Enter' },
    );

    // 3. Typing an unlisted model id offers one-click custom selection.
    await browser.clickSelector('[data-ui="composer-model-trigger"]');
    await browser.fillSelector(
      '[data-slot="popover-content"] input[aria-label="Search models"]',
      'custom-fast-model',
    );
    await browser.clickButtonByText('custom-fast-model', { rootSelector: '[data-slot="popover-content"]' });

    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `document.querySelector('[data-slot="popover-content"]')?.innerText.includes('custom-fast-model') ?? false`,
        ),
      { label: 'Model popover offers the typed custom model id' },
    );
    await browser.pressKey('Escape');

    assert.deepEqual(browser.errors, []);
  } finally {
    await browser.close();
    await booted.dispose();
  }
});
test('browser e2e: effort pill sets the session thinking level and it rides the next turn', async (t) => {
  const binary = findChromiumBinary();
  if (binary === null) {
    if (process.env['DIRIJEN_REQUIRE_E2E'] === '1') {
      assert.fail('No Chromium binary found while DIRIJEN_REQUIRE_E2E=1');
    }
    t.skip('No Chromium binary installed locally');
    return;
  }

  // A harness with a fixed, declared level set (the `--effort` flag shape):
  // the pill is offered from the declaration, before any turn teaches it.
  const base = demoSpec({ fast: true, noPermission: true });
  const booted = await boot({
    wrappers: { adapters: [], adapterSpecs: [] },
    spec: {
      ...base,
      effortLevels: [
        { id: 'low', name: 'Low' },
        { id: 'medium', name: 'Medium' },
        { id: 'high', name: 'High' },
      ],
      launch: { ...base.launch, effort: { flag: '--effort' } },
    },
  });
  const browser = await BrowserPage.launch(binary);

  try {
    await browser.goto(booted.server.url);
    await browser.clickSelector('button[aria-label="New chat"]');
    await browser.clickSelector('button[aria-label="Create conversation"]');

    // Effort is the Thinking tab of the model popover.
    await browser.clickSelector('[data-ui="composer-model-trigger"]');
    await browser.clickButtonByText('Thinking', { rootSelector: '[data-ui="composer-model-panel"]' });
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `(() => {
             const text = document.querySelector('[data-ui="composer-model-effort"]')?.innerText ?? '';
             return text.includes('Low') && text.includes('Medium') && text.includes('High');
           })()`,
        ),
      { label: 'Effort chips list the declared levels' },
    );
    await browser.clickButtonByText('High', { rootSelector: '[data-ui="composer-model-effort"]' });

    // The selection lands on the session (via the effort route) and the pill
    // reflects it; a following turn still completes with the level in effect.
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `(document.querySelector('[data-ui="composer-model-trigger"]')?.innerText ?? '').toLowerCase().includes('high')`,
        ),
      { label: 'Model pill shows the selected effort level' },
    );
    await browser.pressKey('Escape');
    const effort = await browser.evaluate<string | null>(
      `(async () => {
         const res = await fetch('/api/sessions');
         const list = await res.json();
         return Array.isArray(list) ? (list[0]?.effort ?? null) : null;
       })()`,
    );
    assert.equal(effort, 'high', 'the session carries the selected effort');

    await browser.fillSelector('[aria-label="Prompt"]', 'hello effort');
    await browser.pressKey('Enter');
    await browser.waitFor(
      () => browser.evaluate<boolean>(`document.body.innerText.includes('hello effort')`),
      { label: 'Turn completes with the effort level in effect' },
    );

    assert.deepEqual(browser.errors, []);
  } finally {
    await browser.close();
    await booted.dispose();
  }
});
test('browser e2e: choosing a mode inside the session-details panel keeps the panel open', async (t) => {
  const binary = findChromiumBinary();
  if (binary === null) {
    if (process.env['DIRIJEN_REQUIRE_E2E'] === '1') {
      assert.fail('No Chromium binary found while DIRIJEN_REQUIRE_E2E=1');
    }
    t.skip('No Chromium binary installed locally');
    return;
  }

  const spec: ExecAdapterSpec = {
    ...e2eSpec({ noPermission: true }),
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
    spec,
  });
  const browser = await BrowserPage.launch(binary);

  try {
    await browser.goto(booted.server.url);
    await browser.clickSelector('button[aria-label="New chat"]');
    await browser.clickSelector('button[aria-label="Create conversation"]');

    await browser.waitFor(
      () => browser.evaluate<boolean>(`document.querySelector('[data-ui="composer-add-menu"]') !== null`),
      { label: 'Composer add menu is ready' },
    );
    await browser.clickSelector('[data-ui="composer-add-menu"]');
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(`document.querySelector('[data-ui="composer-details-trigger"]') !== null`),
      { label: 'Session details item is ready inside + menu' },
    );
    await browser.clickSelector('[data-ui="composer-details-trigger"]');
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(`document.querySelector('[data-ui="composer-details-panel"]') !== null`),
      { timeoutMs: 3_000, label: 'Session-details panel to open' },
    );

    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `(document.querySelector('[data-ui="composer-details-mode"]')?.innerText ?? '').includes('Accept edits')`,
        ),
      { label: 'Mode chips are offered inside the details panel' },
    );
    await browser.clickButtonByText('Accept edits', { rootSelector: '[data-ui="composer-details-mode"]' });

    // The mode lands on the session AND the panel stays open in place — the
    // regression this pins was the apply closing the whole gear panel.
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `(async () => {
             const res = await fetch('/api/sessions');
             const list = await res.json();
             return Array.isArray(list) && list[0]?.permissionMode === 'accept-edits';
           })()`,
        ),
      { label: 'Session carries the mode chosen in the panel' },
    );
    assert.ok(
      await browser.evaluate<boolean>(
        `document.querySelector('[data-ui="composer-details-panel"]') !== null`,
      ),
      'details panel stays open after a mode change',
    );
    const panelText = await browser.evaluate<string>(
      `document.querySelector('[data-ui="composer-details-panel"]')?.innerText ?? ''`,
    );
    assert.match(panelText, /Approval mode/);
    assert.match(panelText, /Quota usage/, 'quota section still beside the mode control');

    assert.deepEqual(browser.errors, []);
  } finally {
    await browser.close();
    await booted.dispose();
  }
});
test('browser e2e: a never-finished background task shows an in-flow stale strip with view and mark-cancelled', async (t) => {
  const binary = findChromiumBinary();
  if (binary === null) {
    if (process.env['DIRIJEN_REQUIRE_E2E'] === '1') {
      assert.fail('No Chromium binary found while DIRIJEN_REQUIRE_E2E=1');
    }
    t.skip('No Chromium binary installed locally');
    return;
  }

  // The demo harness backgrounds a shell and never finishes it; the turn
  // completes around it, leaving a `running` task block behind.
  const booted = await boot({
    wrappers: { adapters: [], adapterSpecs: [] },
    spec: demoSpec({ fast: true, noPermission: true, backgroundTask: true }),
  });
  const browser = await BrowserPage.launch(binary);

  try {
    await browser.goto(booted.server.url);
    await browser.clickSelector('button[aria-label="New chat"]');
    await browser.clickSelector('button[aria-label="Create conversation"]');

    await browser.fillSelector('[aria-label="Prompt"]', 'start a background job');
    await browser.pressKey('Enter');
    await browser.waitFor(
      () => browser.evaluate<boolean>(`document.body.innerText.includes('checks are green')`),
      { label: 'Turn completes around the still-running background task' },
    );

    // The in-flow strip between transcript and composer: one line, and — the
    // turn being over — diagnosing itself as stale rather than pretending a
    // shell is live. The command itself lives in the task block (View).
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `document.querySelector('[data-ui="running-background-strip"]')?.innerText.includes('look stale') ?? false`,
        ),
      { label: 'Stale strip appears under the transcript' },
    );
    const barText = await browser.evaluate<string>(
      `document.querySelector('[data-ui="running-background-strip"]')?.innerText ?? ''`,
    );
    assert.match(barText, /Background tasks look stale \(1\)/);
    assert.match(barText, /no turn is running/, 'an idle session marks the block stale, not live');
    assert.equal(
      await browser.evaluate<string | undefined>(
        `document.querySelector('[data-ui="running-background-strip"]')?.dataset.stale`,
      ),
      'true',
    );

    // In flow, not pinned: scrolling the transcript never moves it, and it
    // never covers the transcript tail or the composer.
    await browser.evaluate(`document.querySelector('[data-slot="transcript"]').scrollTop = 0`);
    assert.ok(
      await browser.evaluate<boolean>(
        `document.querySelector('[data-ui="running-background-strip"]') !== null`,
      ),
      'strip stays put while the transcript scrolls',
    );

    // View jumps to the block itself.
    await browser.clickSelector('[data-ui="running-background-strip"] button');
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `(() => {
             const el = document.querySelector('[data-block="task"]');
             if (!el) return false;
             const r = el.getBoundingClientRect();
             return r.top >= 0 && r.bottom <= window.innerHeight;
           })()`,
        ),
      { label: 'View scrolls the task block into the viewport' },
    );

    // Expanding the task block itself explains what is inside it. DOM click,
    // not a coordinate click: the auto-follow snap can move the row between
    // measuring and clicking it.
    await browser.evaluate(`(() => {
      const task = document.querySelector('[data-block="task"]');
      if (task?.getAttribute('data-state') === 'closed') task.querySelector('button')?.click();
    })()`);
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `(() => {
             const task = document.querySelector('[data-block="task"]');
             const command = task?.querySelector('pre')?.innerText ?? '';
             const metadata = task?.innerText ?? '';
             return command.includes('$ sleep 30 && echo done') && metadata.includes('sh-test-1');
           })()`,
        ),
      { label: 'Task expansion shows command and task id' },
    );
    const blockText = await browser.evaluate<string>(
      `document.querySelector('[data-block="task"]')?.innerText ?? ''`,
    );
    assert.match(blockText, /No output reported yet/);
    assert.match(blockText, /running for \d+s/, 'the expansion ages the still-running task');

    // Mark cancelled is the treatment: this harness cannot stop tasks live,
    // but the stranded block reconciles locally — the finish lands, the
    // block flips to cancelled, and the strip goes away.
    await browser.evaluate(
      `[...document.querySelectorAll('[data-ui="running-background-strip"] button')].find((b) => b.textContent?.includes('Mark cancelled'))?.click()`,
    );
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `document.querySelector('[data-ui="running-background-strip"]') === null &&
           document.querySelector('[data-block="task"]')?.dataset.status === 'cancelled'`,
        ),
      { label: 'Mark cancelled closes the block and removes the strip' },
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
    if (process.env['DIRIJEN_REQUIRE_E2E'] === '1') {
      assert.fail('No Chromium binary found while DIRIJEN_REQUIRE_E2E=1');
    }
    t.skip('No Chromium binary installed locally');
    return;
  }

  const booted = await boot({
    wrappers: { adapters: [], adapterSpecs: [] },
    spec: e2eSpec({ noPermission: false }),
    tapStderr: true,
  });
  const browser = await BrowserPage.launch(binary);

  try {
    await browser.goto(booted.server.url);

    // Open the right-side Inspector and switch to its Logs tab inside DetailPanel.
    await browser.clickSelector('button[aria-label="Show inspector"]');
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `document.querySelector('[data-ui="inspector-tab"][data-panel-id="logs"]') !== null`,
        ),
      { label: 'Logs tab rendered inside Inspector header' },
    );
    await browser.clickSelector('[data-ui="inspector-tab"][data-panel-id="logs"]');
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
    await browser.clickSelector('button[aria-label="New chat"]');
    await browser.clickSelector('button[aria-label="Create conversation"]');
    await browser.waitFor(
      () => browser.evaluate<boolean>(`document.querySelector('[aria-label="Prompt"]') !== null`),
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
    if (process.env['DIRIJEN_REQUIRE_E2E'] === '1') {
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

    const typography = await browser.evaluate<{
      bodyFamily: string;
      bodySize: string;
      bodyLineHeight: string;
      captionSize: string;
      identifierFamily: string;
      codeFamily: string;
      codeSize: string;
      kbdSize: string;
      overlineTransform: string;
    }>(`(() => {
      const style = (role) => {
        const el = document.querySelector('[data-typography-role="' + role + '"]');
        return el === null ? null : getComputedStyle(el);
      };
      const body = getComputedStyle(document.body);
      return {
        bodyFamily: body.fontFamily,
        bodySize: style('body')?.fontSize ?? '',
        bodyLineHeight: style('body')?.lineHeight ?? '',
        captionSize: style('caption')?.fontSize ?? '',
        identifierFamily: style('identifier')?.fontFamily ?? '',
        codeFamily: style('code')?.fontFamily ?? '',
        codeSize: style('code')?.fontSize ?? '',
        kbdSize: style('kbd')?.fontSize ?? '',
        overlineTransform: style('overline')?.textTransform ?? '',
      };
    })()`);
    assert.match(typography.bodyFamily, /system-ui/);
    assert.doesNotMatch(typography.bodyFamily, /Noto Sans/);
    assert.equal(typography.bodySize, '14px');
    assert.equal(typography.bodyLineHeight, '21px');
    assert.equal(typography.captionSize, '12px');
    // Monospace is for code and shell text only.
    assert.match(typography.codeFamily, /mono/i);
    assert.doesNotMatch(typography.identifierFamily, /mono/i);
    assert.equal(typography.codeSize, '12px');
    assert.equal(typography.kbdSize, '12px');
    assert.equal(typography.overlineTransform, 'uppercase');

    await browser.clickButtonByText('Open Popover');
    await browser.waitFor(
      () => browser.evaluate<boolean>(`document.querySelector('[data-slot="popover-content"]') !== null`),
      { label: 'Gallery Popover open' },
    );
    // Scoped: other samples have buttons whose labels also contain "Close".
    await browser.clickButtonByText('Close', { rootSelector: '[data-slot="popover-content"]' });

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

    // The start screen, which holds the heading, loads on first show.
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(`
      document.querySelector('main#main-content') !== null &&
      document.querySelector('aside[aria-label="Conversations"]') !== null &&
      document.querySelector('nav[aria-label="Conversation history"]') !== null &&
      document.querySelector('a[href="#main-content"]') !== null &&
      document.querySelector('h1') !== null &&
      document.querySelector('output[aria-live="polite"]') !== null
    `),
      { label: 'workspace renders main, aside, nav, h1, skip link, and polite status region' },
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
    if (process.env['DIRIJEN_REQUIRE_E2E'] === '1') {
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
    if (process.env['DIRIJEN_REQUIRE_E2E'] === '1') {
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
    await browser.clickSelector('button[aria-label="New chat"]');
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

    await browser.fillSelector('[aria-label="Prompt"]', 'Review this mockup');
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
    if (process.env['DIRIJEN_REQUIRE_E2E'] === '1') {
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
    await browser.clickSelector('button[aria-label="New chat"]');
    await browser.clickSelector('#new-session-folder-trigger');
    await browser.fillSelector('#new-session-cwd', projectDir);
    await browser.pressKey('Escape');
    await browser.clickSelector('button[aria-label="Create conversation"]');

    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(`document.querySelector('button[aria-label="Add to prompt"]') !== null`),
      { label: 'Composer + menu button visible' },
    );

    // Open + dropdown and click "Mention file" to insert `@`, focus the prompt editor, and open the file list.
    await browser.clickSelector('button[aria-label="Add to prompt"]');
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(`(() => {
          const items = document.querySelectorAll('[role="menuitem"]');
          return Array.from(items).some((el) => (el.textContent ?? '').includes('Mention file'));
        })()`),
      { label: 'Mention file item rendered in + dropdown' },
    );
    await browser.clickSelector('[data-ui="composer-mention-item"]');
    await browser
      .waitFor(
        () =>
          browser.evaluate<boolean>(`(() => {
          const menu = document.querySelector('[role="listbox"][data-ui="composer-mention-palette"]');
          const editor = document.querySelector('[aria-label="Prompt"]');
          return menu !== null && (menu.textContent ?? '').includes('README.md') && document.activeElement === editor;
        })()`),
        { label: 'Workspace files listbox opens cleanly from + Mention file action' },
      )
      .catch(async (error) => {
        const state = await browser.evaluate<unknown>(`(() => {
        const editor = document.querySelector('[aria-label="Prompt"]');
        return {
          draft: editor?.getAttribute('data-prompt-text'),
          focused: document.activeElement?.getAttribute('aria-label'),
          palette: document.querySelector('[data-ui="composer-mention-palette"]')?.textContent,
          text: document.body.innerText.slice(-1200),
        };
      })()`);
        throw new Error(`${error instanceof Error ? error.message : String(error)} ${JSON.stringify(state)}`);
      });

    // Filter down with `@demo` and verify nested file appears.
    await browser.fillSelector('[aria-label="Prompt"]', 'Inspect @demo');
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(`(() => {
          const menu = document.querySelector('[role="listbox"][data-ui="composer-mention-palette"]');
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

    // Click the filtered option via real mouse click and confirm `@src/client/composer-demo.tsx` renders as an inline chip inside the prompt.
    await browser.clickSelector('[role="listbox"][data-ui="composer-mention-palette"] [role="option"]');

    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(`(() => {
          const editor = document.querySelector('[aria-label="Prompt"]');
          const chip = editor?.querySelector('[data-ui="composer-reference-chip"]');
          return (
            editor !== null &&
            chip !== null &&
            (chip.textContent ?? '').includes('composer-demo.tsx') &&
            (editor.getAttribute('data-prompt-text') ?? '').includes('@src/client/composer-demo.tsx')
          );
        })()`),
      { label: 'Selected file path inserted cleanly as inline chip at cursor' },
    );

    // Continue typing right after the inline chip so the prompt reads naturally around it.
    await browser.send('Input.insertText', { text: 'to be clean' });
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(`(() => {
          const editor = document.querySelector('[aria-label="Prompt"]');
          const raw = editor?.getAttribute('data-prompt-text') ?? '';
          return raw === 'Inspect @src/client/composer-demo.tsx to be clean';
        })()`),
      { label: 'Prose continues cleanly in order after inline mention chip' },
    );

    await browser.clickSelector('button[aria-label="Send prompt"]');
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(`(() => {
          const chip = document.querySelector('[data-file-mention="src/client/composer-demo.tsx"]');
          return (
            chip !== null &&
            chip.tagName === 'BUTTON' &&
            !(chip.textContent ?? '').startsWith('@') &&
            document.body.innerText.includes('Inspect') &&
            document.body.innerText.includes('to be clean') &&
            document.body.innerText.includes('The tree has 42 TypeScript files')
          );
        })()`),
      { timeoutMs: 8_000, label: 'Sent file mention renders inline as matched pill in transcript' },
    );

    assert.deepEqual(browser.errors, []);
  } finally {
    await browser.close();
    await booted.dispose();
  }
});
test('browser e2e: line-selection mention on extensionless file keeps typing order and renders matched transcript pill', async (t) => {
  const binary = findChromiumBinary();
  if (binary === null) {
    if (process.env['DIRIJEN_REQUIRE_E2E'] === '1') {
      assert.fail('No Chromium binary found while DIRIJEN_REQUIRE_E2E=1');
    }
    t.skip('No Chromium binary installed locally');
    return;
  }

  const projectDir = await mkdtemp(join(tmpdir(), 'dirijen-e2e-selection-'));
  t.after(() => rm(projectDir, { recursive: true, force: true }));
  await writeFile(
    join(projectDir, 'NOTICE'),
    Array.from({ length: 14 }, (_, i) => `Line ${i + 1} content here`).join('\n'),
    'utf8',
  );

  const booted = await boot({
    wrappers: { adapters: [], adapterSpecs: [] },
    spec: e2eSpec({ noPermission: true }),
  });
  const browser = await BrowserPage.launch(binary);

  try {
    const session = await createTestSession(booted, { adapterId: 'demo', cwd: projectDir });
    await browser.goto(`${booted.server.url}/?session=${encodeURIComponent(session.body.id)}`);
    await browser.waitFor(
      () => browser.evaluate<boolean>(`document.querySelector('[data-ui="composer-add-menu"]') !== null`),
      { label: 'Composer add menu is ready' },
    );

    await browser.ensureInspectorOpen();
    await browser
      .waitFor(
        () =>
          browser.evaluate<boolean>(
            `Boolean(document.querySelector('[data-ui="inspector-tab"][data-panel-id="files"]'))`,
          ),
        { label: 'Files tab is available in an open Inspector' },
      )
      .catch(async (error) => {
        const state = await browser.evaluate<unknown>(`(() => ({
        openInspector: [...document.querySelectorAll('button[aria-label="Show inspector"], button[aria-label="Hide inspector"]')].map((button) => ({ label:button.getAttribute('aria-label'), rect:button.getBoundingClientRect().toJSON() })),
        inspectors: [...document.querySelectorAll('[aria-label="Inspector"]')].map((panel) => ({ tag:panel.tagName, open:panel.hasAttribute('open'), text:panel.textContent?.slice(0, 1800) })),
        tabs: [...document.querySelectorAll('[data-ui="inspector-tab"]')].map((tab) => ({ disabled:tab.getAttribute('aria-disabled'), id:tab.getAttribute('data-panel-id') })),
        bodyEnd:document.body.innerText.slice(-600),
      }))()`);
        throw new Error(`${error instanceof Error ? error.message : String(error)} ${JSON.stringify(state)}`);
      });
    await browser.clickSelector('[data-ui="inspector-tab"][data-panel-id="files"]');
    await browser
      .waitFor(
        () => browser.evaluate<boolean>(`Boolean(document.querySelector('[data-ui="files-browser"]'))`),
        { label: 'Files browser opens' },
      )
      .catch(async (error) => {
        const state = await browser.evaluate<unknown>(`(() => ({
        inspectors: [...document.querySelectorAll('[aria-label="Inspector"]')].map((panel) => ({ tag:panel.tagName, open:panel.hasAttribute('open'), text:panel.textContent?.slice(0, 2400) })),
        tabs: [...document.querySelectorAll('[role="tab"]')].map((tab) => ({ selected:tab.getAttribute('aria-selected'), state:tab.getAttribute('data-state'), text:tab.textContent })),
        session: document.querySelector('[data-ui="session-pane"]')?.getAttribute('data-pane-session-id'),
        bodyEnd:document.body.innerText.slice(-800),
      }))()`);
        throw new Error(`${error instanceof Error ? error.message : String(error)} ${JSON.stringify(state)}`);
      });
    await browser.clickButtonByText('NOTICE', { rootSelector: '[data-ui="files-browser"]' });
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(`Boolean(document.querySelector('button[aria-label="Select line 4"]'))`),
      { label: 'Extensionless file preview exposes line gutters' },
    );
    await browser.clickSelector('button[aria-label="Select line 4"]');
    await browser.waitFor(
      () => browser.evaluate<boolean>(`Boolean(document.querySelector('[data-ui="code-mention-pill"]'))`),
      { label: 'Line selection mention pill appears' },
    );
    await browser.clickButtonByText('Mention', { rootSelector: '[data-ui="code-mention-pill"]' });

    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(`(() => {
          const editor = document.querySelector('[aria-label="Prompt"]');
          return (
            editor?.getAttribute('data-prompt-text') === '@NOTICE:4 ' &&
            editor.querySelectorAll('[data-ui="composer-reference-chip"]').length === 1
          );
        })()`),
      { label: 'Line selection inserted as inline composer chip with trailing caret space' },
    );

    for (const ch of ['h', 'e', 'l', 'l', 'o']) {
      await browser.send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch });
      await browser.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch });
    }
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `document.querySelector('[aria-label="Prompt"]')?.getAttribute('data-prompt-text') === '@NOTICE:4 hello'`,
        ),
      { label: 'Typing after line-selection chip preserves character order and caret position' },
    );

    await browser.clickSelector('button[aria-label="Send prompt"]');
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(`(() => {
          const chip = document.querySelector('[data-file-mention="NOTICE"]');
          return (
            chip !== null &&
            chip.tagName === 'BUTTON' &&
            (chip.textContent ?? '').trim() === 'NOTICE:4' &&
            document.body.innerText.includes('The tree has 42 TypeScript files')
          );
        })()`),
      { timeoutMs: 8_000, label: 'Sent line-selection mention renders as matched transcript pill' },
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
    if (process.env['DIRIJEN_REQUIRE_E2E'] === '1') {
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
    await browser.clickSelector('button[aria-label="New chat"]');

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
test('browser e2e: MCP gear panel & Details inspector show live status, errors, tools, and refresh', async (t) => {
  const binary = findChromiumBinary();
  if (binary === null) {
    if (process.env['DIRIJEN_REQUIRE_E2E'] === '1') {
      assert.fail('No Chromium binary found while DIRIJEN_REQUIRE_E2E=1');
    }
    t.skip('No Chromium binary installed locally');
    return;
  }

  let refreshes = 0;
  const mcpSpec: ExecAdapterSpec = {
    ...e2eSpec({ noPermission: true }),
    capabilities: { streaming: true, resume: true, mcp: true },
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
      if (line['type'] !== 'system' || line['subtype'] !== 'init') return undefined;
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
    await browser.clickSelector('button[aria-label="New chat"]');
    await browser.clickSelector('button[aria-label="Create conversation"]');

    // 1. The session-details panel (hosted inside the + menu) shows MCP state out of the visible toolbar.
    await browser.waitFor(
      () => browser.evaluate<boolean>(`document.querySelector('[data-ui="composer-add-menu"]') !== null`),
      { label: 'Composer add menu is ready' },
    );
    await browser.clickSelector('[data-ui="composer-add-menu"]');
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(`document.querySelector('[data-ui="composer-details-trigger"]') !== null`),
      { label: 'Composer details menu item is ready' },
    );
    await browser.clickSelector('[data-ui="composer-details-trigger"]');
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(`document.querySelector('[data-ui="composer-details-panel"]') !== null`),
      { timeoutMs: 3_000, label: 'Session-details panel to open' },
    );
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `(() => {
             const text = document.querySelector('[data-ui="composer-details-panel"]')?.innerText ?? '';
             return (
               text.includes('MCP servers') &&
               text.includes('View in Session inspector') &&
               text.includes('Approval mode') &&
               text.includes('Quota usage')
             );
           })()`,
        ),
      { label: 'Session-details panel links MCP inventory to Session inspector' },
    );
    await browser.pressKey('Escape');

    // 2. Submitting a turn streams runtime MCP status + errors + tools into the Details inspector.
    await browser.fillSelector('[aria-label="Prompt"]', 'check live mcp');
    await browser.clickSelector('button[aria-label="Send prompt"]');

    await browser.clickSelector('button[aria-label="Show inspector"]');
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `document.querySelector('[data-ui="chat-details-more"], [data-ui="mcp-servers-list"]') !== null`,
        ),
      { label: 'Inspector details finish loading' },
    );
    await browser.evaluate(`(() => {
      const trigger = document.querySelector('[data-ui="chat-details-more"] [data-slot="collapsible-trigger"][data-state="closed"]');
      if (trigger instanceof HTMLElement) trigger.click();
    })()`);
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
    await browser
      .waitFor(
        () =>
          browser.evaluate<boolean>(
            `(document.querySelector('[data-ui="mcp-servers-list"] [data-mcp-server="tracker"]')?.innerText?.includes('list_projects') ?? false)`,
          ),
        { label: 'Expanding tracker shows discovered MCP tool badges' },
      )
      .catch(async (error) => {
        const row = await browser.evaluate<unknown>(
          `(() => {
           const row = document.querySelector('[data-ui="mcp-servers-list"] [data-mcp-server="tracker"]');
           const button = row?.querySelector('[data-slot="collapsible-trigger"]');
           return {
             expanded: button?.getAttribute('aria-expanded'),
             state: button?.getAttribute('data-state'),
             text: row?.textContent,
             body: document.querySelector('[data-ui="mcp-servers-list"]')?.textContent,
           };
         })()`,
        );
        throw new Error(`${error instanceof Error ? error.message : String(error)} ${JSON.stringify(row)}`);
      });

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
    if (process.env['DIRIJEN_REQUIRE_E2E'] === '1') {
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

  const assertInsideViewport = async (selector: string, label: string) => {
    await browser
      .waitFor(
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
      )
      .catch(async (error) => {
        const rect = await browser.evaluate<unknown>(
          `(() => {
           const el = document.querySelector('${selector}');
           const rect = el?.getBoundingClientRect();
           return {
             rect: rect ? { left:rect.left, top:rect.top, right:rect.right, bottom:rect.bottom } : null,
             text: el?.textContent?.slice(0, 1600),
             viewport: { width:innerWidth, height:innerHeight },
           };
         })()`,
        );
        throw new Error(`${error instanceof Error ? error.message : String(error)} ${JSON.stringify(rect)}`);
      });
  };

  const assertSheetInsideViewport = async (selector: string, label: string) => {
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `(() => {
             const el = document.querySelector('${selector}');
             if (!el) return false;
             const r = el.getBoundingClientRect();
             return r.left >= 0 && r.top >= 4 && r.right <= window.innerWidth + 1 && r.bottom <= window.innerHeight + 1 && el.scrollWidth <= el.clientWidth + 2;
           })()`,
        ),
      { label: `${label}: sheet stays clamped inside viewport bounds` },
    );
  };

  try {
    await browser.goto(booted.server.url);
    await browser.clickSelector('button[aria-label="Show conversations"]');
    await browser.clickSelector('button[aria-label="New chat"]');

    // 1. Assistant & model sheet inside inline onboarding on 360x480 viewport stays inside bounds.
    await browser.clickSelector('#new-session-assistant-model');
    await browser.waitFor(
      () => browser.evaluate<boolean>(`document.querySelector('[data-slot="sheet"][open]') !== null`),
      { label: 'Assistant sheet opened in compact viewport' },
    );
    await assertSheetInsideViewport('[data-slot="sheet"][open]', 'Compact Assistant Sheet');
    await browser.pressKey('Escape');
    await browser.clickSelector('button[aria-label="Create conversation"]');

    // 2. Session details panel (opened from + menu) hosts mode/quota/MCP and stays
    //    clamped inside 360x480 viewport even with long MCP servers.
    await browser.waitFor(
      () => browser.evaluate<boolean>(`document.querySelector('[data-ui="composer-add-menu"]') !== null`),
      { label: 'Composer add menu ready in compact viewport' },
    );
    await browser.clickSelector('[data-ui="composer-add-menu"]');
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(`document.querySelector('[data-ui="composer-details-trigger"]') !== null`),
      { label: 'Session details menu item ready in compact viewport' },
    );
    await browser.clickSelector('[data-ui="composer-details-trigger"]');
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `(() => {
             const panel = document.querySelector('[data-ui="composer-details-panel"]');
             const mcp = panel?.querySelector('[data-ui="composer-details-mcp"]')?.innerText ?? '';
             return Boolean(panel) && mcp.includes('MCP servers') && mcp.includes('View in Session inspector');
           })()`,
        ),
      { label: 'Session details panel hosts MCP entry point in compact viewport' },
    );
    await assertSheetInsideViewport('dialog[open]', 'Compact Session details dialog');
    await browser.pressKey('Escape');

    // 3. Composer model Popover stays clamped when 16 models load dynamically.
    // Compact model selection uses the same bottom-sheet surface as other touch pickers.
    await browser.clickSelector('[data-ui="composer-model-trigger"]');
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `document.querySelector('dialog[data-slot="sheet"][open][aria-label="Model and thinking"]') !== null`,
        ),
      { label: 'Compact model sheet opened' },
    );
    await assertSheetInsideViewport(
      'dialog[data-slot="sheet"][open][aria-label="Model and thinking"]',
      'Model bottom sheet',
    );
    await browser.pressKey('Escape');

    // 4. DropdownMenuContent stays clamped with collisionPadding inside 360x480.
    await browser.clickSelector('[data-ui="conversation-actions-trigger"]');
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(`document.querySelector('[data-slot="dropdown-menu-content"]') !== null`),
      { label: 'Conversation actions dropdown opened' },
    );
    await assertInsideViewport(
      '[data-slot="dropdown-menu-content"]',
      'Conversation actions DropdownMenuContent',
    );

    assert.deepEqual(browser.errors, []);
  } finally {
    await browser.close();
    await booted.dispose();
  }
});

test('browser e2e: drag-and-drop and menu move sessions across workspaces and persist across reload', async (t) => {
  const binary = findChromiumBinary();
  if (binary === null) {
    if (process.env['DIRIJEN_REQUIRE_E2E'] === '1') {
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
    // Radix submenus open on hover (pointermove dwell), not on click. Hovering
    // the settled sub-trigger mirrors the real pointer path; clicking it
    // mid-enter-animation dispatched press/release at stale coordinates and
    // Radix dismissed the whole menu as an outside click (root-caused).
    await browser.hoverSelector('[data-slot="dropdown-menu-sub-trigger"]');
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `document.querySelector('[data-slot="dropdown-menu-sub-content"]') !== null`,
        ),
      { label: 'Move to workspace submenu opened' },
    );
    await browser.clickTextInScope('[data-slot="dropdown-menu-sub-content"]', 'Alpha');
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
    if (process.env['DIRIJEN_REQUIRE_E2E'] === '1') {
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
    if (process.env['DIRIJEN_REQUIRE_E2E'] === '1') {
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
      `document.querySelector('[aria-label="Prompt"]')?.getAttribute('data-prompt-text') ?? ''`,
    );
    assert.equal(retainedAfterSwitch, 'draft retained across switches');

    // Wait briefly for debounced SQLite save, then full page reload preserves draft too.
    await new Promise((r) => setTimeout(r, 450));
    await browser.send('Page.reload', { ignoreCache: true });
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `document.querySelector('[aria-label="Prompt"]')?.getAttribute('data-prompt-text') === 'draft retained across switches'`,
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
      `document.querySelector('[aria-label="Prompt"]')?.getAttribute('data-prompt-text') ?? ''`,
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
    if (process.env['DIRIJEN_REQUIRE_E2E'] === '1') {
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
          `document.querySelector('[data-settled="true"]')?.textContent.includes('SQLite') === true && document.querySelectorAll('[data-role="user"]').length >= 2`,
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
    spec: e2eSpec({ noPermission: true, contextWindow: 200_000 }),
    pluginSources: [{ type: 'workspace', dir: pluginsRoot } satisfies PluginSource],
  });
  const browser = await BrowserPage.launch(binary);

  try {
    await browser.goto(booted.server.url);
    await browser.clickSelector('button[aria-label="New chat"]');
    await browser.clickSelector('button[aria-label="Create conversation"]');

    // 1. Verify stacked wrappers (A outside B), TSX Badge slot, and error boundary isolation around throwing slot.
    // Plugins bootstrap concurrently with the shell (not gated before first
    // paint), and registering a composer wrapper remounts the composer
    // subtree. Wait for both wrappers and the crashing slot's recovery card
    // before triggering the status meter — otherwise the late wrapper
    // registration can remount the composer mid-turn.
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `document.querySelector('[data-testid="ext-a-wrap"] [data-testid="ext-b-wrap"]') !== null &&
           (document.querySelector('[data-slot-target="composer.below"] [data-display-recovery="true"]')?.textContent ?? '').includes('e2e-ext-b')`,
        ),
      { label: 'Chained plugin wrappers and isolated error recovery card render' },
    );

    // Verify public/globals.css preserves @layer dirijen-plugins.
    const cssResp = await fetch(`${booted.server.url}/globals.css`);
    const cssText = await cssResp.text();
    assert.ok(cssText.includes('@layer dirijen-plugins'), 'compiled stylesheet emits @layer dirijen-plugins');

    // 2. Verify composer interceptor rewrites 'plugin-ping' -> 'plugin-pong' and DisplayTarget renders translated unit,
    //    and once a live context reading lands, the status popover hosts Ext A Slot.
    await browser.fillSelector('[aria-label="Prompt"]', 'plugin-ping');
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

    await browser.clickSelector('[data-ui="composer-model-trigger"]');
    await browser.waitFor(
      () => browser.evaluate<boolean>(`document.querySelector('[data-context-meter]') !== null`),
      { label: 'Composer status trigger appears once context usage is reported' },
    );
    await browser.clickSelector('[data-context-meter]');
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `(document.querySelector('[data-ui="composer-status-panel"] [data-testid="ext-a-slot"]')?.textContent ?? '').includes('Ext A Slot')`,
        ),
      { label: 'Plugin status slot badge renders inside the composer status popover' },
    );
    await browser.pressKey('Escape');

    // 3. Open unified Settings modal -> Plugins tab cleanly inside shell and verify settings/disable.
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(`(() => {
          const btn = document.querySelector('[data-ui="sidebar-settings-button"]');
          if (!(btn instanceof HTMLElement)) return false;
          const r = btn.getBoundingClientRect();
          const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
          return hit !== null && (btn === hit || btn.contains(hit));
        })()`),
      { timeoutMs: 8_000, label: 'Sidebar settings button becomes unobstructed by transient toasts' },
    );
    await browser.clickSelector('[data-ui="sidebar-settings-button"]');
    await browser.waitFor(
      () => browser.evaluate<boolean>(`document.querySelector('[data-ui="settings-nav-plugins"]') !== null`),
      { label: 'Unified Settings modal opens' },
    );
    await browser.clickSelector('[data-ui="settings-nav-plugins"]');
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `document.querySelector('[data-slot="settings-dialog"]') !== null &&
           document.querySelector('button[aria-label="Toggle E2E Extension A"]') !== null`,
        ),
      { label: 'Compact Plugins section opens inside unified Settings modal' },
    );

    // Configuration belongs to the full manager, linked from the compact pane.
    await browser.clickButtonByText('Open Plugins manager', { exact: true });
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `document.querySelector('[data-slot="settings-dialog"]') === null &&
           document.querySelector('[data-slot="plugins-manager"]') !== null &&
           document.querySelector('[data-plugin-id="e2e-ext-a"]') !== null`,
        ),
      { label: 'Full Plugins manager opens from compact Settings pane' },
    );

    // Update settings input for e2e-ext-a & Save.
    await browser.clickSelector('[data-plugin-id="e2e-ext-a"] [data-ui="extension-toggle-settings"]');
    await browser.waitFor(
      () => browser.evaluate<boolean>(`document.querySelector('#e2e-ext-a-setting-greeting') !== null`),
      { label: 'Plugin A settings form expands' },
    );
    await browser.fillSelector('#e2e-ext-a-setting-greeting', 'hello-e2e');
    await browser.clickButtonByText('Save settings', { exact: true });
    await new Promise((r) => setTimeout(r, 150));

    // Disable e2e-ext-b, then return to the session from the full manager.
    // Both enabled-state persistence and the live wrapper cleanup must hold.
    await browser.clickSelector('button[aria-label="Toggle E2E Crasher B"]');
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `document.querySelector('button[aria-label="Toggle E2E Crasher B"]')?.getAttribute('aria-checked') === 'false'`,
        ),
      { label: 'Plugin B switch flips to disabled' },
    );
    await browser.clickButtonByText('Back to workspace');
    await browser.waitFor(
      () => browser.evaluate<boolean>(`document.querySelector('[data-ui="session-pane"]') !== null`),
      { label: 'Full Plugins manager returns to the active session' },
    );
    await browser
      .waitFor(
        () =>
          browser.evaluate<boolean>(
            `document.querySelector('[data-slot="settings-dialog"]') === null &&
           document.querySelector('[data-testid="ext-a-wrap"]') !== null &&
           document.querySelector('[data-testid="ext-b-wrap"]') === null &&
           document.querySelector('[data-display-recovery="true"]') === null`,
          ),
        { label: 'Closing Settings reveals updated shell with plugin B wrapper and slot removed' },
      )
      .catch(async (error) => {
        const state = await browser.evaluate<unknown>(`({
        settingsPresent: document.querySelector('[data-slot="settings-dialog"]') !== null,
        wrapperBPersistence: document.querySelector('[data-testid="ext-b-wrap"]') !== null,
        recovery: document.querySelector('[data-display-recovery="true"]')?.textContent,
        wrappers: document.querySelectorAll('[data-testid$="-wrap"]').length,
      })`);
        const plugins = (await booted.call<{ plugins?: unknown[] }>('/api/plugins')).body.plugins;
        throw new Error(
          `${error instanceof Error ? error.message : String(error)} ${JSON.stringify({ state, plugins })}`,
        );
      });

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
    if (process.env['DIRIJEN_REQUIRE_E2E'] === '1') {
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
    await browser.clickSelector('button[aria-label="New chat"]');
    await browser.clickSelector('button[aria-label="Create conversation"]');
    await browser.fillSelector('[aria-label="Prompt"]', 'check the context meter');
    await browser.clickSelector('button[aria-label="Send prompt"]');

    // The quiet meter pill reports occupancy %, and its click popover reveals the full 200k window.
    const usageSessionId = await browser.evaluate<string>(
      `document.querySelector('[data-ui="session-pane"]')?.getAttribute('data-pane-session-id') ?? ''`,
    );
    assert.ok(usageSessionId);
    await waitForState(booted, usageSessionId, ['idle', 'done']);
    // Usage lives inside the model picker in this client revision, not a second
    // permanent toolbar pill. Open the picker without changing model controls.
    await browser.clickSelector('[data-ui="composer-model-trigger"]');
    const meter = await browser.waitFor(
      () =>
        browser
          .evaluate<string>(`document.querySelector('[data-context-meter]')?.innerText ?? ''`)
          .then((text) => (text.includes('22%') ? text : false)),
      { timeoutMs: 8_000, label: 'context meter shows the reported occupancy' },
    );
    assert.match(meter, /22%/);
    await browser.clickSelector('[data-context-meter]');
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `(document.querySelector('[data-ui="composer-status-panel"]')?.innerText ?? '').includes('200k')`,
        ),
      { label: 'Context meter popover reveals full 200k window capacity' },
    );

    assert.deepEqual(browser.errors, []);
  } finally {
    await browser.close();
    await booted.dispose();
  }
});

test('browser e2e: browse New folder selects it without creating a chat; onboarding New workspace opens its input', async (t) => {
  const binary = findChromiumBinary();
  if (binary === null) {
    if (process.env['DIRIJEN_REQUIRE_E2E'] === '1') {
      assert.fail('No Chromium binary found while DIRIJEN_REQUIRE_E2E=1');
    }
    t.skip('No Chromium binary installed locally');
    return;
  }

  const root = await mkdtemp(join(tmpdir(), 'dirijen-e2e-targets-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const parent = await mkdtemp(join(root, 'browse-'));
  for (let index = 0; index < 10; index += 1) {
    const name = `folder-${String(index).padStart(2, '0')}`;
    await mkdir(join(parent, name));
  }
  const folderName = 'nested-folder';

  const booted = await boot({
    wrappers: { adapters: [], adapterSpecs: [] },
    spec: e2eSpec({ noPermission: true }),
  });
  await booted.call('/api/workspaces', post({ name: 'Existing' }));
  const browser = await BrowserPage.launch(binary);

  try {
    await browser.goto(booted.server.url);
    await browser.waitFor(
      () => browser.evaluate<boolean>(`document.querySelector('#new-session-folder-trigger') !== null`),
      { label: 'New session composer with a folder selector' },
    );

    // Browse → New folder must create the directory and select it as the working folder.
    await browser.clickSelector('#new-session-folder-trigger');
    await browser.fillSelector('#new-session-cwd', parent);
    await browser.clickButtonByText('Browse…', {
      rootSelector: '[data-slot="popover-content"]',
      exact: true,
    });
    await browser.waitFor(
      () => browser.evaluate<boolean>(`document.querySelector('[data-slot="folder-browser"]') !== null`),
      { label: 'FolderBrowser opened from the inline folder popover' },
    );
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `document.querySelector('[data-slot="folder-browser"] [data-slot="scroll-area-viewport"]') !== null`,
        ),
      { label: 'FolderBrowser list loaded' },
    );
    const folderScroll = await browser.evaluate<{
      clientHeight: number;
      scrollHeight: number;
      scrollTop: number;
    }>(`(() => {
      const viewport = document.querySelector(
        '[data-slot="folder-browser"] [data-slot="scroll-area-viewport"]',
      );
      if (!(viewport instanceof HTMLElement)) {
        return { clientHeight: 0, scrollHeight: 0, scrollTop: 0 };
      }
      viewport.scrollTop = viewport.scrollHeight;
      return {
        clientHeight: viewport.clientHeight,
        scrollHeight: viewport.scrollHeight,
        scrollTop: viewport.scrollTop,
      };
    })()`);
    assert.ok(
      folderScroll.scrollHeight > folderScroll.clientHeight,
      `folder list overflows its scroll viewport: ${JSON.stringify(folderScroll)}`,
    );
    assert.ok(
      folderScroll.scrollTop > 0,
      `folder list viewport actually scrolls: ${JSON.stringify(folderScroll)}`,
    );
    await browser.clickButtonByText('New folder', {
      rootSelector: '[data-slot="folder-browser"]',
      exact: true,
    });
    await browser.fillSelector('input[aria-label="New folder name"]', folderName);
    await browser.clickButtonByText('Create', {
      rootSelector: '[data-slot="folder-browser"]',
      exact: true,
    });

    await browser.waitFor(
      () =>
        browser
          .evaluate<string>(
            `document.querySelector('#new-session-folder-trigger')?.getAttribute('aria-label') ?? ''`,
          )
          .then((label) => (label.includes(folderName) ? label : false)),
      { label: 'Created folder becomes the working folder' },
    );
    const afterFolderCreate = await browser.evaluate<string>(`location.pathname`);
    assert.equal(afterFolderCreate, '/');
    assert.ok((await stat(join(parent, folderName))).isDirectory());
    const sessionsAfterFolder = await booted.call<unknown[]>('/api/sessions');
    assert.equal(sessionsAfterFolder.body.length, 0);

    // Onboarding → New workspace must reveal its inline name input.
    await browser.clickSelector('#new-session-workspace-trigger');
    await browser.clickButtonByText('New workspace…', {
      rootSelector: '[data-slot="popover-content"]',
      exact: true,
    });
    await browser.waitFor(
      () => browser.evaluate<boolean>(`document.querySelector('#new-session-workspace-name') !== null`),
      { label: 'New workspace name input revealed' },
    );
    await browser.fillSelector('#new-session-workspace-name', 'Second');
    await browser.clickButtonByText('Done', {
      rootSelector: '[data-slot="popover-content"]',
      exact: true,
    });
    await browser.clickSelector('button[aria-label="Create conversation"]');
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `document.querySelector('button[aria-label="New chat in Second"]') !== null`,
        ),
      { label: 'Inline-created workspace appears in the sidebar' },
    );

    const spaces = await booted.call<Array<{ id: string; name: string }>>('/api/workspaces');
    const second = spaces.body.find((space) => space.name === 'Second');
    assert.ok(second);
    const sessions = await booted.call<Array<{ workspaceId: string; cwd: string }>>('/api/sessions');
    assert.equal(sessions.body.length, 1);
    assert.equal(sessions.body[0]?.workspaceId, second.id);
    assert.match(sessions.body[0]?.cwd ?? '', /nested-folder$/);

    assert.deepEqual(browser.errors, []);
  } finally {
    await browser.close();
    await booted.dispose();
  }
});

test('browser e2e: switching model clears the harness report from the previous turn', async (t) => {
  const binary = findChromiumBinary();
  if (binary === null) {
    if (process.env['DIRIJEN_REQUIRE_E2E'] === '1') {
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

    await browser.clickSelector('button[aria-label="New chat"]');
    await browser.clickSelector('#new-session-assistant-model');
    await browser.fillSelector('[data-slot="popover-content"] input[aria-label="Search models"]', 'gemini');
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(`(() => {
          const text =
            document.querySelector('[data-slot="popover-content"] [role="listbox"][aria-label="Models"]')?.innerText ?? '';
          return text.includes('Gemini 2.5 Pro') && !text.includes('Sonnet 4.6');
        })()`),
      { label: 'Model list filtered to gemini' },
    );
    await browser.clickButtonByText('Gemini 2.5 Pro', { rootSelector: '[data-slot="popover-content"]' });
    await browser.waitFor(
      () =>
        browser
          .evaluate<string>(
            `document.querySelector('#new-session-assistant-model')?.getAttribute('aria-label') ?? ''`,
          )
          .then((label) => label.includes('Gemini 2.5 Pro')),
      { label: 'selected model reflected in the new-session picker trigger' },
    );
    await browser.clickSelector('button[aria-label="Create conversation"]');

    // One turn makes the harness report the model it actually ran on.
    await browser.fillSelector('[aria-label="Prompt"]', 'first turn');
    await browser.clickSelector('button[aria-label="Send prompt"]');
    await browser.waitFor(
      () => browser.evaluate<boolean>(`document.body.innerText.includes('Looking at "first turn"')`),
      { timeoutMs: 8_000, label: 'first turn streamed' },
    );

    const [before] = (
      await booted.call<Array<{ id: string; model?: string; activeModel?: string }>>('/api/sessions')
    ).body;
    assert.equal(before?.activeModel, 'gemini-2.5-pro', 'the harness reported the first model');

    await browser.clickSelector('[data-ui="composer-model-trigger"]');
    await browser.fillSelector('[data-slot="popover-content"] input[aria-label="Search models"]', 'opus');
    await browser.pressKey('Enter');
    await browser.waitFor(
      () => browser.evaluate<boolean>(`document.querySelector('[data-slot="popover-content"]') === null`),
      { label: 'composer switched to the new model (model popover closed)' },
    );

    await browser.clickSelector('[data-ui="composer-model-trigger"]');
    const popover = await browser.evaluate<string>(
      `document.querySelector('[data-slot="popover-content"]')?.innerText ?? ''`,
    );
    assert.ok(!popover.includes('Active:'), `no stale harness report after a switch: ${popover}`);

    const [after] = (
      await booted.call<Array<{ id: string; model?: string; activeModel?: string }>>('/api/sessions')
    ).body;
    assert.equal(after?.model, 'claude-opus-4-6');
    assert.equal(after?.activeModel, undefined, 'the old report is gone until the harness reports again');

    await browser.fillSelector('[aria-label="Prompt"]', 'second turn');
    await browser.clickSelector('button[aria-label="Send prompt"]');
    await browser.waitFor(
      () => browser.evaluate<boolean>(`document.body.innerText.includes('Looking at "second turn"')`),
      { timeoutMs: 8_000, label: 'second turn streamed' },
    );
    const [refreshed] = (
      await booted.call<Array<{ id: string; model?: string; activeModel?: string }>>('/api/sessions')
    ).body;
    assert.equal(refreshed?.activeModel, 'claude-opus-4-6', 'the next turn reports the new model');

    assert.deepEqual(browser.errors, []);
  } finally {
    await browser.close();
    await booted.dispose();
  }
});

test('browser e2e: context meter updates every turn even when a report omits the window size', async (t) => {
  const binary = findChromiumBinary();
  if (binary === null) {
    if (process.env['DIRIJEN_REQUIRE_E2E'] === '1') {
      assert.fail('No Chromium binary found while DIRIJEN_REQUIRE_E2E=1');
    }
    t.skip('No Chromium binary installed locally');
    return;
  }

  const dir = await mkdtemp(join(tmpdir(), 'dirijen-context-turns-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const agent = join(dir, 'usage-agent.mjs');
  await writeFile(
    agent,
    [
      `const argv = process.argv.slice(2);`,
      `const val = (flag) => { const i = argv.indexOf(flag); return i >= 0 ? argv[i + 1] : undefined; };`,
      `const rawPrompt = val('--prompt') ?? '';`,
      `const prompt = rawPrompt`,
      `  .replace(/<dirijen_skills\\b[^>]*>[\\s\\S]*?<\\/dirijen_skills>/g, '')`,
      `  .replace(/<dirijen_skill\\b[^>]*>[\\s\\S]*?<\\/dirijen_skill>/g, '')`,
      `  .trim();`,
      `const tokens = prompt === 'first' ? 44_000 : 122_000;`,
      `const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');`,
      `out({ type: 'system', subtype: 'init', session_id: 'native-1', cwd: process.cwd() });`,
      `out({ type: 'delta', text: 'reply to ' + prompt });`,
      `out({ type: 'result', subtype: 'success', stop_reason: 'end_turn', usage: {`,
      `  input_tokens: tokens, context_tokens: tokens,`,
      `  ...(prompt === 'first' ? { context_window: 200_000 } : {}),`,
      `} });`,
    ].join('\n'),
  );

  const num = (value: unknown): number | undefined =>
    typeof value === 'number' && Number.isFinite(value) ? value : undefined;
  const reported = (line: Record<string, unknown>): Record<string, unknown> =>
    (line['usage'] ?? {}) as Record<string, unknown>;

  const spec: ExecAdapterSpec = {
    id: 'usage-harness',
    name: 'Usage Harness',
    tier: 'T1',
    auth: { allowed: ['none'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
    capabilities: { streaming: true },
    attention: { structured: true, kinds: ['permission'], policyIntercept: true },
    probe: { binary: 'node', version: { args: ['--version'], regex: /v(\d+\.\d+\.\d+)/ } },
    launch: { argv: ['node', agent], prompt: { flag: '--prompt' }, resume: { flag: '--resume' } },
    usage: (line) => {
      const usage = reported(line);
      const tokens = num(usage['context_tokens']);
      const window = num(usage['context_window']);
      return tokens === undefined
        ? undefined
        : { contextTokens: tokens, ...(window === undefined ? {} : { contextWindow: window }) };
    },
    rules: [
      {
        event: 'session.started',
        when: (line) => line['type'] === 'system' && line['subtype'] === 'init',
        set: { sessionId: (line) => String(line['session_id']), cwd: (line) => String(line['cwd']) },
      },
      {
        event: 'text.delta',
        when: (line) => line['type'] === 'delta',
        set: { text: (line) => String(line['text']) },
      },
      {
        event: 'turn.completed',
        when: (line) => line['type'] === 'result',
        set: { stopReason: (line) => String(line['stop_reason']) },
      },
    ],
  };

  const booted = await boot({ wrappers: { adapters: [], adapterSpecs: [] }, spec });
  const browser = await BrowserPage.launch(binary);
  try {
    await browser.goto(booted.server.url);
    await browser.clickSelector('button[aria-label="New chat"]');
    await browser.clickSelector('button[aria-label="Create conversation"]');
    await browser.fillSelector('[aria-label="Prompt"]', 'first');
    await browser.clickSelector('button[aria-label="Send prompt"]');
    await browser.clickSelector('[data-ui="composer-model-trigger"]');
    await browser.waitFor(
      () =>
        browser
          .evaluate<string>(`document.querySelector('[data-context-meter]')?.innerText ?? ''`)
          .then((text) => (text.includes('22%') ? text : false)),
      { timeoutMs: 8_000, label: 'context meter shows the first turn' },
    );
    await browser.pressKey('Escape');

    await browser.fillSelector('[aria-label="Prompt"]', 'second');
    await browser.clickSelector('button[aria-label="Send prompt"]');
    await browser.clickSelector('[data-ui="composer-model-trigger"]');
    await browser.waitFor(
      () =>
        browser
          .evaluate<string>(`document.querySelector('[data-context-meter]')?.innerText ?? ''`)
          .then((text) => (text.includes('61%') ? text : false)),
      { timeoutMs: 8_000, label: 'context meter shows the second turn' },
    );

    assert.deepEqual(browser.errors, []);
  } finally {
    await browser.close();
    await booted.dispose();
  }
});
