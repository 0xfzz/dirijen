/**
 * Global multi-project workspace state for the Kanban plugin.
 *
 * Loads the workspace from `GET /api/plugins/kanban/projects` on mount, keeps
 * it live-synced from `plugin.kv.updated` SSE events, and exposes a generic
 * mutation helper that folds every server response's workspace snapshot back
 * into local state.
 */
import { describeError, type HttpMethod } from '@dirijen/web-sdk/client';
import { useOptionalPluginSdk } from '@dirijen/web-sdk/client/plugins/react';
import { useToast } from '@dirijen/web-sdk/ui';
import { type Dispatch, type SetStateAction, useCallback, useEffect, useRef, useState } from 'react';
import { normalizeBoard } from './domain.ts';
import { createDefaultWorkspace, normalizeWorkspace, replaceProjectBoard } from './projects.ts';
import {
  apiBasePath,
  BOARD_KV_KEY,
  BOARD_KV_SCOPE,
  isRecord,
  type KanbanBoard,
  type KanbanWorkspaceState,
  PLUGIN_ID,
  PROJECTS_KV_KEY,
} from './shared.ts';

const API_BASE = apiBasePath();

export interface MutationResponse {
  readonly state?: KanbanWorkspaceState;
  readonly board?: KanbanBoard;
  readonly projectId?: string;
}

interface WorkspaceResponse {
  readonly state?: KanbanWorkspaceState;
}

function mergeWorkspaceSnapshot(current: KanbanWorkspaceState, rawIncoming: unknown): KanbanWorkspaceState {
  const incoming = normalizeWorkspace(rawIncoming);
  const globallyStale = incoming.updatedAt < current.updatedAt;
  if (!globallyStale) {
    // A fresh whole snapshot can add/delete projects and change global
    // selection, but an older per-board payload cannot lower a revision.
    return {
      ...incoming,
      projects: incoming.projects.map((next) => {
        const previous = current.projects.find((entry) => entry.id === next.id);
        if (
          previous === undefined ||
          previous.createdAt !== next.createdAt ||
          next.board.revision >= previous.board.revision
        ) {
          return next;
        }
        return { ...next, board: previous.board, updatedAt: Math.max(next.updatedAt, previous.updatedAt) };
      }),
    };
  }

  // A stale snapshot may still carry a newer board committed by an earlier
  // request. Merge those board advances without reviving deleted projects or
  // rolling back global selection/metadata.
  return {
    ...current,
    projects: current.projects.map((previous) => {
      const next = incoming.projects.find(
        (entry) => entry.id === previous.id && entry.createdAt === previous.createdAt,
      );
      if (next === undefined) return previous;
      if (
        next.board.revision > previous.board.revision ||
        (next.board.revision === previous.board.revision && next.updatedAt >= previous.updatedAt)
      ) {
        return next;
      }
      return previous;
    }),
    updatedAt: Math.max(current.updatedAt, incoming.updatedAt),
  };
}

function applyResponseWorkspace(
  res: MutationResponse,
  setWorkspace: Dispatch<SetStateAction<KanbanWorkspaceState>>,
): void {
  if (res.state !== undefined) {
    setWorkspace((previous) => mergeWorkspaceSnapshot(previous, res.state));
    return;
  }
  if (res.board === undefined || typeof res.projectId !== 'string') return;
  const projectId = res.projectId;
  const nextBoard = normalizeBoard(res.board);
  setWorkspace((prev) => {
    const current = prev.projects.find((entry) => entry.id === projectId);
    if (current !== undefined && current.board.revision > nextBoard.revision) return prev;
    return replaceProjectBoard(prev, projectId, nextBoard);
  });
}

function isConflictMessage(message: string): boolean {
  const lower = message.toLowerCase();
  return lower.includes('revision mismatch') || lower.includes('conflict');
}

function applyWorkspaceKvEvent(
  data: unknown,
  setWorkspace: Dispatch<SetStateAction<KanbanWorkspaceState>>,
  setError: (message: string | null) => void,
  fetchWorkspace: () => Promise<void>,
): void {
  if (!isRecord(data) || data['scope'] !== BOARD_KV_SCOPE) return;
  const key = data['key'];
  if (key !== PROJECTS_KV_KEY && key !== BOARD_KV_KEY) return;
  if (key === PROJECTS_KV_KEY && data['deleted'] !== true && data['value'] !== undefined) {
    setWorkspace((previous) => mergeWorkspaceSnapshot(previous, data['value']));
    setError(null);
    return;
  }
  void fetchWorkspace();
}

export function useKanbanWorkspace() {
  const sdk = useOptionalPluginSdk();
  const toast = useToast();
  const [workspace, setWorkspace] = useState<KanbanWorkspaceState>(() => createDefaultWorkspace(0));
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const fetchWorkspace = useCallback(
    async (options: { readonly showSpinner?: boolean } = {}): Promise<void> => {
      const api = sdk?.api;
      if (api?.call === undefined) {
        if (mountedRef.current) setLoading(false);
        return;
      }
      if (options.showSpinner === true) setBusy(true);
      try {
        const fresh = await api.call<WorkspaceResponse>({ method: 'GET', path: `${API_BASE}/projects` });
        if (mountedRef.current) {
          setWorkspace((previous) => mergeWorkspaceSnapshot(previous, fresh?.state));
          setError(null);
        }
      } catch (err) {
        if (mountedRef.current) setError(describeError(err));
      } finally {
        if (mountedRef.current) setLoading(false);
        if (options.showSpinner === true) setBusy(false);
      }
    },
    [sdk],
  );

  useEffect(() => {
    void fetchWorkspace();
  }, [fetchWorkspace]);

  useEffect(() => {
    if (sdk?.events === undefined) return;
    return sdk.events.subscribe((item) => {
      if (
        item.stream !== 'plugin' ||
        item.pluginId !== PLUGIN_ID ||
        item.event.type !== 'plugin.kv.updated'
      ) {
        return;
      }
      applyWorkspaceKvEvent(item.event.data, setWorkspace, setError, fetchWorkspace);
    });
  }, [fetchWorkspace, sdk]);

  const invoke = useCallback(
    async <T extends MutationResponse>(
      method: HttpMethod,
      path: string,
      body?: unknown,
      successMessage?: string,
    ): Promise<T | null> => {
      if (sdk?.api?.call === undefined) {
        setError('Plugin API is unavailable in this host.');
        return null;
      }
      setBusy(true);
      setError(null);
      try {
        const res = await sdk.api.call<T>({
          method,
          path: `${API_BASE}${path}`,
          ...(body !== undefined ? { body } : {}),
        });
        if (mountedRef.current) applyResponseWorkspace(res, setWorkspace);
        if (successMessage !== undefined) toast.push(successMessage, 'success');
        return res;
      } catch (err) {
        const message = describeError(err);
        if (mountedRef.current) setError(message);
        toast.push(message, 'destructive');
        if (isConflictMessage(message)) void fetchWorkspace();
        return null;
      } finally {
        if (mountedRef.current) setBusy(false);
      }
    },
    [fetchWorkspace, sdk, toast],
  );

  return { workspace, setWorkspace, loading, busy, error, setError, fetchWorkspace, invoke };
}

export type KanbanWorkspaceStore = ReturnType<typeof useKanbanWorkspace>;
