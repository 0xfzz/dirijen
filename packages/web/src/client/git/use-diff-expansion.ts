import type { GitPanelScope, GitPanelViewMode } from '@dirijen/web-sdk';
import type { GitApi } from '@dirijen/web-sdk/client';
import { type RefObject, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { splitRawLines } from '@/lib/text-lines.ts';
import { useOptionalApp } from '../hooks/app-context.tsx';
import {
  computeDiffSections,
  type ExpansionState,
  type FullFile,
  wordHighlightSpans,
} from './diff-expansion.ts';
import type { ParsedPatchFile } from './patch-parser.ts';

const EXPAND_STEP_LINES = 20;

export type { ExpansionState } from './diff-expansion.ts';

export interface UseDiffExpansionOptions {
  readonly filePath: string;
  readonly patch: ParsedPatchFile | undefined;
  readonly scope: GitPanelScope;
  readonly effectiveView: GitPanelViewMode;
  readonly scrollRef: RefObject<HTMLDivElement | null>;
  /** Optional narrow test/host port; production reads the same API from app context. */
  readonly gitApi?: Pick<GitApi, 'gitBlob'> | undefined;
}

async function loadFullFile(
  client: Pick<GitApi, 'gitBlob'>,
  scope: GitPanelScope,
  targetPath: string,
): Promise<FullFile> {
  const options = (side: 'old' | 'new') => ({
    mode: scope.mode,
    ...(scope.commit !== undefined ? { commit: scope.commit } : {}),
    side,
    path: targetPath,
  });
  const [oldBlob, newBlob] = await Promise.all([
    client.gitBlob(scope.sessionId, options('old')),
    client.gitBlob(scope.sessionId, options('new')),
  ]);
  return {
    path: targetPath,
    oldLines: oldBlob.state === 'ok' ? splitRawLines(oldBlob.text) : [],
    newLines: newBlob.state === 'ok' ? splitRawLines(newBlob.text) : [],
  };
}

/** Options-object form also supports an injected narrow blob port. */
export function useDiffExpansionWithClient({
  filePath,
  patch,
  scope,
  effectiveView,
  scrollRef,
  gitApi,
}: UseDiffExpansionOptions) {
  const appClient = useOptionalApp()?.client;
  const client = gitApi ?? appClient;
  if (client === undefined) throw new Error('useDiffExpansion requires a GitApi provider');
  const [expanded, setExpanded] = useState<ExpansionState>({});
  const [full, setFull] = useState<FullFile | null>(null);
  const pendingScroll = useRef<{ top: number; height: number; direction: 'above' | 'below' } | null>(null);
  const identityKey = `${scope.sessionId}\u0000${scope.mode}\u0000${scope.commit ?? ''}\u0000${filePath}`;
  const identityRef = useRef(identityKey);
  identityRef.current = identityKey;
  const generationRef = useRef(0);
  const fullIdentityRef = useRef<string | null>(null);
  const activeLoadRef = useRef<{ readonly key: string; readonly promise: Promise<void> } | null>(null);

  useEffect(() => {
    if (identityRef.current !== identityKey) return;
    generationRef.current += 1;
    activeLoadRef.current = null;
    fullIdentityRef.current = null;
    setExpanded({});
    setFull(null);
    pendingScroll.current = null;
  }, [identityKey]);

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
      if (fullIdentityRef.current === identityKey && full?.path === targetPath) return;
      const loadKey = `${identityKey}\u0000${targetPath}`;
      const existing = activeLoadRef.current;
      if (existing?.key === loadKey) return existing.promise;
      const generation = generationRef.current;
      const current = () => generation === generationRef.current && identityRef.current === identityKey;
      const promise = loadFullFile(client, scope, targetPath).then(
        (next) => {
          if (!current()) return;
          fullIdentityRef.current = identityKey;
          setFull(next);
        },
        () => {
          if (!current()) return;
          fullIdentityRef.current = null;
          setFull(null);
        },
      );
      activeLoadRef.current = { key: loadKey, promise };
      await promise;
      if (activeLoadRef.current?.promise === promise) activeLoadRef.current = null;
    },
    [client, full?.path, identityKey, scope],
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

/** Backward-compatible production call shape: API identity comes from app context. */
export function useDiffExpansion(
  filePath: string,
  patch: ParsedPatchFile | undefined,
  scope: GitPanelScope,
  effectiveView: GitPanelViewMode,
  scrollRef: RefObject<HTMLDivElement | null>,
) {
  return useDiffExpansionWithClient({ filePath, patch, scope, effectiveView, scrollRef });
}
