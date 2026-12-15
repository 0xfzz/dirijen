import type { Message, PromptReference } from '@dirijen/web-sdk';
import type { SessionApi } from '@dirijen/web-sdk/client';
import {
  type KeyboardEvent,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  clearCachedDraft,
  readCachedDraft,
  subscribeComposerPromptLoad,
  writeCachedDraft,
} from '../lib/prompt-drafts.ts';
import { getThreadMessages } from '../thread/thread-snapshot-store.ts';

export type PromptDraftClient = Pick<SessionApi, 'getDraft' | 'saveDraft' | 'promptHistory'>;

/**
 * Manages composer prompt text, caret position, 300ms debounced server draft
 * persistence with unmount flush, prompt history loading, and ArrowUp/ArrowDown
 * history navigation.
 */
export function usePromptDraftSync({
  client,
  sessionId,
  messages,
  textareaRef,
}: {
  client: PromptDraftClient;
  sessionId: string;
  messages?: readonly Message[] | undefined;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
}) {
  const initialDraft = useMemo(() => readCachedDraft(sessionId), [sessionId]);
  const [text, setText] = useState(() => initialDraft.text);
  const [cursorPos, setCursorPos] = useState(() => initialDraft.text.length);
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

  const commitDraftText = useCallback(
    (nextText: string): void => {
      localDirtyRef.current = true;
      historyIndexRef.current = -1;
      draftStateRef.current.text = nextText;
      setText(nextText);
      writeCachedDraft(sessionId, nextText, draftStateRef.current.references);
      persistDraftServer(nextText, draftStateRef.current.references);
    },
    [persistDraftServer, sessionId],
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

  const resizeTextarea = useCallback(
    (el: HTMLTextAreaElement | null = textareaRef.current): void => {
      if (el === null) return;
      el.style.height = 'auto';
      const next = Math.min(192, Math.max(24, el.scrollHeight));
      el.style.height = `${next}px`;
    },
    [textareaRef],
  );

  const focusWithCaret = useCallback(
    (nextText: string, nextCaret: number): void => {
      commitDraftText(nextText);
      setCursorPos(nextCaret);
      requestAnimationFrame(() => {
        const el = textareaRef.current;
        if (el !== null) {
          el.focus();
          el.setSelectionRange(nextCaret, nextCaret);
          resizeTextarea(el);
        }
      });
    },
    [commitDraftText, resizeTextarea, textareaRef],
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: text is the resize trigger.
  useLayoutEffect(() => {
    resizeTextarea(textareaRef.current);
  }, [resizeTextarea, text, textareaRef]);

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
          setText(remote.text);
          setCursorPos(remote.text.length);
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
  }, [client, sessionId]);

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
      setText('');
      setCursorPos(0);
      if (submittedText !== '') {
        setPastPrompts((prev) => (prev[0] === submittedText ? prev : [submittedText, ...prev.slice(0, 39)]));
      }
    },
    [sessionId],
  );

  const handleHistoryKeyDown = useCallback(
    (event: KeyboardEvent<HTMLTextAreaElement>): boolean => {
      if (
        (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') ||
        event.shiftKey ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey
      ) {
        return false;
      }
      const caret = event.currentTarget.selectionStart ?? 0;
      const selEnd = event.currentTarget.selectionEnd ?? caret;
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
        setText(chosen);
        setCursorPos(0);
        writeCachedDraft(sessionId, chosen, draftStateRef.current.references);
        requestAnimationFrame(() => {
          const el = textareaRef.current;
          if (el) {
            el.setSelectionRange(0, 0);
            resizeTextarea(el);
          }
        });
        return true;
      }

      if (event.key === 'ArrowDown' && historyIndexRef.current >= 0) {
        event.preventDefault();
        const nextIdx = historyIndexRef.current - 1;
        historyIndexRef.current = nextIdx;
        const restored = nextIdx < 0 ? historyStashRef.current : (items[nextIdx] ?? '');
        draftStateRef.current.text = restored;
        setText(restored);
        setCursorPos(restored.length);
        writeCachedDraft(sessionId, restored, draftStateRef.current.references);
        requestAnimationFrame(() => {
          const el = textareaRef.current;
          if (el) {
            el.setSelectionRange(restored.length, restored.length);
            resizeTextarea(el);
          }
        });
        return true;
      }

      return false;
    },
    [pastPrompts, resizeTextarea, sessionId, text, textareaRef],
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
    }),
    [
      initialDraft.references,
      text,
      cursorPos,
      commitDraftText,
      commitDraftReferences,
      focusWithCaret,
      clearAfterSubmit,
      handleHistoryKeyDown,
    ],
  );
}
