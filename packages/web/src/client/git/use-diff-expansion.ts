import { type RefObject, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { GitPanelScope, GitPanelViewMode } from '../../shared/git-types.ts';
import { useGitApi } from '../hooks/app-context.tsx';
import {
  buildExpandedRows,
  buildSplitPairs,
  changedSpanBetween,
  type ParsedPatchFile,
} from './patch-parser.ts';

const EXPAND_STEP_LINES = 20;

export interface ExpansionState {
  [hunkIndex: number]: { above?: number; below?: number } | undefined;
}

interface FullFile {
  readonly path: string;
  readonly oldLines: readonly string[];
  readonly newLines: readonly string[];
}

export function useDiffExpansion(
  filePath: string,
  patch: ParsedPatchFile | undefined,
  scope: GitPanelScope,
  effectiveView: GitPanelViewMode,
  scrollRef: RefObject<HTMLDivElement | null>,
) {
  const client = useGitApi();
  const [expanded, setExpanded] = useState<ExpansionState>({});
  const [full, setFull] = useState<FullFile | null>(null);
  const pendingScroll = useRef<{ top: number; height: number; direction: 'above' | 'below' } | null>(null);

  useEffect(() => {
    void filePath;
    void scope.mode;
    void scope.commit;
    setExpanded({});
    setFull(null);
    pendingScroll.current = null;
  }, [filePath, scope.commit, scope.mode]);

  useLayoutEffect(() => {
    void expanded;
    const target = pendingScroll.current;
    const el = scrollRef.current;
    if (target === null || el === null || full === null) return;
    el.scrollTop =
      target.direction === 'above' ? target.top + Math.max(0, el.scrollHeight - target.height) : target.top;
    pendingScroll.current = null;
  }, [expanded, full, scrollRef]);

  const loadFullBlobs = useCallback(
    async (targetPath: string): Promise<void> => {
      if (full?.path === targetPath) return;
      const [oldBlob, newBlob] = await Promise.all([
        client.gitBlob(scope.sessionId, {
          mode: scope.mode,
          ...(scope.commit !== undefined ? { commit: scope.commit } : {}),
          side: 'old',
          path: targetPath,
        }),
        client.gitBlob(scope.sessionId, {
          mode: scope.mode,
          ...(scope.commit !== undefined ? { commit: scope.commit } : {}),
          side: 'new',
          path: targetPath,
        }),
      ]);
      setFull({
        path: targetPath,
        oldLines: oldBlob.state === 'ok' ? oldBlob.text.replace(/\r\n/g, '\n').split('\n') : [],
        newLines: newBlob.state === 'ok' ? newBlob.text.replace(/\r\n/g, '\n').split('\n') : [],
      });
    },
    [client, full?.path, scope.commit, scope.mode, scope.sessionId],
  );

  const expand = useCallback(
    (direction: 'above' | 'below', hunkIndex: number, step = EXPAND_STEP_LINES): void => {
      const el = scrollRef.current;
      pendingScroll.current = {
        top: el?.scrollTop ?? 0,
        height: el?.scrollHeight ?? 0,
        direction,
      };
      setExpanded((prev) => {
        const current = prev[hunkIndex]?.[direction] ?? 0;
        return {
          ...prev,
          [hunkIndex]: { ...prev[hunkIndex], [direction]: current + Math.max(1, step) },
        };
      });
      if (patch !== undefined) void loadFullBlobs(patch.name);
    },
    [loadFullBlobs, patch, scrollRef],
  );

  const sections = useMemo(() => {
    if (patch === undefined) return [];
    const hunks = patch.hunks;
    return hunks.map((hunk, idx) => {
      const prevHunk = idx > 0 ? hunks[idx - 1] : undefined;
      const nextHunk = idx + 1 < hunks.length ? hunks[idx + 1] : undefined;

      const prevOldEnd =
        prevHunk === undefined
          ? 0
          : prevHunk.deletionCount === 0
            ? prevHunk.deletionStart
            : prevHunk.deletionStart + prevHunk.deletionCount - 1;
      const prevBelowRequested = prevHunk !== undefined ? (expanded[prevHunk.index]?.below ?? 0) : 0;
      const prevBelowActual = prevHunk !== undefined ? Math.min(prevBelowRequested, hunk.collapsedBefore) : 0;
      const minOldLine = prevOldEnd + prevBelowActual + 1;

      const aboveRequested = Math.min(
        expanded[hunk.index]?.above ?? 0,
        hunk.collapsedBefore - prevBelowActual,
      );
      const belowRequested = expanded[hunk.index]?.below ?? 0;

      const gapAfter = nextHunk?.collapsedBefore ?? 0;
      const belowActual = nextHunk !== undefined ? Math.min(belowRequested, gapAfter) : belowRequested;
      const nextAboveActual =
        nextHunk !== undefined ? Math.min(expanded[nextHunk.index]?.above ?? 0, gapAfter - belowActual) : 0;
      const maxNewLine =
        nextHunk !== undefined ? Math.max(0, nextHunk.additionStart - 1 - nextAboveActual) : undefined;

      const above =
        aboveRequested > 0 && full !== null
          ? buildExpandedRows({
              direction: 'above',
              count: aboveRequested,
              hunk,
              oldLines: full.oldLines,
              newLines: full.newLines,
              minOldLine,
            })
          : [];
      const below =
        belowActual > 0 && full !== null
          ? buildExpandedRows({
              direction: 'below',
              count: belowActual,
              hunk,
              oldLines: full.oldLines,
              newLines: full.newLines,
              ...(maxNewLine !== undefined ? { maxNewLine } : {}),
            })
          : [];

      const remainingBefore = Math.max(0, hunk.collapsedBefore - prevBelowActual - aboveRequested);
      const lastNewLine = hunk.additionStart + hunk.additionCount - 1;
      const remainingAfter =
        nextHunk !== undefined
          ? Math.max(0, gapAfter - belowActual - nextAboveActual)
          : full !== null
            ? Math.max(0, full.newLines.length - lastNewLine - belowActual)
            : null;

      const allRows = [...above, ...hunk.rows, ...below];
      return {
        hunk,
        prevHunkIndex: prevHunk?.index ?? null,
        isFirst: idx === 0,
        isLast: idx === hunks.length - 1,
        above,
        below,
        remainingBefore,
        remainingAfter,
        allRows,
        splitPairs: effectiveView === 'split' ? buildSplitPairs(allRows) : [],
      };
    });
  }, [effectiveView, expanded, full, patch]);

  const wordHighlightByKey = useMemo(() => {
    const map = new Map<string, { start: number; end: number }>();
    for (const section of sections) {
      const pairs = buildSplitPairs(section.allRows);
      for (const pair of pairs) {
        if (pair.left?.kind === 'removed' && pair.right?.kind === 'added') {
          const span = changedSpanBetween(pair.left.text, pair.right.text);
          if (span !== null) {
            map.set(pair.left.key, { start: span.aStart, end: span.aEnd });
            map.set(pair.right.key, { start: span.bStart, end: span.bEnd });
          }
        }
      }
    }
    return map;
  }, [sections]);

  return { expanded, sections, wordHighlightByKey, expand };
}
