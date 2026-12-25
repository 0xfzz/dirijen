/**
 * Shared composer input engine contracts exercised through both composer
 * surfaces: the onboarding textarea composition and the live draft-sync
 * composition (autocomplete, caret/focus editing, text-buffer capability).
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Command, PromptReference } from '@dirijen/web-sdk';
import { Window } from 'happy-dom';
import type React from 'react';
import { act, createElement as h, useEffect, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { createSlashCommandProviderLogic } from '../src/client/composer/completion-logic.ts';
import type { CompletionProvider } from '../src/client/composer/completion-providers.tsx';
import type { PromptSurfaceHandle } from '../src/client/composer/prompt-editor.tsx';
import {
  type ComposerInputEngine,
  useComposerInputEngine,
} from '../src/client/composer/use-composer-input-engine.ts';
import {
  type DraftSurfaceTarget,
  type PromptDraftClient,
  usePromptDraftSync,
} from '../src/client/composer/use-prompt-draft-sync.ts';

const GLOBAL_KEYS = [
  'window',
  'document',
  'navigator',
  'localStorage',
  'HTMLElement',
  'Element',
  'Node',
  'Event',
  'requestAnimationFrame',
  'cancelAnimationFrame',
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
    localStorage: win.localStorage,
    HTMLElement: win.HTMLElement,
    Element: win.Element,
    Node: win.Node,
    Event: win.Event,
    requestAnimationFrame: win.requestAnimationFrame.bind(win),
    cancelAnimationFrame: win.cancelAnimationFrame.bind(win),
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

const COMMANDS: readonly Command[] = [
  { name: 'help', description: 'Show help', input: { hint: '<query>' } },
  { name: 'clear', description: 'Clear transcript' },
];

function slashProvider(): CompletionProvider<Command> {
  return {
    ...createSlashCommandProviderLogic(COMMANDS),
    renderItem: () => null,
  };
}

const DEFAULT_SLASH_PROVIDER = slashProvider();

function EngineHarness({
  onCapture,
  onTextChange,
  onSubmit,
}: {
  readonly onCapture: (engine: ComposerInputEngine<Command>) => void;
  readonly onTextChange: (text: string) => void;
  readonly onSubmit: (opts?: { readonly onBusy?: 'queue' | 'steer' }) => void;
}) {
  const surfaceRef = useRef<HTMLTextAreaElement | null>(null);
  const engine = useComposerInputEngine<Command>({
    surfaceRef,
    initialText: '/he',
    initialCursorPos: 3,
    autoGrow: true,
    completion: { provider: DEFAULT_SLASH_PROVIDER, hideWhenEmpty: true },
    onTextChange,
    submit: onSubmit,
  });
  onCapture(engine);
  return h('textarea', {
    ref: surfaceRef,
    value: engine.text,
    onChange: (event: React.ChangeEvent<HTMLTextAreaElement>) => {
      engine.handleUserChange(event.target.value, event.target.selectionStart ?? event.target.value.length);
    },
    onSelect: (event: React.SyntheticEvent<HTMLTextAreaElement>) => {
      engine.setCursorPos(event.currentTarget.selectionStart ?? engine.text.length);
    },
  });
}

test('shared composer engine handles onboarding-style textarea typing, autocomplete, capability, and silent edits', async () => {
  await withDom(async (win) => {
    const changes: string[] = [];
    const submits: Array<{ onBusy?: 'queue' | 'steer' } | undefined> = [];
    let captured: ComposerInputEngine<Command> | null = null;
    const host = win.document.createElement('div');
    win.document.body.appendChild(host);
    const root = createRoot(host as unknown as Parameters<typeof createRoot>[0]);
    try {
      await act(async () => {
        root.render(
          h(EngineHarness, {
            onCapture: (engine) => {
              captured = engine;
            },
            onTextChange: (text) => changes.push(text),
            onSubmit: (opts) => submits.push(opts),
          }),
        );
      });
      const current = (): ComposerInputEngine<Command> => {
        assert.ok(captured !== null);
        return captured;
      };
      assert.equal(current().text, '/he');
      assert.equal(current().cursorPos, 3);
      assert.equal(current().completion.open, true);
      assert.deepEqual(
        current().completion.items.map((item) => item.name),
        ['help'],
      );

      await act(async () => {
        current().completion.accept(current().completion.items[0] as Command);
      });
      assert.equal(current().text, '/help ');
      assert.equal(current().cursorPos, 6);
      assert.deepEqual(changes, ['/help ']);
      const textarea = host.querySelector('textarea') as unknown as HTMLTextAreaElement;
      textarea.focus();
      textarea.setSelectionRange(6, 6);

      await act(async () => {
        current().capability.append('query');
      });
      assert.equal(current().text, '/help query');
      assert.equal(current().cursorPos, 11);
      assert.equal(current().capability.getSnapshot().text, '/help query');

      await act(async () => {
        current().capability.insertAtCursor('!');
      });
      assert.equal(current().text, '/help query!');

      await act(async () => {
        current().capability.submit({ onBusy: 'steer' });
      });
      assert.deepEqual(submits, [{ onBusy: 'steer' }]);

      const beforeSilent = changes.length;
      await act(async () => {
        current().setText('', 0, { notify: false });
      });
      assert.equal(current().text, '');
      assert.equal(current().cursorPos, 0);
      assert.equal(changes.length, beforeSilent, 'silent reset does not persist');

      await act(async () => {
        current().focusWithCaret('hello', 5);
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
      assert.equal(current().text, 'hello');
      assert.equal(changes.at(-1), 'hello');
      textarea.setSelectionRange(5, 5);
      assert.equal(current().capability.getSnapshot().selectionStart, 5);
    } finally {
      await act(async () => {
        root.unmount();
      });
    }
  });
});

function makeSurface(win: Window): {
  readonly surface: PromptSurfaceHandle;
  readonly selection: () => { start: number; end: number };
  readonly focused: () => boolean;
} {
  let range = { start: 0, end: 0 };
  let focused = false;
  const element = win.document.createElement('div') as unknown as HTMLElement;
  return {
    surface: {
      element,
      focus() {
        focused = true;
      },
      getSelectionRange() {
        return range;
      },
      setSelectionRange(start: number, end = start) {
        range = { start, end };
      },
      offsetFromPoint() {
        return 0;
      },
    },
    selection: () => range,
    focused: () => focused,
  };
}

function DraftSyncHarness({
  client,
  surface,
  provider,
  onSubmit,
  onCapture,
}: {
  readonly client: PromptDraftClient;
  readonly surface: PromptSurfaceHandle;
  readonly provider: CompletionProvider<Command>;
  readonly onSubmit: (opts?: { readonly onBusy?: 'queue' | 'steer' }) => void;
  readonly onCapture: (draft: ReturnType<typeof usePromptDraftSync>) => void;
}) {
  const surfaceRef = useRef<DraftSurfaceTarget | null>(surface);
  const draft = usePromptDraftSync({
    client,
    sessionId: 'ses_engine_live',
    textareaRef: surfaceRef,
    slashProvider: provider,
    submit: onSubmit,
  });
  useEffect(() => {
    onCapture(draft);
  });
  return null;
}

test('live draft sync composes the shared engine for caret edits, slash autocomplete, and capability', async () => {
  await withDom(async (win) => {
    const submitted: Array<{ onBusy?: 'queue' | 'steer' } | undefined> = [];
    const saved: Array<{ text: string; references: readonly PromptReference[] }> = [];
    const client = {
      async getDraft(sessionId: string) {
        return { sessionId, text: '', references: [], updatedAt: 0 };
      },
      async saveDraft(_sessionId: string, body: { text: string; references?: PromptReference[] }) {
        saved.push({ text: body.text, references: body.references ?? [] });
      },
      async promptHistory() {
        return [];
      },
    } as unknown as PromptDraftClient;
    const wired = makeSurface(win);
    const provider = DEFAULT_SLASH_PROVIDER;
    let draft: ReturnType<typeof usePromptDraftSync> | null = null;
    const host = win.document.createElement('div');
    win.document.body.appendChild(host);
    const root = createRoot(host as unknown as Parameters<typeof createRoot>[0]);
    try {
      await act(async () => {
        root.render(
          h(DraftSyncHarness, {
            client,
            surface: wired.surface,
            provider,
            onSubmit: (opts) => submitted.push(opts),
            onCapture: (next) => {
              draft = next;
            },
          }),
        );
      });
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      const current = (): ReturnType<typeof usePromptDraftSync> => {
        assert.ok(draft !== null);
        return draft;
      };
      assert.equal(current().text, '');
      assert.equal(current().cursorPos, 0);

      await act(async () => {
        current().commitDraftText('/he', 3);
      });
      assert.equal(current().text, '/he');
      assert.equal(current().cursorPos, 3);
      assert.equal(current().slashMenu.open, true);
      assert.equal(current().slashMenu.items.length, 1);

      await act(async () => {
        current().slashMenu.accept(current().slashMenu.items[0] as Command);
      });
      assert.equal(current().text, '/help ');
      assert.equal(current().cursorPos, 6);
      assert.deepEqual(wired.selection(), { start: 6, end: 6 }, 'rich surface takes pending caret');

      await act(async () => {
        current().capability.append('more');
      });
      assert.equal(current().text, '/help more');
      assert.equal(current().capability.getSnapshot().text, '/help more');
      assert.equal(wired.focused(), true);

      await act(async () => {
        current().capability.submit({ onBusy: 'queue' });
      });
      assert.deepEqual(submitted, [{ onBusy: 'queue' }]);

      await act(async () => {
        current().clearAfterSubmit('/help more');
      });
      assert.equal(current().text, '');
      assert.equal(current().cursorPos, 0);
      assert.equal(saved.length, 0, 'submit clear cancels pending draft save');
    } finally {
      await act(async () => {
        root.unmount();
      });
    }
  });
});
