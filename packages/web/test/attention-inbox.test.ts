/**
 * The "Needs you" inbox: ordering, the next-blocked jump, when a notification is
 * sent and what it says, and the shell wiring around them.
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createContext, runInContext } from 'node:vm';
import type { AttentionRequest, Session, Workspace } from '@dirijen/web-sdk';
import { createClientRuntime, createMemoryStorage } from '@dirijen/web-sdk/client';
import { ClientRuntimeProvider, useClientRuntime } from '@dirijen/web-sdk/client/plugins/react';
import { ToastProvider, TooltipProvider } from '@dirijen/web-sdk/ui';
import React, { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { attentionNotice } from '../src/client/attention/inbox/announce-model.ts';
import { ANNOUNCE_SETTLE_MS, createAttentionAnnouncer } from '../src/client/attention/inbox/announcer.ts';
import {
  createBrowserNotifier,
  NOTIFICATION_CLICK_MESSAGE,
  type NotificationApi,
  type NotificationHandle,
} from '../src/client/attention/inbox/browser-notifier.ts';
import { AttentionInboxProvider } from '../src/client/attention/inbox/inbox-context.tsx';
import { nextBlocked, selectWaiting } from '../src/client/attention/inbox/inbox-model.ts';
import { describeInboxRows } from '../src/client/attention/inbox/inbox-rows.ts';
import { AttentionInboxSection } from '../src/client/attention/inbox/inbox-section.tsx';
import type { AttentionNotice } from '../src/client/attention/inbox/notification-port.ts';
import { revealWhenMounted } from '../src/client/attention/inbox/reveal.ts';
import {
  type AttentionInboxOptions,
  JUMP_NEXT_COMMAND_ID,
  useAttentionInbox,
} from '../src/client/attention/inbox/use-attention-inbox.ts';
import {
  type NotificationControls,
  type NotificationPorts,
  notificationStatus,
  useAttentionNotifications,
} from '../src/client/attention/inbox/use-attention-notifications.ts';
import { revealAttentionRequestInDom } from '../src/client/panels/attention-focus.ts';
import { withDom } from './dom-host.ts';

const h = React.createElement;

function ask(id: string, sessionId: string, createdAt: number, extra: Partial<AttentionRequest> = {}) {
  return {
    id,
    sessionId,
    createdAt,
    generation: 1,
    kind: 'permission',
    title: `Run rm -rf /workspace/${id}`,
    canDefer: false,
    ...extra,
  } satisfies AttentionRequest;
}

function manualSchedule() {
  const queue: { run: () => void; ms: number }[] = [];
  return {
    queue,
    schedule(run: () => void, ms: number) {
      const entry = { run, ms };
      queue.push(entry);
      return () => {
        const at = queue.indexOf(entry);
        if (at >= 0) queue.splice(at, 1);
      };
    },
    fire() {
      for (const entry of queue.splice(0)) entry.run();
    },
  };
}

test('waiting asks are ordered by wait and expired ones leave the list', () => {
  const waiting = selectWaiting(
    [ask('a3', 's2', 30), ask('a1', 's1', 10, { expiresAt: 100 }), ask('a2', 's3', 20)],
    100,
  );
  assert.deepEqual(
    waiting.map((entry) => entry.id),
    ['a2', 'a3'],
  );
});

test('jumping cycles blocked agents, one stop per agent, at its oldest ask', () => {
  const waiting = [ask('a1', 's1', 10), ask('a2', 's1', 11), ask('a3', 's2', 20)];
  assert.equal(nextBlocked(waiting, null)?.id, 'a1');
  assert.equal(nextBlocked(waiting, 'idle-session')?.id, 'a1');
  assert.equal(nextBlocked(waiting, 's1')?.id, 'a3');
  assert.equal(nextBlocked(waiting, 's2')?.id, 'a1');
  assert.equal(nextBlocked([ask('a9', 's9', 1)], 's9')?.id, 'a9');
  assert.equal(nextBlocked([], 's1'), undefined);
});

test('rows name a run member by participant and run, other sessions by title and workspace', () => {
  const session = (id: string, title: string): Session => ({ id, title, workspaceId: 'w1' }) as Session;
  const sessions = new Map([
    ['s1', session('s1', 'Release checklist')],
    ['s2', session('s2', 'untitled worker')],
  ]);
  const workspaces = [{ id: 'w1', name: 'web' } as Workspace];
  const lineage = {
    bySessionId: new Map([
      ['s2', { participant: { name: 'reviewer', role: 'worker' }, parentSessionId: 's1', pendingAsks: 1 }],
    ]),
  } as unknown as Parameters<typeof describeInboxRows>[3];
  const rows = describeInboxRows(
    [ask('a1', 's1', 1), ask('a2', 's2', 2), ask('a3', 'gone', 3)],
    sessions,
    workspaces,
    lineage,
  );
  assert.deepEqual(
    rows.map((row) => [row.agent, row.origin]),
    [
      ['Release checklist', 'web'],
      ['reviewer', 'Run of Release checklist'],
      ['Unknown conversation', undefined],
    ],
  );
});

test('the announcer skips the first list, waits to settle, and announces each ask once', () => {
  const timers = manualSchedule();
  const announced: string[][] = [];
  const announcer = createAttentionAnnouncer<AttentionRequest>({
    announce: (due) => announced.push(due.map((entry) => entry.id)),
    schedule: timers.schedule,
    now: () => 1_000,
  });

  announcer.update([ask('old', 's1', 1)]);
  assert.equal(timers.queue.length, 0, 'what was waiting at load is not news');

  announcer.update([ask('old', 's1', 1), ask('auto', 's2', 2), ask('kept', 's3', 3)]);
  assert.equal(timers.queue[0]?.ms, ANNOUNCE_SETTLE_MS);
  // Policy or bypass mode answered `auto` before the delay ran out.
  announcer.update([ask('old', 's1', 1), ask('kept', 's3', 3)]);
  timers.fire();
  assert.deepEqual(announced, [['kept']]);

  announcer.update([ask('old', 's1', 1), ask('kept', 's3', 3)]);
  assert.equal(timers.queue.length, 0);

  announcer.update([ask('late', 's4', 4)]);
  announcer.dispose();
  assert.equal(timers.queue.length, 0, 'disposing cancels the pending announcement');
});

test('notification text is fixed per kind and carries no session content', () => {
  const secret = ask('a1', 's1', 1, {
    title: 'cat /workspace/.env',
    detail: 'the prompt said so',
    meta: { command: 'cat .env', path: '/workspace/.env' },
  });
  const single = attentionNotice([secret]);
  assert.equal(single?.body, 'An agent is waiting for your permission.');
  assert.doesNotMatch(`${single?.title} ${single?.body}`, /env|prompt|workspace/);
  assert.equal(attentionNotice([secret, ask('a2', 's2', 2)])?.body, '2 requests are waiting for you.');
  assert.equal(attentionNotice([]), null);
  const unknown = attentionNotice([ask('a3', 's3', 3, { kind: 'constructor' as AttentionRequest['kind'] })]);
  assert.equal(unknown?.body, 'An agent is waiting for you.');
});

interface FakeNotificationOptions {
  readonly permission: NotificationPermission;
  readonly refuseConstructor?: boolean;
}

function fakeNotificationApi({ permission, refuseConstructor = false }: FakeNotificationOptions) {
  const shown: (NotificationHandle & { title: string; body: string; closed: boolean })[] = [];
  let requests = 0;
  class Fake {
    static permission: NotificationPermission = permission;
    static requestPermission(): Promise<NotificationPermission> {
      requests += 1;
      Fake.permission = permission === 'default' ? 'granted' : permission;
      return Promise.resolve(Fake.permission);
    }
    onclick: ((event: Event) => void) | null = null;
    closed = false;
    readonly title: string;
    readonly body: string;
    constructor(title: string, options?: NotificationOptions) {
      if (refuseConstructor) throw new TypeError('Illegal constructor');
      this.title = title;
      this.body = options?.body ?? '';
      shown.push(this);
    }
    close(): void {
      this.closed = true;
    }
  }
  return { api: Fake satisfies NotificationApi, shown, requests: () => requests };
}

const notice: AttentionNotice = { title: 'Dirijen', body: 'An agent has a question for you.', tag: 't1' };

test('the browser notifier reports unsupported and blocked browsers, and handles a click', async () => {
  const none = createBrowserNotifier({});
  assert.equal(none.permission(), 'unsupported');
  assert.equal(await none.requestPermission(), 'unsupported');
  await none.deliver(notice, () => assert.fail('nothing to click'));

  const denied = fakeNotificationApi({ permission: 'denied' });
  await createBrowserNotifier({ api: denied.api }).deliver(notice, () => undefined);
  assert.equal(denied.shown.length, 0);

  const granted = fakeNotificationApi({ permission: 'granted' });
  let activated = 0;
  await createBrowserNotifier({ api: granted.api }).deliver(notice, () => {
    activated += 1;
  });
  granted.shown[0]?.onclick?.(new Event('click'));
  assert.equal(granted.shown[0]?.closed, true);
  assert.equal(activated, 1);
});

test('without the Notification constructor, the service worker shows and reports the click', async () => {
  const fake = fakeNotificationApi({ permission: 'granted', refuseConstructor: true });
  const listeners: ((event: { readonly data?: unknown }) => void)[] = [];
  const shown: string[] = [];
  const notifier = createBrowserNotifier({
    api: fake.api,
    worker: {
      getRegistration: async () => ({
        showNotification: async (title) => {
          shown.push(title);
        },
      }),
      addEventListener: (_type, listener) => listeners.push(listener),
    },
  });
  let activated = 0;
  await notifier.deliver(notice, () => {
    activated += 1;
  });
  await notifier.deliver(notice, () => {
    activated += 1;
  });
  assert.deepEqual(shown, ['Dirijen', 'Dirijen']);
  assert.equal(listeners.length, 1);
  listeners[0]?.({ data: { type: 'other', tag: 't1' } });
  listeners[0]?.({ data: null });
  listeners[0]?.({ data: { type: NOTIFICATION_CLICK_MESSAGE, tag: 't1' } });
  assert.equal(activated, 1);
});

test('the service worker focuses a window on click and tells it which notification', async () => {
  const source = (await readFile(new URL('../src/client/pwa/sw.js', import.meta.url), 'utf8'))
    .replaceAll('__DIRIJEN_BUILD_VERSION__', 'test')
    .replaceAll('__DIRIJEN_PRECACHE__', '[]');
  const listeners = new Map<string, (event: unknown) => void>();
  const messages: unknown[] = [];
  let focused = 0;
  const opened: string[] = [];
  let windows: unknown[] = [
    {
      focus: async () => {
        focused += 1;
      },
      postMessage: (message: unknown) => messages.push(message),
    },
  ];
  runInContext(
    source,
    createContext({
      URL,
      self: {
        location: { origin: 'http://example.com' },
        addEventListener: (type: string, listener: (event: unknown) => void) => listeners.set(type, listener),
        clients: {
          matchAll: async () => windows,
          openWindow: async (url: string) => {
            opened.push(url);
          },
        },
      },
    }),
  );
  const click = async (): Promise<void> => {
    let done: Promise<unknown> = Promise.resolve();
    listeners.get('notificationclick')?.({
      notification: { tag: 't1', close: () => undefined },
      waitUntil: (work: Promise<unknown>) => {
        done = work;
      },
    });
    await done;
  };

  await click();
  assert.equal(focused, 1);
  assert.equal(JSON.stringify(messages), JSON.stringify([{ type: NOTIFICATION_CLICK_MESSAGE, tag: 't1' }]));
  windows = [];
  await click();
  assert.deepEqual(opened, ['/']);
});

test('revealing focuses the card itself and retries until it is mounted', () => {
  const calls: string[] = [];
  const element = {
    scrollIntoView: () => calls.push('scroll'),
    querySelector: () => assert.fail('a jump must not focus a control inside the card'),
    focus: () => calls.push('focus'),
  };
  assert.equal(revealAttentionRequestInDom('a1', { querySelector: () => null }), false);
  assert.equal(revealAttentionRequestInDom('a1', { querySelector: () => element }), true);
  assert.deepEqual(calls, ['scroll', 'focus']);

  const timers = manualSchedule();
  let tries = 0;
  revealWhenMounted(() => ++tries === 3, timers.schedule);
  while (timers.queue.length > 0) timers.fire();
  assert.equal(tries, 3);

  let never = 0;
  revealWhenMounted(() => {
    never += 1;
    return false;
  }, timers.schedule);
  while (timers.queue.length > 0) timers.fire();
  assert.equal(never, 30, 'gives up');

  const cancel = revealWhenMounted(() => assert.fail('cancelled'), timers.schedule);
  cancel();
  assert.equal(timers.queue.length, 0);
});

async function mounted(node: ReactNode, run: (container: HTMLElement) => Promise<void>): Promise<void> {
  await withDom(async (win) => {
    const container = win.document.createElement('div') as unknown as HTMLElement;
    win.document.body.appendChild(container as never);
    const root = createRoot(container);
    const runtime = createClientRuntime();
    try {
      await act(async () => {
        root.render(
          h(ClientRuntimeProvider, { runtime }, h(ToastProvider, null, h(TooltipProvider, null, node))),
        );
      });
      await run(container);
    } finally {
      await act(async () => root.unmount());
      runtime.dispose();
    }
  });
}

interface NotificationProbe {
  controls?: NotificationControls;
  setPending?: (pending: AttentionRequest[]) => void;
}

function NotificationHarness({
  ports,
  probe,
  onActivate,
}: {
  readonly ports: NotificationPorts;
  readonly probe: NotificationProbe;
  readonly onActivate: (id: string) => void;
}) {
  const [pending, setPending] = React.useState<AttentionRequest[]>([]);
  probe.setPending = setPending;
  probe.controls = useAttentionNotifications({
    pending,
    loaded: true,
    ports,
    onActivate: (entry) => onActivate(entry.id),
  });
  return null;
}

test('opting in is a click, and only an unfocused tab is notified', async () => {
  const fake = fakeNotificationApi({ permission: 'default' });
  let focused = false;
  const ports: NotificationPorts = {
    notifier: createBrowserNotifier({ api: fake.api }),
    page: {
      isFocused: () => focused,
      focus: () => undefined,
    },
    storage: createMemoryStorage(),
  };
  const activated: string[] = [];
  const probe: NotificationProbe = {};
  const controls = () => probe.controls;
  const setPending = (list: AttentionRequest[]) => probe.setPending?.(list);

  const arrive = async (list: AttentionRequest[]): Promise<void> => {
    await act(async () => setPending(list));
    await act(async () => new Promise((resolve) => setTimeout(resolve, ANNOUNCE_SETTLE_MS + 50)));
  };

  const harness = h(NotificationHarness, { ports, probe, onActivate: (id) => activated.push(id) });
  await mounted(harness, async () => {
    assert.equal(controls()?.status, 'off');
    await arrive([ask('a1', 's1', 1)]);
    assert.equal(fake.shown.length, 0, 'not opted in');
    assert.equal(fake.requests(), 0, 'no permission prompt without a gesture');

    await act(async () => {
      await controls()?.toggle();
    });
    assert.equal(controls()?.status, 'on');
    assert.equal(fake.requests(), 1);

    focused = true;
    await arrive([ask('a1', 's1', 1), ask('a2', 's2', 2)]);
    assert.equal(fake.shown.length, 0, 'the person is looking');

    focused = false;
    await arrive([ask('a1', 's1', 1), ask('a2', 's2', 2), ask('a3', 's3', 3)]);
    assert.equal(fake.shown.length, 1);
    fake.shown[0]?.onclick?.(new Event('click'));
    assert.deepEqual(activated, ['a3']);

    await act(async () => {
      await controls()?.toggle();
    });
    assert.equal(controls()?.status, 'off');
  });
});

test('a browser that blocks or lacks notifications is reported as such', () => {
  assert.equal(notificationStatus('unsupported', true), 'unsupported');
  assert.equal(notificationStatus('denied', true), 'blocked');
  assert.equal(notificationStatus('default', true), 'off');
  assert.equal(notificationStatus('granted', false), 'off');
  assert.equal(notificationStatus('granted', true), 'on');
});

function InboxHarness({
  options,
  probe,
}: {
  readonly options: AttentionInboxOptions;
  readonly probe: { runtime?: ReturnType<typeof useClientRuntime> };
}) {
  probe.runtime = useClientRuntime();
  const inbox = useAttentionInbox(options);
  return h(AttentionInboxProvider, { inbox }, h(AttentionInboxSection));
}

test('the sidebar section lists waiting agents, and jumping or clicking opens them', async () => {
  const opened: string[] = [];
  const focusedPane: string[] = [];
  const now = Date.now();
  const options: AttentionInboxOptions = {
    pending: [ask('a2', 's2', now - 60_000), ask('a1', 's1', now - 120_000)],
    loaded: true,
    sessions: new Map(),
    workspaces: [],
    selectedId: 's1',
    paneSessionIds: ['s1'],
    onFocusPane: (id) => focusedPane.push(id),
    onSelect: (id) => opened.push(id),
  };
  const probe: { runtime?: ReturnType<typeof useClientRuntime> } = {};

  await mounted(h(InboxHarness, { options, probe }), async (container) => {
    const { runtime } = probe;
    assert.equal(container.querySelector('[data-ui="attention-inbox-item"]'), null, 'starts as one line');
    await act(async () =>
      container.querySelector<HTMLElement>('[data-ui="attention-inbox-toggle"]')?.click(),
    );
    const rows = [...container.querySelectorAll<HTMLElement>('[data-ui="attention-inbox-item"]')];
    assert.deepEqual(
      rows.map((row) => row.getAttribute('data-inbox-request')),
      ['a1', 'a2'],
    );
    assert.equal(container.querySelector('[data-attention-id]'), null, 'rows must not shadow the live cards');

    await act(async () => {
      await runtime?.commands.execute(JUMP_NEXT_COMMAND_ID);
    });
    assert.deepEqual(opened, ['s2']);

    await act(async () => rows[0]?.click());
    assert.deepEqual(focusedPane, ['s1'], 'an agent already on screen is focused, not navigated to');
    assert.ok(
      runtime?.commands.points.keybinding.resolved().some((entry) => entry.spec.key === 'mod+j'),
      'the jump has a shortcut',
    );
  });
});
