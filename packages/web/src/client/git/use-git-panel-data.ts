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

  const autoSwitchedRef = useRef<string | null>(null);
  const prevBusyRef = useRef<boolean>(false);

  // Reset per-session state when switching conversations.
  useEffect(() => {
    void sessionId;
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
    setSnapshot((prev) => ({ ...prev, loading: true, message: null }));
    try {
      const status = await client.gitStatus(session.id, {
        mode: scope.mode,
        ...(scope.commit !== undefined ? { commit: scope.commit } : {}),
      });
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
      const patchPaths = status.files
        .filter((f) => !f.binary && !f.hiddenBy)
        .map((f) => f.path)
        .slice(0, 40);
      const patchRes =
        patchPaths.length === 0
          ? null
          : await client.gitPatch(session.id, {
              mode: scope.mode,
              ...(scope.commit !== undefined ? { commit: scope.commit } : {}),
              paths: patchPaths,
            });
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
    filteredFiles,
    groupedFiles,
    summary,
    selectedFile,
    activeCommit,
  };
}
