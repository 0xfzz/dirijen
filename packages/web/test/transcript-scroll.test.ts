/**
 * Browser regressions for transcript scrolling: virtualized row measurement
 * must not move the reading position, and the earlier-history control must
 * stay reachable while paging older harness history.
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

test('browser e2e: virtual transcript scroll keeps the reading row visually anchored', {
  timeout: 90_000,
}, async (t) => {
  const binary = chromiumOrSkip(t);
  if (binary === null) return;

  const booted = await boot({
    wrappers: { adapters: [], adapterSpecs: [] },
    spec: demoSpec({ fast: true, noPermission: true }),
  });
  const browser = await BrowserPage.launch(binary);

  try {
    const created = await createTestSession(booted, { adapterId: 'demo', cwd: process.cwd() });
    const id = created.body.id as string;
    // 26 turns = 52 messages, enough to enter transcript virtualization (>50).
    for (let i = 0; i < 26; i += 1) {
      const reply = await booted.call(
        `/api/sessions/${id}/prompt`,
        post({ text: `turn ${i} line\n`.repeat(8) }),
      );
      assert.equal(reply.status, 202, JSON.stringify(reply.body));
      await waitForState(booted, id, ['idle', 'done'], 15_000);
    }

    await browser.goto(`${booted.server.url}/?session=${encodeURIComponent(id)}`);
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `(() => {
            const el = document.querySelector('[data-slot="transcript"]');
            return Boolean(el && el.scrollHeight > el.clientHeight + 1000);
          })()`,
        ),
      { label: 'virtual transcript is tall enough to scroll' },
    );

    const readRow = (messageId?: string) =>
      browser.evaluate<{
        id: string | null;
        top: number | null;
        visible: boolean;
        scrollTop: number;
      }>(
        `(() => {
          const el = document.querySelector('[data-slot="transcript"]');
          const er = el.getBoundingClientRect();
          const pinned = ${JSON.stringify(messageId ?? null)};
          const row =
            (pinned === null ? null : document.querySelector('[data-message-id="' + pinned + '"]')) ??
            [...document.querySelectorAll('[data-message-id]')].find((candidate) => {
              const rect = candidate.getBoundingClientRect();
              return rect.bottom > er.top && rect.top < er.bottom;
            });
          const rect = row?.getBoundingClientRect();
          return {
            id: row?.getAttribute('data-message-id') ?? null,
            top: rect === undefined ? null : Math.round(rect.top - er.top),
            visible: rect !== undefined && rect.bottom > er.top && rect.top < er.bottom,
            scrollTop: el.scrollTop,
          };
        })()`,
      );

    await browser.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 640, y: 300 });
    let previous = await readRow();
    let verifiedSteps = 0;
    for (let step = 0; step < 30; step += 1) {
      const trackedId = previous.id;
      const trackedTop = previous.top;
      await browser.send('Input.dispatchMouseEvent', {
        type: 'mouseWheel',
        x: 640,
        y: 300,
        deltaX: 0,
        deltaY: -300,
      });
      await new Promise((resolve) => setTimeout(resolve, 140));
      const current = await readRow(trackedId ?? undefined);
      // While still in the viewport, the tracked row must move down with the
      // wheel (scrolling up decreases scrollTop) rather than jump from
      // re-measurement. Rows that scrolled out of the mounted viewport are
      // replaced by a fresh visible anchor for the next step.
      if (
        trackedId !== null &&
        trackedTop !== null &&
        current.id === trackedId &&
        current.top !== null &&
        current.visible
      ) {
        const movement = current.top - trackedTop;
        assert.ok(
          Math.abs(movement - 300) <= 45,
          `row ${trackedId} moved ${movement}px for a -300px wheel step at step ${step}`,
        );
        verifiedSteps += 1;
      }
      previous = current.visible ? current : await readRow();
    }
    assert.ok(verifiedSteps >= 5, `expected at least 5 anchored wheel steps, got ${verifiedSteps}`);
  } finally {
    await browser.close();
    await booted.dispose();
  }
});

const nativeMessage = (id: string, role: 'user' | 'assistant', text: string): Message =>
  ({
    id,
    sessionId: 'native',
    seq: 0,
    at: 0,
    role,
    blocks: [{ type: 'text', text }],
  }) as Message;

test('browser e2e: load earlier messages preserves the reading row and keeps loading in place', async (t) => {
  const binary = chromiumOrSkip(t);
  if (binary === null) return;

  const calls: Array<string | undefined> = [];
  const spec = {
    ...demoSpec({ fast: true, noPermission: true }),
    nativeSessions: async () => [
      { nativeId: 'native-1', title: 'Old imported chat', cwd: process.cwd(), updatedAt: 1 },
    ],
    nativeHistory: async (opts: { cursor?: string }) => {
      calls.push(opts.cursor);
      if (opts.cursor === undefined) {
        return {
          messages: Array.from({ length: 12 }, (_, index) =>
            nativeMessage(
              `new-${index}`,
              index % 2 === 0 ? 'user' : 'assistant',
              `newest ${index} ${'paragraph\n\n'.repeat(10)}`,
            ),
          ),
          nextCursor: 'older-1',
        };
      }
      await new Promise((resolve) => setTimeout(resolve, 120));
      return {
        messages: [
          // Tall enough that the prepended page clearly outweighs the removed load control.
          nativeMessage('old-0', 'user', `OLDEST PROMPT ${'older paragraph\n\n'.repeat(8)}`),
          nativeMessage('old-1', 'assistant', `OLDEST REPLY ${'older paragraph\n\n'.repeat(8)}`),
        ],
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
        nativeId: 'native-1',
        cwd: process.cwd(),
        workspaceId,
        title: 'Old imported chat',
      }),
    );
    assert.equal(created.status, 201, JSON.stringify(created.body));

    await browser.goto(`${booted.server.url}/?session=${encodeURIComponent(created.body.id)}`);
    await browser.waitFor(() => browser.evaluate<boolean>(`document.body.innerText.includes('newest 11')`), {
      label: 'newest native-history page rendered',
    });
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `Boolean([...document.querySelectorAll('button')].find((b) => (b.textContent ?? '').includes('Load earlier messages')))`,
        ),
      { label: 'load earlier messages control rendered' },
    );

    const atBottom = await browser.evaluate<{
      overflowing: boolean;
      buttonVisible: boolean;
    }>(`(() => {
      const scroller = document.querySelector('[data-slot="transcript"]');
      const button = [...document.querySelectorAll('button')].find((b) => (b.textContent ?? '').includes('Load earlier messages'));
      const scrollerRect = scroller.getBoundingClientRect();
      const buttonRect = button.getBoundingClientRect();
      return {
        overflowing: scroller.scrollHeight > scroller.clientHeight + 100,
        buttonVisible: buttonRect.top >= scrollerRect.top - 1 && buttonRect.bottom <= scrollerRect.bottom + 1,
      };
    })()`);
    assert.equal(atBottom.overflowing, true, 'native-history page overflows the transcript');
    assert.equal(
      atBottom.buttonVisible,
      false,
      'normal-flow load-earlier button is above the viewport while scrolled to the bottom',
    );

    await browser.evaluate(
      `(() => {
        const el = document.querySelector('[data-slot="transcript"]');
        el.scrollTop = 0;
        el.dispatchEvent(new Event('scroll'));
      })()`,
    );
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `Boolean([...document.querySelectorAll('button')].find((b) => (b.textContent ?? '').includes('Loading earlier messages')))`,
        ),
      { label: 'loading state shown in place' },
    );
    const loadingState = await browser.evaluate<{
      top: number | null;
      scrollTop: number;
    }>(`(() => {
      const el = document.querySelector('[data-slot="transcript"]');
      const er = el.getBoundingClientRect();
      const row = document.querySelector('[data-message-id="new-0"]');
      const rr = row?.getBoundingClientRect();
      return { top: rr === undefined ? null : rr.top - er.top, scrollTop: el.scrollTop };
    })()`);
    assert.notEqual(loadingState.top, null, 'the old top reading row is still mounted while loading');

    await browser.waitFor(
      () => browser.evaluate<boolean>(`document.body.innerText.includes('OLDEST PROMPT')`),
      { label: 'older native-history page loaded near the top' },
    );
    await new Promise((resolve) => setTimeout(resolve, 100));

    const afterLoad = await browser.evaluate<{
      top: number | null;
      scrollTop: number;
      oldRowAbove: boolean;
      loadButtonPresent: boolean;
    }>(`(() => {
      const scroller = document.querySelector('[data-slot="transcript"]');
      const scrollerRect = scroller.getBoundingClientRect();
      const row = document.querySelector('[data-message-id="new-0"]');
      const rowRect = row?.getBoundingClientRect();
      const oldRow = document.querySelector('[data-message-id="old-0"]');
      const oldRect = oldRow?.getBoundingClientRect();
      return {
        top: rowRect === undefined ? null : rowRect.top - scrollerRect.top,
        scrollTop: scroller.scrollTop,
        oldRowAbove: Boolean(oldRect && oldRect.bottom <= scrollerRect.top + 1),
        loadButtonPresent: [...document.querySelectorAll('button')].some((b) => (b.textContent ?? '').includes('Load earlier messages')),
      };
    })()`);
    assert.ok(
      afterLoad.scrollTop > loadingState.scrollTop + 100,
      'scroll offset shifts by the prepended height instead of jumping to 0',
    );
    assert.ok(
      afterLoad.top !== null && loadingState.top !== null && Math.abs(afterLoad.top - loadingState.top) <= 2,
      `the old top row keeps its viewport offset (${loadingState.top} -> ${afterLoad.top})`,
    );
    assert.equal(afterLoad.oldRowAbove, true, 'the prepended page lands above the reading row');
    assert.equal(afterLoad.loadButtonPresent, false, 'no load-earlier button remains after the final page');
    await browser.evaluate(
      `(() => {
        const el = document.querySelector('[data-slot="transcript"]');
        el.scrollTop = 0;
        el.dispatchEvent(new Event('scroll'));
      })()`,
    );
    await new Promise((resolve) => setTimeout(resolve, 60));
    const atTop = await browser.evaluate<boolean>(`(() => {
      const el = document.querySelector('[data-slot="transcript"]');
      const er = el.getBoundingClientRect();
      const row = document.querySelector('[data-message-id="old-0"]');
      const rr = row?.getBoundingClientRect();
      return Boolean(rr && rr.bottom > er.top && rr.top < er.bottom);
    })()`);
    assert.equal(atTop, true, 'scrolling up reveals the prepended oldest row');
    assert.deepEqual(calls, [undefined, 'older-1'], 'each older page is requested once');
  } finally {
    await browser.close();
    await booted.dispose();
  }
});

test('browser e2e: older-history paging reaches the initial prompt across more than four native pages', async (t) => {
  const binary = chromiumOrSkip(t);
  if (binary === null) return;

  const calls: Array<string | undefined> = [];
  const spec = {
    ...demoSpec({ fast: true, noPermission: true }),
    nativeSessions: async () => [
      { nativeId: 'native-long', title: 'Long imported history', cwd: process.cwd(), updatedAt: 1 },
    ],
    nativeHistory: async (opts: { cursor?: string }) => {
      calls.push(opts.cursor);
      const page = Number(opts.cursor ?? 1);
      if (page > 1) await new Promise((resolve) => setTimeout(resolve, 60));
      const messages =
        page === 6
          ? [
              nativeMessage('p6-initial', 'user', 'INITIAL PROMPT'),
              ...Array.from({ length: 5 }, (_, index) =>
                nativeMessage(`p6-${index}`, 'assistant', `PAGE p6-${index} ${'paragraph\n\n'.repeat(10)}`),
              ),
            ]
          : Array.from({ length: 6 }, (_, index) =>
              nativeMessage(
                `p${page}-${index}`,
                index % 2 === 0 ? 'user' : 'assistant',
                `PAGE p${page}-${index} ${'paragraph\n\n'.repeat(10)}`,
              ),
            );
      return {
        messages,
        ...(page < 6 ? { nextCursor: String(page + 1) } : {}),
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
        nativeId: 'native-long',
        cwd: process.cwd(),
        workspaceId,
        title: 'Long imported history',
      }),
    );
    assert.equal(created.status, 201, JSON.stringify(created.body));
    await browser.goto(`${booted.server.url}/?session=${encodeURIComponent(created.body.id)}`);
    await browser.waitFor(() => browser.evaluate<boolean>(`document.body.innerText.includes('PAGE p1-5')`), {
      label: 'newest native-history page rendered',
    });

    for (let page = 2; page <= 6; page += 1) {
      await browser.evaluate(
        `(() => {
          const el = document.querySelector('[data-slot="transcript"]');
          el.scrollTop = 0;
          el.dispatchEvent(new Event('scroll'));
        })()`,
      );
      await browser.waitFor(
        () =>
          browser.evaluate<boolean>(
            `document.body.innerText.includes('PAGE p${page}-0') || document.body.innerText.includes('INITIAL PROMPT')`,
          ),
        { label: `older native-history page ${page} loaded` },
      );
    }

    const finalState = await browser.evaluate<{
      initialVisible: boolean;
      readingVisible: boolean;
      scrollTop: number;
      loadButtonPresent: boolean;
    }>(`(() => {
      const scroller = document.querySelector('[data-slot="transcript"]');
      const row = document.querySelector('[data-message-id="p6-initial"]');
      const reading = document.querySelector('[data-message-id="p5-0"]');
      const scrollerRect = scroller.getBoundingClientRect();
      const rowRect = row?.getBoundingClientRect();
      const readingRect = reading?.getBoundingClientRect();
      return {
        initialVisible: Boolean(rowRect && rowRect.bottom > scrollerRect.top && rowRect.top < scrollerRect.bottom),
        readingVisible: Boolean(readingRect && readingRect.bottom > scrollerRect.top && readingRect.top < scrollerRect.bottom),
        scrollTop: scroller.scrollTop,
        loadButtonPresent: [...document.querySelectorAll('button')].some((b) => (b.textContent ?? '').includes('Load earlier messages')),
      };
    })()`);
    assert.equal(finalState.initialVisible, false, 'the new page lands above the old reading row');
    assert.equal(finalState.readingVisible, true, 'the old top reading row stays visible');
    assert.ok(
      finalState.scrollTop > 0,
      'loading at the top preserves the reading row instead of scrolling to 0',
    );
    assert.equal(finalState.loadButtonPresent, false, 'paging is exhausted at the initial prompt');
    await browser.evaluate(
      `(() => {
        const el = document.querySelector('[data-slot="transcript"]');
        el.scrollTop = 0;
        el.dispatchEvent(new Event('scroll'));
      })()`,
    );
    await new Promise((resolve) => setTimeout(resolve, 80));
    const oldestVisible = await browser.evaluate<boolean>(`(() => {
      const scroller = document.querySelector('[data-slot="transcript"]');
      const row = document.querySelector('[data-message-id="p6-initial"]');
      const scrollerRect = scroller.getBoundingClientRect();
      const rowRect = row?.getBoundingClientRect();
      return Boolean(rowRect && rowRect.bottom > scrollerRect.top && rowRect.top < scrollerRect.bottom);
    })()`);
    assert.equal(oldestVisible, true, 'scrolling up reaches the initial prompt');
    assert.deepEqual(calls, [undefined, '2', '3', '4', '5', '6']);
  } finally {
    await browser.close();
    await booted.dispose();
  }
});

test('browser e2e: a small upward scroll while content grows does not snap back to bottom', async (t) => {
  const binary = chromiumOrSkip(t);
  if (binary === null) return;

  const spec = {
    ...demoSpec({ fast: true, noPermission: true }),
    nativeSessions: async () => [
      { nativeId: 'native-growth', title: 'Streaming growth', cwd: process.cwd(), updatedAt: 1 },
    ],
    nativeHistory: async () => ({
      messages: Array.from({ length: 12 }, (_, index) =>
        nativeMessage(
          `growth-${index}`,
          index % 2 === 0 ? 'user' : 'assistant',
          `growth ${index} ${'paragraph\n\n'.repeat(10)}`,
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
        nativeId: 'native-growth',
        cwd: process.cwd(),
        workspaceId,
        title: 'Streaming growth',
      }),
    );
    assert.equal(created.status, 201, JSON.stringify(created.body));
    await browser.goto(`${booted.server.url}/?session=${encodeURIComponent(created.body.id)}`);
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(`(() => {
          const el = document.querySelector('[data-slot="transcript"]');
          if (!el) return false;
          const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
          return el.scrollHeight > el.clientHeight + 500 && dist <= 0.5;
        })()`),
      { label: 'transcript starts pinned at the bottom' },
    );

    // A slow upward scroll (trackpad pixel or scrollbar drag) moves only 4px,
    // inside the old 8px auto-follow threshold, then streaming content grows
    // the transcript. The viewport must stay where the reader pulled it.
    await browser.evaluate(`(async () => {
      const el = document.querySelector('[data-slot="transcript"]');
      const inner = el.firstElementChild;
      // Wait for layout (and the app's follow rAF) to settle at the bottom so
      // the 4px lift below is real movement, not a transient 4px gap.
      let stableFrames = 0;
      for (let frame = 0; frame < 120 && stableFrames < 2; frame += 1) {
        await new Promise((resolve) => requestAnimationFrame(resolve));
        const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
        stableFrames = dist <= 0.5 ? stableFrames + 1 : 0;
      }
      const maxTop = el.scrollHeight - el.clientHeight;
      el.scrollTop = Math.max(0, maxTop - 4);
      el.dispatchEvent(new Event('scroll'));
      const spacer = document.createElement('div');
      spacer.dataset.testSpacer = '1';
      spacer.style.height = '160px';
      inner.append(spacer);
    })()`);
    await new Promise((resolve) => setTimeout(resolve, 140));

    const afterGrowth = await browser.evaluate<{ distance: number; jumpVisible: boolean }>(`(() => {
      const el = document.querySelector('[data-slot="transcript"]');
      const jumpVisible = [...document.querySelectorAll('button')].some((b) =>
        (b.textContent ?? '').includes('Jump to latest'),
      );
      return {
        distance: el ? el.scrollHeight - el.scrollTop - el.clientHeight : -1,
        jumpVisible,
      };
    })()`);
    assert.ok(
      afterGrowth.distance >= 120,
      `Expected transcript to stay scrolled up after content growth, got distance=${afterGrowth.distance}px`,
    );
    assert.equal(afterGrowth.jumpVisible, true, 'the reader is unpinned and sees Jump to latest');
  } finally {
    await browser.close();
    await booted.dispose();
  }
});

test('browser e2e: a working session backfills truncated core history and stays scrollable', async (t) => {
  const binary = chromiumOrSkip(t);
  if (binary === null) return;

  let historyCalls = 0;
  const oldMessages = Array.from({ length: 12 }, (_, index) =>
    nativeMessage(
      `old-${index}`,
      index % 2 === 0 ? 'user' : 'assistant',
      `OLD HISTORY ${index}\n${'detail line\n'.repeat(5)}`,
    ),
  );
  const spec = {
    ...demoSpec({ hang: true, noPermission: true }),
    nativeHistory: async () => {
      historyCalls += 1;
      return { messages: oldMessages };
    },
  };
  const booted = await boot({
    wrappers: { adapters: [], adapterSpecs: [] },
    spec,
    historyLimit: 4,
  });
  const browser = await BrowserPage.launch(binary);

  try {
    const created = await createTestSession(booted, { adapterId: 'demo', cwd: process.cwd() });
    const id = created.body.id as string;
    const reply = await booted.call(`/api/sessions/${id}/prompt`, post({ text: 'CURRENT WORKING PROMPT' }));
    assert.equal(reply.status, 202, JSON.stringify(reply.body));
    await new Promise((resolve) => setTimeout(resolve, 150));
    const snapshot = await booted.call<Array<{ role: string }>>(`/api/sessions/${id}/messages`);
    assert.equal(snapshot.headers.get('x-dirijen-truncated'), '1', 'core window is truncated');
    assert.ok(snapshot.body.length > 0, 'retained core tail still has the current prompt');
    assert.equal((await booted.call<{ state: string }>(`/api/sessions/${id}`)).body.state, 'working');

    await browser.goto(`${booted.server.url}/?session=${encodeURIComponent(id)}`);
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(
          `Boolean(document.querySelector('[data-message-id="old-0"]')) &&
           [...document.querySelectorAll('[data-message-id]')].some((el) => (el.innerText || '').includes('CURRENT WORKING PROMPT'))`,
        ),
      { label: 'older native history backfilled while the session is working' },
    );
    const before = await browser.evaluate<{ rows: number; scrollTop: number; working: boolean }>(
      `(() => {
        const el = document.querySelector('[data-slot="transcript"]');
        return {
          rows: document.querySelectorAll('[data-message-id]').length,
          scrollTop: el?.scrollTop ?? 0,
          working: document.body.innerText.includes('Working'),
        };
      })()`,
    );
    assert.equal(before.rows, 13, 'all 12 older rows plus the current prompt are present');
    assert.equal(historyCalls, 1, 'native history backfilled once');
    assert.equal(before.working, true, 'session is working while history is shown');

    await browser.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 700, y: 300 });
    // Keep wheeling until the oldest row is reached; smooth-scroll frames can
    // still be in flight under load, so wait for the reading position to settle.
    for (let step = 0; step < 12; step += 1) {
      await browser.send('Input.dispatchMouseEvent', {
        type: 'mouseWheel',
        x: 700,
        y: 300,
        deltaX: 0,
        deltaY: -300,
      });
      await new Promise((resolve) => setTimeout(resolve, 80));
      const reached = await browser.evaluate<boolean>(`(() => {
        const el = document.querySelector('[data-slot="transcript"]');
        return el !== null && el.scrollTop <= 1;
      })()`);
      if (reached) break;
    }
    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(`(() => {
          const el = document.querySelector('[data-slot="transcript"]');
          const er = el.getBoundingClientRect();
          const row = document.querySelector('[data-message-id="old-0"]');
          const rr = row?.getBoundingClientRect();
          return Boolean(rr && rr.bottom > er.top && rr.top < er.bottom);
        })()`),
      { label: 'oldest history row revealed after scrolling up' },
    );
    const after = await browser.evaluate<{ scrollTop: number; oldestVisible: boolean }>(
      `(() => {
        const el = document.querySelector('[data-slot="transcript"]');
        const er = el.getBoundingClientRect();
        const row = document.querySelector('[data-message-id="old-0"]');
        const rr = row?.getBoundingClientRect();
        return {
          scrollTop: el?.scrollTop ?? 0,
          oldestVisible: Boolean(rr && rr.bottom > er.top && rr.top < er.bottom),
        };
      })()`,
    );
    assert.ok(after.scrollTop < before.scrollTop, 'the working session can scroll up');
    assert.equal(after.oldestVisible, true, 'the oldest history row stays visible while working');
    assert.deepEqual(browser.errors, []);
  } finally {
    await browser.close();
    await booted.dispose();
  }
});

const virtualNativeMessage = (page: number, index: number): Message => {
  const lines = 2 + ((index * 7 + page * 5) % 16);
  return nativeMessage(
    `p${page}-${index}`,
    index % 2 === 0 ? 'user' : 'assistant',
    `PAGE p${page}-${index}\n${'line\n'.repeat(lines)}`,
  );
};

test('browser e2e: virtualized older-history paging preserves the reading row without scroll jumps or render loops', async (t) => {
  const binary = chromiumOrSkip(t);
  if (binary === null) return;

  const calls: Array<string | undefined> = [];
  const spec = {
    ...demoSpec({ fast: true, noPermission: true }),
    nativeSessions: async () => [
      { nativeId: 'native-virtual-pages', title: 'Virtual pages', cwd: process.cwd(), updatedAt: 1 },
    ],
    nativeHistory: async (opts: { cursor?: string }) => {
      calls.push(opts.cursor);
      const page = Number(opts.cursor ?? 1);
      if (page > 1) await new Promise((resolve) => setTimeout(resolve, 90));
      const messages = Array.from({ length: 60 }, (_, index) => virtualNativeMessage(page, index));
      return { messages, ...(page < 3 ? { nextCursor: String(page + 1) } : {}) };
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
        title: 'Virtual pages',
      }),
    );
    assert.equal(created.status, 201, JSON.stringify(created.body));
    await browser.goto(`${booted.server.url}/?session=${encodeURIComponent(created.body.id)}`);
    await browser.waitFor(
      () => browser.evaluate<boolean>(`Boolean(document.querySelector('[data-virtual-row-id="p1-59"]'))`),
      {
        label: 'virtualized newest page rendered',
      },
    );

    for (let page = 2; page <= 3; page += 1) {
      const readingId = `p${page - 1}-0`;
      await browser.evaluate(
        `(() => {
          const el = document.querySelector('[data-slot="transcript"]');
          el.scrollTop = 0;
          el.dispatchEvent(new Event('scroll'));
        })()`,
      );
      await browser.waitFor(
        () =>
          browser.evaluate<boolean>(`Boolean(document.querySelector('[data-message-id="${readingId}"]'))`),
        { label: `virtualized reading row ${readingId} mounted at the wall` },
      );
      const before = await browser.evaluate<{ top: number; visible: boolean }>(`(() => {
        const el = document.querySelector('[data-slot="transcript"]');
        const er = el.getBoundingClientRect();
        const row = document.querySelector('[data-message-id="${readingId}"]');
        const rect = row?.getBoundingClientRect();
        return {
          top: rect === undefined ? 0 : rect.top - er.top,
          visible: Boolean(rect && rect.bottom > er.top && rect.top < er.bottom),
        };
      })()`);
      assert.equal(before.visible, true, 'reading row is visible before the older page arrives');
      await browser.waitFor(
        () =>
          browser.evaluate<boolean>(`Boolean(document.querySelector('[data-virtual-row-id^="p${page}-"]'))`),
        { label: `virtualized oldest page ${page} mounted` },
      );
      await new Promise((resolve) => setTimeout(resolve, 180));
      const state = await browser.evaluate<{
        scrollTop: number;
        readingTop: number;
        readingVisible: boolean;
        mountedIds: Array<string | null>;
      }>(`(() => {
        const el = document.querySelector('[data-slot="transcript"]');
        const er = el.getBoundingClientRect();
        const row = document.querySelector('[data-message-id="${readingId}"]');
        const rect = row?.getBoundingClientRect();
        return {
          scrollTop: el.scrollTop,
          readingTop: rect === undefined ? 0 : rect.top - er.top,
          readingVisible: Boolean(rect && rect.bottom > er.top && rect.top < er.bottom),
          mountedIds: [...document.querySelectorAll('[data-virtual-row-id]')].map((node) =>
            node.getAttribute('data-virtual-row-id'),
          ),
        };
      })()`);
      assert.ok(
        state.scrollTop > 2,
        `older page ${page} preserves the reading row rather than jumping to 0, got scrollTop=${state.scrollTop}`,
      );
      assert.equal(state.readingVisible, true, 'the previous oldest reading row stays visible');
      assert.ok(
        Math.abs(state.readingTop - before.top) <= 6,
        `the reading row keeps its viewport offset (${before.top} -> ${state.readingTop})`,
      );
      assert.ok(
        state.mountedIds.some((id) => (id ?? '').startsWith(`p${page}-`)),
        'newly loaded older page rows are mounted above the reading row',
      );
      assert.deepEqual(browser.errors, [], `no runtime errors while prepending page ${page}`);
    }
    assert.deepEqual(calls, [undefined, '2', '3']);
  } finally {
    await browser.close();
    await booted.dispose();
  }
});

test('browser e2e: virtualized near-top prepend preserves the visible reading row without jitter', async (t) => {
  const binary = chromiumOrSkip(t);
  if (binary === null) return;

  const calls: Array<string | undefined> = [];
  const spec = {
    ...demoSpec({ fast: true, noPermission: true }),
    nativeSessions: async () => [
      { nativeId: 'native-virtual-anchor', title: 'Virtual anchor', cwd: process.cwd(), updatedAt: 1 },
    ],
    nativeHistory: async (opts: { cursor?: string }) => {
      calls.push(opts.cursor);
      const page = Number(opts.cursor ?? 1);
      if (page > 1) await new Promise((resolve) => setTimeout(resolve, 180));
      return {
        messages: Array.from({ length: 60 }, (_, index) => virtualNativeMessage(page, index)),
        ...(page < 2 ? { nextCursor: '2' } : {}),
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
        nativeId: 'native-virtual-anchor',
        cwd: process.cwd(),
        workspaceId,
        title: 'Virtual anchor',
      }),
    );
    assert.equal(created.status, 201, JSON.stringify(created.body));
    await browser.goto(`${booted.server.url}/?session=${encodeURIComponent(created.body.id)}`);
    await browser.waitFor(
      () => browser.evaluate<boolean>(`Boolean(document.querySelector('[data-virtual-row-id="p1-59"]'))`),
      {
        label: 'virtualized newest page rendered',
      },
    );

    await browser.evaluate(
      `(() => {
        const el = document.querySelector('[data-slot="transcript"]');
        el.scrollTop = 100;
        el.dispatchEvent(new Event('scroll'));
      })()`,
    );
    await browser.waitFor(
      () => browser.evaluate<boolean>(`Boolean(document.querySelector('[data-message-id="p1-0"]'))`),
      {
        label: 'near-top virtual window settled before prepend',
      },
    );
    const before = await browser.evaluate<{ id: string | null; top: number; scrollTop: number }>(`(() => {
      const el = document.querySelector('[data-slot="transcript"]');
      const er = el.getBoundingClientRect();
      const row = [...document.querySelectorAll('[data-message-id]')].find((candidate) => {
        const rect = candidate.getBoundingClientRect();
        return rect.bottom > er.top && rect.top < er.bottom;
      });
      const rect = row?.getBoundingClientRect();
      return {
        id: row?.getAttribute('data-message-id') ?? null,
        top: rect === undefined ? 0 : rect.top - er.top,
        scrollTop: el.scrollTop,
      };
    })()`);
    assert.notEqual(before.id, null, 'a reading row is visible before prepend');
    assert.equal(calls.length, 2, 'older page fetch started');

    await new Promise((resolve) => setTimeout(resolve, 320));
    const after = await browser.evaluate<{
      id: string | null;
      top: number;
      scrollTop: number;
      page2Mounted: boolean;
    }>(`(() => {
      const el = document.querySelector('[data-slot="transcript"]');
      const er = el.getBoundingClientRect();
      const tracked = [...document.querySelectorAll('[data-message-id]')].find((candidate) => {
        const rect = candidate.getBoundingClientRect();
        return rect.bottom > er.top && rect.top < er.bottom;
      });
      const trackedRect = tracked?.getBoundingClientRect();
      const ids = [...document.querySelectorAll('[data-virtual-row-id]')].map((node) => node.getAttribute('data-virtual-row-id'));
      return {
        id: tracked?.getAttribute('data-message-id') ?? null,
        top: trackedRect === undefined ? 0 : trackedRect.top - er.top,
        scrollTop: el.scrollTop,
        page2Mounted: ids.some((id) => (id ?? '').startsWith('p2-')),
      };
    })()`);
    assert.equal(calls.length, 2, 'only the next older page is requested once');
    assert.equal(after.page2Mounted, true, 'older page content is present after prepend');
    assert.ok(
      after.scrollTop > before.scrollTop + 1000,
      'scroll offset shifts to keep the reading row in place',
    );
    assert.equal(after.id, before.id, 'the same reading row stays visible after prepend');
    assert.ok(
      Math.abs(after.top - before.top) <= 4,
      `reading row drifted ${after.top - before.top}px during prepend`,
    );
    assert.deepEqual(browser.errors, [], 'no runtime errors during near-top prepend');
  } finally {
    await browser.close();
    await booted.dispose();
  }
});

test('browser e2e: virtualized older-history loading preserves the top row at the wall', async (t) => {
  const binary = chromiumOrSkip(t);
  if (binary === null) return;

  const calls: Array<string | undefined> = [];
  const spec = {
    ...demoSpec({ fast: true, noPermission: true }),
    nativeSessions: async () => [
      { nativeId: 'native-virtual-wall', title: 'Virtual wall', cwd: process.cwd(), updatedAt: 1 },
    ],
    nativeHistory: async (opts: { cursor?: string }) => {
      calls.push(opts.cursor);
      const page = Number(opts.cursor ?? 1);
      if (page > 1) await new Promise((resolve) => setTimeout(resolve, 450));
      return {
        messages: Array.from({ length: 60 }, (_, index) => virtualNativeMessage(page, index)),
        ...(page < 2 ? { nextCursor: '2' } : {}),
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
        nativeId: 'native-virtual-wall',
        cwd: process.cwd(),
        workspaceId,
        title: 'Virtual wall',
      }),
    );
    assert.equal(created.status, 201, JSON.stringify(created.body));
    await browser.goto(`${booted.server.url}/?session=${encodeURIComponent(created.body.id)}`);
    await browser.waitFor(
      () => browser.evaluate<boolean>(`Boolean(document.querySelector('[data-virtual-row-id="p1-59"]'))`),
      { label: 'virtualized newest page rendered' },
    );
    await browser.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 640, y: 300 });

    const readState = () =>
      browser.evaluate<{
        scrollTop: number;
        loading: boolean;
        visibleRow: string | null;
        cardTop: number | null;
      }>(`(() => {
        const el = document.querySelector('[data-slot="transcript"]');
        const er = el.getBoundingClientRect();
        const visible = [...document.querySelectorAll('[data-message-id]')].find((candidate) => {
          const rect = candidate.getBoundingClientRect();
          return rect.bottom > er.top && rect.top < er.bottom;
        });
        const rect = visible?.getBoundingClientRect();
        const loading = [...document.querySelectorAll('button')].some((button) =>
          (button.textContent ?? '').includes('Loading earlier messages'),
        );
        return {
          scrollTop: Math.round(el.scrollTop),
          loading,
          visibleRow: visible?.getAttribute('data-message-id') ?? null,
          cardTop: rect === undefined ? null : Math.round(rect.top - er.top),
        };
      })()`);

    let sawLoadingAtWall = false;
    let wallRow: string | null = null;
    let wallTop: number | null = null;
    let arrived = false;
    for (let step = 0; step < 90; step += 1) {
      const state = await readState();
      if (state.loading) {
        sawLoadingAtWall = true;
        assert.equal(state.scrollTop, 0, 'loading blocks the reader at the top wall');
        if (wallRow === null) {
          wallRow = state.visibleRow;
          wallTop = state.cardTop;
        }
      }
      if (!state.loading && calls.length >= 2 && state.scrollTop > 0) {
        arrived = true;
        break;
      }
      await browser.send('Input.dispatchMouseEvent', {
        type: 'mouseWheel',
        x: 640,
        y: 300,
        deltaX: 0,
        deltaY: -300,
      });
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
    assert.equal(sawLoadingAtWall, true, 'the delayed older page kept the loading wall visible');
    assert.equal(arrived, true, 'the prepended page arrives while preserving the top reading row');
    assert.notEqual(wallRow, null, 'a reading row is visible at the wall while loading');
    await new Promise((resolve) => setTimeout(resolve, 220));
    const settled = await readState();
    assert.equal(settled.loading, false);
    assert.ok(settled.scrollTop > 0, 'scroll offset shifts to absorb the prepended page above');
    const settledReading = await browser.evaluate<{ visible: boolean; top: number }>(`(() => {
      const el = document.querySelector('[data-slot="transcript"]');
      const er = el.getBoundingClientRect();
      const row = document.querySelector('[data-message-id="${wallRow}"]');
      const rect = row?.getBoundingClientRect();
      return {
        visible: Boolean(rect && rect.bottom > er.top && rect.top < er.bottom),
        top: rect === undefined ? 0 : rect.top - er.top,
      };
    })()`);
    assert.equal(settledReading.visible, true, 'the old top row stays visible after prepend');
    assert.ok(
      Math.abs(settledReading.top - (wallTop ?? 0)) <= 6,
      `reading row drifted from ${wallTop}px to ${settledReading.top}px during prepend`,
    );
    await browser.evaluate(
      `(() => {
        const el = document.querySelector('[data-slot="transcript"]');
        el.scrollTop = 0;
        el.dispatchEvent(new Event('scroll'));
      })()`,
    );
    await new Promise((resolve) => setTimeout(resolve, 120));
    const topRow = await browser.evaluate<string | null>(`(() => {
      const el = document.querySelector('[data-slot="transcript"]');
      const er = el.getBoundingClientRect();
      const visible = [...document.querySelectorAll('[data-message-id]')].find((candidate) => {
        const rect = candidate.getBoundingClientRect();
        return rect.bottom > er.top && rect.top < er.bottom;
      });
      return visible?.getAttribute('data-message-id') ?? null;
    })()`);
    assert.equal(topRow, 'p2-0', 'scrolling up reveals the prepended oldest row');
    assert.deepEqual(calls, [undefined, '2'], 'only the next older page is requested');
    assert.deepEqual(browser.errors, [], 'no runtime errors while loading at the top wall');
  } finally {
    await browser.close();
    await booted.dispose();
  }
});

test('browser e2e: virtualized prepend preserves the reading row after scrolling away while loading', async (t) => {
  const binary = chromiumOrSkip(t);
  if (binary === null) return;

  const calls: Array<string | undefined> = [];
  const spec = {
    ...demoSpec({ fast: true, noPermission: true }),
    nativeSessions: async () => [
      { nativeId: 'native-virtual-away', title: 'Virtual away', cwd: process.cwd(), updatedAt: 1 },
    ],
    nativeHistory: async (opts: { cursor?: string }) => {
      calls.push(opts.cursor);
      const page = Number(opts.cursor ?? 1);
      if (page > 1) await new Promise((resolve) => setTimeout(resolve, 900));
      return {
        messages: Array.from({ length: 60 }, (_, index) => virtualNativeMessage(page, index)),
        ...(page < 2 ? { nextCursor: '2' } : {}),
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
        nativeId: 'native-virtual-away',
        cwd: process.cwd(),
        workspaceId,
        title: 'Virtual away',
      }),
    );
    assert.equal(created.status, 201, JSON.stringify(created.body));
    await browser.goto(`${booted.server.url}/?session=${encodeURIComponent(created.body.id)}`);
    await browser.waitFor(
      () => browser.evaluate<boolean>(`Boolean(document.querySelector('[data-virtual-row-id="p1-59"]'))`),
      { label: 'virtualized newest page rendered' },
    );
    await browser.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 640, y: 300 });

    const readState = () =>
      browser.evaluate<{
        scrollTop: number;
        loading: boolean;
        visibleRow: string | null;
        cardTop: number | null;
      }>(`(() => {
        const el = document.querySelector('[data-slot="transcript"]');
        const er = el.getBoundingClientRect();
        const visible = [...document.querySelectorAll('[data-message-id]')].find((candidate) => {
          const rect = candidate.getBoundingClientRect();
          return rect.bottom > er.top && rect.top < er.bottom;
        });
        const rect = visible?.getBoundingClientRect();
        const loading = [...document.querySelectorAll('button')].some((button) =>
          (button.textContent ?? '').includes('Loading earlier messages'),
        );
        return {
          scrollTop: Math.round(el.scrollTop),
          loading,
          visibleRow: visible?.getAttribute('data-message-id') ?? null,
          cardTop: rect === undefined ? null : Math.round(rect.top - er.top),
        };
      })()`);

    const wheel = async (deltaY: number): Promise<void> => {
      await browser.send('Input.dispatchMouseEvent', {
        type: 'mouseWheel',
        x: 640,
        y: 300,
        deltaX: 0,
        deltaY,
      });
      await new Promise((resolve) => setTimeout(resolve, 40));
    };

    let loadingStarted = false;
    for (let step = 0; step < 90; step += 1) {
      if ((await readState()).loading) {
        loadingStarted = true;
        break;
      }
      await wheel(-300);
    }
    assert.equal(loadingStarted, true, 'scrolling up reaches the older-history loading wall');

    // Scroll back down while the older page is still in flight; the reader
    // must stay on this row when the prepended page lands.
    for (let step = 0; step < 4; step += 1) await wheel(300);
    const beforeArrival = await readState();
    assert.equal(beforeArrival.loading, true, 'older page is still loading while scrolling away');
    assert.notEqual(beforeArrival.visibleRow, null, 'a reading row is visible before prepend');

    await browser.waitFor(
      () =>
        browser.evaluate<boolean>(`(() => {
          const button = [...document.querySelectorAll('button')].find((candidate) =>
            (candidate.textContent ?? '').includes('Loading earlier messages'),
          );
          return button === undefined;
        })()`),
      { label: 'delayed older page finished loading' },
    );
    await new Promise((resolve) => setTimeout(resolve, 220));
    const after = await readState();
    assert.equal(after.loading, false);
    assert.equal(after.visibleRow, beforeArrival.visibleRow, 'the same reading row stays at the top');
    assert.ok(
      Math.abs((after.cardTop ?? 0) - (beforeArrival.cardTop ?? 0)) <= 6,
      `reading row drifted from ${beforeArrival.cardTop}px to ${after.cardTop}px`,
    );
    assert.ok(
      after.scrollTop > beforeArrival.scrollTop + 4000,
      'scroll offset shifts by the prepended page height to keep the reading row anchored',
    );
    assert.deepEqual(calls, [undefined, '2'], 'only the next older page is requested');
    assert.deepEqual(browser.errors, [], 'no runtime errors while preserving the reading row');
  } finally {
    await browser.close();
    await booted.dispose();
  }
});
