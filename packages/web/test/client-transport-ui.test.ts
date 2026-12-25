/**
 * T04-14 / 07:F12,F13,F20 client UI ports:
 * - previewers fetch through an injectable FileFetchPort (SDK binary stream / test fake)
 * - transcript task/attention scrolling uses viewport/dom ports and model registry
 * - code find + pane Escape use injectable keyboard ports and shared chord matching
 * - folds/hooks accept injected clocks and request-id generators
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { Message } from '@dirijen/web-sdk';
import { Window } from 'happy-dom';
import { act, createElement as h, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { newClientRequestId } from '../src/client/composer/use-composer-submit.ts';
import { EmailPreview } from '../src/client/files/previewers/email-preview.tsx';
import {
  createBrowserFileFetchPort,
  createClientFileFetchPort,
  type FileFetchPort,
} from '../src/client/files/previewers/fetch-port.tsx';
// test harness imports after globals setup are fine: modules are DOM-optional
import { bindCodeFindShortcut, isFindShortcut, useCodeFind } from '../src/client/files/use-code-find.tsx';
import {
  registerActivityGroupReveal,
  revealActivityGroupForTask,
} from '../src/client/thread/activity-group-reveal.ts';
import { createFolder } from '../src/client/thread/fold.ts';
import { createKeyboardPort, type KeyboardPort } from '../src/client/thread/keyboard-port.ts';
import type { RunningBackgroundTask } from '../src/client/thread/running-tasks.ts';
import type {
  TranscriptDomPort,
  TranscriptViewportHandle,
} from '../src/client/thread/transcript-view-types.ts';
import { usePaneSwipe } from '../src/client/thread/use-pane-swipe.ts';
import { isMaximizeEscapeEvent } from '../src/client/thread/use-thread-pane-state.ts';
import {
  scrollTranscriptToTask,
  useTranscriptViewport,
} from '../src/client/thread/use-transcript-viewport.ts';
import type { VirtualWindow } from '../src/client/thread/virtual-transcript.ts';

type WindowKey =
  | 'window'
  | 'document'
  | 'navigator'
  | 'localStorage'
  | 'HTMLElement'
  | 'Element'
  | 'Node'
  | 'Event'
  | 'requestAnimationFrame'
  | 'IS_REACT_ACT_ENVIRONMENT';

const GLOBAL_KEYS: readonly WindowKey[] = [
  'window',
  'document',
  'navigator',
  'localStorage',
  'HTMLElement',
  'Element',
  'Node',
  'Event',
  'requestAnimationFrame',
  'IS_REACT_ACT_ENVIRONMENT',
];

async function withDom(fn: (win: Window) => Promise<void> | void): Promise<void> {
  const previous: Record<string, PropertyDescriptor | undefined> = {};
  for (const key of GLOBAL_KEYS) previous[key] = Object.getOwnPropertyDescriptor(globalThis, key);
  const win = new Window({ url: 'http://example.com/', width: 1280, height: 800 });
  Object.assign(globalThis, {
    window: win,
    document: win.document,
    navigator: win.navigator,
    localStorage: win.localStorage,
    HTMLElement: win.HTMLElement,
    Element: win.Element,
    Node: win.Node,
    Event: win.Event,
    requestAnimationFrame: win.requestAnimationFrame.bind(win),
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

function TranscriptViewportHarness({
  messages,
  domPort,
  onFocusUpdate,
  onHandle,
}: {
  readonly messages: readonly Message[];
  readonly domPort: TranscriptDomPort;
  readonly onFocusUpdate: (next: { index: number; nonce: number } | null) => void;
  readonly onHandle: (handle: TranscriptViewportHandle | null) => void;
}) {
  const viewportRef = useRef<TranscriptViewportHandle | null>(null);
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const autoFollowRef = useRef(true);
  const pinnedRef = useRef(true);
  const [, setPinned] = useState(true);
  const pendingTaskJumpRef = useRef<RunningBackgroundTask | null>(null);
  const pendingFocusMessageIdRef = useRef<string | null>(null);
  const virtualScrollRef = useRef({ scrollTop: 0, viewportHeight: 100 });
  const virtualWindowRef = useRef<VirtualWindow>({
    startIndex: 0,
    endIndex: 2,
    topSpacerPx: 0,
    bottomSpacerPx: 0,
    totalHeightPx: 100,
  });
  useTranscriptViewport({
    viewportRef,
    isVirtual: true,
    messages,
    scrollerRef,
    autoFollowRef,
    pinnedRef,
    setPinned,
    pendingTaskJumpRef,
    pendingFocusMessageIdRef,
    virtualScrollRef,
    virtualWindowRef,
    updateVirtualFocus: onFocusUpdate,
    updateVirtualScroll: () => {},
    updateVirtualStartFloor: () => {},
    now: () => 777,
    scheduleFrame: () => {},
    domPort,
  });
  useEffect(() => {
    onHandle(viewportRef.current);
  });
  return h('div', { ref: scrollerRef });
}

function CodeFindHarness({
  keyboard,
  onState,
}: {
  readonly keyboard: KeyboardPort;
  readonly onState: (state: ReturnType<typeof useCodeFind>) => void;
}) {
  const find = useCodeFind({ lines: ['alpha', 'beta'], scrollToLine: () => {}, keyboard });
  useEffect(() => {
    onState(find);
  });
  return null;
}

function PaneSwipeHarness({
  now,
  onSwipe,
  onState,
}: {
  readonly now: () => number;
  readonly onSwipe: () => void;
  readonly onState: (state: ReturnType<typeof usePaneSwipe>) => void;
}) {
  const handlers = usePaneSwipe({
    enabled: true,
    variant: 'bar',
    canPrev: true,
    canNext: true,
    onSwipe,
    now,
  });
  useEffect(() => {
    onState(handlers);
  });
  return null;
}

test('createFolder accepts injected clock and id generator while preserving defaults', () => {
  const folder = createFolder([], { now: () => 12_345, nextId: () => 'local_fixed' });
  const id = folder.appendLocalUserMessage('ses_1', 'hello');
  assert.equal(id, 'local_fixed');
  const message = folder.messages().at(-1);
  assert.equal(message?.at, 12_345);
  assert.equal(message?.id, 'local_fixed');

  const defaultFolder = createFolder([]);
  assert.equal(defaultFolder.appendLocalUserMessage('ses_1', 'a'), 'local_1');
  assert.equal(defaultFolder.appendLocalUserMessage('ses_1', 'b'), 'local_2');
});

test('newClientRequestId accepts injected randomUUID and clock ports', () => {
  assert.equal(newClientRequestId({ randomUUID: () => 'fixed-uuid' }), 'req_fixed-uuid');
  let now = 1_000;
  const first = newClientRequestId({ randomUUID: null, now: () => now });
  now = 2_000;
  const second = newClientRequestId({ randomUUID: null, now: () => now });
  assert.match(first, /^req_[0-9a-z]+_[0-9a-z]+$/);
  assert.notEqual(first, second);
});

test('preview file fetch ports route through injected fetch/client binary stream', async () => {
  const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
  const browserPort = createBrowserFileFetchPort((async (url: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    return new Response('ok', { status: 200 });
  }) as typeof fetch);
  const signal = new AbortController().signal;
  const res = await browserPort.load({
    url: '/api/sessions/s1/files/download?path=a.txt',
    headers: { Range: 'bytes=0-3' },
    signal,
  });
  assert.equal(await res.text(), 'ok');
  assert.equal(calls[0]?.url, '/api/sessions/s1/files/download?path=a.txt');
  assert.equal(calls[0]?.init?.credentials, 'same-origin');
  assert.equal(calls[0]?.init?.signal, signal);
  assert.deepEqual(calls[0]?.init?.headers, { Range: 'bytes=0-3' });

  const streamCalls: Array<{ path: string; options: unknown }> = [];
  const clientPort = createClientFileFetchPort({
    baseUrl: 'http://api.example',
    async openBinaryStream(path, options) {
      streamCalls.push({ path, options });
      return new Response('binary', { status: 200 });
    },
  });
  await clientPort.load({
    url: 'http://api.example/api/sessions/s1/files/download?path=a.bin',
    headers: { Range: 'bytes=0-15' },
    signal,
  });
  assert.deepEqual(streamCalls, [
    {
      path: '/api/sessions/s1/files/download?path=a.bin',
      options: { signal, headers: { Range: 'bytes=0-15' } },
    },
  ]);

  const relativeBasePaths: string[] = [];
  const relativeBasePort = createClientFileFetchPort({
    baseUrl: '/sub',
    async openBinaryStream(path) {
      relativeBasePaths.push(path);
      return new Response('ok');
    },
  });
  await relativeBasePort.load({ url: '/sub/api/files/download?path=x' });
  assert.deepEqual(relativeBasePaths, ['/api/files/download?path=x']);
});

test('EmailPreview renders through an injected fetch port preserving parsing behavior', async () => {
  await withDom(async (win) => {
    let requestedUrl: string | undefined;
    let abortSignal: AbortSignal | undefined;
    const port: FileFetchPort = {
      async load(request) {
        requestedUrl = request.url;
        abortSignal = request.signal;
        return new Response('Subject: Hello\r\nFrom: a@example.com\r\n\r\nBody text', { status: 200 });
      },
    };
    const host = win.document.createElement('div');
    win.document.body.appendChild(host);
    const root = createRoot(host as unknown as Parameters<typeof createRoot>[0]);
    try {
      await act(async () => {
        root.render(
          h(EmailPreview, {
            file: { name: 'mail.eml', path: 'mail.eml', fileKind: 'text', size: 32 },
            url: '/api/files/mail.eml',
            downloadUrl: '/api/files/mail.eml?download=1',
            mentionLabel: 'mail.eml',
            fetchPort: port,
          }),
        );
      });
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
      });
      assert.equal(requestedUrl, '/api/files/mail.eml');
      assert.equal(abortSignal?.aborted, false);
      const text = host.textContent ?? '';
      assert.match(text, /Hello/);
      assert.match(text, /Body text/);
      assert.match(host.innerHTML, /data-ui="email-preview"/);
    } finally {
      await act(async () => {
        root.unmount();
      });
      assert.equal(abortSignal?.aborted, true, 'unmount aborts the injected port request');
    }
  });
});

test('scrollTranscriptToTask uses injected dom/reveal/frame ports instead of DOM scraping', () => {
  const scrolled: Array<{ behavior: string | undefined; block: string | undefined }> = [];
  const dom: TranscriptDomPort = {
    findTask(taskId) {
      if (taskId !== 'task_1') return null;
      return {
        scrollIntoView(options) {
          scrolled.push({ behavior: options?.behavior, block: options?.block });
        },
      };
    },
    findMessage() {
      return null;
    },
  };
  const task: RunningBackgroundTask = { messageId: 'msg_1', taskId: 'task_1', startedAt: 1 };
  const frames: Array<() => void> = [];
  let revealed = '';
  scrollTranscriptToTask(null, task, {
    dom,
    revealGroup: (taskId) => {
      revealed = taskId;
      return true;
    },
    requestFrame: (callback) => frames.push(callback),
    scrollBehavior: 'auto',
  });
  assert.equal(revealed, 'task_1');
  assert.equal(scrolled.length, 0, 'waits for the reveal frame when a group opens');
  frames[0]?.();
  assert.deepEqual(scrolled, [{ behavior: 'auto', block: 'center' }]);

  // Model-owned activity-group reveal registry replaces DOM button clicks.
  const opened: string[] = [];
  const unregister = registerActivityGroupReveal({
    taskIds: ['task_9'],
    open: () => opened.push('task_9'),
  });
  assert.equal(revealActivityGroupForTask('task_9'), true);
  assert.deepEqual(opened, ['task_9']);
  unregister();
  assert.equal(revealActivityGroupForTask('task_9'), false);
});

test('useTranscriptViewport injects clock/frame/dom ports and supports scrollToAttention', async () => {
  await withDom(async (win) => {
    const focusUpdates: Array<{ index: number; nonce: number } | null> = [];
    const dom: TranscriptDomPort = {
      findMessage: () => null,
      findTask: () => null,
    };
    const messages: Message[] = [
      {
        id: 'msg_1',
        sessionId: 's1',
        seq: 1,
        at: 1,
        role: 'assistant',
        blocks: [{ type: 'text', text: 'hello' }],
      },
      {
        id: 'msg_2',
        sessionId: 's1',
        seq: 2,
        at: 2,
        role: 'assistant',
        blocks: [
          {
            type: 'attention',
            requestId: 'req_1',
            kind: 'question',
            title: 'Pick one',
            questions: [],
          },
        ] as never,
      },
    ];
    let handle: TranscriptViewportHandle | null = null;
    const host = win.document.createElement('div');
    win.document.body.appendChild(host);
    const root = createRoot(host as unknown as Parameters<typeof createRoot>[0]);
    try {
      await act(async () => {
        root.render(
          h(TranscriptViewportHarness, {
            messages,
            domPort: dom,
            onFocusUpdate: (next) => focusUpdates.push(next),
            onHandle: (nextHandle) => {
              handle = nextHandle;
            },
          }),
        );
      });
      const current = (): TranscriptViewportHandle | null => handle;
      const viewport = current();
      assert.ok(viewport !== null);
      // Virtual path uses injected now() as the focus nonce and the message model.
      await act(async () => {
        viewport.scrollToMessage('msg_1');
      });
      assert.deepEqual(focusUpdates.at(-1), { index: 0, nonce: 777 });
      await act(async () => {
        viewport.scrollToAttention();
      });
      assert.deepEqual(focusUpdates.at(-1), { index: 1, nonce: 777 });
    } finally {
      await act(async () => {
        root.unmount();
      });
    }
  });
});

test('useCodeFind and maximize Escape bind through an injected keyboard port with shared chords', async () => {
  assert.equal(
    isFindShortcut({ key: 'f', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false }),
    true,
  );
  assert.equal(
    isFindShortcut({ key: 'f', metaKey: true, ctrlKey: false, altKey: true, shiftKey: false }),
    false,
  );
  assert.equal(isMaximizeEscapeEvent({ key: 'Escape', defaultPrevented: false }), true);
  assert.equal(isMaximizeEscapeEvent({ key: 'Escape', defaultPrevented: true }), false);
  assert.equal(isMaximizeEscapeEvent({ key: 'Enter', defaultPrevented: false }), false);

  const fakeKeyboard = (): {
    port: KeyboardPort;
    emit: (event: Partial<KeyboardEvent> & { key: string }) => boolean;
    bindCount: () => number;
  } => {
    let listener: ((event: KeyboardEvent) => void) | null = null;
    let binds = 0;
    return {
      port: {
        bindKeydown(next) {
          binds += 1;
          listener = next;
          return () => {
            listener = null;
          };
        },
      },
      emit(event) {
        let prevented = false;
        const synthetic = {
          metaKey: false,
          ctrlKey: false,
          altKey: false,
          shiftKey: false,
          defaultPrevented: false,
          preventDefault: () => {
            prevented = true;
          },
          ...event,
        } as unknown as KeyboardEvent;
        listener?.(synthetic);
        return prevented;
      },
      bindCount: () => binds,
    };
  };

  const binding = fakeKeyboard();
  let opens = 0;
  const unbind = bindCodeFindShortcut(binding.port, () => {
    opens += 1;
  });
  binding.emit({ key: 'f', metaKey: true });
  binding.emit({ key: 'f', metaKey: false });
  assert.equal(opens, 1);
  unbind();

  await withDom(async (win) => {
    const keyboard = fakeKeyboard();
    let state: ReturnType<typeof useCodeFind> | null = null;
    const host = win.document.createElement('div');
    win.document.body.appendChild(host);
    const root = createRoot(host as unknown as Parameters<typeof createRoot>[0]);
    try {
      await act(async () => {
        root.render(
          h(CodeFindHarness, {
            keyboard: keyboard.port,
            onState: (nextState) => {
              state = nextState;
            },
          }),
        );
      });
      const currentFind = (): ReturnType<typeof useCodeFind> | null => state;
      const initialFind = currentFind();
      assert.ok(initialFind !== null);
      assert.equal(initialFind.findOpen, false);
      await act(async () => {
        keyboard.emit({ key: 'f', ctrlKey: true });
      });
      assert.equal(keyboard.bindCount(), 1);
      const openedFind = currentFind();
      assert.ok(openedFind !== null);
      assert.equal(openedFind.findOpen, true);
      await act(async () => {
        openedFind.closeFind();
      });
      const closedFind = currentFind();
      assert.equal(closedFind?.findOpen, false);
    } finally {
      await act(async () => {
        root.unmount();
      });
    }
  });

  // Browser keyboard port adds/removes listeners on an injectable target.
  const listeners = new Set<unknown>();
  let added = 0;
  let removed = 0;
  const port = createKeyboardPort({
    addEventListener: (_type, listener) => {
      added += 1;
      listeners.add(listener);
    },
    removeEventListener: (_type, listener) => {
      removed += 1;
      listeners.delete(listener);
    },
  });
  const release = port.bindKeydown(() => {});
  assert.equal(added, 1);
  release();
  assert.equal(removed, 1);
  assert.equal(listeners.size, 0);
});

test('usePaneSwipe accepts injected clock timing for gesture suppression', async () => {
  await withDom(async (win) => {
    let now = 1_000;
    let swipeCount = 0;
    let handlers: ReturnType<typeof usePaneSwipe> | null = null;
    const host = win.document.createElement('div');
    win.document.body.appendChild(host);
    const root = createRoot(host as unknown as Parameters<typeof createRoot>[0]);
    try {
      await act(async () => {
        root.render(
          h(PaneSwipeHarness, {
            now: () => now,
            onSwipe: () => {
              swipeCount += 1;
            },
            onState: (nextHandlers) => {
              handlers = nextHandlers;
            },
          }),
        );
      });
      const currentHandlers = (): ReturnType<typeof usePaneSwipe> | null => handlers;
      const swipeHandlers = currentHandlers();
      assert.ok(swipeHandlers !== null);
      const target = win.document.createElement('div');
      const boundary = win.document.createElement('div');
      boundary.appendChild(target);
      Object.defineProperty(boundary, 'getBoundingClientRect', {
        configurable: true,
        value: () => ({
          width: 300,
          height: 100,
          left: 0,
          top: 0,
          right: 300,
          bottom: 100,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        }),
      });
      const touch = (x: number) => ({
        clientX: x,
        clientY: 100,
      });
      const event = (touches: unknown[], changedTouches: unknown[] = []) => ({
        touches,
        changedTouches,
        target,
        currentTarget: boundary,
      });
      await act(async () => {
        swipeHandlers.onTouchStart(event([touch(40)]) as never);
        now += 100;
        swipeHandlers.onTouchMove(event([touch(160)]) as never);
        now += 100;
        swipeHandlers.onTouchEnd(event([], [touch(170)]) as never);
      });
      assert.equal(swipeCount, 1);
      // Within 250ms of the swipe the synthetic click is suppressed; after it passes it is not.
      let prevented = false;
      swipeHandlers.onClickCapture({
        preventDefault: () => {
          prevented = true;
        },
        stopPropagation: () => {},
      });
      assert.equal(prevented, true);
      now += 300;
      prevented = false;
      swipeHandlers.onClickCapture({
        preventDefault: () => {
          prevented = true;
        },
        stopPropagation: () => {},
      });
      assert.equal(prevented, false);
    } finally {
      await act(async () => {
        root.unmount();
      });
    }
  });
});

test('client UI port code has no raw previewer/text-block fetch or duplicate global keydown in hooks', () => {
  const files = [
    '../src/client/files/previewers/archive-preview.tsx',
    '../src/client/files/previewers/email-preview.tsx',
    '../src/client/files/previewers/binary-preview.tsx',
    '../src/client/transcript/text-block.tsx',
    '../src/client/files/use-code-find.tsx',
    '../src/client/thread/use-thread-pane-state.ts',
    '../src/client/thread/use-transcript-viewport.ts',
  ];
  for (const file of files) {
    const source = readFileSync(new URL(file, import.meta.url), 'utf8');
    assert.doesNotMatch(source, /(^|[^.\w])fetch\(/m, `${file} has no raw global fetch call`);
  }
  for (const file of [
    '../src/client/files/use-code-find.tsx',
    '../src/client/thread/use-thread-pane-state.ts',
  ]) {
    const source = readFileSync(new URL(file, import.meta.url), 'utf8');
    assert.doesNotMatch(source, /window\.addEventListener\('keydown'/, `${file} binds through keyboard port`);
  }
});
