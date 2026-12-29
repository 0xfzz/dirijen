/**
 * Project-scoped mutation callbacks for the Kanban plugin.
 *
 * Every human action carries the active project id and board revision so
 * optimistic concurrency and project routing stay consistent across HTTP
 * mutations and agent tools.
 */
import { useCallback } from 'react';
import { moveTask as applyMoveTask, resolveDefaultColumnId } from './domain.ts';
import { replaceProjectBoard } from './projects.ts';
import type { KanbanBoard, KanbanColumnTone, KanbanPriority } from './shared.ts';
import type { KanbanWorkspaceStore } from './use-kanban-workspace.ts';

export interface CreateTaskPayload {
  readonly title: string;
  readonly description?: string | undefined;
  readonly columnId?: string | undefined;
  readonly priority?: KanbanPriority | undefined;
  readonly labels?: readonly string[] | undefined;
  readonly assignee?: string | undefined;
}

export interface UpdateTaskPayload {
  readonly title?: string | undefined;
  readonly description?: string | undefined;
  readonly priority?: KanbanPriority | undefined;
  readonly labels?: readonly string[] | undefined;
  readonly assignee?: string | null | undefined;
  readonly archived?: boolean | undefined;
}

export interface UpsertColumnPayload {
  readonly id: string;
  readonly title: string;
  readonly tone?: KanbanColumnTone | undefined;
  readonly wipLimit?: number | null | undefined;
  readonly index?: number | undefined;
}

export interface CreateProjectPayload {
  readonly name: string;
  readonly key?: string | undefined;
  readonly description?: string | undefined;
}

export interface UpdateProjectPayload {
  readonly name?: string | undefined;
  readonly description?: string | null | undefined;
}

export interface KanbanMutationDeps {
  readonly store: KanbanWorkspaceStore;
  readonly board: KanbanBoard;
  readonly projectId: string;
  readonly defaultColumnId: string | undefined;
}

export function useKanbanMutations(deps: KanbanMutationDeps) {
  const { store, board, projectId, defaultColumnId } = deps;
  const { invoke, setWorkspace } = store;
  const revision = board.revision;

  const createTask = useCallback(
    (payload: CreateTaskPayload) =>
      invoke(
        'POST',
        '/tasks',
        {
          projectId,
          ...payload,
          columnId: payload.columnId ?? resolveDefaultColumnId(board, defaultColumnId),
          expectedRevision: revision,
        },
        'Task created',
      ),
    [board, defaultColumnId, invoke, projectId, revision],
  );

  const updateTask = useCallback(
    (taskId: string, patch: UpdateTaskPayload, successMessage = 'Task updated') =>
      invoke(
        'PATCH',
        `/tasks/${encodeURIComponent(taskId)}`,
        { projectId, ...patch, expectedRevision: revision },
        successMessage,
      ),
    [invoke, projectId, revision],
  );

  const moveTask = useCallback(
    async (taskId: string, columnId: string, index?: number, expectedRevision?: number) => {
      const previous = board;
      const optimistic = applyMoveTask(board, { taskId, columnId, index }, { kind: 'human', label: 'You' });
      if (optimistic.ok) setWorkspace((prev) => replaceProjectBoard(prev, projectId, optimistic.value.board));
      const res = await invoke('POST', `/tasks/${encodeURIComponent(taskId)}/move`, {
        projectId,
        columnId,
        ...(index !== undefined ? { index } : {}),
        expectedRevision: expectedRevision ?? previous.revision,
      });
      if (res === null) {
        const optimisticRevision = optimistic.ok ? optimistic.value.board.revision : previous.revision;
        setWorkspace((prev) => {
          const current = prev.projects.find((entry) => entry.id === projectId);
          if (current === undefined || current.board.revision !== optimisticRevision) return prev;
          return replaceProjectBoard(prev, projectId, previous);
        });
      }
      return res;
    },
    [board, invoke, projectId, setWorkspace],
  );

  const deleteTask = useCallback(
    (taskId: string) =>
      invoke(
        'DELETE',
        `/tasks/${encodeURIComponent(taskId)}?projectId=${encodeURIComponent(projectId)}`,
        undefined,
        'Task deleted',
      ),
    [invoke, projectId],
  );

  const upsertColumn = useCallback(
    (payload: UpsertColumnPayload) =>
      invoke('PUT', '/columns', { projectId, ...payload, expectedRevision: revision }, 'Column saved'),
    [invoke, projectId, revision],
  );

  const deleteColumn = useCallback(
    (columnId: string, moveTasksTo?: string) => {
      const params = new URLSearchParams({ projectId, expectedRevision: String(revision) });
      if (moveTasksTo !== undefined && moveTasksTo !== '') params.set('moveTasksTo', moveTasksTo);
      return invoke(
        'DELETE',
        `/columns/${encodeURIComponent(columnId)}?${params.toString()}`,
        undefined,
        'Column deleted',
      );
    },
    [invoke, projectId, revision],
  );

  const restoreColumns = useCallback(
    () => invoke('POST', '/columns/restore-defaults', { projectId }, 'Default columns restored'),
    [invoke, projectId],
  );

  const selectProject = useCallback(
    (targetProjectId: string) => {
      if (targetProjectId === projectId) return Promise.resolve(null);
      return invoke('PATCH', `/projects/${encodeURIComponent(targetProjectId)}`, { setDefault: true });
    },
    [invoke, projectId],
  );

  const createProject = useCallback(
    (payload: CreateProjectPayload) => {
      const body: Record<string, unknown> = { name: payload.name, setDefault: true };
      if (payload.key !== undefined && payload.key.trim() !== '') {
        body['key'] = payload.key.trim().toUpperCase();
      }
      if (payload.description !== undefined && payload.description.trim() !== '') {
        body['description'] = payload.description.trim();
      }
      return invoke('POST', '/projects', body, 'Project created');
    },
    [invoke],
  );

  const updateProject = useCallback(
    (targetProjectId: string, patch: UpdateProjectPayload) =>
      invoke('PATCH', `/projects/${encodeURIComponent(targetProjectId)}`, patch, 'Project updated'),
    [invoke],
  );

  const deleteProject = useCallback(
    (targetProjectId: string) =>
      invoke('DELETE', `/projects/${encodeURIComponent(targetProjectId)}`, undefined, 'Project deleted'),
    [invoke],
  );

  return {
    createTask,
    updateTask,
    moveTask,
    deleteTask,
    upsertColumn,
    deleteColumn,
    restoreColumns,
    selectProject,
    createProject,
    updateProject,
    deleteProject,
  };
}
