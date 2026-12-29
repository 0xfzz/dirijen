import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Command, PromptBody } from '@dirijen/web-sdk';
import { Window } from 'happy-dom';
import { act, createElement as h, useEffect, useMemo, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { createSlashCommandProviderLogic } from '../src/client/composer/completion-logic.ts';
import type { CompletionProvider } from '../src/client/composer/completion-providers.tsx';
import {
  type ComposerInputEngine,
  useComposerInputEngine,
} from '../src/client/composer/use-composer-input-engine.ts';
import { useComposerSubmit } from '../src/client/composer/use-composer-submit.ts';
import {
  type DraftSurfaceTarget,
  type PromptDraftClient,
  usePromptDraftSync,
} from '../src/client/composer/use-prompt-draft-sync.ts';
import { clearCachedDraft } from '../src/client/lib/prompt-drafts.ts';
import { createFolder } from '../src/client/thread/fold.ts';

const GLOBAL_KEYS = [
  'window',
  'document',
  'navigator',
  'localStorage',
  'HTMLElement',
  'Element',
  'Node',
  'requestAnimationFrame',
  'cancelAnimationFrame',
  'IS_REACT_ACT_ENVIRONMENT',
] as const;

async function withDom(fn: (win: Window) => Promise<void>): Promise<void> {
  const previous = new Map<string, PropertyDescriptor | undefined>();
  for (const key of GLOBAL_KEYS) previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  const win = new Window({ url: 'http://example.com/' });
  Object.assign(globalThis, {
    window: win,
    document: win.document,
    navigator: win.navigator,
    localStorage: win.localStorage,
    HTMLElement: win.HTMLElement,
    Element: win.Element,
    Node: win.Node,
    requestAnimationFrame: win.requestAnimationFrame.bind(win),
    cancelAnimationFrame: win.cancelAnimationFrame.bind(win),
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  try {
    await fn(win);
  } finally {
    await win.close();
    for (const key of GLOBAL_KEYS) {
      const descriptor = previous.get(key);
      if (descriptor === undefined) delete (globalThis as Record<string, unknown>)[key];
      else Object.defineProperty(globalThis, key, descriptor);
    }
  }
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

type SubmitClient = Parameters<typeof useComposerSubmit>[0]['client'];

function SubmitHarness({
  client,
  onCapture,
}: {
  readonly client: SubmitClient;
  readonly onCapture: (value: ReturnType<typeof useComposerSubmit>) => void;
}) {
  const value = useComposerSubmit({
    client,
    sessionId: 'ses_1',
    session: undefined,
    text: 'hello',
    references: [],
    readyAttachments: [],
    uploadingAny: false,
    hasAttachmentErrors: false,
    onResetMenus: () => {},
    onClearAfterSubmit: () => {},
    onClearReferences: () => {},
    onConsumeSubmittedDrafts: () => {},
    onRestoreDraft: () => {},
    onRestoreText: () => {},
    createRequestId: () => 'req_once',
  });
  useEffect(() => onCapture(value));
  return null;
}

test('same-render repeated prompt actions dispatch once and retain one correlation id', async () => {
  await withDom(async (win) => {
    let resolvePrompt!: (value: Awaited<ReturnType<SubmitClient['prompt']>>) => void;
    const bodies: PromptBody[] = [];
    const client: SubmitClient = {
      prompt: async (_id, body) => {
        bodies.push(body);
        return new Promise((resolve) => {
          resolvePrompt = resolve;
        });
      },
      rename: async () => {
        throw new Error('rename is not used without a session');
      },
      interrupt: async () => {},
    };
    let captured: ReturnType<typeof useComposerSubmit> | null = null;
    const current = (): ReturnType<typeof useComposerSubmit> => {
      assert.ok(captured !== null);
      return captured;
    };
    const root = createRoot(win.document.createElement('div') as unknown as Parameters<typeof createRoot>[0]);
    try {
      await act(async () =>
        root.render(
          h(SubmitHarness, {
            client,
            onCapture: (value) => {
              captured = value;
            },
          }),
        ),
      );
      await act(async () => {
        current().send();
        current().send();
      });
      assert.equal(bodies.length, 1, 'the synchronous in-flight guard blocks the older closure too');
      assert.equal(bodies[0]?.clientRequestId, 'req_once');
      assert.equal(current().sending, 'send', 'the one accepted action keeps its visible pending state');
      resolvePrompt({ sessionId: 'ses_1', turnId: 'turn_1', accepted: true, state: 'working' });
      await act(async () => {
        await Promise.resolve();
      });
      assert.equal(current().sending, null, 'successful completion re-enables the prompt control');
    } finally {
      await act(async () => root.unmount());
    }
  });
});

function DraftHarness({
  client,
  onCapture,
}: {
  readonly client: PromptDraftClient;
  readonly onCapture: (value: ReturnType<typeof usePromptDraftSync>) => void;
}) {
  const surfaceRef = useRef<DraftSurfaceTarget | null>(null);
  const slashProvider = useMemo<CompletionProvider<Command>>(
    () => ({ ...createSlashCommandProviderLogic([]), renderItem: () => null }),
    [],
  );
  const value = usePromptDraftSync({
    client,
    sessionId: 'ses_recovery',
    textareaRef: surfaceRef,
    slashProvider,
    submit: () => {},
  });
  useEffect(() => onCapture(value));
  return null;
}

test('post-submit draft hydration cannot repopulate the submitted old text', async () => {
  await withDom(async (win) => {
    clearCachedDraft('ses_recovery');
    const remote = deferred<Awaited<ReturnType<PromptDraftClient['getDraft']>>>();
    const client: PromptDraftClient = {
      getDraft: () => remote.promise,
      promptHistory: async () => [],
      saveDraft: async (sessionId, body) => ({
        sessionId,
        text: body.text,
        references: body.references ?? [],
        updatedAt: Date.now(),
      }),
    };
    let captured: ReturnType<typeof usePromptDraftSync> | null = null;
    const current = (): ReturnType<typeof usePromptDraftSync> => {
      assert.ok(captured !== null);
      return captured;
    };
    const root = createRoot(win.document.createElement('div') as unknown as Parameters<typeof createRoot>[0]);
    try {
      await act(async () =>
        root.render(
          h(DraftHarness, {
            client,
            onCapture: (value) => {
              captured = value;
            },
          }),
        ),
      );
      await act(async () => current().clearAfterSubmit('new prompt'));
      remote.resolve({
        sessionId: 'ses_recovery',
        text: 'old submitted text',
        references: [],
        updatedAt: Date.now() + 1_000,
      });
      await act(async () => {
        await remote.promise;
      });
      assert.equal(current().text, '', 'the edit revision invalidates the older read');
      clearCachedDraft('ses_recovery');
    } finally {
      await act(async () => root.unmount());
      clearCachedDraft('ses_recovery');
    }
  });
});

function FocusHarness({
  onCapture,
  onSurface,
}: {
  readonly onCapture: (value: ComposerInputEngine<Command>) => void;
  readonly onSurface: (value: HTMLTextAreaElement | null) => void;
}) {
  const surfaceRef = useRef<HTMLTextAreaElement | null>(null);
  const slashProvider = useMemo<CompletionProvider<Command>>(
    () => ({ ...createSlashCommandProviderLogic([]), renderItem: () => null }),
    [],
  );
  const value = useComposerInputEngine({
    surfaceRef,
    initialText: '',
    completion: { provider: slashProvider, hideWhenEmpty: true },
    submit: () => {},
  });
  useEffect(() => onCapture(value));
  return h('textarea', {
    ref: (node: HTMLTextAreaElement | null) => {
      surfaceRef.current = node;
      onSurface(node);
    },
    value: value.text,
    readOnly: true,
  });
}

test('a queued prompt-selection focus frame cannot overwrite a newer composition', async () => {
  await withDom(async (win) => {
    let captured: ComposerInputEngine<Command> | null = null;
    const current = (): ComposerInputEngine<Command> => {
      assert.ok(captured !== null);
      return captured;
    };
    let surface: HTMLTextAreaElement | null = null;
    const root = createRoot(win.document.createElement('div') as unknown as Parameters<typeof createRoot>[0]);
    try {
      await act(async () =>
        root.render(
          h(FocusHarness, {
            onCapture: (value) => {
              captured = value;
            },
            onSurface: (value) => {
              surface = value;
            },
          }),
        ),
      );
      await act(async () => {
        current().focusWithCaret('selected old prompt', 18);
        current().handleUserChange('new composition', 15);
      });
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 30));
      });
      const getSurface = (): HTMLTextAreaElement => {
        assert.ok(surface !== null);
        return surface;
      };
      const currentSurface = getSurface();
      assert.equal(currentSurface.value, 'new composition');
      assert.notEqual(win.document.activeElement, currentSurface, 'stale selection did not steal focus');
    } finally {
      await act(async () => root.unmount());
    }
  });
});

test('clientRequestId reconciles a transformed prompt echo without duplicating the transcript message', () => {
  const folder = createFolder([]);
  folder.appendLocalUserMessage('ses_1', 'original text', undefined, 'req_once');
  folder.apply({
    stream: 'runtime',
    seq: 1,
    at: 1,
    sessionId: 'ses_1',
    event: {
      type: 'prompt.submitted',
      sessionId: 'ses_1',
      turnId: 'turn_1',
      text: 'rewritten after acceptance',
      clientRequestId: 'req_once',
    },
  });
  assert.equal(folder.messages().length, 1);
  assert.equal(folder.messages()[0]?.id, 'msg_1');
});
