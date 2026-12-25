import type {
  GitPanelCommit,
  GitPanelFileRow,
  GitPanelMode,
  GitPanelPatchFragment,
  GitPanelScope,
  Session,
} from '@dirijen/web-sdk';
import { describeError, GIT_PANEL_POLL_INTERVAL_MS } from '@dirijen/web-sdk/client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useGitApi } from '../hooks/app-context.tsx';
import {
  activeCommitFor,
  filterGitFiles,
  gitPanelScope,
  indexFragments,
  indexParsedPatches,
  mergeOnDemandPatch,
  nextCommitSha,
  patchMessageFor,
  prioritizedPatchPaths,
  shouldAutoSwitchToCommit,
} from './git-panel-data-logic.ts';
import { gitPanelSummary, groupGitPanelFiles } from './git-panel-view.ts';
import { parseGitPatches } from './patch-parser.ts';

export interface SnapshotState {
  files: readonly GitPanelFileRow[];
  patches: string;
  fragments: readonly GitPanelPatchFragment[];
  loading: boolean;
  message: string | null;
}

export interface HistoryState {
  commits: readonly GitPanelCommit[];
  loading: boolean;
  message: string | null;
}

export function useGitPanelData(session: Session | undefined, active: boolean) {
  const client = useGitApi();
  const sessionId = session?.id;

  const [mode, setMode] = useState<GitPanelMode>('uncommitted');
  const [commitSha, setCommitSha] = useState<string | null>(null);
  const [selectingCommit, setSelectingCommit] = useState(false);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [fileFilter, setFileFilter] = useState('');

  const [history, setHistory] = useState<HistoryState>({
    commits: [],
    loading: false,
    message: null,
  });
  const [snapshot, setSnapshot] = useState<SnapshotState>({
    files: [],
    patches: '',
    fragments: [],
    loading: false,
    message: null,
  });

  const [loadingPatchKey, setLoadingPatchKey] = useState<string | null>(null);

  const autoSwitchedRef = useRef<string | null>(null);
  const prevBusyRef = useRef<boolean>(false);
  const selectedPathRef = useRef<string | null>(null);
  selectedPathRef.current = selectedPath;
  const snapshotSeqRef = useRef(0);
  const inFlightPatchRef = useRef<Set<string>>(new Set());

  // Reset per-session state when switching conversations.
  useEffect(() => {
    void sessionId;
    snapshotSeqRef.current += 1;
    inFlightPatchRef.current.clear();
    setLoadingPatchKey(null);
    setMode('uncommitted');
    setCommitSha(null);
    setSelectedPath(null);
    setSelectingCommit(false);
    setFileFilter('');
    autoSwitchedRef.current = null;
  }, [sessionId]);

  const loadHistory = useCallback(async (): Promise<void> => {
    if (sessionId === undefined) return;
    setHistory((prev) => ({ ...prev, loading: true, message: null }));
    try {
      const res = await client.gitHistory(sessionId);
      if (res.state === 'error') {
        setHistory({ commits: [], loading: false, message: res.message });
      } else {
        setHistory({ commits: res.commits, loading: false, message: null });
      }
    } catch (err: unknown) {
      setHistory({
        commits: [],
        loading: false,
        message: describeError(err, 'Unable to load git history'),
      });
    }
  }, [client, sessionId]);

  useEffect(() => {
    if (sessionId === undefined || !active) return;
    void loadHistory();
  }, [active, loadHistory, sessionId]);

  useEffect(() => {
    if (mode !== 'commit' || history.loading || history.commits.length === 0) return;
    const adopted = nextCommitSha(history.commits, commitSha);
    if (adopted !== null) setCommitSha(adopted);
  }, [commitSha, history.commits, history.loading, mode]);

  const scope = useMemo<GitPanelScope | null>(
    () => gitPanelScope(sessionId, mode, commitSha),
    [commitSha, mode, sessionId],
  );

  const loadSnapshot = useCallback(async () => {
    if (sessionId === undefined || scope === null) return;
    const seq = ++snapshotSeqRef.current;
    inFlightPatchRef.current.clear();
    setLoadingPatchKey(null);
    setSnapshot((prev) => ({ ...prev, loading: true, message: null }));
    try {
      const status = await client.gitStatus(sessionId, {
        mode: scope.mode,
        ...(scope.commit !== undefined ? { commit: scope.commit } : {}),
      });
      if (snapshotSeqRef.current !== seq) return;
      if (status.state === 'error') {
        setSnapshot({
          files: [],
          patches: '',
          fragments: [],
          loading: false,
          message: status.message,
        });
        return;
      }
      const patchPaths = prioritizedPatchPaths(status.files, selectedPathRef.current);
      const patchRes =
        patchPaths.length === 0
          ? null
          : await client.gitPatch(sessionId, {
              mode: scope.mode,
              ...(scope.commit !== undefined ? { commit: scope.commit } : {}),
              paths: patchPaths,
            });
      if (snapshotSeqRef.current !== seq) return;
      const patchMessage = patchMessageFor(patchRes, status.omittedFiles);
      setSnapshot({
        files: status.files,
        patches: patchRes?.state === 'ok' ? patchRes.patches : '',
        fragments: patchRes?.state === 'ok' ? patchRes.fragments : [],
        loading: false,
        message: patchMessage,
      });
    } catch (err: unknown) {
      if (snapshotSeqRef.current !== seq) return;
      setSnapshot({
        files: [],
        patches: '',
        fragments: [],
        loading: false,
        message: describeError(err, 'Unable to load git status'),
      });
    }
  }, [client, scope, sessionId]);

  useEffect(() => {
    if (!active || sessionId === undefined) return;
    if (scope === null) {
      setSnapshot({
        files: [],
        patches: '',
        fragments: [],
        loading: false,
        message: null,
      });
      return;
    }
    void loadSnapshot();
    const onFocus = (): void => {
      void loadSnapshot();
    };
    const timer = window.setInterval(() => {
      void loadSnapshot();
    }, GIT_PANEL_POLL_INTERVAL_MS);
    window.addEventListener('focus', onFocus);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', onFocus);
    };
  }, [active, loadSnapshot, scope, sessionId]);

  const refreshAll = useCallback((): void => {
    void loadHistory();
    void loadSnapshot();
  }, [loadHistory, loadSnapshot]);

  useEffect(() => {
    const busy = session?.state === 'working' || session?.state === 'starting';
    if (prevBusyRef.current && !busy && active) {
      refreshAll();
    }
    prevBusyRef.current = busy;
  }, [active, refreshAll, session?.state]);

  // If working tree is clean on first open and there are commits, smoothly offer Past Commits.
  useEffect(() => {
    if (session === undefined || !active) return;
    if (autoSwitchedRef.current === session.id) return;
    if (snapshot.loading || history.loading) return;
    if (
      shouldAutoSwitchToCommit({
        mode,
        filesCount: snapshot.files.length,
        commitsCount: history.commits.length,
        message: snapshot.message,
        snapshotLoading: snapshot.loading,
        historyLoading: history.loading,
      })
    ) {
      autoSwitchedRef.current = session.id;
      setMode('commit');
      return;
    }
    if (!snapshot.loading) {
      autoSwitchedRef.current = session.id;
    }
  }, [
    active,
    history.commits.length,
    history.loading,
    mode,
    session,
    snapshot.files.length,
    snapshot.loading,
    snapshot.message,
  ]);

  const parsedPatches = useMemo(() => parseGitPatches(snapshot.patches), [snapshot.patches]);
  const patchByPath = useMemo(() => indexParsedPatches(parsedPatches), [parsedPatches]);

  const fragmentByPath = useMemo(() => indexFragments(snapshot.fragments), [snapshot.fragments]);

  const filteredFiles = useMemo(
    () => filterGitFiles(snapshot.files, fileFilter),
    [fileFilter, snapshot.files],
  );

  const groupedFiles = useMemo(() => groupGitPanelFiles(filteredFiles), [filteredFiles]);
  const summary = useMemo(() => gitPanelSummary(snapshot.files), [snapshot.files]);
  const selectedFile = snapshot.files.find((f) => f.path === selectedPath) ?? null;

  // Fetch patch on-demand when selecting a file beyond the initial 40-file batch (e.g. untracked files).
  useEffect(() => {
    if (!active || scope === null || selectedFile === null) return;
    if (selectedFile.binary || selectedFile.hiddenBy !== undefined) return;
    if (snapshot.loading) return;
    if (fragmentByPath.has(selectedFile.path) || patchByPath.has(selectedFile.path)) return;

    const seq = snapshotSeqRef.current;
    const targetPath = selectedFile.path;
    const key = `${seq}:${targetPath}`;
    if (inFlightPatchRef.current.has(key)) return;
    inFlightPatchRef.current.add(key);
    setLoadingPatchKey(key);

    void client
      .gitPatch(scope.sessionId, {
        mode: scope.mode,
        ...(scope.commit !== undefined ? { commit: scope.commit } : {}),
        paths: [targetPath],
      })
      .then((res) => {
        if (snapshotSeqRef.current !== seq) return;
        setSnapshot((prev) => ({ ...prev, ...mergeOnDemandPatch(prev, targetPath, res) }));
      })
      .catch((err: unknown) => {
        if (snapshotSeqRef.current !== seq) return;
        setSnapshot((prev) => ({
          ...prev,
          ...mergeOnDemandPatch(prev, targetPath, {
            state: 'error',
            code: 'transport',
            message: describeError(err, 'Unable to load file diff'),
          }),
        }));
      })
      .finally(() => {
        inFlightPatchRef.current.delete(key);
        setLoadingPatchKey((curr) => (curr === key ? null : curr));
      });
  }, [active, client, fragmentByPath, patchByPath, scope, selectedFile, snapshot.loading]);

  const patchLoading =
    selectedFile !== null && loadingPatchKey === `${snapshotSeqRef.current}:${selectedFile.path}`;

  const activeCommit = activeCommitFor(mode, history.commits, commitSha);

  return {
    mode,
    setMode,
    commitSha,
    setCommitSha,
    selectingCommit,
    setSelectingCommit,
    selectedPath,
    setSelectedPath,
    fileFilter,
    setFileFilter,
    history,
    snapshot,
    scope,
    refreshAll,
    patchByPath,
    fragmentByPath,
    patchLoading,
    filteredFiles,
    groupedFiles,
    summary,
    selectedFile,
    activeCommit,
  };
}
