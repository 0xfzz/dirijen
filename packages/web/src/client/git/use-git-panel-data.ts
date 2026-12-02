import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Session } from '../../shared/api.ts';
import type {
  GitPanelCommit,
  GitPanelFileRow,
  GitPanelMode,
  GitPanelPatchFragment,
  GitPanelScope,
} from '../../shared/git-types.ts';
import { useGitApi } from '../hooks/app-context.tsx';
import { gitPanelSummary, groupGitPanelFiles } from './git-panel-view.ts';
import { type ParsedPatchFile, parseGitPatches } from './patch-parser.ts';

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
        message: err instanceof Error ? err.message : 'Unable to load git history',
      });
    }
  }, [client, sessionId]);

  useEffect(() => {
    if (sessionId === undefined || !active) return;
    void loadHistory();
  }, [active, loadHistory, sessionId]);

  useEffect(() => {
    if (mode !== 'commit' || history.loading || history.commits.length === 0) return;
    if (commitSha === null || !history.commits.some((c) => c.sha === commitSha)) {
      const first = history.commits[0];
      if (first !== undefined) setCommitSha(first.sha);
    }
  }, [commitSha, history.commits, history.loading, mode]);

  const scope = useMemo<GitPanelScope | null>(() => {
    if (session === undefined) return null;
    if (mode === 'uncommitted') return { sessionId: session.id, mode: 'uncommitted' };
    if (commitSha === null) return null;
    return { sessionId: session.id, mode: 'commit', commit: commitSha };
  }, [commitSha, mode, session]);

  const loadSnapshot = useCallback(async () => {
    if (session === undefined || scope === null) return;
    const seq = ++snapshotSeqRef.current;
    inFlightPatchRef.current.clear();
    setLoadingPatchKey(null);
    setSnapshot((prev) => ({ ...prev, loading: true, message: null }));
    try {
      const status = await client.gitStatus(session.id, {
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
      const patchable = status.files.filter((f) => !f.binary && !f.hiddenBy).map((f) => f.path);
      const currentSelected = selectedPathRef.current;
      const prioritized =
        currentSelected !== null && patchable.includes(currentSelected)
          ? [currentSelected, ...patchable.filter((p) => p !== currentSelected)]
          : patchable;
      const patchPaths = prioritized.slice(0, 40);
      const patchRes =
        patchPaths.length === 0
          ? null
          : await client.gitPatch(session.id, {
              mode: scope.mode,
              ...(scope.commit !== undefined ? { commit: scope.commit } : {}),
              paths: patchPaths,
            });
      if (snapshotSeqRef.current !== seq) return;
      const patchMessage =
        patchRes?.state === 'error'
          ? patchRes.message
          : status.omittedFiles > 0
            ? `${status.omittedFiles} more files omitted`
            : null;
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
        message: err instanceof Error ? err.message : 'Unable to load git status',
      });
    }
  }, [client, scope, session]);

  useEffect(() => {
    if (!active || session === undefined) return;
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
    }, 30_000);
    window.addEventListener('focus', onFocus);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', onFocus);
    };
  }, [active, loadSnapshot, scope, session]);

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
      mode === 'uncommitted' &&
      snapshot.files.length === 0 &&
      history.commits.length > 0 &&
      snapshot.message === null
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
  const patchByPath = useMemo(() => {
    const map = new Map<string, ParsedPatchFile>();
    for (const p of parsedPatches) {
      map.set(p.name, p);
      if (p.prevName !== undefined) map.set(p.prevName, p);
    }
    return map;
  }, [parsedPatches]);

  const fragmentByPath = useMemo(
    () => new Map(snapshot.fragments.map((f) => [f.path, f])),
    [snapshot.fragments],
  );

  const filteredFiles = useMemo(() => {
    const q = fileFilter.trim().toLowerCase();
    if (q === '') return snapshot.files;
    return snapshot.files.filter((f) => f.path.toLowerCase().includes(q));
  }, [fileFilter, snapshot.files]);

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
        if (res.state === 'ok') {
          setSnapshot((prev) => ({
            ...prev,
            patches:
              res.patches === ''
                ? prev.patches
                : prev.patches === ''
                  ? res.patches
                  : `${prev.patches}\n${res.patches}`,
            fragments: [...prev.fragments.filter((f) => f.path !== targetPath), ...res.fragments],
          }));
        } else {
          setSnapshot((prev) => ({
            ...prev,
            fragments: [
              ...prev.fragments.filter((f) => f.path !== targetPath),
              { path: targetPath, state: 'error', reason: res.message },
            ],
          }));
        }
      })
      .catch((err: unknown) => {
        if (snapshotSeqRef.current !== seq) return;
        setSnapshot((prev) => ({
          ...prev,
          fragments: [
            ...prev.fragments.filter((f) => f.path !== targetPath),
            {
              path: targetPath,
              state: 'error',
              reason: err instanceof Error ? err.message : 'Unable to load file diff',
            },
          ],
        }));
      })
      .finally(() => {
        inFlightPatchRef.current.delete(key);
        setLoadingPatchKey((curr) => (curr === key ? null : curr));
      });
  }, [active, client, fragmentByPath, patchByPath, scope, selectedFile, snapshot.loading]);

  const patchLoading =
    selectedFile !== null && loadingPatchKey === `${snapshotSeqRef.current}:${selectedFile.path}`;

  const activeCommit =
    mode === 'commit' ? (history.commits.find((c) => c.sha === commitSha) ?? history.commits[0]) : undefined;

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
