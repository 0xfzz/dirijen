import { type RefObject, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { GitPanelScope, GitPanelViewMode } from '../../shared/git-types.ts';
import { useGitApi } from '../hooks/app-context.tsx';
import {
  buildExpandedRows,
  buildSplitPairs,
  changedSpanBetween,
  type ParsedPatchFile,
} from './patch-parser.ts';

export interface ExpansionState {
  [hunkIndex: number]: { above?: boolean; below?: boolean } | undefined;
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
    (direction: 'above' | 'below', hunkIndex: number): void => {
      const el = scrollRef.current;
      pendingScroll.current = {
        top: el?.scrollTop ?? 0,
        height: el?.scrollHeight ?? 0,
        direction,
      };
      setExpanded((prev) => ({
        ...prev,
        [hunkIndex]: { ...prev[hunkIndex], [direction]: true },
      }));
      if (patch !== undefined) void loadFullBlobs(patch.name);
    },
    [loadFullBlobs, patch, scrollRef],
  );

  const sections = useMemo(() => {
    if (patch === undefined) return [];
    return patch.hunks.map((hunk) => {
      const above =
        expanded[hunk.index]?.above === true && full !== null
          ? buildExpandedRows({
              direction: 'above',
              count: 20,
              hunk,
              oldLines: full.oldLines,
              newLines: full.newLines,
            })
          : [];
      const below =
        expanded[hunk.index]?.below === true && full !== null
          ? buildExpandedRows({
              direction: 'below',
              count: 20,
              hunk,
              oldLines: full.oldLines,
              newLines: full.newLines,
            })
          : [];
      const allRows = [...above, ...hunk.rows, ...below];
      return {
        hunk,
        above,
        below,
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
