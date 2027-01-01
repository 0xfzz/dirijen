import {
  cutReferenceToken,
  findReferenceTokenIndex,
  insertReferenceToken,
  moveReferenceToken,
  type PromptReference,
  removeReferenceToken,
  uniqueReference,
} from '@dirijen/web-sdk';
import { type RefObject, useCallback, useEffect, useRef, useState } from 'react';
import { subscribeMentions, takePendingMentions } from '@/lib/composer-mention.ts';
import type { DraftSurfaceTarget } from './use-prompt-draft-sync.ts';

function findExistingReference(
  references: readonly PromptReference[],
  incoming: PromptReference,
): PromptReference | undefined {
  if (incoming.kind === 'agent-profile') {
    return undefined;
  }
  if (incoming.kind === 'session' || incoming.kind === 'agent-session') {
    const incomingId = incoming.sessionId?.trim();
    if (!incomingId) return undefined;
    return references.find((item) => item.kind === incoming.kind && item.sessionId === incomingId);
  }
  return references.find(
    (item) =>
      item.kind === incoming.kind &&
      item.path === incoming.path &&
      item.range?.start === incoming.range?.start &&
      item.range?.end === incoming.range?.end &&
      item.context === incoming.context &&
      item.snippet === incoming.snippet,
  );
}

function surfaceCaretOf(target: DraftSurfaceTarget | null, fallback: number): number {
  if (target === null) return fallback;
  if ('value' in target) return target.selectionStart ?? fallback;
  return target.getSelectionRange().start;
}

export function useComposerMentions(
  sessionId: string,
  text: string,
  surfaceRef: RefObject<DraftSurfaceTarget | null>,
  onApplyText: (nextText: string, nextCaret: number) => void,
  initialReferences: readonly PromptReference[] = [],
  onReferencesChange?: (next: readonly PromptReference[]) => void,
) {
  const [references, setReferences] = useState<PromptReference[]>(() => [...initialReferences]);
  const initialReferencesRef = useRef(initialReferences);
  initialReferencesRef.current = initialReferences;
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
    const synced = [...initialReferencesRef.current];
    referencesRef.current = synced;
    setReferences(synced);
    return () => {
      referencesRef.current = [];
      setReferences([]);
    };
  }, [sessionId]);

  const focusSurface = useCallback(
    (caret?: number): void => {
      requestAnimationFrame(() => {
        const target = surfaceRef.current;
        if (target === null) return;
        const domEl = 'value' in target ? target : target.element;
        if (domEl !== null && domEl.offsetParent !== null) {
          // If the editor is already focused, the layout effect has applied the
          // pending caret. Do not overwrite a caret that moved due to typing
          // between the state commit and this animation frame.
          const alreadyFocused = domEl.ownerDocument.activeElement === domEl;
          target.focus();
          if (!alreadyFocused && caret !== undefined) target.setSelectionRange(caret, caret);
        }
      });
    },
    [surfaceRef],
  );

  const insertReferenceAt = useCallback(
    (incoming: PromptReference, explicitCaret?: number): void => {
      const existing = findExistingReference(referencesRef.current, incoming);
      const caret = explicitCaret ?? surfaceCaretOf(surfaceRef.current, textRef.current.length);
      if (existing !== undefined) {
        if (explicitCaret !== undefined || findReferenceTokenIndex(textRef.current, existing.token) < 0) {
          const moved = moveReferenceToken(textRef.current, existing, caret);
          textRef.current = moved.text;
          surfaceRef.current?.setSelectionRange(moved.caret, moved.caret);
          onApplyText(moved.text, moved.caret);
          focusSurface(moved.caret);
          return;
        }
        focusSurface();
        return;
      }

      const nextRef = uniqueReference(referencesRef.current, incoming);
      const inserted = insertReferenceToken(textRef.current, nextRef, caret);
      const nextRefs = [...referencesRef.current, nextRef];
      textRef.current = inserted.text;
      surfaceRef.current?.setSelectionRange(inserted.caret, inserted.caret);
      updateReferences(nextRefs);
      onApplyText(inserted.text, inserted.caret);
      focusSurface(inserted.caret);
    },
    [focusSurface, onApplyText, surfaceRef, updateReferences],
  );

  const addPromptReference = useCallback(
    (incoming: PromptReference): void => {
      insertReferenceAt(incoming);
    },
    [insertReferenceAt],
  );

  /**
   * Register a reference whose token is already in the text (a completion
   * provider's `apply` replaced its trigger with the token), so no second
   * token is inserted at the caret.
   */
  const registerPromptReference = useCallback(
    (incoming: PromptReference): PromptReference => {
      const existing = findExistingReference(referencesRef.current, incoming);
      if (existing !== undefined) return existing;
      const nextRef = uniqueReference(referencesRef.current, incoming);
      updateReferences([...referencesRef.current, nextRef]);
      return nextRef;
    },
    [updateReferences],
  );

  const updatePromptReference = useCallback(
    (id: string, updater: (reference: PromptReference) => PromptReference): void => {
      const current = referencesRef.current;
      const index = current.findIndex((item) => item.id === id);
      if (index < 0) return;
      const existing = current[index];
      if (existing === undefined) return;
      const updated = updater(existing);
      const next = [...current];
      next[index] = { ...updated, id: existing.id, token: existing.token };
      updateReferences(next);
    },
    [updateReferences],
  );

  const removePromptReference = useCallback(
    (id: string): void => {
      const target = referencesRef.current.find((item) => item.id === id);
      if (target !== undefined && findReferenceTokenIndex(textRef.current, target.token) >= 0) {
        const caret = surfaceCaretOf(surfaceRef.current, textRef.current.length);
        const cut = cutReferenceToken(textRef.current, target, caret);
        textRef.current = cut.text;
        onApplyText(cut.text, cut.caret);
      }
      const nextRefs = referencesRef.current.filter((item) => item.id !== id);
      updateReferences(nextRefs);
    },
    [onApplyText, surfaceRef, updateReferences],
  );

  const pruneMissingReferences = useCallback(
    (nextText: string, survivingIds: ReadonlySet<string>): void => {
      const current = referencesRef.current;
      if (current.length === 0) return;
      const kept = current.filter(
        (ref) => survivingIds.has(ref.id) || findReferenceTokenIndex(nextText, ref.token) >= 0,
      );
      if (kept.length !== current.length) {
        updateReferences(kept);
      }
    },
    [updateReferences],
  );

  const reorderPromptReferences = useCallback(
    (draggedId: string, targetId: string, placement: 'before' | 'after' = 'before'): void => {
      if (draggedId === targetId) return;
      const current = [...referencesRef.current];
      const fromIndex = current.findIndex((item) => item.id === draggedId);
      const targetIndex = current.findIndex((item) => item.id === targetId);
      if (fromIndex < 0 || targetIndex < 0) return;
      const [moved] = current.splice(fromIndex, 1);
      if (moved === undefined) return;
      const adjustedTarget = current.findIndex((item) => item.id === targetId);
      const insertAt = placement === 'after' ? adjustedTarget + 1 : adjustedTarget;
      current.splice(Math.max(0, Math.min(insertAt, current.length)), 0, moved);
      updateReferences(current);
    },
    [updateReferences],
  );

  const stepPromptReference = useCallback(
    (id: string, delta: -1 | 1): void => {
      const current = [...referencesRef.current];
      const fromIndex = current.findIndex((item) => item.id === id);
      if (fromIndex < 0) return;
      const toIndex = fromIndex + delta;
      if (toIndex < 0 || toIndex >= current.length) return;
      const [moved] = current.splice(fromIndex, 1);
      if (moved === undefined) return;
      current.splice(toIndex, 0, moved);
      updateReferences(current);
    },
    [updateReferences],
  );

  const placePromptReferenceInText = useCallback(
    (id: string, caret?: number): void => {
      const target = referencesRef.current.find((item) => item.id === id);
      if (target === undefined) return;
      const safeCaret = caret ?? surfaceCaretOf(surfaceRef.current, textRef.current.length);
      const moved = moveReferenceToken(textRef.current, target, safeCaret);
      textRef.current = moved.text;
      onApplyText(moved.text, moved.caret);
      focusSurface(moved.caret);
    },
    [focusSurface, onApplyText, surfaceRef],
  );

  const removeReferenceTokenFromText = useCallback(
    (id: string): void => {
      const target = referencesRef.current.find((item) => item.id === id);
      if (target === undefined || findReferenceTokenIndex(textRef.current, target.token) < 0) return;
      const nextText = removeReferenceToken(textRef.current, target);
      textRef.current = nextText;
      onApplyText(nextText, nextText.length);
      focusSurface(nextText.length);
    },
    [focusSurface, onApplyText],
  );

  const clearReferences = useCallback((): void => {
    updateReferences([]);
  }, [updateReferences]);

  /**
   * Restore a pre-submit snapshot after a failed submission. Unlike
   * `replaceReferences` (hydration, which writes the draft cache itself),
   * this goes through `updateReferences` so the restored set is persisted
   * to the server draft like any other edit.
   */
  const restoreReferences = useCallback(
    (snapshot: readonly PromptReference[]): void => {
      updateReferences([...snapshot]);
    },
    [updateReferences],
  );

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
    insertReferenceAt,
    registerPromptReference,
    updatePromptReference,
    removePromptReference,
    pruneMissingReferences,
    reorderPromptReferences,
    stepPromptReference,
    placePromptReferenceInText,
    removeReferenceTokenFromText,
    clearReferences,
    restoreReferences,
    replaceReferences,
  };
}
