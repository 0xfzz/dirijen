/**
 * Global multi-project KV persistence wrapper for `plugins/kanban`.
 *
 * All projects live in `scope = 'global'`, `key = 'projects'` so tasks survive
 * session deletion and stay shared across every session, workspace, and tab.
 * Legacy single-board state (`key = 'board'`) is migrated seamlessly into the
 * `default` project on read/first mutation.
 */
import type { AgentToolStateScope, PluginServerContext } from '@dirijen/web-sdk/server';
import type { KanbanResult } from './domain.ts';
import {
  normalizeWorkspace,
  replaceProjectBoard,
  resolveProject,
  resolveProjectForTask,
} from './projects.ts';
import {
  BOARD_KV_KEY,
  BOARD_KV_SCOPE,
  type KanbanBoard,
  type KanbanProject,
  type KanbanWorkspaceState,
  PROJECTS_KV_KEY,
} from './shared.ts';

export function readGlobalWorkspace(ctx: PluginServerContext): KanbanWorkspaceState {
  const rawProjects = ctx.scopedDb.get(PROJECTS_KV_KEY, BOARD_KV_SCOPE);
  const rawLegacy = rawProjects === undefined ? ctx.scopedDb.get(BOARD_KV_KEY, BOARD_KV_SCOPE) : undefined;
  return normalizeWorkspace(rawProjects, rawLegacy);
}

export function readAgentGlobalWorkspace(globalState: AgentToolStateScope): KanbanWorkspaceState {
  const rawProjects = globalState.get(PROJECTS_KV_KEY);
  const rawLegacy = rawProjects === undefined ? globalState.get(BOARD_KV_KEY) : undefined;
  return normalizeWorkspace(rawProjects, rawLegacy);
}

function publishWorkspaceUpdate(ctx: PluginServerContext, state: KanbanWorkspaceState): void {
  ctx.events?.publish('plugin.kv.updated', {
    scope: BOARD_KV_SCOPE,
    key: PROJECTS_KV_KEY,
    value: state,
  });
}

export function mutateGlobalWorkspace<T>(
  ctx: PluginServerContext,
  mutator: (state: KanbanWorkspaceState) => KanbanResult<T & { readonly state: KanbanWorkspaceState }>,
): KanbanResult<T & { readonly state: KanbanWorkspaceState }> {
  const result = ctx.scopedDb.transaction(() => {
    const rawProjects = ctx.scopedDb.get(PROJECTS_KV_KEY, BOARD_KV_SCOPE);
    const rawLegacy = rawProjects === undefined ? ctx.scopedDb.get(BOARD_KV_KEY, BOARD_KV_SCOPE) : undefined;
    const current = normalizeWorkspace(rawProjects, rawLegacy);
    const next = mutator(current);
    if (!next.ok) return next;
    ctx.scopedDb.set(PROJECTS_KV_KEY, next.value.state, BOARD_KV_SCOPE);
    return next;
  });
  if (result.ok) {
    publishWorkspaceUpdate(ctx, result.value.state);
  }
  return result;
}

function applyProjectBoardMutation<T>(
  state: KanbanWorkspaceState,
  projectId: string | undefined,
  mutator: (board: KanbanBoard, project: KanbanProject) => KanbanResult<T & { readonly board: KanbanBoard }>,
  taskIdHint?: string,
): KanbanResult<
  T & { readonly state: KanbanWorkspaceState; readonly project: KanbanProject; readonly board: KanbanBoard }
> {
  const resolved =
    taskIdHint !== undefined
      ? resolveProjectForTask(state, taskIdHint, projectId)
      : resolveProject(state, projectId);
  if (!resolved.ok) return resolved;
  const next = mutator(resolved.value.board, resolved.value);
  if (!next.ok) return next;
  const nextState = replaceProjectBoard(state, resolved.value.id, next.value.board);
  const nextProject =
    nextState.projects.find((project) => project.id === resolved.value.id) ?? resolved.value;
  return {
    ok: true,
    value: {
      ...next.value,
      state: nextState,
      project: nextProject,
      board: next.value.board,
    },
  };
}

export function mutateGlobalProjectBoard<T>(
  ctx: PluginServerContext,
  projectId: string | undefined,
  mutator: (board: KanbanBoard, project: KanbanProject) => KanbanResult<T & { readonly board: KanbanBoard }>,
  taskIdHint?: string,
): KanbanResult<
  T & { readonly state: KanbanWorkspaceState; readonly project: KanbanProject; readonly board: KanbanBoard }
> {
  return mutateGlobalWorkspace(ctx, (state) =>
    applyProjectBoardMutation(state, projectId, mutator, taskIdHint),
  );
}

export function mutateAgentGlobalWorkspace<T>(
  globalState: AgentToolStateScope,
  mutator: (state: KanbanWorkspaceState) => KanbanResult<T & { readonly state: KanbanWorkspaceState }>,
): KanbanResult<T & { readonly state: KanbanWorkspaceState }> {
  const current = readAgentGlobalWorkspace(globalState);
  const next = mutator(current);
  if (!next.ok) return next;
  // Dispatcher emits `plugin.kv.updated` SSE automatically on state.global.set.
  globalState.set(PROJECTS_KV_KEY, next.value.state);
  return next;
}

export function mutateAgentGlobalProjectBoard<T>(
  globalState: AgentToolStateScope,
  projectId: string | undefined,
  mutator: (board: KanbanBoard, project: KanbanProject) => KanbanResult<T & { readonly board: KanbanBoard }>,
  taskIdHint?: string,
): KanbanResult<
  T & { readonly state: KanbanWorkspaceState; readonly project: KanbanProject; readonly board: KanbanBoard }
> {
  return mutateAgentGlobalWorkspace(globalState, (state) =>
    applyProjectBoardMutation(state, projectId, mutator, taskIdHint),
  );
}
