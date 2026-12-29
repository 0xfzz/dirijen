/**
 * `agent:tools` registration for project-based `plugins/kanban`.
 *
 * Exposes project management (`project_list`, `project_create`, `project_update`,
 * `project_delete`), read-only inspection (`board_get`, `task_get`), and task /
 * column mutations over the shared global multi-project store.
 */
import type { PluginServerContext } from '@dirijen/web-sdk/server';
import {
  createTask,
  deleteColumn,
  deleteTask,
  type KanbanErrorCode,
  moveTask,
  resolveDefaultColumnId,
  updateTask,
  upsertColumn,
} from './domain.ts';
import {
  buildProjectBoardView,
  createProject,
  deleteProject,
  listProjectSummaries,
  resolveProject,
  resolveProjectForTask,
  summarizeProject,
  updateProject,
} from './projects.ts';
import {
  isKanbanColumnTone,
  isKanbanPriority,
  isRecord,
  KANBAN_COLUMN_TONES,
  KANBAN_PRIORITIES,
  type KanbanActor,
  type KanbanFilter,
  normalizeSettings,
} from './shared.ts';
import {
  mutateAgentGlobalProjectBoard,
  mutateAgentGlobalWorkspace,
  readAgentGlobalWorkspace,
} from './store.ts';

const KANBAN_AGENT_GUIDE = [
  '# Global Project-Based Kanban (`kanban`)',
  '',
  'A host-wide, non-session-oriented multi-project Kanban workspace shared between the human (in `/kanban` or the right sidebar panel) and coding agents across all sessions.',
  '',
  '- **Projects:** Call `project_list` to discover available projects (`id`, `name`, `key`). Each project has its own independent columns, tasks, revision counter, and `<KEY>-N` task IDs.',
  '- **Default project:** Omitting `projectId` targets the active/default project (or automatically resolves the owning project when `taskId` matches an existing task like `WEB-3`).',
  '- **Scope:** All data lives in `global` KV storage — closing or deleting a session never deletes projects or tasks.',
  '- **Concurrency:** Pass `expectedRevision` from `board_get` on mutations to fail safely with `VERSION_CONFLICT` if the human or another agent edited that project concurrently.',
  '- **Workflow:** Call `project_list` / `board_get` first, move a task to `in-progress` when starting work, update notes as needed, and move it to `review` or `done` when finished. Use `task_delete` (never `task_move` or `archived`) when asked to permanently delete/remove a task.',
  '',
  '## Tools',
  '- `project_list` (read-only): list all projects with ids, keys, counts, and revisions.',
  '- `project_create`: create a new project with its own Kanban board.',
  '- `project_update`: rename, edit description, or set default project.',
  '- `project_delete`: delete a project (cannot delete the last remaining project).',
  '- `board_get` (read-only): read a project board (columns, WIP status, revision, filtered tasks).',
  '- `task_get` (read-only): fetch one task by `taskId` (searches all projects when `projectId` is omitted).',
  '- `task_create`: create a task in a project (`<KEY>-N`).',
  '- `task_update`: edit title, description, priority, labels, assignee, or archived status.',
  '- `task_move`: move a task to another column or reorder within its column.',
  '- `task_delete`: permanently delete a task.',
  '- `column_upsert`: create, rename, reorder, or change tone/WIP limit of a column in a project.',
  '- `column_delete`: remove a column in a project (migrates existing tasks to `moveTasksTo`).',
].join('\n');

class KanbanToolError extends Error {
  readonly code: KanbanErrorCode;
  constructor(code: KanbanErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

function unwrap<T>(
  result:
    | { readonly ok: true; readonly value: T }
    | { readonly ok: false; readonly code: KanbanErrorCode; readonly message: string },
): T {
  if (!result.ok) throw new KanbanToolError(result.code, result.message);
  return result.value;
}

function agentActor(sessionId: string): KanbanActor {
  return { kind: 'agent', sessionId, label: 'Agent' };
}

function optionalString(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === 'string' ? value : undefined;
}

function optionalInt(record: Record<string, unknown>, key: string): number | undefined {
  const value = record[key];
  return typeof value === 'number' && Number.isInteger(value) ? value : undefined;
}

function filterFromArgs(raw: unknown): KanbanFilter {
  if (!isRecord(raw)) return {};
  const priorityRaw = raw['priority'];
  return {
    columnId: optionalString(raw, 'columnId'),
    priority: isKanbanPriority(priorityRaw) ? priorityRaw : undefined,
    label: optionalString(raw, 'label'),
    assignee: optionalString(raw, 'assignee'),
    query: optionalString(raw, 'query'),
    includeArchived: raw['includeArchived'] === true,
  };
}

function registerProjectTools(ctx: PluginServerContext): void {
  ctx.agentTools.registerTool(
    {
      name: 'project_list',
      description: 'List all global Kanban projects with ids, keys, task counts, and default flag.',
      readOnly: true,
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        properties: {},
      },
    },
    (_args, call) => {
      const state = readAgentGlobalWorkspace(call.state.global);
      return {
        activeProjectId: state.activeProjectId,
        projects: listProjectSummaries(state),
      };
    },
  );

  ctx.agentTools.registerTool(
    {
      name: 'project_create',
      destructive: false,
      description: 'Create a new global Kanban project with its own board.',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['name'],
        properties: {
          name: { type: 'string', minLength: 1, maxLength: 60 },
          key: {
            type: 'string',
            minLength: 2,
            maxLength: 8,
            description: 'Short uppercase task prefix (e.g. WEB).',
          },
          description: { type: 'string', maxLength: 240 },
          setDefault: { type: 'boolean', description: 'Make this the default project.' },
        },
      },
    },
    (args, call) => {
      const record = isRecord(args) ? args : {};
      const result = unwrap(
        mutateAgentGlobalWorkspace(call.state.global, (state) =>
          createProject(state, {
            name: optionalString(record, 'name') ?? '',
            key: optionalString(record, 'key'),
            description: optionalString(record, 'description'),
            setDefault: record['setDefault'] === true,
          }),
        ),
      );
      return {
        activeProjectId: result.state.activeProjectId,
        project: summarizeProject(result.project, result.state.activeProjectId),
        projects: listProjectSummaries(result.state),
      };
    },
  );

  ctx.agentTools.registerTool(
    {
      name: 'project_update',
      description: 'Update a global Kanban project name, description, or default flag.',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['projectId'],
        properties: {
          projectId: { type: 'string', minLength: 1 },
          name: { type: 'string', minLength: 1, maxLength: 60 },
          description: { type: ['string', 'null'], maxLength: 240 },
          setDefault: { type: 'boolean' },
        },
      },
    },
    (args, call) => {
      const record = isRecord(args) ? args : {};
      const projectId = optionalString(record, 'projectId')?.trim() ?? '';
      const rawDesc = record['description'];
      const description = rawDesc === null ? null : typeof rawDesc === 'string' ? rawDesc : undefined;
      const result = unwrap(
        mutateAgentGlobalWorkspace(call.state.global, (state) =>
          updateProject(state, projectId, {
            name: optionalString(record, 'name'),
            description,
            setDefault: typeof record['setDefault'] === 'boolean' ? record['setDefault'] : undefined,
          }),
        ),
      );
      return {
        activeProjectId: result.state.activeProjectId,
        project: summarizeProject(result.project, result.state.activeProjectId),
        projects: listProjectSummaries(result.state),
      };
    },
  );

  ctx.agentTools.registerTool(
    {
      name: 'project_delete',
      description: 'Delete a global Kanban project and all tasks inside it (cannot delete the last project).',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['projectId'],
        properties: {
          projectId: { type: 'string', minLength: 1 },
        },
      },
    },
    (args, call) => {
      const record = isRecord(args) ? args : {};
      const projectId = optionalString(record, 'projectId')?.trim() ?? '';
      const result = unwrap(
        mutateAgentGlobalWorkspace(call.state.global, (state) => deleteProject(state, projectId)),
      );
      return {
        activeProjectId: result.state.activeProjectId,
        deletedId: result.deletedId,
        projects: listProjectSummaries(result.state),
      };
    },
  );
}

function registerBoardReadTools(ctx: PluginServerContext): void {
  ctx.agentTools.registerTool(
    {
      name: 'board_get',
      description: 'Read a global Kanban project board (columns, WIP status, revision, filtered tasks).',
      readOnly: true,
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          projectId: { type: 'string', description: 'Project id or key (defaults to active project).' },
          columnId: { type: 'string', description: 'Filter by column id.' },
          priority: { type: 'string', enum: KANBAN_PRIORITIES, description: 'Filter by priority.' },
          label: { type: 'string', description: 'Filter by label (case-insensitive).' },
          assignee: { type: 'string', description: 'Filter by assignee (case-insensitive).' },
          query: { type: 'string', description: 'Substring search over id, title, description, labels.' },
          includeArchived: { type: 'boolean', description: 'Include archived tasks (default false).' },
        },
      },
    },
    (args, call) => {
      const record = isRecord(args) ? args : {};
      const state = readAgentGlobalWorkspace(call.state.global);
      const project = unwrap(resolveProject(state, optionalString(record, 'projectId')));
      const filter = filterFromArgs(args);
      const settings = normalizeSettings(call.settings);
      return buildProjectBoardView(state, project, {
        ...filter,
        ...(isRecord(args) && args['includeArchived'] !== undefined
          ? {}
          : { includeArchived: settings.showArchivedByDefault }),
      });
    },
  );

  ctx.agentTools.registerTool(
    {
      name: 'task_get',
      description: 'Read one Kanban task by id (e.g. "KB-1" or "WEB-3"); auto-finds its project.',
      readOnly: true,
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['taskId'],
        properties: {
          projectId: { type: 'string', description: 'Optional project id or key.' },
          taskId: { type: 'string', minLength: 1, description: 'Task id such as KB-1 or WEB-3.' },
        },
      },
    },
    (args, call) => {
      const record = isRecord(args) ? args : {};
      const taskId = optionalString(record, 'taskId')?.trim() ?? '';
      const state = readAgentGlobalWorkspace(call.state.global);
      const project = unwrap(resolveProjectForTask(state, taskId, optionalString(record, 'projectId')));
      const task = project.board.tasks.find((candidate) => candidate.id === taskId);
      if (task === undefined) throw new KanbanToolError('NOT_FOUND', `unknown task '${taskId}'`);
      return {
        projectId: project.id,
        project: summarizeProject(project, state.activeProjectId),
        revision: project.board.revision,
        task,
      };
    },
  );
}

function registerTaskWriteTools(ctx: PluginServerContext): void {
  ctx.agentTools.registerTool(
    {
      name: 'task_create',
      destructive: false,
      description: 'Create a new task in a global Kanban project.',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['title'],
        properties: {
          projectId: { type: 'string', description: 'Project id or key (defaults to active project).' },
          title: { type: 'string', minLength: 1, maxLength: 200 },
          description: { type: 'string', maxLength: 8000 },
          columnId: {
            type: 'string',
            description: 'Target column id (defaults to configured default or first existing column).',
          },
          priority: { type: 'string', enum: KANBAN_PRIORITIES },
          labels: { type: 'array', items: { type: 'string' }, maxItems: 10 },
          assignee: { type: 'string', maxLength: 64 },
          index: { type: 'integer', minimum: 0, description: 'Zero-based insertion index in the column.' },
          expectedRevision: { type: 'integer', minimum: 0 },
        },
      },
    },
    (args, call) => {
      const record = isRecord(args) ? args : {};
      const settings = normalizeSettings(call.settings);
      const priorityRaw = record['priority'];
      const labels = Array.isArray(record['labels'])
        ? record['labels'].filter((item): item is string => typeof item === 'string')
        : undefined;
      const result = unwrap(
        mutateAgentGlobalProjectBoard(
          call.state.global,
          optionalString(record, 'projectId'),
          (board, project) =>
            createTask(
              board,
              {
                title: optionalString(record, 'title') ?? '',
                description: optionalString(record, 'description'),
                columnId:
                  optionalString(record, 'columnId') ??
                  resolveDefaultColumnId(board, settings.defaultColumnId),
                priority: isKanbanPriority(priorityRaw) ? priorityRaw : undefined,
                labels,
                assignee: optionalString(record, 'assignee'),
                index: optionalInt(record, 'index'),
                expectedRevision: optionalInt(record, 'expectedRevision'),
              },
              agentActor(call.sessionId),
              Date.now(),
              project.key,
            ),
        ),
      );
      return { projectId: result.project.id, revision: result.board.revision, task: result.task };
    },
  );

  ctx.agentTools.registerTool(
    {
      name: 'task_update',
      description: 'Update fields on an existing Kanban task.',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['taskId'],
        properties: {
          projectId: { type: 'string', description: 'Optional project id or key.' },
          taskId: { type: 'string', minLength: 1 },
          title: { type: 'string', minLength: 1, maxLength: 200 },
          description: { type: 'string', maxLength: 8000 },
          priority: { type: 'string', enum: KANBAN_PRIORITIES },
          labels: { type: 'array', items: { type: 'string' }, maxItems: 10 },
          assignee: { type: ['string', 'null'], maxLength: 64 },
          archived: { type: 'boolean' },
          expectedRevision: { type: 'integer', minimum: 0 },
        },
      },
    },
    (args, call) => {
      const record = isRecord(args) ? args : {};
      const taskId = optionalString(record, 'taskId')?.trim() ?? '';
      const priorityRaw = record['priority'];
      const labels = Array.isArray(record['labels'])
        ? record['labels'].filter((item): item is string => typeof item === 'string')
        : undefined;
      const rawAssignee = record['assignee'];
      const assignee =
        rawAssignee === null ? null : typeof rawAssignee === 'string' ? rawAssignee : undefined;
      const archived = typeof record['archived'] === 'boolean' ? record['archived'] : undefined;
      const result = unwrap(
        mutateAgentGlobalProjectBoard(
          call.state.global,
          optionalString(record, 'projectId'),
          (board) =>
            updateTask(
              board,
              taskId,
              {
                title: optionalString(record, 'title'),
                description: optionalString(record, 'description'),
                priority: isKanbanPriority(priorityRaw) ? priorityRaw : undefined,
                labels,
                assignee,
                archived,
                expectedRevision: optionalInt(record, 'expectedRevision'),
              },
              agentActor(call.sessionId),
            ),
          taskId,
        ),
      );
      return { projectId: result.project.id, revision: result.board.revision, task: result.task };
    },
  );
}

function registerTaskMoveDeleteTools(ctx: PluginServerContext): void {
  ctx.agentTools.registerTool(
    {
      name: 'task_move',
      destructive: false,
      description: 'Move a Kanban task to a target column and optional index.',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['taskId', 'columnId'],
        properties: {
          projectId: { type: 'string', description: 'Optional project id or key.' },
          taskId: { type: 'string', minLength: 1 },
          columnId: { type: 'string', minLength: 1 },
          index: { type: 'integer', minimum: 0 },
          expectedRevision: { type: 'integer', minimum: 0 },
        },
      },
    },
    (args, call) => {
      const record = isRecord(args) ? args : {};
      const taskId = optionalString(record, 'taskId')?.trim() ?? '';
      const result = unwrap(
        mutateAgentGlobalProjectBoard(
          call.state.global,
          optionalString(record, 'projectId'),
          (board) =>
            moveTask(
              board,
              {
                taskId,
                columnId: optionalString(record, 'columnId')?.trim() ?? '',
                index: optionalInt(record, 'index'),
                expectedRevision: optionalInt(record, 'expectedRevision'),
              },
              agentActor(call.sessionId),
            ),
          taskId,
        ),
      );
      return { projectId: result.project.id, revision: result.board.revision, task: result.task };
    },
  );

  ctx.agentTools.registerTool(
    {
      name: 'task_delete',
      description: 'Permanently delete a Kanban task by id.',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['taskId'],
        properties: {
          projectId: { type: 'string', description: 'Optional project id or key.' },
          taskId: { type: 'string', minLength: 1 },
          expectedRevision: { type: 'integer', minimum: 0 },
        },
      },
    },
    (args, call) => {
      const record = isRecord(args) ? args : {};
      const taskId = optionalString(record, 'taskId')?.trim() ?? '';
      const result = unwrap(
        mutateAgentGlobalProjectBoard(
          call.state.global,
          optionalString(record, 'projectId'),
          (board) => deleteTask(board, taskId, optionalInt(record, 'expectedRevision')),
          taskId,
        ),
      );
      return { projectId: result.project.id, revision: result.board.revision, deletedId: result.deletedId };
    },
  );
}

function registerColumnTools(ctx: PluginServerContext): void {
  ctx.agentTools.registerTool(
    {
      name: 'column_upsert',
      description: 'Create or update a column (title, tone, wipLimit, position) in a project.',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'title'],
        properties: {
          projectId: { type: 'string', description: 'Project id or key (defaults to active project).' },
          id: { type: 'string', minLength: 1, maxLength: 48 },
          title: { type: 'string', minLength: 1, maxLength: 60 },
          tone: { type: 'string', enum: KANBAN_COLUMN_TONES },
          wipLimit: { type: ['integer', 'null'], minimum: 1, maximum: 999 },
          index: { type: 'integer', minimum: 0 },
          expectedRevision: { type: 'integer', minimum: 0 },
        },
      },
    },
    (args, call) => {
      const record = isRecord(args) ? args : {};
      const rawTone = record['tone'];
      const rawWip = record['wipLimit'];
      const wipLimit =
        rawWip === null ? null : typeof rawWip === 'number' && Number.isInteger(rawWip) ? rawWip : undefined;
      const result = unwrap(
        mutateAgentGlobalProjectBoard(call.state.global, optionalString(record, 'projectId'), (board) =>
          upsertColumn(board, {
            id: optionalString(record, 'id') ?? '',
            title: optionalString(record, 'title') ?? '',
            tone: isKanbanColumnTone(rawTone) ? rawTone : undefined,
            wipLimit,
            index: optionalInt(record, 'index'),
            expectedRevision: optionalInt(record, 'expectedRevision'),
          }),
        ),
      );
      return { projectId: result.project.id, revision: result.board.revision, column: result.column };
    },
  );

  ctx.agentTools.registerTool(
    {
      name: 'column_delete',
      description: 'Delete a column in a project; migrates any tasks in it to moveTasksTo.',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['columnId'],
        properties: {
          projectId: { type: 'string', description: 'Project id or key (defaults to active project).' },
          columnId: { type: 'string', minLength: 1 },
          moveTasksTo: { type: 'string', minLength: 1 },
          expectedRevision: { type: 'integer', minimum: 0 },
        },
      },
    },
    (args, call) => {
      const record = isRecord(args) ? args : {};
      const result = unwrap(
        mutateAgentGlobalProjectBoard(call.state.global, optionalString(record, 'projectId'), (board) =>
          deleteColumn(
            board,
            optionalString(record, 'columnId')?.trim() ?? '',
            optionalString(record, 'moveTasksTo'),
            optionalInt(record, 'expectedRevision'),
          ),
        ),
      );
      return {
        projectId: result.project.id,
        revision: result.board.revision,
        deletedId: result.deletedId,
        movedTasks: result.movedTasks,
      };
    },
  );
}

export function registerKanbanAgentTools(ctx: PluginServerContext): void {
  ctx.agentTools.registerGuide(KANBAN_AGENT_GUIDE, {
    title: 'Global Project-Based Kanban',
    summary: 'Project-based global Kanban boards shared between human and agents across all sessions.',
    description: 'Manage projects, read boards, and create/update/move/delete tasks and columns.',
  });

  registerProjectTools(ctx);
  registerBoardReadTools(ctx);
  registerTaskWriteTools(ctx);
  registerTaskMoveDeleteTools(ctx);
  registerColumnTools(ctx);
}
