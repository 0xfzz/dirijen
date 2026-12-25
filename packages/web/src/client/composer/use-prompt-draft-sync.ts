import type { Command, Message, PromptReference } from '@dirijen/web-sdk';
import type { SessionApi } from '@dirijen/web-sdk/client';
import { type KeyboardEvent, type RefObject, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  clearCachedDraft,
  readCachedDraft,
  subscribeComposerPromptLoad,
  writeCachedDraft,
} from '../lib/prompt-drafts.ts';
import { getThreadMessages } from '../thread/thread-snapshot-store.ts';
import type { CompletionProvider } from './completion-providers.tsx';
import {
  type ComposerInputSurface,
  composerSurfaceSelection,
  useComposerInputEngine,
} from './use-composer-input-engine.ts';

export type PromptDraftClient = Pick<SessionApi, 'getDraft' | 'saveDraft' | 'promptHistory'>;
export type DraftSurfaceTarget = ComposerInputSurface;

/**
 * Manages composer prompt text, caret position, 300ms debounced server draft
 * persistence with unmount flush, prompt history loading, and ArrowUp/ArrowDown
 * history navigation. Text/caret/focus/autocomplete/capability machinery lives
 * in the shared `useComposerInputEngine`; this hook composes draft persistence
 * and history around it.
 */
export function usePromptDraftSync({
  client,
  sessionId,
  messages,
  textareaRef,
  slashProvider,
  submit,
}: {
  client: PromptDraftClient;
  sessionId: string;
  messages?: readonly Message[] | undefined;
  textareaRef: RefObject<DraftSurfaceTarget | null>;
  slashProvider: CompletionProvider<Command>;
  submit: (opts?: { readonly onBusy?: 'queue' | 'steer' }) => void;
}) {
  const initialDraft = useMemo(() => readCachedDraft(sessionId), [sessionId]);
  const [pastPrompts, setPastPrompts] = useState<string[]>([]);

  const localDirtyRef = useRef(false);
  const messagesRef = useRef(messages);
  messagesRef.current = messages;
  const draftStateRef = useRef({
    text: initialDraft.text,
    references: initialDraft.references,
  });
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const historyIndexRef = useRef(-1);
  const historyStashRef = useRef('');
  const replaceReferencesRef = useRef<(refs: readonly PromptReference[]) => void>(() => {});

  const persistDraftServer = useCallback(
    (nextText: string, nextRefs: readonly PromptReference[]) => {
      if (saveTimerRef.current !== null) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      saveTimerRef.current = setTimeout(() => {
        saveTimerRef.current = null;
        void client.saveDraft(sessionId, { text: nextText, references: [...nextRefs] }).catch(() => {});
      }, 300);
    },
    [client, sessionId],
  );

  const persistText = useCallback(
    (nextText: string): void => {
      localDirtyRef.current = true;
      historyIndexRef.current = -1;
      draftStateRef.current.text = nextText;
      writeCachedDraft(sessionId, nextText, draftStateRef.current.references);
      persistDraftServer(nextText, draftStateRef.current.references);
    },
    [persistDraftServer, sessionId],
  );

  const input = useComposerInputEngine<Command>({
    surfaceRef: textareaRef,
    initialText: initialDraft.text,
    initialCursorPos: initialDraft.text.length,
    autoGrow: true,
    completion: { provider: slashProvider, hideWhenEmpty: true },
    onTextChange: persistText,
    submit,
  });
  const {
    text,
    cursorPos,
    completion: slashMenu,
    capability,
    setCursorPos,
    setText,
    focusWithCaret,
    focusCaret,
  } = input;

  const commitDraftText = useCallback(
    (nextText: string, nextCaret?: number): void => {
      setText(nextText, nextCaret, { notify: true });
    },
    [setText],
  );

  const commitDraftReferences = useCallback(
    (nextRefs: readonly PromptReference[]) => {
      localDirtyRef.current = true;
      draftStateRef.current.references = nextRefs;
      writeCachedDraft(sessionId, draftStateRef.current.text, nextRefs);
      persistDraftServer(draftStateRef.current.text, nextRefs);
    },
    [persistDraftServer, sessionId],
  );

  // Hydrate server-persisted draft + past prompt list on mount, and flush pending edits on unmount.
  useEffect(() => {
    let live = true;
    void client
      .getDraft(sessionId)
      .then((remote) => {
        if (!live || localDirtyRef.current) return;
        const cached = readCachedDraft(sessionId);
        if (remote.updatedAt > cached.updatedAt && (remote.text !== '' || remote.references.length > 0)) {
          draftStateRef.current = { text: remote.text, references: remote.references };
          writeCachedDraft(sessionId, remote.text, remote.references, remote.updatedAt);
          setText(remote.text, remote.text.length, { notify: false });
          replaceReferencesRef.current(remote.references);
        }
      })
      .catch(() => {});

    void client
      .promptHistory({ sessionId, limit: 40 })
      .then((entries) => {
        if (!live) return;
        setPastPrompts(entries.map((entry) => entry.text));
      })
      .catch(() => {});

    return () => {
      live = false;
      if (saveTimerRef.current !== null) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
        if (localDirtyRef.current) {
          void client
            .saveDraft(sessionId, {
              text: draftStateRef.current.text,
              references: [...draftStateRef.current.references],
            })
            .catch(() => {});
        }
      }
    };
  }, [client, sessionId, setText]);

  useEffect(() => {
    return subscribeComposerPromptLoad((incomingText) => {
      focusWithCaret(incomingText, incomingText.length);
    });
  }, [focusWithCaret]);

  const clearAfterSubmit = useCallback(
    (submittedText: string): void => {
      if (saveTimerRef.current !== null) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      localDirtyRef.current = false;
      historyIndexRef.current = -1;
      draftStateRef.current = { text: '', references: [] };
      clearCachedDraft(sessionId);
      setText('', 0, { notify: false });
      if (submittedText !== '') {
        setPastPrompts((prev) => (prev[0] === submittedText ? prev : [submittedText, ...prev.slice(0, 39)]));
      }
    },
    [sessionId, setText],
  );

  const handleHistoryKeyDown = useCallback(
    (event: KeyboardEvent<HTMLElement>): boolean => {
      if (
        (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') ||
        event.shiftKey ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey
      ) {
        return false;
      }
      const { start: caret, end: selEnd } = composerSurfaceSelection(textareaRef.current, cursorPos);
      const sourceMessages = messagesRef.current ?? getThreadMessages(sessionId);
      const items =
        pastPrompts.length > 0
          ? pastPrompts
          : sourceMessages
              .filter((m) => m.role === 'user')
              .flatMap((m) =>
                m.blocks
                  .filter((b): b is { type: 'text'; text: string } => b.type === 'text')
                  .map((b) => b.text.trim())
                  .filter((t) => t !== ''),
              )
              .reverse();

      if (event.key === 'ArrowUp' && caret === 0 && selEnd === 0 && items.length > 0) {
        event.preventDefault();
        if (historyIndexRef.current === -1) {
          historyStashRef.current = text;
          historyIndexRef.current = 0;
        } else if (historyIndexRef.current + 1 < items.length) {
          historyIndexRef.current += 1;
        }
        const chosen = items[historyIndexRef.current] ?? '';
        draftStateRef.current.text = chosen;
        setText(chosen, 0, { notify: false });
        writeCachedDraft(sessionId, chosen, draftStateRef.current.references);
        focusCaret(0, { focus: false });
        return true;
      }

      if (
        event.key === 'ArrowDown' &&
        historyIndexRef.current >= 0 &&
        caret === text.length &&
        selEnd === text.length
      ) {
        event.preventDefault();
        const nextIdx = historyIndexRef.current - 1;
        historyIndexRef.current = nextIdx;
        const restored = nextIdx < 0 ? historyStashRef.current : (items[nextIdx] ?? '');
        draftStateRef.current.text = restored;
        setText(restored, restored.length, { notify: false });
        writeCachedDraft(sessionId, restored, draftStateRef.current.references);
        focusCaret(restored.length, { focus: false });
        return true;
      }

      return false;
    },
    [cursorPos, focusCaret, pastPrompts, sessionId, setText, text, textareaRef],
  );

  return useMemo(
    () => ({
      initialReferences: initialDraft.references,
      text,
      cursorPos,
      setCursorPos,
      replaceReferencesRef,
      commitDraftText,
      commitDraftReferences,
      focusWithCaret,
      clearAfterSubmit,
      handleHistoryKeyDown,
      slashMenu,
      slashProvider,
      capability,
    }),
    [
      capability,
      clearAfterSubmit,
      commitDraftReferences,
      commitDraftText,
      cursorPos,
      focusWithCaret,
      handleHistoryKeyDown,
      initialDraft.references,
      setCursorPos,
      slashMenu,
      slashProvider,
      text,
    ],
  );
}
