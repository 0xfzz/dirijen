/**
 * Line selection on a diff: click, drag, shift-click and touch range extension,
 * plus the floating anchor the selection actions are placed at.
 */

import {
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  useCallback,
  useMemo,
  useRef,
  useState,
} from 'react';
import { clampFloatingAnchor, type FloatingAnchor } from '@/lib/mention-anchor.ts';
import { useFloatingSelectionAnchor, usePointerDragEnd } from '@/lib/use-floating-selection.ts';
import { useEscapeDismiss } from '@/lib/use-selection-mention.ts';
import { isWideViewport } from '@/lib/viewport.ts';
import type { GitDiffRow } from './patch-parser.ts';

export function useDiffLineSelection(
  visibleRows: readonly GitDiffRow[],
  scrollRef: RefObject<HTMLDivElement | null>,
) {
  const rowIndexMap = useMemo(() => new Map(visibleRows.map((row, idx) => [row.key, idx])), [visibleRows]);

  const [selectedRows, setSelectedRows] = useState<ReadonlySet<string>>(new Set());
  const [rangeExtending, setRangeExtending] = useState(false);
  const [rangeAnchorIdx, setRangeAnchorIdx] = useState<number | null>(null);
  const [anchor, setAnchor] = useState<FloatingAnchor | null>(null);
  const anchorElRef = useRef<HTMLElement | null>(null);
  const dragStateRef = useRef<{ anchorIdx: number; moved: boolean } | null>(null);
  const dragEndedRef = useRef(false);

  const measureAnchor = useCallback((): void => {
    const rect = anchorElRef.current?.getBoundingClientRect();
    if (rect === undefined) return;
    setAnchor(
      clampFloatingAnchor(rect, {
        maxWidth: isWideViewport() ? 360 : 280,
        height: 52,
        bounds: scrollRef.current?.getBoundingClientRect(),
      }),
    );
  }, [scrollRef]);

  const placeAnchor = useCallback(
    (el: HTMLElement): void => {
      anchorElRef.current = el;
      measureAnchor();
    },
    [measureAnchor],
  );

  usePointerDragEnd(() => {
    dragEndedRef.current = dragStateRef.current?.moved === true;
    dragStateRef.current = null;
  });

  useFloatingSelectionAnchor(scrollRef, measureAnchor);

  const clearSelection = useCallback((): void => {
    setSelectedRows(new Set());
    setRangeExtending(false);
    setRangeAnchorIdx(null);
    setAnchor(null);
    anchorElRef.current = null;
  }, []);

  useEscapeDismiss(selectedRows.size > 0, clearSelection);

  const selectRange = (from: number, to: number): void => {
    const start = Math.min(from, to);
    const end = Math.max(from, to);
    setSelectedRows(new Set(visibleRows.slice(start, end + 1).map((r) => r.key)));
  };

  const onRowPress = (rowKey: string, event: ReactPointerEvent<HTMLElement>): void => {
    if (event.button !== 0) return;
    const idx = rowIndexMap.get(rowKey) ?? 0;
    placeAnchor(event.currentTarget);
    dragEndedRef.current = false;
    dragStateRef.current = { anchorIdx: idx, moved: false };
  };

  const onRowEnter = (rowKey: string, event: ReactPointerEvent<HTMLElement>): void => {
    const current = dragStateRef.current;
    if (current === null || event.buttons !== 1) return;
    const idx = rowIndexMap.get(rowKey) ?? 0;
    if (idx !== current.anchorIdx) current.moved = true;
    selectRange(current.anchorIdx, idx);
    placeAnchor(event.currentTarget);
  };

  const onRowClick = (rowKey: string, event: ReactMouseEvent<HTMLElement>): void => {
    const endedDrag = event.detail !== 0 && dragEndedRef.current;
    dragEndedRef.current = false;
    if (endedDrag) return;
    const clickedIdx = rowIndexMap.get(rowKey);
    if (rangeExtending && clickedIdx !== undefined) {
      const baseIdx = rangeAnchorIdx ?? clickedIdx;
      selectRange(baseIdx, clickedIdx);
      setRangeExtending(false);
      setRangeAnchorIdx(Math.max(baseIdx, clickedIdx));
      placeAnchor(event.currentTarget);
      return;
    }
    if (event.shiftKey && selectedRows.size > 0) {
      const firstIdx = visibleRows.findIndex((r) => selectedRows.has(r.key));
      if (clickedIdx !== undefined && firstIdx >= 0) {
        selectRange(firstIdx, clickedIdx);
        setRangeAnchorIdx(firstIdx);
        placeAnchor(event.currentTarget);
        return;
      }
    }
    setSelectedRows((prev) => {
      const next = new Set(prev);
      if (next.has(rowKey)) next.delete(rowKey);
      else next.add(rowKey);
      return next;
    });
    if (clickedIdx !== undefined) setRangeAnchorIdx(clickedIdx);
    placeAnchor(event.currentTarget);
  };

  return {
    selectedRows,
    rangeExtending,
    toggleRangeExtending: () => setRangeExtending((prev) => !prev),
    anchor,
    clearSelection,
    onRowPress,
    onRowEnter,
    onRowClick,
  };
}
