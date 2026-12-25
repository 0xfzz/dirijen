/**
 * Happy-dom hook characterization tests for transcript viewport behavior:
 * layout-follow resize handling, scroll-up unpin detection, and
 * jump-to-message/stale-focus settlement through the shared store.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Message } from '@dirijen/web-sdk';
import { Window } from 'happy-dom';
import { act, createElement as h, useEffect, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import type {
  TranscriptDomPort,
  TranscriptViewportHandle,
} from '../src/client/thread/transcript-view-types.ts';
import type { TranscriptViewportStore } from '../src/client/thread/transcript-viewport-store.ts';
import { TranscriptViewportStore as Store } from '../src/client/thread/transcript-viewport-store.ts';
import { useTranscriptLayoutFollow } from '../src/client/thread/use-transcript-layout-follow.ts';
import { useDetectUserScrollUp } from '../src/client/thread/use-transcript-scroll-input.ts';
import { useTranscriptViewport } from '../src/client/thread/use-transcript-viewport.ts';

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

interface FakeResizeTarget {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
}

class FakeResizeObserver {
  static instances: FakeResizeObserver[] = [];
  readonly callback: () => void;
  readonly targets: unknown[] = [];
  disconnected = false;

  constructor(callback: () => void) {
    this.callback = callback;
    FakeResizeObserver.instances.push(this);
  }

  observe(target: unknown): void {
    this.targets.push(target);
  }

  disconnect(): void {
    this.disconnected = true;
  }

  fire(): void {
    this.callback();
  }
}

async function withFakeResizeObserver(fn: () => Promise<void> | void): Promise<void> {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'ResizeObserver');
  FakeResizeObserver.instances = [];
  Object.defineProperty(globalThis, 'ResizeObserver', {
    configurable: true,
    writable: true,
    value: FakeResizeObserver,
  });
  try {
    await fn();
  } finally {
    if (previous === undefined) delete (globalThis as Record<string, unknown>)['ResizeObserver'];
    else Object.defineProperty(globalThis, 'ResizeObserver', previous);
  }
}

const message = (id: string): Message =>
  ({
    id,
    sessionId: 'ses_example',
    seq: Number.parseInt(id.replace(/\D/g, ''), 10) || 0,
    at: 0,
    role: 'user',
    blocks: [{ type: 'text', text: id }],
  }) as Message;

const messageList = (count: number): Message[] =>
  Array.from({ length: count }, (_, index) => message(`m${index}`));

function fakeScroller(target: FakeResizeTarget): HTMLDivElement {
  return target as unknown as HTMLDivElement;
}

function LayoutFollowHarness({
  store,
  scroller,
  inner,
  detectUserScrollUp,
  onSnap,
  onBottom,
  onSync,
}: {
  readonly store: TranscriptViewportStore;
  readonly scroller: HTMLDivElement;
  readonly inner: HTMLDivElement;
  readonly detectUserScrollUp: () => boolean;
  readonly onSnap: () => void;
  readonly onBottom: () => void;
  readonly onSync: () => void;
}) {
  const scrollerRef = useRef<HTMLDivElement | null>(scroller);
  const innerRef = useRef<HTMLDivElement | null>(inner);
  useTranscriptLayoutFollow({
    loading: false,
    innerRef,
    scrollerRef,
    store,
    detectUserScrollUp,
    scheduleLayoutSnap: onSnap,
    syncVirtualWindowFromScroll: onSync,
    snapToBottom: onBottom,
  });
  return null;
}

test('layout-follow resize snaps while following, then updates pin/metrics when unpinned', async () => {
  await withFakeResizeObserver(() =>
    withDom(async (win) => {
      const store = new Store({ initialVisibleCount: 10 });
      store.syncInput({ messages: messageList(5), sessionId: 's1', initialVisibleCount: 10 });
      const nodeTarget: FakeResizeTarget = { scrollTop: 700, clientHeight: 300, scrollHeight: 1000 };
      const scroller = fakeScroller(nodeTarget);
      const inner = fakeScroller({ scrollTop: 0, clientHeight: 0, scrollHeight: 0 });
      const events: string[] = [];
      let detectUp = false;
      const host = win.document.createElement('div');
      win.document.body.appendChild(host);
      const root = createRoot(host as unknown as Parameters<typeof createRoot>[0]);
      try {
        await act(async () => {
          root.render(
            h(LayoutFollowHarness, {
              store,
              scroller,
              inner,
              detectUserScrollUp: () => detectUp,
              onSnap: () => events.push('snap'),
              onBottom: () => events.push('bottom'),
              onSync: () => events.push('sync'),
            }),
          );
        });
        events.length = 0;
        const observer = FakeResizeObserver.instances.at(-1);
        assert.ok(observer !== undefined);
        assert.equal(observer.targets.length, 2);

        // Following the bottom: a resize schedules a layout snap instead of updating metrics.
        observer.fire();
        assert.deepEqual(events, ['snap']);

        // Pending upward scroll is checked first and suppresses snap/pin changes.
        detectUp = true;
        observer.fire();
        assert.deepEqual(events, ['snap']);
        detectUp = false;

        // Unpinned reader: resize recomputes pin state and records metrics.
        store.setAutoFollow(false);
        store.setPinned(true);
        nodeTarget.scrollTop = 500;
        events.length = 0;
        observer.fire();
        assert.deepEqual(events, []);
        assert.equal(store.getPinned(), false);
        assert.deepEqual(store.getMetrics(), {
          scrollTop: 500,
          clientHeight: 300,
          scrollHeight: 1000,
        });

        // Near-bottom resize pins again.
        nodeTarget.scrollTop = 690;
        observer.fire();
        assert.equal(store.getPinned(), true);
      } finally {
        await act(async () => {
          root.unmount();
        });
      }
    }),
  );
});

function DetectScrollUpHarness({
  store,
  scroller,
  onCancel,
  onDetect,
}: {
  readonly store: TranscriptViewportStore;
  readonly scroller: HTMLDivElement;
  readonly onCancel: () => void;
  readonly onDetect: (detect: () => boolean) => void;
}) {
  const scrollerRef = useRef<HTMLDivElement | null>(scroller);
  const detect = useDetectUserScrollUp({
    store,
    scrollerRef,
    cancelUserScroll: onCancel,
  });
  useEffect(() => {
    onDetect(detect);
  }, [detect, onDetect]);
  return null;
}

test('detectUserScrollUp unpins before streaming growth and cancels pending scroll work', async () => {
  await withDom(async (win) => {
    const store = new Store({ initialVisibleCount: 10 });
    store.syncInput({ messages: messageList(5), sessionId: 's1', initialVisibleCount: 10 });
    store.recordScrollMetrics(500, 300, 1000);
    const scroller = fakeScroller({ scrollTop: 490, clientHeight: 300, scrollHeight: 1000 });
    let cancelled = 0;
    let detect: (() => boolean) | null = null;
    const host = win.document.createElement('div');
    win.document.body.appendChild(host);
    const root = createRoot(host as unknown as Parameters<typeof createRoot>[0]);
    try {
      await act(async () => {
        root.render(
          h(DetectScrollUpHarness, {
            store,
            scroller,
            onCancel: () => {
              cancelled += 1;
            },
            onDetect: (next) => {
              detect = next;
            },
          }),
        );
      });
      assert.ok(detect !== null);
      let detected = false;
      await act(async () => {
        detected = (detect as () => boolean)();
      });
      assert.equal(detected, true);
      assert.equal(store.getAutoFollow(), false);
      assert.equal(store.getPinned(), false);
      assert.equal(cancelled, 1);

      // Once already at the bottom band (distance 10), upward detection is inert.
      store.setAutoFollow(true);
      store.recordScrollMetrics(690, 300, 1000);
      scroller.scrollTop = 690;
      await act(async () => {
        detected = (detect as () => boolean)();
      });
      assert.equal(detected, false);
      assert.equal(store.getAutoFollow(), true);
    } finally {
      await act(async () => {
        root.unmount();
      });
    }
  });
});

function ViewportHandleHarness({
  store,
  domPort,
  onHandle,
}: {
  readonly store: TranscriptViewportStore;
  readonly domPort: TranscriptDomPort;
  readonly onHandle: (handle: TranscriptViewportHandle | null) => void;
}) {
  const viewportRef = useRef<TranscriptViewportHandle | null>(null);
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  useTranscriptViewport({
    store,
    viewportRef,
    scrollerRef,
    now: () => 777,
    scheduleFrame: () => {},
    domPort,
  });
  useEffect(() => {
    onHandle(viewportRef.current);
  });
  return h('div', { ref: scrollerRef });
}

test('jump-to-message focuses the virtual target and rejects stale focus consumption', async () => {
  await withDom(async (win) => {
    const store = new Store({ initialVisibleCount: 60 });
    store.syncInput({ messages: messageList(60), sessionId: 's1', initialVisibleCount: 60 });
    const domPort: TranscriptDomPort = {
      findMessage: () => null,
      findTask: () => null,
    };
    let handle: TranscriptViewportHandle | null = null;
    const host = win.document.createElement('div');
    win.document.body.appendChild(host);
    const root = createRoot(host as unknown as Parameters<typeof createRoot>[0]);
    try {
      await act(async () => {
        root.render(
          h(ViewportHandleHarness, {
            store,
            domPort,
            onHandle: (next) => {
              handle = next;
            },
          }),
        );
      });
      const current = handle as TranscriptViewportHandle | null;
      assert.ok(current !== null);
      await act(async () => {
        current.scrollToMessage('m55');
      });
      const jumped = store.getSnapshot();
      assert.equal(jumped.pendingFocusMessageId, 'm55');
      assert.equal(jumped.virtualFocus?.index, 55);
      assert.equal(jumped.virtualFocus?.nonce, 777);
      assert.equal(jumped.pinned, false);
      assert.equal(store.getAutoFollow(), false);
      const window = jumped.virtualWindow;
      assert.ok(window !== null && window.startIndex <= 55 && window.endIndex > 55);

      // A newer jump supersedes the old pending id; stale settlement is ignored.
      await act(async () => {
        current.scrollToMessage('m10');
      });
      assert.equal(store.getSnapshot().pendingFocusMessageId, 'm10');
      assert.equal(store.consumePendingFocus('m55'), false);
      assert.equal(store.consumePendingFocus('m10'), true);

      await act(async () => {
        current.scrollToBottom();
      });
      const bottom = store.getSnapshot();
      assert.equal(bottom.pendingFocusMessageId, null);
      assert.equal(bottom.virtualFocus, null);
      assert.equal(bottom.pinned, true);
      assert.equal(store.getAutoFollow(), true);
    } finally {
      await act(async () => {
        root.unmount();
      });
    }
  });
});
