import type { GitPanelScope, GitPanelViewMode } from '@dirijen/web-sdk';
import { type RefObject, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { splitRawLines } from '@/lib/text-lines.ts';
import { useGitApi } from '../hooks/app-context.tsx';
import {
  computeDiffSections,
  type ExpansionState,
  type FullFile,
  wordHighlightSpans,
} from './diff-expansion.ts';
import type { ParsedPatchFile } from './patch-parser.ts';

const EXPAND_STEP_LINES = 20;

export type { ExpansionState } from './diff-expansion.ts';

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
        oldLines: oldBlob.state === 'ok' ? splitRawLines(oldBlob.text) : [],
        newLines: newBlob.state === 'ok' ? splitRawLines(newBlob.text) : [],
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

  const sections = useMemo(
    () => computeDiffSections(patch, expanded, effectiveView, full),
    [effectiveView, expanded, full, patch],
  );

  const wordHighlightByKey = useMemo(() => wordHighlightSpans(sections), [sections]);

  return { expanded, sections, wordHighlightByKey, expand };
}
