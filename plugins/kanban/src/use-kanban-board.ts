/**
 * Reactive global multi-project Kanban workspace hook.
 *
 * Composes workspace sync (`useKanbanWorkspace`) with project-scoped
 * mutations (`useKanbanMutations`) and local filter state so both the full
 * page and the right inspector panel render the active project's board.
 */
import { usePluginSettings } from '@dirijen/web-sdk/client/plugins/react';
import { useCallback, useMemo, useState } from 'react';
import { buildProjectBoardView, createDefaultProject } from './projects.ts';
import { type KanbanFilter, type KanbanPriority, normalizeSettings } from './shared.ts';
import { useKanbanMutations } from './use-kanban-mutations.ts';
import { useKanbanWorkspace } from './use-kanban-workspace.ts';

export type {
  CreateProjectPayload,
  CreateTaskPayload,
  UpdateProjectPayload,
  UpdateTaskPayload,
  UpsertColumnPayload,
} from './use-kanban-mutations.ts';

export function useKanbanBoard() {
  const store = useKanbanWorkspace();
  const [rawSettings] = usePluginSettings();
  const settings = useMemo(() => normalizeSettings(rawSettings), [rawSettings]);

  const [query, setQuery] = useState('');
  const [priorityFilter, setPriorityFilter] = useState<'all' | KanbanPriority>('all');
  const [assigneeFilter, setAssigneeFilter] = useState('');
  const [showArchived, setShowArchived] = useState(settings.showArchivedByDefault === true);

  const currentProject = useMemo(() => {
    const found =
      store.workspace.projects.find((project) => project.id === store.workspace.activeProjectId) ??
      store.workspace.projects[0];
    return found ?? createDefaultProject();
  }, [store.workspace]);

  const filter = useMemo<KanbanFilter>(
    () => ({
      query: query.trim() !== '' ? query : undefined,
      priority: priorityFilter === 'all' ? undefined : priorityFilter,
      assignee: assigneeFilter.trim() !== '' ? assigneeFilter : undefined,
      includeArchived: showArchived,
    }),
    [assigneeFilter, priorityFilter, query, showArchived],
  );

  const view = useMemo(
    () => buildProjectBoardView(store.workspace, currentProject, filter),
    [currentProject, filter, store.workspace],
  );

  const mutations = useKanbanMutations({
    store,
    board: currentProject.board,
    projectId: currentProject.id,
    defaultColumnId: settings.defaultColumnId,
  });

  const clearFilters = useCallback((): void => {
    setQuery('');
    setPriorityFilter('all');
    setAssigneeFilter('');
  }, []);

  const refreshBoard = useCallback(() => store.fetchWorkspace({ showSpinner: true }), [store.fetchWorkspace]);

  const hasFilters = query.trim() !== '' || priorityFilter !== 'all' || assigneeFilter.trim() !== '';

  return {
    board: currentProject.board,
    view,
    project: view.project,
    projects: view.projects,
    settings,
    loading: store.loading,
    busy: store.busy,
    error: store.error,
    setError: store.setError,
    query,
    setQuery,
    priorityFilter,
    setPriorityFilter,
    assigneeFilter,
    setAssigneeFilter,
    showArchived,
    setShowArchived,
    hasFilters,
    clearFilters,
    refreshBoard,
    ...mutations,
  };
}

export type KanbanBoardController = ReturnType<typeof useKanbanBoard>;
