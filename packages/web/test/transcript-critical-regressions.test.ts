/**
 * Critical transcript regressions: wheel-scroll stability, explicit older-history
 * reveal/progression (non-virtual + virtual), active streaming follow/unpin,
 * inactive session reactivation, stale paging request cancellation, and
 * folded-activity task focus.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Message } from '@dirijen/web-sdk';
import { BrowserPage, findChromiumBinary } from './e2e-browser.ts';
import { demoSpec } from './fixtures/spec.ts';
import { boot, createTestSession, ensureTestWorkspace, post, waitForState } from './helpers.ts';

function chromiumOrSkip(t: { skip: (message?: string) => void }): string | null {
  const binary = findChromiumBinary();
  if (binary === null) {
    if (process.env['DIRIJEN_REQUIRE_E2E'] === '1') {
      assert.fail('No Chromium binary found while DIRIJEN_REQUIRE_E2E=1');
    }
    t.skip('No Chromium binary installed locally');
    return null;
  }
  return binary;
}

const nativeMessage = (id: string, role: 'user' | 'assistant', text: string): Message =>
  ({ id, sessionId: 'native', seq: 0, at: 0, role, blocks: [{ type: 'text', text }] }) as Message;

const virtualNativeMessage = (page: number, index: number): Message => {
  const lines = 2 + ((index * 7 + page * 5) % 16);
  return nativeMessage(
    `p${page}-${index}`,
    index % 2 === 0 ? 'user' : 'assistant',
    `PAGE p${page}-${index}\n${'line\n'.repeat(lines)}`,
  );
};

interface TranscriptState {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  distance: number;
  mounted: number;
  mountedIds: string[];
  buttons: string[];
  visibleIds: string[];
  jumpVisible: boolean;
  working: boolean;
}

const readTranscriptState = (browser: BrowserPage): Promise<TranscriptState> =>
  browser.evaluate<TranscriptState>(`(() => {
    const el = document.querySelector('[data-slot="transcript"]');
    if (!el) return null;
    const er = el.getBoundingClientRect();
    const rows = [...document.querySelectorAll('[data-message-id]')];
    const visibleIds = rows
      .filter((candidate) => {
        const rect = candidate.getBoundingClientRect();
        return rect.bottom > er.top && rect.top < er.bottom;
      })
      .map((candidate) => candidate.getAttribute('data-message-id'));
    const controls = document.querySelector('[data-slot="transcript-earlier-controls"]');
    return {
      scrollTop: Math.round(el.scrollTop),
      scrollHeight: Math.round(el.scrollHeight),
      clientHeight: Math.round(el.clientHeight),
      distance: Math.round(el.scrollHeight - el.scrollTop - el.clientHeight),
      mounted: document.querySelectorAll('[data-virtual-row-id]').length,
      mountedIds: [...document.querySelectorAll('[data-virtual-row-id]')].map((node) =>
        node.getAttribute('data-virtual-row-id'),
      ),
      buttons: controls ? [...controls.querySelectorAll('button')].map((b) => (b.textContent ?? '').trim()) : [],
      visibleIds,
      jumpVisible: [...document.querySelectorAll('button')].some((b) =>
        (b.textContent ?? '').includes('Jump to latest'),
      ),
      working: document.body.innerText.includes('Working'),
    };
  })()`);

const clickEarlierButton = (browser: BrowserPage): Promise<boolean> =>
  browser.evaluate<boolean>(`(() => {
    const btn = document.querySelector('[data-slot="transcript-earlier-controls"] button');
    if (!(btn instanceof HTMLButtonElement) || btn.disabled) return false;
    btn.click();
    return true;
  })()`);

const waitForVisiblePage = (browser: BrowserPage, page: number): Promise<boolean> =>
  browser.waitFor(
    () =>
      browser.evaluate<boolean>(`(() => {
        const el = document.querySelector('[data-slot="transcript"]');
        if (!el) return false;
        const er = el.getBoundingClientRect();
        return [...document.querySelectorAll('[data-message-id]')].some((candidate) => {
          const id = candidate.getAttribute('data-message-id') ?? '';
          const rect = candidate.getBoundingClientRect();
          return id.startsWith('p${page}-') && rect.bottom > er.top && rect.top < er.bottom;
        });
      })()`),
    { label: `page p${page} visible`, timeoutMs: 15_000 },
  );

const waitForLoadingEarlier = (browser: BrowserPage): Promise<boolean> =>
  browser.waitFor(
    () =>
      browser.evaluate<boolean>(
        `Boolean(document.querySelector('[data-slot="transcript-earlier-controls"]')?.innerText.includes('Loading earlier messages'))`,
      ),
    { label: 'loading earlier state', timeoutMs: 5_000 },
  );

test('browser e2e: virtualized wheel scrolling keeps height stable and mounts incrementally', async (t) => {
  const binary = chromiumOrSkip(t);
  if (binary === null) return;

  const spec = {
    ...demoSpec({ fast: true, noPermission: true }),
    nativeSessions: async () => [
      { nativeId: 'native-wheel', title: 'Wheel stability', cwd: process.cwd(), updatedAt: 1 },
    ],
    nativeHistory: async () => ({
      messages: Array.from({ length: 60 }, (_, index) => virtualNativeMessage(1, index)),
    }),
  };
  const booted = await boot({ wrappers: { adapters: [], adapterSpecs: [] }, spec });
  const browser = await BrowserPage.launch(binary);

  try {
    const workspaceId = await ensureTestWorkspace(booted);
    const created = await booted.call(
      '/api/sessions/resume-native',
      post({
        adapterId: 'demo',
        nativeId: 'native-wheel',
        cwd: process.cwd(),
        workspaceId,
        title: 'Wheel stability',
      }),
    );
    assert.equal(created.status, 201, JSON.stringify(created.body));
    await browser.goto(`${booted.server.url}/?session=${encodeURIComponent(created.body.id)}`);
    await browser.waitFor(
      () => browser.evaluate<boolean>(`Boolean(document.querySelector('[data-virtual-row-id="p1-59"]'))`),
      { label: 'virtual wheel fixture rendered' },
    );
    await browser.waitFor(
      async () => {
        const state = await readTranscriptState(browser);
        return state !== null && state.distance <= 1 && state.scrollHeight > state.clientHeight + 1000;
      },
      { label: 'virtual transcript settled at the bottom' },
    );
    await new Promise((resolve) => setTimeout(resolve, 200));

    const initial = await readTranscriptState(browser);
    await browser.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 640, y: 300 });
    let previous = initial;
    let maxMounted = initial.mounted;
    for (let step = 0; step < 15; step += 1) {
      await browser.send('Input.dispatchMouseEvent', {
        type: 'mouseWheel',
        x: 640,
        y: 300,
        deltaX: 0,
        deltaY: -300,
      });
      await new Promise((resolve) => setTimeout(resolve, 70));
      const current = await readTranscriptState(browser);
      const scrollDelta = current.scrollTop - previous.scrollTop;
      const heightDelta = current.scrollHeight - previous.scrollHeight;
      assert.ok(
        scrollDelta <= -160 && scrollDelta >= -460,
        `wheel step ${step} moved scrollTop by ${scrollDelta}px (expected steady upward motion)`,
      );
      assert.ok(
        Math.abs(heightDelta) <= 80,
        `wheel step ${step} changed scrollHeight by ${heightDelta}px (jittery geometry)`,
      );
      maxMounted = Math.max(maxMounted, current.mounted);
      previous = current;
    }
    assert.ok(
      Math.abs(previous.scrollHeight - initial.scrollHeight) <= 350,
      `scrollHeight drifted ${previous.scrollHeight - initial.scrollHeight}px across the wheel scroll`,
    );
    assert.ok(
      previous.scrollTop < initial.scrollTop - 3500,
      'wheel sequence scrolled up through the history',
    );
    assert.ok(maxMounted <= 30, `near-top window mounted ${maxMounted} rows at once (expected incremental)`);
    assert.equal(
      previous.visibleIds.some((id) => id.startsWith('p1-')),
      true,
      'rows remain visible while scrolling',
    );
    assert.deepEqual(browser.errors, []);
  } finally {
    await browser.close();
    await booted.dispose();
  }
});

test('browser e2e: compact Show earlier reveals locally hidden rows with visible movement', async (t) => {
  const binary = chromiumOrSkip(t);
  if (binary === null) return;

  const booted = await boot({
    wrappers: { adapters: [], adapterSpecs: [] },
    spec: demoSpec({ fast: true, noPermission: true }),
  });
  const browser = await BrowserPage.launch(binary, { width: 390, height: 760 });

  try {
    const workspaceId = await ensureTestWorkspace(booted);
    const first = await createTestSession(booted, { workspaceId, title: 'Compact A' });
    const second = await createTestSession(booted, { workspaceId, title: 'Compact B' });
    const id = first.body.id as string;
    for (let turn = 0; turn < 10; turn += 1) {
      const response = await booted.call(`/api/sessions/${id}/prompt`, post({ text: `TURN-${turn}` }));
      assert.equal(response.status, 202, JSON.stringify(response.body));
      await waitForState(booted, id, ['idle', 'done'], 15_000);
    }
    const pane = await booted.call('/api/panes', {
      method: 'POST',
      body: JSON.stringify({
        id: 'pane_compact',
        name: 'Compact split',
        sessionIds: [id, second.body.id],
        settings: { template: 'columns-2', slots: [id, second.body.id] },
      }),
    });
    assert.ok(pane.status === 200 || pane.status === 201, JSON.stringify(pane.body));

    await browser.goto(`${booted.server.url}/pane/pane_compact`);
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(`(() => {
          const pane = document.querySelector('[data-ui="session-pane"][data-pane-session-id="${id}"]');
          if (!pane) return false;
          return (pane.textContent ?? '').includes('TURN-9');
        })()`),
      { label: 'compact pane renders newest turns' },
    );
    const paneState = () =>
      browser.evaluate<{
        buttons: string[];
        domTurns: number[];
        visibleTurns: number[];
        scrollTop: number;
        scrollHeight: number;
      }>(`(() => {
        const pane = document.querySelector('[data-ui="session-pane"][data-pane-session-id="${id}"]');
        const scroller = pane?.querySelector('[data-slot="transcript"]');
        if (!pane || !scroller) return null;
        const er = scroller.getBoundingClientRect();
        const turnOf = (row) => {
          const match = /TURN-(\\d+)/.exec(row.textContent ?? '');
          return match ? Number(match[1]) : -1;
        };
        const rows = [...pane.querySelectorAll('[data-message-id]')];
        const controls = pane.querySelector('[data-slot="transcript-earlier-controls"]');
        return {
          buttons: controls ? [...controls.querySelectorAll('button')].map((b) => (b.textContent ?? '').trim()) : [],
          domTurns: rows.map(turnOf).filter((turn) => turn >= 0),
          visibleTurns: rows
            .filter((row) => {
              const rect = row.getBoundingClientRect();
              return rect.bottom > er.top && rect.top < er.bottom;
            })
            .map(turnOf)
            .filter((turn) => turn >= 0),
          scrollTop: Math.round(scroller.scrollTop),
          scrollHeight: Math.round(scroller.scrollHeight),
        };
      })()`);

    const before = await paneState();
    assert.ok(before !== null);
    assert.match(
      before.buttons.join(' '),
      /Show earlier messages \(\d+ older\)/,
      'compact multi-pane hides older local rows behind Show earlier',
    );
    assert.equal(
      before.domTurns.some((turn) => turn < 4),
      false,
      'hidden older rows are not mounted before Show earlier',
    );
    assert.equal(
      before.visibleTurns.some((turn) => turn < 4),
      false,
    );

    await browser.evaluate(`(() => {
      const pane = document.querySelector('[data-ui="session-pane"][data-pane-session-id="${id}"]');
      const button = pane?.querySelector('[data-slot="transcript-earlier-controls"] button');
      button?.click();
    })()`);
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(`(() => {
          const pane = document.querySelector('[data-ui="session-pane"][data-pane-session-id="${id}"]');
          const scroller = pane?.querySelector('[data-slot="transcript"]');
          if (!pane || !scroller) return false;
          const er = scroller.getBoundingClientRect();
          return [...pane.querySelectorAll('[data-message-id]')].some((row) => {
            const rect = row.getBoundingClientRect();
            const match = /TURN-(\\d+)/.exec(row.textContent ?? '');
            return Boolean(match && Number(match[1]) < 4 && rect.bottom > er.top && rect.top < er.bottom);
          });
        })()`),
      { label: 'newly revealed older rows are visible above the old top row' },
    );
    await new Promise((resolve) => setTimeout(resolve, 80));
    const after = await paneState();
    assert.ok(after !== null);
    assert.equal(after.buttons.length, 0, 'Show earlier disappears once all local rows are revealed');
    assert.equal(
      after.domTurns.some((turn) => turn < 4),
      true,
      'earlier rows are mounted',
    );
    assert.equal(
      after.visibleTurns.some((turn) => turn < 4),
      true,
      'earlier rows are visibly revealed',
    );
    assert.ok(after.scrollTop !== before.scrollTop, 'viewport moved to the newly revealed history');
    assert.equal(after.scrollHeight >= before.scrollHeight, true);
    assert.deepEqual(browser.errors, []);
  } finally {
    await browser.close();
    await booted.dispose();
  }
});

test('browser e2e: explicit Load earlier visibly reveals each older page (non-virtual)', async (t) => {
  const binary = chromiumOrSkip(t);
  if (binary === null) return;

  const calls: Array<string | undefined> = [];
  const spec = {
    ...demoSpec({ fast: true, noPermission: true }),
    nativeSessions: async () => [
      { nativeId: 'native-pages', title: 'Paged history', cwd: process.cwd(), updatedAt: 1 },
    ],
    nativeHistory: async (opts: { cursor?: string }) => {
      calls.push(opts.cursor);
      const page = Number(opts.cursor ?? 1);
      if (page > 1) await new Promise((resolve) => setTimeout(resolve, 130));
      return {
        messages: Array.from({ length: 8 }, (_, index) =>
          nativeMessage(
            `p${page}-${index}`,
            index % 2 === 0 ? 'user' : 'assistant',
            `PAGE p${page}-${index} ${'line\n'.repeat(4)}`,
          ),
        ),
        ...(page < 4 ? { nextCursor: String(page + 1) } : {}),
      };
    },
  };
  const booted = await boot({ wrappers: { adapters: [], adapterSpecs: [] }, spec });
  const browser = await BrowserPage.launch(binary);

  try {
    const workspaceId = await ensureTestWorkspace(booted);
    const created = await booted.call(
      '/api/sessions/resume-native',
      post({
        adapterId: 'demo',
        nativeId: 'native-pages',
        cwd: process.cwd(),
        workspaceId,
        title: 'Paged history',
      }),
    );
    assert.equal(created.status, 201, JSON.stringify(created.body));
    await browser.goto(`${booted.server.url}/?session=${encodeURIComponent(created.body.id)}`);
    await browser.waitFor(
      () => browser.evaluate<boolean>(`Boolean(document.querySelector('[data-message-id="p1-7"]'))`),
      { label: 'newest page rendered' },
    );
    await browser.waitFor(
      async () => (await readTranscriptState(browser)).buttons.includes('Load earlier messages'),
      { label: 'load earlier control rendered' },
    );
    const initial = await readTranscriptState(browser);
    assert.equal(initial.mountedIds.length, 0, 'small transcript is non-virtual');
    assert.equal(
      initial.visibleIds.some((id) => id.startsWith('p1-')),
      true,
    );

    const expectedCalls: Array<string | undefined> = [undefined];
    for (let page = 2; page <= 4; page += 1) {
      expectedCalls.push(String(page));
      assert.equal(await clickEarlierButton(browser), true, `load earlier button enabled for page ${page}`);
      await waitForLoadingEarlier(browser);
      await waitForVisiblePage(browser, page);
      await new Promise((resolve) => setTimeout(resolve, 80));

      const state = await readTranscriptState(browser);
      assert.deepEqual(
        calls,
        expectedCalls,
        `older page ${page} requested exactly once with advancing cursor`,
      );
      assert.ok(
        state.visibleIds.some((id) => id.startsWith(`p${page}-`)),
        `newly loaded page ${page} is visible in the viewport`,
      );
      assert.ok(
        state.visibleIds.includes(`p${page - 1}-0`),
        `previously-first row p${page - 1}-0 stays visible at the join`,
      );
      assert.notEqual(state.scrollTop, initial.scrollTop, 'viewport moved when older history arrived');
      assert.equal(state.jumpVisible, true, 'explicit history browsing unpins from the streaming tail');
      const ids = await browser.evaluate<Array<string | null>>(
        `[...document.querySelectorAll('[data-message-id]')].map((el) => el.getAttribute('data-message-id'))`,
      );
      assert.equal(ids.length, page * 8, 'all loaded rows are rendered in non-virtual mode');
      assert.equal(new Set(ids).size, ids.length, 'no duplicate message rows after paging');
    }
    const final = await readTranscriptState(browser);
    assert.deepEqual(final.buttons, [], 'no earlier control remains after exhausting history');
    assert.deepEqual(calls, [undefined, '2', '3', '4']);
    assert.deepEqual(browser.errors, []);
  } finally {
    await browser.close();
    await booted.dispose();
  }
});

test('browser e2e: explicit Load earlier in virtual mode reveals the new page, is single-flight, and mounts incrementally', async (t) => {
  const binary = chromiumOrSkip(t);
  if (binary === null) return;

  const calls: Array<string | undefined> = [];
  const spec = {
    ...demoSpec({ fast: true, noPermission: true }),
    nativeSessions: async () => [
      { nativeId: 'native-virtual-pages', title: 'Virtual paged', cwd: process.cwd(), updatedAt: 1 },
    ],
    nativeHistory: async (opts: { cursor?: string }) => {
      calls.push(opts.cursor);
      const page = Number(opts.cursor ?? 1);
      if (page > 1) await new Promise((resolve) => setTimeout(resolve, 160));
      return {
        messages: Array.from({ length: 60 }, (_, index) => virtualNativeMessage(page, index)),
        ...(page < 3 ? { nextCursor: String(page + 1) } : {}),
      };
    },
  };
  const booted = await boot({ wrappers: { adapters: [], adapterSpecs: [] }, spec });
  const browser = await BrowserPage.launch(binary);

  try {
    const workspaceId = await ensureTestWorkspace(booted);
    const created = await booted.call(
      '/api/sessions/resume-native',
      post({
        adapterId: 'demo',
        nativeId: 'native-virtual-pages',
        cwd: process.cwd(),
        workspaceId,
        title: 'Virtual paged',
      }),
    );
    assert.equal(created.status, 201, JSON.stringify(created.body));
    await browser.goto(`${booted.server.url}/?session=${encodeURIComponent(created.body.id)}`);
    await browser.waitFor(
      () => browser.evaluate<boolean>(`Boolean(document.querySelector('[data-virtual-row-id="p1-59"]'))`),
      { label: 'virtual newest page rendered' },
    );
    await browser.waitFor(
      async () => {
        const state = await readTranscriptState(browser);
        return state !== null && state.distance <= 1;
      },
      { label: 'virtual transcript pinned at bottom' },
    );
    await new Promise((resolve) => setTimeout(resolve, 200));
    const initial = await readTranscriptState(browser);
    assert.deepEqual(
      initial.buttons,
      ['Load earlier messages'],
      'virtual mode exposes only the network load control',
    );
    assert.equal(
      initial.buttons.some((label) => label.includes('Show earlier')),
      false,
      'virtual rows above the viewport are not presented as a separate show-earlier control',
    );
    assert.ok(initial.mounted <= 30, `initial virtual window is bounded (${initial.mounted} rows)`);

    // Two synchronous clicks before React re-renders must produce one request.
    await browser.evaluate(`(() => {
      const btn = document.querySelector('[data-slot="transcript-earlier-controls"] button');
      btn?.click();
      btn?.click();
    })()`);
    await waitForLoadingEarlier(browser);
    await waitForVisiblePage(browser, 2);
    await new Promise((resolve) => setTimeout(resolve, 100));

    const page2 = await readTranscriptState(browser);
    assert.deepEqual(calls, [undefined, '2'], 'double click is single-flight');
    assert.ok(
      page2.visibleIds.some((id) => id.startsWith('p2-')),
      'newly loaded older page is visible',
    );
    assert.ok(page2.visibleIds.includes('p1-0'), 'boundary row from the previous page remains visible');
    assert.equal(page2.jumpVisible, true, 'explicit load unpins from the tail');
    assert.ok(page2.mounted <= 30, `new page mounted incrementally (${page2.mounted} rows)`);
    assert.equal(new Set(page2.mountedIds).size, page2.mountedIds.length, 'no duplicate mounted rows');
    assert.equal(
      page2.buttons.some((label) => label.includes('Show earlier')),
      false,
      'no confusing show-earlier toggle appears after loading a page',
    );

    assert.equal(await clickEarlierButton(browser), true);
    await waitForLoadingEarlier(browser);
    await waitForVisiblePage(browser, 3);
    await new Promise((resolve) => setTimeout(resolve, 100));
    const page3 = await readTranscriptState(browser);
    assert.deepEqual(calls, [undefined, '2', '3']);
    assert.ok(
      page3.visibleIds.some((id) => id.startsWith('p3-')),
      'second older page is visible',
    );
    assert.ok(page3.visibleIds.includes('p2-0'), 'previous first row stays visible at the join');
    assert.deepEqual(page3.buttons, [], 'control disappears once history is exhausted');
    assert.ok(page3.mounted <= 30, `still bounded after two prepends (${page3.mounted} rows)`);
    assert.equal(new Set(page3.mountedIds).size, page3.mountedIds.length, 'no duplicate mounted rows');
    assert.deepEqual(browser.errors, []);
  } finally {
    await browser.close();
    await booted.dispose();
  }
});

test('browser e2e: active streaming follows the bottom until the reader scrolls up, then Jump to latest resumes following', async (t) => {
  const binary = chromiumOrSkip(t);
  if (binary === null) return;

  const booted = await boot({
    wrappers: { adapters: [], adapterSpecs: [] },
    spec: demoSpec({ noPermission: true }),
  });
  const browser = await BrowserPage.launch(binary);

  try {
    const created = await createTestSession(booted, { adapterId: 'demo', cwd: process.cwd() });
    const id = created.body.id as string;
    const firstPrompt = Array.from({ length: 160 }, (_, index) => `word${index}`).join(' ');
    await booted.call(`/api/sessions/${id}/prompt`, post({ text: firstPrompt }));
    await waitForState(booted, id, ['idle', 'done'], 20_000);

    await browser.goto(`${booted.server.url}/?session=${encodeURIComponent(id)}`);
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(`(() => {
          const el = document.querySelector('[data-slot="transcript"]');
          return Boolean(el && el.scrollHeight > el.clientHeight + 200);
        })()`),
      { label: 'streaming fixture overflows transcript' },
    );
    await browser.waitFor(
      async () => {
        const state = await readTranscriptState(browser);
        return state !== null && state.distance <= 1;
      },
      { label: 'transcript starts pinned at bottom' },
    );
    await new Promise((resolve) => setTimeout(resolve, 150));

    const secondPrompt = Array.from({ length: 240 }, (_, index) => `stream${index}`).join(' ');
    const reply = await booted.call(`/api/sessions/${id}/prompt`, post({ text: secondPrompt }));
    assert.equal(reply.status, 202, JSON.stringify(reply.body));
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(`(() => {
          const text = document.querySelector('[data-slot="transcript"]')?.textContent ?? '';
          return text.includes('Looking at') && document.body.innerText.includes('Working');
        })()`),
      { label: 'assistant text is actively streaming', timeoutMs: 15_000 },
    );

    const pinned: TranscriptState[] = [];
    for (let sample = 0; sample < 5; sample += 1) {
      await new Promise((resolve) => setTimeout(resolve, 80));
      pinned.push(await readTranscriptState(browser));
    }
    assert.ok(
      pinned.every((state) => state.distance <= 2),
      'streaming keeps the viewport pinned to the bottom',
    );
    assert.equal(
      pinned.some((state) => state.jumpVisible),
      false,
      'Jump to latest stays hidden while pinned',
    );
    const firstPinned = pinned[0];
    const lastPinned = pinned.at(-1);
    assert.ok(firstPinned !== undefined && lastPinned !== undefined);
    assert.ok(lastPinned.scrollHeight > firstPinned.scrollHeight, 'transcript height grows while streaming');

    await browser.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 640, y: 300 });
    await browser.send('Input.dispatchMouseEvent', {
      type: 'mouseWheel',
      x: 640,
      y: 300,
      deltaX: 0,
      deltaY: -300,
    });
    await new Promise((resolve) => setTimeout(resolve, 80));
    const unpinned = await readTranscriptState(browser);
    assert.ok(unpinned.distance >= 200, `wheel up unpins during streaming (distance=${unpinned.distance})`);
    assert.equal(unpinned.jumpVisible, true, 'Jump to latest appears after scrolling away');

    const stayedUp: TranscriptState[] = [];
    for (let sample = 0; sample < 5; sample += 1) {
      await new Promise((resolve) => setTimeout(resolve, 80));
      stayedUp.push(await readTranscriptState(browser));
    }
    for (const state of stayedUp) {
      assert.ok(
        Math.abs(state.scrollTop - unpinned.scrollTop) <= 8,
        `streaming growth must not move the reader's scrollTop (${unpinned.scrollTop} -> ${state.scrollTop})`,
      );
      assert.ok(state.distance >= 150, 'reader stays scrolled away while the turn streams');
      assert.equal(state.jumpVisible, true, 'unpinned state persists while streaming');
    }

    const clicked = await browser.evaluate<boolean>(`(() => {
      const button = [...document.querySelectorAll('button')].find((candidate) =>
        (candidate.textContent ?? '').includes('Jump to latest'),
      );
      if (button === undefined) return false;
      button.click();
      return true;
    })()`);
    assert.equal(clicked, true);
    await browser.waitFor(
      async () => {
        const state = await readTranscriptState(browser);
        return state.distance <= 2 && !state.jumpVisible;
      },
      { label: 'Jump to latest returns to the bottom' },
    );
    for (let sample = 0; sample < 4; sample += 1) {
      await new Promise((resolve) => setTimeout(resolve, 70));
      const state = await readTranscriptState(browser);
      assert.ok(state.distance <= 2, `resumed auto-follow stays pinned (distance=${state.distance})`);
    }
    await waitForState(booted, id, ['idle', 'done'], 20_000);
    assert.deepEqual(browser.errors, []);
  } finally {
    await browser.close();
    await booted.dispose();
  }
});

test('browser e2e: virtualized active streaming follows the bottom and unpins cleanly', async (t) => {
  const binary = chromiumOrSkip(t);
  if (binary === null) return;

  const spec = {
    ...demoSpec({ noPermission: true }),
    nativeSessions: async () => [
      { nativeId: 'native-stream', title: 'Virtual streaming', cwd: process.cwd(), updatedAt: 1 },
    ],
    nativeHistory: async () => ({
      messages: Array.from({ length: 60 }, (_, index) =>
        nativeMessage(
          `h-${index}`,
          index % 2 === 0 ? 'user' : 'assistant',
          `HISTORY ${index}\n${'line\n'.repeat(2 + ((index * 7) % 14))}`,
        ),
      ),
    }),
  };
  const booted = await boot({ wrappers: { adapters: [], adapterSpecs: [] }, spec });
  const browser = await BrowserPage.launch(binary);

  try {
    const workspaceId = await ensureTestWorkspace(booted);
    const created = await booted.call(
      '/api/sessions/resume-native',
      post({
        adapterId: 'demo',
        nativeId: 'native-stream',
        cwd: process.cwd(),
        workspaceId,
        title: 'Virtual streaming',
      }),
    );
    const id = created.body.id as string;
    assert.equal(created.status, 201, JSON.stringify(created.body));
    await browser.goto(`${booted.server.url}/?session=${encodeURIComponent(id)}`);
    await browser.waitFor(
      () => browser.evaluate<boolean>(`Boolean(document.querySelector('[data-message-id="h-59"]'))`),
      { label: 'virtual history rendered' },
    );
    await browser.waitFor(
      async () => {
        const state = await readTranscriptState(browser);
        return state !== null && state.distance <= 1;
      },
      { label: 'virtual transcript pinned at bottom' },
    );
    await new Promise((resolve) => setTimeout(resolve, 200));

    const prompt = Array.from({ length: 180 }, (_, index) => `virt${index}`).join(' ');
    await booted.call(`/api/sessions/${id}/prompt`, post({ text: prompt }));
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(`(() => {
          const text = document.querySelector('[data-slot="transcript"]')?.textContent ?? '';
          return text.includes('Looking at') && document.body.innerText.includes('Working');
        })()`),
      { label: 'virtual transcript assistant stream started', timeoutMs: 15_000 },
    );
    const before = await readTranscriptState(browser);
    await new Promise((resolve) => setTimeout(resolve, 260));
    const streaming = await readTranscriptState(browser);
    assert.ok(streaming.distance <= 2, `virtual streaming stays pinned (distance=${streaming.distance})`);
    assert.equal(streaming.jumpVisible, false);
    assert.ok(streaming.scrollHeight > before.scrollHeight || streaming.distance === 0);

    await browser.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 640, y: 300 });
    await browser.send('Input.dispatchMouseEvent', {
      type: 'mouseWheel',
      x: 640,
      y: 300,
      deltaX: 0,
      deltaY: -300,
    });
    await new Promise((resolve) => setTimeout(resolve, 80));
    const unpinned = await readTranscriptState(browser);
    assert.ok(unpinned.distance >= 200, `virtual wheel up unpins (distance=${unpinned.distance})`);
    assert.equal(unpinned.jumpVisible, true);
    await new Promise((resolve) => setTimeout(resolve, 200));
    const stayed = await readTranscriptState(browser);
    assert.ok(
      Math.abs(stayed.scrollTop - unpinned.scrollTop) <= 8,
      `virtual stream growth must not yank the reader (${unpinned.scrollTop} -> ${stayed.scrollTop})`,
    );
    assert.ok(stayed.distance >= 150);
    assert.equal(stayed.jumpVisible, true);

    await browser.evaluate(`(() => {
      [...document.querySelectorAll('button')]
        .find((candidate) => (candidate.textContent ?? '').includes('Jump to latest'))
        ?.click();
    })()`);
    await browser.waitFor(
      async () => {
        const state = await readTranscriptState(browser);
        return state.distance <= 2 && !state.jumpVisible;
      },
      { label: 'virtual Jump to latest returns to bottom' },
    );
    await new Promise((resolve) => setTimeout(resolve, 160));
    const followed = await readTranscriptState(browser);
    assert.ok(followed.distance <= 2, `virtual auto-follow stays pinned (distance=${followed.distance})`);
    await waitForState(booted, id, ['idle', 'done'], 20_000);
    assert.deepEqual(browser.errors, []);
  } finally {
    await browser.close();
    await booted.dispose();
  }
});

test('browser e2e: inactive session reactivation reloads events that arrived while hidden', async (t) => {
  const binary = chromiumOrSkip(t);
  if (binary === null) return;

  const booted = await boot({
    wrappers: { adapters: [], adapterSpecs: [] },
    spec: demoSpec({ fast: true, noPermission: true }),
  });
  const browser = await BrowserPage.launch(binary);

  try {
    const a = await createTestSession(booted, {
      adapterId: 'demo',
      cwd: process.cwd(),
      title: 'Alpha session',
    });
    const b = await createTestSession(booted, {
      adapterId: 'demo',
      cwd: process.cwd(),
      title: 'Beta session',
    });
    const idA = a.body.id as string;
    const idB = b.body.id as string;
    await booted.call(`/api/sessions/${idA}/prompt`, post({ text: 'ALPHA-FIRST' }));
    await waitForState(booted, idA, ['idle', 'done'], 15_000);
    await booted.call(`/api/sessions/${idB}/prompt`, post({ text: 'BETA-FIRST' }));
    await waitForState(booted, idB, ['idle', 'done'], 15_000);

    const clickSession = async (id: string): Promise<void> => {
      await browser.clickSelector(`[data-session-id="${id}"] button[data-ui="sidebar-session-row"]`);
    };
    const transcriptText = (): Promise<string> =>
      browser.evaluate<string>(`document.querySelector('[data-slot="transcript"]')?.innerText ?? ''`);

    await browser.goto(`${booted.server.url}/?session=${encodeURIComponent(idA)}`);
    await browser.waitFor(async () => (await transcriptText()).includes('ALPHA-FIRST'), {
      label: 'alpha session rendered',
    });

    await clickSession(idB);
    await browser.waitFor(async () => (await transcriptText()).includes('BETA-FIRST'), {
      label: 'beta session rendered',
    });

    // Events for the inactive session must be picked up when it is reactivated.
    await booted.call(`/api/sessions/${idA}/prompt`, post({ text: 'ALPHA-SECOND-WHILE-INACTIVE' }));
    await waitForState(booted, idA, ['idle', 'done'], 15_000);
    await new Promise((resolve) => setTimeout(resolve, 150));
    await clickSession(idA);
    await browser.waitFor(async () => (await transcriptText()).includes('ALPHA-SECOND-WHILE-INACTIVE'), {
      label: 'reactivated alpha session includes the hidden-turn event',
      timeoutMs: 10_000,
    });
    await new Promise((resolve) => setTimeout(resolve, 120));

    const check = () =>
      browser.evaluate<{
        userFirst: number;
        userSecond: number;
        loading: boolean;
        rows: number;
        distance: number;
        jump: boolean;
      }>(`(() => {
        const el = document.querySelector('[data-slot="transcript"]');
        const userRows = [...document.querySelectorAll('[data-message-id][data-role="user"]')];
        return {
          userFirst: userRows.filter((row) => (row.textContent ?? '').includes('ALPHA-FIRST')).length,
          userSecond: userRows.filter((row) => (row.textContent ?? '').includes('ALPHA-SECOND-WHILE-INACTIVE')).length,
          loading: document.body.innerText.includes('Loading conversation'),
          rows: document.querySelectorAll('[data-message-id]').length,
          distance: Math.round(el.scrollHeight - el.scrollTop - el.clientHeight),
          jump: [...document.querySelectorAll('button')].some((button) =>
            (button.textContent ?? '').includes('Jump to latest'),
          ),
        };
      })()`);
    const reactivated = await check();
    assert.equal(reactivated.userFirst, 1, 'first user turn is not duplicated after stale-cache reload');
    assert.equal(reactivated.userSecond, 1, 'inactive-turn user message is present exactly once');
    assert.equal(reactivated.loading, false, 'loading placeholder is gone after reactivation');
    assert.ok(reactivated.rows >= 4, `both turns are rendered (${reactivated.rows} rows)`);
    assert.ok(
      reactivated.distance <= 2,
      `reactivation lands pinned at the bottom (distance=${reactivated.distance})`,
    );
    assert.equal(reactivated.jump, false);

    // Cached reactivation without hidden events still restores the conversation cleanly.
    await clickSession(idB);
    await browser.waitFor(async () => (await transcriptText()).includes('BETA-FIRST'), {
      label: 'beta session rendered again',
    });
    await clickSession(idA);
    await browser.waitFor(async () => (await transcriptText()).includes('ALPHA-SECOND-WHILE-INACTIVE'), {
      label: 'cached alpha session restored',
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    const cached = await check();
    assert.equal(cached.userFirst, 1);
    assert.equal(cached.userSecond, 1);
    assert.equal(cached.loading, false);
    assert.deepEqual(browser.errors, []);
  } finally {
    await browser.close();
    await booted.dispose();
  }
});

test('browser e2e: an in-flight older-page request is dropped when switching sessions', async (t) => {
  const binary = chromiumOrSkip(t);
  if (binary === null) return;

  const calls: string[] = [];
  const spec = {
    ...demoSpec({ fast: true, noPermission: true }),
    nativeSessions: async () => [
      { nativeId: 'native-race-a', title: 'Race A', cwd: process.cwd(), updatedAt: 1 },
      { nativeId: 'native-race-b', title: 'Race B', cwd: process.cwd(), updatedAt: 1 },
    ],
    nativeHistory: async (opts: { nativeId?: string; cursor?: string }) => {
      const nativeId = opts.nativeId ?? '';
      calls.push(`${nativeId}:${opts.cursor ?? 'first'}`);
      if (nativeId === 'native-race-a') {
        if (opts.cursor === undefined) {
          return {
            messages: Array.from({ length: 8 }, (_, index) =>
              nativeMessage(`ra-${index}`, index % 2 === 0 ? 'user' : 'assistant', `A-PAGE-${index}`),
            ),
            nextCursor: 'a-older',
          };
        }
        await new Promise((resolve) => setTimeout(resolve, 550));
        return {
          messages: Array.from({ length: 4 }, (_, index) =>
            nativeMessage(`ra-old-${index}`, index % 2 === 0 ? 'user' : 'assistant', `A-OLDER-${index}`),
          ),
        };
      }
      return {
        messages: Array.from({ length: 8 }, (_, index) =>
          nativeMessage(`rb-${index}`, index % 2 === 0 ? 'user' : 'assistant', `B-PAGE-${index}`),
        ),
      };
    },
  };
  const booted = await boot({ wrappers: { adapters: [], adapterSpecs: [] }, spec });
  const browser = await BrowserPage.launch(binary);

  try {
    const workspaceId = await ensureTestWorkspace(booted);
    const resume = async (nativeId: string, title: string): Promise<string> => {
      const created = await booted.call(
        '/api/sessions/resume-native',
        post({ adapterId: 'demo', nativeId, cwd: process.cwd(), workspaceId, title }),
      );
      assert.equal(created.status, 201, JSON.stringify(created.body));
      return created.body.id as string;
    };
    const idA = await resume('native-race-a', 'Race A');
    const idB = await resume('native-race-b', 'Race B');

    await browser.goto(`${booted.server.url}/?session=${encodeURIComponent(idA)}`);
    await browser.waitFor(
      () => browser.evaluate<boolean>(`Boolean(document.querySelector('[data-message-id="ra-7"]'))`),
      { label: 'race A first page rendered' },
    );
    await browser.waitFor(
      async () => (await readTranscriptState(browser)).buttons.includes('Load earlier messages'),
      { label: 'race A load earlier ready' },
    );
    assert.equal(await clickEarlierButton(browser), true);
    await waitForLoadingEarlier(browser);

    await browser.clickSelector(`[data-session-id="${idB}"] button[data-ui="sidebar-session-row"]`);
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(`(() => {
          const text = document.querySelector('[data-slot="transcript"]')?.innerText ?? '';
          return text.includes('B-PAGE-0') && !document.body.innerText.includes('Loading earlier messages');
        })()`),
      { label: 'race B loaded while A fetch is in flight' },
    );
    await new Promise((resolve) => setTimeout(resolve, 750));
    const onB = await browser.evaluate<string>(
      `document.querySelector('[data-slot="transcript"]')?.innerText ?? ''`,
    );
    assert.equal(onB.includes('A-OLDER'), false, 'A older page never leaks into B');
    assert.equal(onB.includes('A-PAGE'), false, 'A transcript never leaks into B');
    assert.equal(onB.includes('B-PAGE-0'), true);

    await browser.clickSelector(`[data-session-id="${idA}"] button[data-ui="sidebar-session-row"]`);
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(`(() => {
          const text = document.querySelector('[data-slot="transcript"]')?.innerText ?? '';
          return text.includes('A-PAGE-0') && !text.includes('A-OLDER');
        })()`),
      { label: 'race A reactivated without the cancelled page' },
    );
    await browser.waitFor(
      async () => (await readTranscriptState(browser)).buttons.includes('Load earlier messages'),
      { label: 'race A paging ready again' },
    );
    assert.equal(await clickEarlierButton(browser), true);
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `document.querySelector('[data-slot="transcript"]')?.innerText.includes('A-OLDER-0') ?? false`,
        ),
      { label: 'race A explicit older page loads after reactivation' },
    );
    assert.ok(
      calls.filter((call) => call === 'native-race-a:a-older').length >= 2,
      'the stale request was abandoned and retried cleanly',
    );
    assert.deepEqual(browser.errors, []);
  } finally {
    await browser.close();
    await booted.dispose();
  }
});

test('browser e2e: View on a running background task opens its folded activity group', async (t) => {
  const binary = chromiumOrSkip(t);
  if (binary === null) return;

  const grouped = {
    id: 'msg-activity',
    sessionId: 'native',
    seq: 0,
    at: 1,
    role: 'assistant',
    blocks: [
      {
        type: 'task',
        taskId: 'bg-task-1',
        kind: 'shell',
        title: 'sleep 30 && echo done',
        status: 'running',
      },
      { type: 'tool_call', id: 'tool-1', name: 'Glob', status: 'ok', input: { pattern: '**/*.ts' } },
      { type: 'thinking', text: 'checking the workspace first' },
    ],
  } as unknown as Message;
  const spec = {
    ...demoSpec({ fast: true, noPermission: true }),
    nativeSessions: async () => [
      { nativeId: 'native-activity', title: 'Folded activity', cwd: process.cwd(), updatedAt: 1 },
    ],
    nativeHistory: async () => ({ messages: [grouped] }),
  };
  const booted = await boot({ wrappers: { adapters: [], adapterSpecs: [] }, spec });
  const browser = await BrowserPage.launch(binary);

  try {
    const workspaceId = await ensureTestWorkspace(booted);
    const created = await booted.call(
      '/api/sessions/resume-native',
      post({
        adapterId: 'demo',
        nativeId: 'native-activity',
        cwd: process.cwd(),
        workspaceId,
        title: 'Folded activity',
      }),
    );
    assert.equal(created.status, 201, JSON.stringify(created.body));
    await browser.goto(`${booted.server.url}/?session=${encodeURIComponent(created.body.id)}`);
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(`(() => {
          const group = document.querySelector('[data-block="activity_group"]');
          return Boolean(group && group.querySelector('[data-block="task"]'));
        })()`),
      { label: 'running task activity group starts open' },
    );

    // Collapse the group: the task block unmounts and only the summary remains.
    await browser.evaluate(`document.querySelector('[data-block="activity_group"] button')?.click()`);
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(`(() => {
          const group = document.querySelector('[data-block="activity_group"]');
          return group?.getAttribute('data-state') === 'closed' && !document.querySelector('[data-block="task"]');
        })()`),
      { label: 'activity group collapsed and task block unmounted' },
    );

    await browser.clickSelector('[data-ui="view-background-task"]');
    await browser
      .waitFor(() =>
        browser.evaluate<boolean>(`(() => {
          const group = document.querySelector('[data-block="activity_group"]');
          const task = document.querySelector('[data-block="task"]');
          if (!group || group.getAttribute('data-state') !== 'open' || !task) return false;
          const rect = task.getBoundingClientRect();
          return rect.bottom > 0 && rect.top < window.innerHeight;
        })()`),
      )
      .catch(async (error) => {
        const state = await browser.evaluate<unknown>(
          `(() => {
           const group = document.querySelector('[data-block="activity_group"]');
           return {
             group: group ? {
               state: group.getAttribute('data-state'), tasks: group.getAttribute('data-task-ids'), text: group.textContent,
               rect: group.getBoundingClientRect().toJSON(),
             } : null,
             task: document.querySelector('[data-block="task"]')?.getBoundingClientRect().toJSON(),
             strip: document.querySelector('[data-ui="running-background-strip"]')?.textContent,
           };
         })()`,
        );
        throw new Error(`${error instanceof Error ? error.message : String(error)} ${JSON.stringify(state)}`);
      });
    assert.deepEqual(browser.errors, []);
  } finally {
    await browser.close();
    await booted.dispose();
  }
});
