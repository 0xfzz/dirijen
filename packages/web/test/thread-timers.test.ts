/**
 * T09-05 contracts: one shared clock/countdown hook, one interval per card,
 * host `now`/clock injection without real timers, cleanup on expiry/settle/unmount.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AttentionRequest } from '@dirijen/web-sdk';
import { Window } from 'happy-dom';
import { act, createElement as h } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { AuthCard } from '../src/client/attention/auth-card.tsx';
import { gatesFor } from '../src/client/attention/capabilities.ts';
import { CardLifecycleFooter, ExpiryNote } from '../src/client/attention/card-shell.tsx';
import { AttentionClockProvider, useAttentionCountdown } from '../src/client/attention/clock.tsx';
import { BuiltInAttentionView } from '../src/client/attention/dispatcher.tsx';
import { PermissionCard } from '../src/client/attention/permission-card.tsx';
import type { AttentionRequestView } from '../src/client/attention/types.ts';
import { AttentionInline, AttentionSlotProvider } from '../src/client/thread/attention-inline.tsx';
import { RunningBackgroundStrip } from '../src/client/thread/running-background-strip.tsx';
import type { NowScheduler } from '../src/client/thread/use-now.ts';

const GLOBAL_KEYS = [
  'window',
  'document',
  'navigator',
  'HTMLElement',
  'Element',
  'Node',
  'Event',
  'IS_REACT_ACT_ENVIRONMENT',
] as const;

async function withDom(fn: (win: Window) => Promise<void> | void): Promise<void> {
  const previous: Record<string, PropertyDescriptor | undefined> = {};
  for (const key of GLOBAL_KEYS) previous[key] = Object.getOwnPropertyDescriptor(globalThis, key);
  const win = new Window({ url: 'http://example.com/', width: 1280, height: 800 });
  Object.assign(globalThis, {
    window: win,
    document: win.document,
    navigator: win.navigator,
    HTMLElement: win.HTMLElement,
    Element: win.Element,
    Node: win.Node,
    Event: win.Event,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  try {
    await fn(win);
  } finally {
    await win.close();
    for (const key of GLOBAL_KEYS) {
      const descriptor = previous[key];
      if (descriptor === undefined) delete (globalThis as Record<string, unknown>)[key];
      else Object.defineProperty(globalThis, key, descriptor);
    }
  }
}

class FakeScheduler implements NowScheduler {
  readonly intervals: Array<{
    readonly handle: number;
    readonly callback: () => void;
    readonly intervalMs: number;
    active: boolean;
  }> = [];
  nextHandle = 1;

  setInterval(callback: () => void, intervalMs: number): unknown {
    const handle = this.nextHandle;
    this.nextHandle += 1;
    this.intervals.push({ handle, callback, intervalMs, active: true });
    return handle;
  }

  clearInterval(handle: unknown): void {
    const entry = this.intervals.find((candidate) => candidate.handle === handle);
    if (entry !== undefined) entry.active = false;
  }

  activeCount(): number {
    return this.intervals.filter((entry) => entry.active).length;
  }

  activeIntervals(): number {
    return this.activeCount();
  }

  tick(): void {
    for (const entry of [...this.intervals]) {
      if (entry.active) entry.callback();
    }
  }
}

function clockHarness(initial: number): {
  readonly scheduler: FakeScheduler;
  readonly read: () => number;
  readonly set: (value: number) => void;
  readonly tickTo: (value: number) => void;
} {
  let current = initial;
  const scheduler = new FakeScheduler();
  return {
    scheduler,
    read: () => current,
    set: (value) => {
      current = value;
    },
    tickTo: (value) => {
      current = value;
      scheduler.tick();
    },
  };
}

function request(overrides: Partial<AttentionRequest> = {}): AttentionRequest {
  return {
    id: 'att_timer',
    sessionId: 'ses_timer',
    generation: 1,
    kind: 'permission',
    title: 'Approve?',
    canDefer: false,
    createdAt: 1_000,
    ...overrides,
  };
}

const gates = gatesFor(undefined);
const noop = (): void => {};

function CountdownProbe({
  expiresAt,
  clock,
}: {
  readonly expiresAt: number | undefined;
  readonly clock: () => number;
}) {
  const countdown = useAttentionCountdown(expiresAt, { clock });
  return h('div', null, countdown.seconds === null ? 'expired' : `${countdown.seconds}s`);
}

function mountHost(win: Window, element: () => ReturnType<typeof h>) {
  const host = win.document.createElement('div');
  win.document.body.appendChild(host);
  const root = createRoot(host as unknown as Parameters<typeof createRoot>[0]);
  const render = async (): Promise<void> => {
    await act(async () => {
      root.render(element());
    });
  };
  return {
    host,
    render,
    unmount: async (): Promise<void> => {
      await act(async () => {
        root.unmount();
      });
    },
  };
}

test('host-supplied now is respected by ExpiryNote and CardLifecycleFooter without timers', () => {
  const expiring = request({ expiresAt: 10_000 });
  const noteHtml = renderToStaticMarkup(h(ExpiryNote, { request: expiring, now: 4_000 }));
  assert.match(noteHtml, /Expires in 6s\./);
  const footerHtml = renderToStaticMarkup(h(CardLifecycleFooter, { request: expiring, now: 4_000 }));
  assert.match(footerHtml, /Expires in 6s/);

  const expiredHtml = renderToStaticMarkup(h(ExpiryNote, { request: expiring, now: 10_000 }));
  assert.match(expiredHtml, /expired before it was answered/);
  const expiredFooter = renderToStaticMarkup(h(CardLifecycleFooter, { request: expiring, now: 10_000 }));
  assert.match(expiredFooter, /Expired — denied by default/);
});

test('useAttentionCountdown reads the card-level clock and stops at the deadline', async () => {
  await withDom(async (win) => {
    const time = clockHarness(1_000);
    const expiring = request({ expiresAt: 10_000 });
    const mounted = mountHost(win, () =>
      h(
        AttentionClockProvider,
        { expiresAt: expiring.expiresAt, clock: time.read, scheduler: time.scheduler },
        h(CountdownProbe, { expiresAt: expiring.expiresAt, clock: time.read }),
      ),
    );
    await mounted.render();
    assert.equal(time.scheduler.activeCount(), 1);
    assert.equal(mounted.host.textContent, '9s');

    await act(async () => {
      time.tickTo(3_000);
    });
    assert.equal(mounted.host.textContent, '7s');

    await act(async () => {
      time.tickTo(10_000);
    });
    assert.equal(mounted.host.textContent, 'expired');
    assert.equal(time.scheduler.activeCount(), 0, 'interval clears as soon as the deadline passes');
    await mounted.unmount();
  });
});

test('a rendered attention card runs exactly one interval and cleans up on unmount', async () => {
  await withDom(async (win) => {
    const time = clockHarness(1_000);
    const expiring = request({ expiresAt: 10_000 });
    const mounted = mountHost(win, () =>
      h(
        AttentionClockProvider,
        { expiresAt: expiring.expiresAt, clock: time.read, scheduler: time.scheduler },
        [
          h(PermissionCard, { key: 'p', request: expiring, gates, answer: noop, busy: false }),
          h(AuthCard, {
            key: 'a',
            request: request({ kind: 'auth', id: 'att_auth', url: 'https://example.com/sign-in' }),
            gates,
            answer: noop,
            busy: false,
          }),
        ],
      ),
    );
    await mounted.render();
    assert.equal(time.scheduler.activeCount(), 1, 'two cards without one deadline share one provider clock');
    // The badge states the deadline; footer and note text must not repeat it.
    assert.match(mounted.host.innerHTML, /aria-label="Expires in 9s"/);
    assert.doesNotMatch(mounted.host.textContent ?? '', /Expires in 9s/);
    await mounted.unmount();
    assert.equal(time.scheduler.activeCount(), 0);
  });
});

test('BuiltInAttentionView swaps to the expired card and clears the interval at the deadline', async () => {
  await withDom(async (win) => {
    const time = clockHarness(1_000);
    const expiring = request({ expiresAt: 10_000 });
    const mounted = mountHost(win, () =>
      h(
        AttentionClockProvider,
        { expiresAt: expiring.expiresAt, clock: time.read, scheduler: time.scheduler },
        h(BuiltInAttentionView, {
          request: expiring,
          capabilities: undefined,
          answer: noop,
          busy: false,
        }),
      ),
    );
    await mounted.render();
    assert.equal(time.scheduler.activeCount(), 1);
    // The badge states the deadline; footer and note text must not repeat it.
    assert.match(mounted.host.innerHTML, /aria-label="Expires in 9s"/);
    assert.doesNotMatch(mounted.host.textContent ?? '', /Expires in 9s/);

    await act(async () => {
      time.tickTo(10_000);
    });
    assert.equal(time.scheduler.activeCount(), 0);
    assert.match(mounted.host.textContent ?? '', /denied by default/);
    assert.match(mounted.host.textContent ?? '', /Expired/);
    await mounted.unmount();
  });
});

test('AttentionInline respects its injected clock/now and cleans up when the request settles', async () => {
  await withDom(async (win) => {
    const time = clockHarness(1_000);
    const live = request({ expiresAt: 10_000 });
    const view: AttentionRequestView = live;
    const block = {
      type: 'attention' as const,
      requestId: live.id,
      kind: live.kind,
      title: live.title,
      at: live.createdAt,
    };
    const makeSlot = (present: boolean) => ({
      lookup: (id: string) => (present && id === live.id ? view : undefined),
      answer: async () => 'accepted' as const,
    });

    let present = true;
    const mounted = mountHost(win, () =>
      h(
        AttentionSlotProvider,
        { slot: makeSlot(present) },
        h(AttentionInline, {
          block,
          clock: time.read,
          scheduler: time.scheduler,
        }),
      ),
    );
    await mounted.render();
    assert.equal(time.scheduler.activeCount(), 1);
    // The badge states the deadline; footer and note text must not repeat it.
    assert.match(mounted.host.innerHTML, /aria-label="Expires in 9s"/);
    assert.doesNotMatch(mounted.host.textContent ?? '', /Expires in 9s/);

    present = false;
    await mounted.render();
    assert.equal(time.scheduler.activeCount(), 0, 'settled request stops ticking');
    assert.match(mounted.host.textContent ?? '', /no longer pending/);
    await mounted.unmount();

    let staticNow: number | undefined = 4_000;
    const staticMount = mountHost(win, () =>
      h(
        AttentionSlotProvider,
        { slot: makeSlot(true) },
        h(AttentionInline, {
          block,
          ...(staticNow !== undefined ? { now: staticNow } : {}),
          scheduler: time.scheduler,
        }),
      ),
    );
    await staticMount.render();
    assert.equal(time.scheduler.activeCount(), 0, 'host-supplied now renders without a timer');
    // The badge states the deadline; footer and note text must not repeat it.
    assert.match(staticMount.host.innerHTML, /aria-label="Expires in 6s"/);
    assert.doesNotMatch(staticMount.host.textContent ?? '', /Expires in 6s/);
    staticNow = 5_000;
    await staticMount.render();
    // The badge states the deadline; footer and note text must not repeat it.
    assert.match(staticMount.host.innerHTML, /aria-label="Expires in 5s"/);
    assert.doesNotMatch(staticMount.host.textContent ?? '', /Expires in 5s/);
    await staticMount.unmount();
  });
});

test('RunningBackgroundStrip shares the clock hook and cleans up when tasks finish or unmount', async () => {
  await withDom(async (win) => {
    const time = clockHarness(50_000);
    const task = {
      messageId: 'm1',
      taskId: 'sh-1',
      title: 'sleep 40',
      kind: 'shell',
      startedAt: 1_000,
    };
    let tasks = [task];
    const mounted = mountHost(win, () =>
      h(RunningBackgroundStrip, {
        tasks,
        busy: true,
        onView: noop,
        clock: time.read,
        scheduler: time.scheduler,
      }),
    );
    await mounted.render();
    assert.equal(time.scheduler.activeCount(), 1);
    assert.match(mounted.host.textContent ?? '', /49s/);

    await act(async () => {
      time.tickTo(51_000);
    });
    assert.match(mounted.host.textContent ?? '', /50s/);

    tasks = [];
    await mounted.render();
    assert.equal(time.scheduler.activeCount(), 0, 'no tasks -> interval cleared');
    assert.equal(mounted.host.textContent, '');
    await mounted.unmount();

    const staticMount = mountHost(win, () =>
      h(RunningBackgroundStrip, {
        tasks: [task],
        busy: true,
        onView: noop,
        now: 51_000,
        scheduler: time.scheduler,
      }),
    );
    await staticMount.render();
    assert.equal(time.scheduler.activeCount(), 0, 'host-supplied now disables the live ticker');
    assert.match(staticMount.host.textContent ?? '', /50s/);
    await staticMount.unmount();
  });
});
