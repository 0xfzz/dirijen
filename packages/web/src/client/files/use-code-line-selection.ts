import { buildPromptReference, type MentionLineRange, mentionRange } from '@dirijen/web-sdk';
import { type RefObject, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { clampFloatingAnchor, type FloatingAnchor } from '@/lib/mention-anchor.ts';
import { useFloatingSelectionAnchor, usePointerDragEnd } from '@/lib/use-floating-selection.ts';
import { useEscapeDismiss } from '@/lib/use-selection-mention.ts';
import { clampMentionSnippet } from './code-preview-perf.ts';

function lineNumberFromNode(node: Node | null): number | null {
  let el: Element | null = node instanceof Element ? node : (node?.parentElement ?? null);
  while (el !== null) {
    const raw = el.getAttribute('data-line-number');
    if (raw !== null) {
      const parsed = Number(raw);
      return Number.isFinite(parsed) && parsed >= 1 ? parsed : null;
    }
    el = el.parentElement;
  }
  return null;
}

function rangeLines(container: HTMLElement, range: Range): MentionLineRange | null {
  const directStart = lineNumberFromNode(range.startContainer);
  const directEnd = lineNumberFromNode(range.endContainer);
  if (directStart !== null && directEnd !== null) {
    return mentionRange(directStart, directEnd);
  }
  let minLine = Number.POSITIVE_INFINITY;
  let maxLine = 0;
  for (const row of container.querySelectorAll<HTMLElement>('[data-line-number]')) {
    if (!range.intersectsNode(row)) continue;
    const n = Number(row.getAttribute('data-line-number'));
    if (!Number.isFinite(n) || n < 1) continue;
    if (n < minLine) minLine = n;
    if (n > maxLine) maxLine = n;
  }
  return maxLine > 0 ? mentionRange(minLine, maxLine) : null;
}

function anchorFromRect(rect: DOMRect, scroller: HTMLElement | null): FloatingAnchor {
  return clampFloatingAnchor(rect, {
    maxWidth: 280,
    height: 48,
    bounds: scroller?.getBoundingClientRect(),
  });
}

interface NativeSelectionMark {
  readonly start: Node;
  readonly startOffset: number;
  readonly end: Node;
  readonly endOffset: number;
}

function markOfRange(range: Range): NativeSelectionMark {
  return {
    start: range.startContainer,
    startOffset: range.startOffset,
    end: range.endContainer,
    endOffset: range.endOffset,
  };
}

function sameSelectionMark(a: NativeSelectionMark | null, b: NativeSelectionMark | null): boolean {
  if (a === null || b === null) return false;
  return (
    a.start === b.start && a.startOffset === b.startOffset && a.end === b.end && a.endOffset === b.endOffset
  );
}

/**
 * Manages gutter click/shift+click/drag line selection, native text selection,
 * and floating mention anchor positioning inside `CodePreview`.
 */
export function useCodeLineSelection({
  containerRef,
  lines,
  mentionLabel,
}: {
  containerRef: RefObject<HTMLDivElement | null>;
  lines: readonly string[];
  mentionLabel: string;
}) {
  const [selectedRange, setSelectedRange] = useState<MentionLineRange | null>(null);
  const [selectedTextOverride, setSelectedTextOverride] = useState<string | null>(null);
  const [rangeExtending, setRangeExtending] = useState(false);
  const [anchor, setAnchor] = useState<FloatingAnchor | null>(null);
  const gutterDragAnchor = useRef<number | null>(null);
  const nativeSelectionActiveRef = useRef(false);
  const dismissedNativeMarkRef = useRef<NativeSelectionMark | null>(null);

  const clearSelection = useCallback((): void => {
    const container = containerRef.current;
    const sel = document.getSelection();
    let dismissedMark: NativeSelectionMark | null = null;
    if (container !== null && sel !== null && !sel.isCollapsed && sel.rangeCount > 0) {
      const range = sel.getRangeAt(0);
      if (container.contains(range.commonAncestorContainer)) {
        dismissedMark = markOfRange(range);
      }
    }
    dismissedNativeMarkRef.current = dismissedMark;
    nativeSelectionActiveRef.current = false;
    setSelectedRange(null);
    setSelectedTextOverride(null);
    setRangeExtending(false);
    setAnchor(null);
    gutterDragAnchor.current = null;
  }, [containerRef]);

  usePointerDragEnd(() => {
    gutterDragAnchor.current = null;
  });

  // Listen for native text selection inside this code view (plus touch handle release).
  useEffect(() => {
    let frame = 0;
    const clearNativeState = (): void => {
      setSelectedRange(null);
      setSelectedTextOverride(null);
      setAnchor(null);
    };
    const syncNativeSelection = (): void => {
      const container = containerRef.current;
      const sel = document.getSelection();
      if (container === null || sel === null || sel.isCollapsed || sel.rangeCount === 0) {
        dismissedNativeMarkRef.current = null;
        if (nativeSelectionActiveRef.current) {
          nativeSelectionActiveRef.current = false;
          clearNativeState();
        }
        return;
      }
      const range = sel.getRangeAt(0);
      if (!container.contains(range.commonAncestorContainer)) {
        dismissedNativeMarkRef.current = null;
        if (nativeSelectionActiveRef.current) {
          nativeSelectionActiveRef.current = false;
          clearNativeState();
        }
        return;
      }
      const selectedStr = range.toString();
      if (selectedStr.trim() === '') {
        dismissedNativeMarkRef.current = null;
        if (nativeSelectionActiveRef.current) {
          nativeSelectionActiveRef.current = false;
          clearNativeState();
        }
        return;
      }

      const mark = markOfRange(range);
      if (sameSelectionMark(mark, dismissedNativeMarkRef.current)) return;

      const normalized = rangeLines(container, range);
      if (normalized === null) return;

      const rect = range.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) return;

      dismissedNativeMarkRef.current = null;
      nativeSelectionActiveRef.current = true;
      setSelectedRange(normalized);
      setSelectedTextOverride(selectedStr);
      setAnchor(anchorFromRect(rect, container));
    };
    const onSelectionChange = (): void => {
      if (gutterDragAnchor.current !== null) return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(syncNativeSelection);
    };
    const onPointerDown = (event: PointerEvent): void => {
      if (gutterDragAnchor.current !== null || !nativeSelectionActiveRef.current) return;
      const container = containerRef.current;
      const target = event.target;
      if (container === null || !(target instanceof Node) || container.contains(target)) return;
      if (target instanceof Element && target.closest('[data-ui="code-mention-pill"]') !== null) {
        return;
      }
      const sel = document.getSelection();
      let dismissedMark: NativeSelectionMark | null = null;
      if (sel !== null && !sel.isCollapsed && sel.rangeCount > 0) {
        const range = sel.getRangeAt(0);
        if (container.contains(range.commonAncestorContainer)) {
          dismissedMark = markOfRange(range);
        }
      }
      dismissedNativeMarkRef.current = dismissedMark;
      nativeSelectionActiveRef.current = false;
      cancelAnimationFrame(frame);
      clearNativeState();
    };
    document.addEventListener('selectionchange', onSelectionChange);
    document.addEventListener('pointerup', onSelectionChange);
    document.addEventListener('pointercancel', onSelectionChange);
    document.addEventListener('pointerdown', onPointerDown);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener('selectionchange', onSelectionChange);
      document.removeEventListener('pointerup', onSelectionChange);
      document.removeEventListener('pointercancel', onSelectionChange);
      document.removeEventListener('pointerdown', onPointerDown);
    };
  }, [containerRef]);

  useEscapeDismiss(selectedRange !== null, clearSelection);

  const remeasureAnchor = useCallback((): void => {
    if (selectedRange === null) return;
    const scroller = containerRef.current;
    if (scroller === null) return;
    const scrollerRect = scroller.getBoundingClientRect();
    let rect: DOMRect | null = null;
    const sel = document.getSelection();
    if (sel !== null && !sel.isCollapsed && sel.rangeCount > 0) {
      const range = sel.getRangeAt(0);
      if (scroller.contains(range.commonAncestorContainer)) {
        const r = range.getBoundingClientRect();
        if (r.width > 0 || r.height > 0) rect = r;
      }
    }
    if (rect === null) {
      const row = scroller.querySelector<HTMLElement>(`[data-line-number="${selectedRange.end}"]`);
      if (row !== null) rect = row.getBoundingClientRect();
    }
    if (rect === null || rect.bottom < scrollerRect.top || rect.top > scrollerRect.bottom) {
      setAnchor(null);
      return;
    }
    const clampedRect = new DOMRect(
      rect.left,
      Math.max(rect.top, scrollerRect.top),
      rect.width,
      Math.max(0, Math.min(rect.bottom, scrollerRect.bottom) - Math.max(rect.top, scrollerRect.top)),
    );
    setAnchor(anchorFromRect(clampedRect, scroller));
  }, [containerRef, selectedRange]);

  useFloatingSelectionAnchor(containerRef, remeasureAnchor, selectedRange !== null);

  const selectedText = useMemo(() => {
    if (selectedRange === null) return '';
    return selectedTextOverride !== null
      ? selectedTextOverride
      : lines.slice(selectedRange.start - 1, selectedRange.end).join('\n');
  }, [lines, selectedRange, selectedTextOverride]);

  const mentionReference = useMemo(() => {
    if (selectedRange === null) return null;
    return buildPromptReference({
      kind: 'selection',
      label: mentionLabel,
      range: selectedRange,
      text: clampMentionSnippet(selectedText),
    });
  }, [mentionLabel, selectedRange, selectedText]);

  const selectGutterLine = useCallback(
    (lineNum: number, shiftKey: boolean, target: HTMLElement): void => {
      dismissedNativeMarkRef.current = null;
      nativeSelectionActiveRef.current = false;
      document.getSelection()?.removeAllRanges();
      setSelectedTextOverride(null);
      if ((shiftKey || rangeExtending) && selectedRange !== null) {
        const next = mentionRange(selectedRange.start, lineNum);
        if (next) {
          setSelectedRange(next);
          setRangeExtending(false);
          setAnchor(anchorFromRect(target.getBoundingClientRect(), containerRef.current));
        }
        return;
      }
      gutterDragAnchor.current = lineNum;
      setSelectedRange({ start: lineNum, end: lineNum });
      setAnchor(anchorFromRect(target.getBoundingClientRect(), containerRef.current));
    },
    [containerRef, rangeExtending, selectedRange],
  );

  const extendGutterDrag = useCallback(
    (lineNum: number, buttons: number, target: HTMLElement): void => {
      if (gutterDragAnchor.current === null || buttons !== 1) return;
      const next = mentionRange(gutterDragAnchor.current, lineNum);
      if (next) {
        setSelectedRange(next);
        setAnchor(anchorFromRect(target.getBoundingClientRect(), containerRef.current));
      }
    },
    [containerRef],
  );

  return {
    selectedRange,
    selectedText,
    rangeExtending,
    toggleRangeExtend: () => setRangeExtending((prev) => !prev),
    anchor,
    mentionReference,
    clearSelection,
    selectGutterLine,
    extendGutterDrag,
  };
}
