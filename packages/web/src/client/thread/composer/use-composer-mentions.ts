import { type RefObject, useCallback, useEffect, useRef, useState } from 'react';
import { subscribeMentions, takePendingMentions } from '@/lib/composer-mention.ts';
import {
  insertReferenceToken,
  type PromptReference,
  removeReferenceToken,
  uniqueReference,
} from '../../../shared/prompt-reference.ts';

export function useComposerMentions(
  sessionId: string,
  text: string,
  textareaRef: RefObject<HTMLTextAreaElement | null>,
  onApplyText: (nextText: string, nextCaret: number) => void,
  initialReferences: readonly PromptReference[] = [],
  onReferencesChange?: (next: readonly PromptReference[]) => void,
) {
  const [references, setReferences] = useState<PromptReference[]>(() => [...initialReferences]);
  const textRef = useRef(text);
  textRef.current = text;
  const referencesRef = useRef<readonly PromptReference[]>(references);
  referencesRef.current = references;
  const onReferencesChangeRef = useRef(onReferencesChange);
  onReferencesChangeRef.current = onReferencesChange;

  const updateReferences = useCallback((next: PromptReference[]): void => {
    referencesRef.current = next;
    setReferences(next);
    onReferencesChangeRef.current?.(next);
  }, []);

  const replaceReferences = useCallback((next: readonly PromptReference[]): void => {
    const copy = [...next];
    referencesRef.current = copy;
    setReferences(copy);
  }, []);

  useEffect(() => {
    void sessionId;
    return () => {
      referencesRef.current = [];
      setReferences([]);
    };
  }, [sessionId]);

  const addPromptReference = useCallback(
    (incoming: PromptReference): void => {
      const nextRef = uniqueReference(referencesRef.current, incoming);
      const caret = textareaRef.current?.selectionStart ?? textRef.current.length;
      const inserted = insertReferenceToken(textRef.current, nextRef, caret);
      const nextRefs = [...referencesRef.current, nextRef];
      textRef.current = inserted.text;
      updateReferences(nextRefs);
      onApplyText(inserted.text, inserted.caret);
      requestAnimationFrame(() => {
        const el = textareaRef.current;
        if (el !== null && el.offsetParent !== null) {
          el.focus();
          el.setSelectionRange(inserted.caret, inserted.caret);
        }
      });
    },
    [onApplyText, textareaRef, updateReferences],
  );

  const removePromptReference = useCallback(
    (id: string): void => {
      const target = referencesRef.current.find((item) => item.id === id);
      if (target !== undefined) {
        const nextText = removeReferenceToken(textRef.current, target);
        textRef.current = nextText;
        onApplyText(nextText, nextText.length);
      }
      const nextRefs = referencesRef.current.filter((item) => item.id !== id);
      updateReferences(nextRefs);
    },
    [onApplyText, updateReferences],
  );

  const clearReferences = useCallback((): void => {
    updateReferences([]);
  }, [updateReferences]);

  useEffect(() => {
    const flushPending = (): void => {
      const items = takePendingMentions();
      for (const item of items) {
        addPromptReference(item);
      }
    };
    flushPending();
    return subscribeMentions(flushPending);
  }, [addPromptReference]);

  return {
    references,
    addPromptReference,
    removePromptReference,
    clearReferences,
    replaceReferences,
  };
}
