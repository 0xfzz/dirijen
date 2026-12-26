/**
 * Pure multi-project Kanban workspace state engine.
 *
 * Each project owns an independent global board (columns, tasks, revision,
 * and `<KEY>-N` task IDs) stored together in `scope = 'global'`,
 * `key = 'projects'`, with seamless one-time migration from legacy `key = 'board'`.
 */
import { buildBoardView, createDefaultBoard, type KanbanResult, normalizeBoard } from './domain.ts';
import {
  COLUMN_ID_RE,
  deriveProjectKey,
  isRecord,
  KANBAN_LIMITS,
  type KanbanFilter,
  type KanbanProject,
  type KanbanProjectBoardView,
  type KanbanProjectSummary,
  type KanbanWorkspaceState,
  PROJECT_KEY_RE,
  PROJECTS_SCHEMA_VERSION,
  slugifyColumnId,
} from './shared.ts';

const ok = <T>(value: T): KanbanResult<T> => ({ ok: true, value });
const fail = <T>(
  code: Extract<KanbanResult<never>, { ok: false }>['code'],
  message: string,
): KanbanResult<T> => ({ ok: false, code, message });

function trimTo(raw: string, maxLen: number): string {
  return raw.trim().slice(0, maxLen);
}

export function createDefaultProject(now = Date.now(), legacyBoard?: unknown): KanbanProject {
  return {
    id: 'default',
    name: 'Default',
    key: 'KB',
    description: 'Default global project board',
    board: legacyBoard !== undefined ? normalizeBoard(legacyBoard, now) : createDefaultBoard(now),
    createdAt: now,
    updatedAt: now,
  };
}

export function createDefaultWorkspace(now = Date.now(), legacyBoard?: unknown): KanbanWorkspaceState {
  const project = createDefaultProject(now, legacyBoard);
  return {
    version: PROJECTS_SCHEMA_VERSION,
    activeProjectId: project.id,
    projects: [project],
    updatedAt: now,
  };
}

function normalizeProject(raw: unknown, now: number): KanbanProject | undefined {
  if (!isRecord(raw)) return undefined;
  const id = typeof raw['id'] === 'string' ? raw['id'].trim() : '';
  if (!COLUMN_ID_RE.test(id)) return undefined;
  const name = typeof raw['name'] === 'string' ? trimTo(raw['name'], KANBAN_LIMITS.maxProjectNameLength) : '';
  if (name === '') return undefined;
  const rawKey = typeof raw['key'] === 'string' ? raw['key'].trim().toUpperCase() : '';
  const key = PROJECT_KEY_RE.test(rawKey) ? rawKey : deriveProjectKey(name);
  const description =
    typeof raw['description'] === 'string' && raw['description'].trim() !== ''
      ? trimTo(raw['description'], KANBAN_LIMITS.maxProjectDescriptionLength)
      : undefined;
  const board = normalizeBoard(raw['board'], now);
  const createdAt =
    typeof raw['createdAt'] === 'number' && Number.isFinite(raw['createdAt']) ? raw['createdAt'] : now;
  const updatedAt =
    typeof raw['updatedAt'] === 'number' && Number.isFinite(raw['updatedAt'])
      ? raw['updatedAt']
      : board.updatedAt;
  return {
    id,
    name,
    key,
    ...(description !== undefined ? { description } : {}),
    board,
    createdAt,
    updatedAt,
  };
}

function normalizeProjectList(raw: unknown, now: number): KanbanProject[] {
  const projects: KanbanProject[] = [];
  if (!Array.isArray(raw)) return projects;
  const seenIds = new Set<string>();
  for (const candidate of raw) {
    const project = normalizeProject(candidate, now);
    if (project === undefined || seenIds.has(project.id)) continue;
    seenIds.add(project.id);
    const key = projects.some((entry) => entry.key === project.key)
      ? uniqueProjectKey(projects, project.key)
      : project.key;
    projects.push(key === project.key ? project : { ...project, key });
    if (projects.length >= KANBAN_LIMITS.maxProjects) break;
  }
  return projects;
}

/** Defensively decode multi-project KV state, migrating legacy single-board KV if needed. */
export function normalizeWorkspace(
  rawProjects: unknown,
  rawLegacyBoard?: unknown,
  now = Date.now(),
): KanbanWorkspaceState {
  if (!isRecord(rawProjects)) {
    return createDefaultWorkspace(now, rawLegacyBoard);
  }
  const projects = normalizeProjectList(rawProjects['projects'], now);
  if (projects.length === 0) {
    return createDefaultWorkspace(now, rawLegacyBoard);
  }
  const rawActive = typeof rawProjects['activeProjectId'] === 'string' ? rawProjects['activeProjectId'] : '';
  const activeProjectId = projects.some((p) => p.id === rawActive)
    ? rawActive
    : (projects[0]?.id ?? 'default');
  const updatedAt =
    typeof rawProjects['updatedAt'] === 'number' && Number.isFinite(rawProjects['updatedAt'])
      ? rawProjects['updatedAt']
      : now;
  return {
    version: PROJECTS_SCHEMA_VERSION,
    activeProjectId,
    projects,
    updatedAt,
  };
}

export function summarizeProject(project: KanbanProject, activeProjectId: string): KanbanProjectSummary {
  let archivedCount = 0;
  for (const task of project.board.tasks) {
    if (task.archived) archivedCount += 1;
  }
  return {
    id: project.id,
    name: project.name,
    key: project.key,
    ...(project.description !== undefined ? { description: project.description } : {}),
    taskCount: project.board.tasks.length - archivedCount,
    archivedCount,
    columnCount: project.board.columns.length,
    revision: project.board.revision,
    isDefault: project.id === activeProjectId,
    updatedAt: project.updatedAt,
  };
}

export function listProjectSummaries(state: KanbanWorkspaceState): readonly KanbanProjectSummary[] {
  return state.projects.map((project) => summarizeProject(project, state.activeProjectId));
}

export function resolveProject(
  state: KanbanWorkspaceState,
  requestedProjectId?: string,
): KanbanResult<KanbanProject> {
  const id = requestedProjectId?.trim();
  if (id === undefined || id === '') {
    const active = state.projects.find((p) => p.id === state.activeProjectId) ?? state.projects[0];
    return active !== undefined ? ok(active) : fail('NOT_FOUND', 'no Kanban projects exist');
  }
  const found = state.projects.find((p) => p.id === id || p.key.toLowerCase() === id.toLowerCase());
  return found !== undefined ? ok(found) : fail('NOT_FOUND', `unknown project '${id}'`);
}

export function resolveProjectForTask(
  state: KanbanWorkspaceState,
  taskId: string,
  requestedProjectId?: string,
): KanbanResult<KanbanProject> {
  if (requestedProjectId !== undefined && requestedProjectId.trim() !== '') {
    return resolveProject(state, requestedProjectId);
  }
  const byTask = state.projects.find((project) => project.board.tasks.some((task) => task.id === taskId));
  if (byTask !== undefined) return ok(byTask);
  return resolveProject(state);
}

export function buildProjectBoardView(
  state: KanbanWorkspaceState,
  project: KanbanProject,
  filter: KanbanFilter = {},
): KanbanProjectBoardView {
  const view = buildBoardView(project.board, filter);
  return {
    ...view,
    project: summarizeProject(project, state.activeProjectId),
    projects: listProjectSummaries(state),
  };
}

export interface CreateProjectInput {
  readonly name: string;
  readonly id?: string | undefined;
  readonly key?: string | undefined;
  readonly description?: string | undefined;
  readonly setDefault?: boolean | undefined;
}

function uniqueProjectId(state: KanbanWorkspaceState, baseId: string): string {
  const normalized = baseId === '' ? 'project' : baseId;
  if (!state.projects.some((p) => p.id === normalized)) return normalized;
  let n = 2;
  while (state.projects.some((p) => p.id === `${normalized}-${n}`)) n += 1;
  return `${normalized}-${n}`;
}

function uniqueProjectKey(existing: readonly { readonly key: string }[], baseKey: string): string {
  if (!existing.some((p) => p.key === baseKey)) return baseKey;
  let n = 2;
  while (n < 100) {
    const candidate = `${baseKey.slice(0, KANBAN_LIMITS.maxProjectKeyLength - String(n).length)}${n}`;
    if (!existing.some((p) => p.key === candidate)) return candidate;
    n += 1;
  }
  return baseKey;
}

export function createProject(
  state: KanbanWorkspaceState,
  input: CreateProjectInput,
  now = Date.now(),
): KanbanResult<{ readonly state: KanbanWorkspaceState; readonly project: KanbanProject }> {
  if (state.projects.length >= KANBAN_LIMITS.maxProjects) {
    return fail('LIMIT_EXCEEDED', `maximum of ${KANBAN_LIMITS.maxProjects} projects reached`);
  }
  const name = trimTo(input.name, KANBAN_LIMITS.maxProjectNameLength);
  if (name === '') return fail('INVALID_INPUT', 'project name must be non-empty');

  const rawId = input.id !== undefined ? slugifyColumnId(input.id) : slugifyColumnId(name);
  const id =
    input.id !== undefined && input.id.trim() !== '' ? rawId : uniqueProjectId(state, rawId || 'project');
  if (!COLUMN_ID_RE.test(id)) {
    return fail('INVALID_INPUT', `project id '${id}' must match ${COLUMN_ID_RE.source}`);
  }
  if (state.projects.some((p) => p.id === id)) {
    return fail('CONFLICT', `project '${id}' already exists`);
  }

  let key: string;
  if (input.key !== undefined && input.key.trim() !== '') {
    const normalizedKey = input.key.trim().toUpperCase();
    if (!PROJECT_KEY_RE.test(normalizedKey)) {
      return fail('INVALID_INPUT', 'project key must be 2–8 uppercase letters/digits starting with a letter');
    }
    if (state.projects.some((p) => p.key === normalizedKey)) {
      return fail('CONFLICT', `project key '${normalizedKey}' is already in use`);
    }
    key = normalizedKey;
  } else {
    key = uniqueProjectKey(state.projects, deriveProjectKey(name));
  }

  const description =
    input.description !== undefined && input.description.trim() !== ''
      ? trimTo(input.description, KANBAN_LIMITS.maxProjectDescriptionLength)
      : undefined;

  const project: KanbanProject = {
    id,
    name,
    key,
    ...(description !== undefined ? { description } : {}),
    board: createDefaultBoard(now),
    createdAt: now,
    updatedAt: now,
  };

  return ok({
    state: {
      ...state,
      activeProjectId: input.setDefault === true ? project.id : state.activeProjectId,
      projects: [...state.projects, project],
      updatedAt: now,
    },
    project,
  });
}

export interface UpdateProjectPatch {
  readonly name?: string | undefined;
  readonly description?: string | null | undefined;
  readonly setDefault?: boolean | undefined;
}

export function updateProject(
  state: KanbanWorkspaceState,
  projectId: string,
  patch: UpdateProjectPatch,
  now = Date.now(),
): KanbanResult<{ readonly state: KanbanWorkspaceState; readonly project: KanbanProject }> {
  const idx = state.projects.findIndex((p) => p.id === projectId);
  if (idx < 0) return fail('NOT_FOUND', `unknown project '${projectId}'`);
  const existing = state.projects[idx];
  if (existing === undefined) return fail('NOT_FOUND', `unknown project '${projectId}'`);

  let name = existing.name;
  if (patch.name !== undefined) {
    name = trimTo(patch.name, KANBAN_LIMITS.maxProjectNameLength);
    if (name === '') return fail('INVALID_INPUT', 'project name must be non-empty');
  }

  let description = existing.description;
  if (patch.description === null) {
    description = undefined;
  } else if (patch.description !== undefined) {
    const trimmed = trimTo(patch.description, KANBAN_LIMITS.maxProjectDescriptionLength);
    description = trimmed === '' ? undefined : trimmed;
  }

  const updated: KanbanProject = {
    id: existing.id,
    name,
    key: existing.key,
    ...(description !== undefined ? { description } : {}),
    board: existing.board,
    createdAt: existing.createdAt,
    updatedAt: now,
  };

  const nextProjects = [...state.projects];
  nextProjects[idx] = updated;

  return ok({
    state: {
      ...state,
      activeProjectId: patch.setDefault === true ? updated.id : state.activeProjectId,
      projects: nextProjects,
      updatedAt: now,
    },
    project: updated,
  });
}

export function deleteProject(
  state: KanbanWorkspaceState,
  projectId: string,
  now = Date.now(),
): KanbanResult<{ readonly state: KanbanWorkspaceState; readonly deletedId: string }> {
  if (!state.projects.some((p) => p.id === projectId)) {
    return fail('NOT_FOUND', `unknown project '${projectId}'`);
  }
  if (state.projects.length <= 1) {
    return fail('CONFLICT', 'cannot delete the last remaining project');
  }
  const nextProjects = state.projects.filter((p) => p.id !== projectId);
  const nextActiveId =
    state.activeProjectId === projectId ? (nextProjects[0]?.id ?? 'default') : state.activeProjectId;
  return ok({
    state: {
      ...state,
      activeProjectId: nextActiveId,
      projects: nextProjects,
      updatedAt: now,
    },
    deletedId: projectId,
  });
}

export function replaceProjectBoard(
  state: KanbanWorkspaceState,
  projectId: string,
  nextBoard: KanbanProject['board'],
  now = Date.now(),
): KanbanWorkspaceState {
  return {
    ...state,
    projects: state.projects.map((project) =>
      project.id === projectId ? { ...project, board: nextBoard, updatedAt: now } : project,
    ),
    updatedAt: now,
  };
}
