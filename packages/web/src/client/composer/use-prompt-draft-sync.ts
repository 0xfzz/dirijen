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
import type { PromptSurfaceHandle } from './prompt-editor.tsx';

export type PromptDraftClient = Pick<SessionApi, 'getDraft' | 'saveDraft' | 'promptHistory'>;

export type DraftSurfaceTarget = HTMLTextAreaElement | PromptSurfaceHandle;

function isTextarea(target: DraftSurfaceTarget | null): target is HTMLTextAreaElement {
  return target !== null && 'value' in target;
}

function focusSurface(target: DraftSurfaceTarget | null): void {
  target?.focus();
}

function getSurfaceSelection(
  target: DraftSurfaceTarget | null,
  fallback: number,
): { start: number; end: number } {
  if (target === null) return { start: fallback, end: fallback };
  if (isTextarea(target)) {
    const start = target.selectionStart ?? fallback;
    return { start, end: target.selectionEnd ?? start };
  }
  return target.getSelectionRange();
}

function setSurfaceSelection(target: DraftSurfaceTarget | null, start: number, end = start): void {
  target?.setSelectionRange(start, end);
}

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
  textareaRef: RefObject<DraftSurfaceTarget | null>;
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
    (el: DraftSurfaceTarget | null = textareaRef.current): void => {
      if (!isTextarea(el)) return;
      el.style.height = 'auto';
      const next = Math.min(192, Math.max(24, el.scrollHeight));
      el.style.height = `${next}px`;
    },
    [textareaRef],
  );

  const focusWithCaret = useCallback(
    (nextText: string, nextCaret: number): void => {
      commitDraftText(nextText);
      const el = textareaRef.current;
      if (el !== null && !isTextarea(el)) {
        el.setSelectionRange(nextCaret, nextCaret);
      }
      setCursorPos(nextCaret);
      requestAnimationFrame(() => {
        const current = textareaRef.current;
        if (current !== null) {
          // The layout effect already applied the pending caret offset when the
          // editor was focused. Re-applying it here would overwrite a caret that
          // moved because the user typed before this frame ran.
          const element = isTextarea(current) ? current : current.element;
          const alreadyFocused = element?.ownerDocument.activeElement === element;
          focusSurface(current);
          if (!alreadyFocused) setSurfaceSelection(current, nextCaret, nextCaret);
          resizeTextarea(current);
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
      const { start: caret, end: selEnd } = getSurfaceSelection(textareaRef.current, cursorPos);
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
            setSurfaceSelection(el, 0, 0);
            resizeTextarea(el);
          }
        });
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
        setText(restored);
        setCursorPos(restored.length);
        writeCachedDraft(sessionId, restored, draftStateRef.current.references);
        requestAnimationFrame(() => {
          const el = textareaRef.current;
          if (el) {
            setSurfaceSelection(el, restored.length, restored.length);
            resizeTextarea(el);
          }
        });
        return true;
      }

      return false;
    },
    [cursorPos, pastPrompts, resizeTextarea, sessionId, text, textareaRef],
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
