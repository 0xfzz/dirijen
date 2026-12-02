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
) {
  const [references, setReferences] = useState<PromptReference[]>([]);
  const textRef = useRef(text);
  textRef.current = text;
  const referencesRef = useRef<readonly PromptReference[]>(references);
  referencesRef.current = references;

  useEffect(() => {
    void sessionId;
    return () => {
      setReferences([]);
    };
  }, [sessionId]);

  const addPromptReference = useCallback(
    (incoming: PromptReference): void => {
      const nextRef = uniqueReference(referencesRef.current, incoming);
      const caret = textareaRef.current?.selectionStart ?? textRef.current.length;
      const inserted = insertReferenceToken(textRef.current, nextRef, caret);
      const nextRefs = [...referencesRef.current, nextRef];
      referencesRef.current = nextRefs;
      textRef.current = inserted.text;
      setReferences(nextRefs);
      onApplyText(inserted.text, inserted.caret);
      requestAnimationFrame(() => {
        const el = textareaRef.current;
        if (el !== null && el.offsetParent !== null) {
          el.focus();
          el.setSelectionRange(inserted.caret, inserted.caret);
        }
      });
    },
    [onApplyText, textareaRef],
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
      referencesRef.current = nextRefs;
      setReferences(nextRefs);
    },
    [onApplyText],
  );

  const clearReferences = useCallback((): void => {
    referencesRef.current = [];
    setReferences([]);
  }, []);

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
  };
}
