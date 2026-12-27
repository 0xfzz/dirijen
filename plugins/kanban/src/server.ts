/**
 * Server entrypoint for project-based `plugins/kanban`.
 *
 * Mounts human-facing routes under `/api/plugins/kanban/*` and registers the
 * matching `agent:tools` surface over the shared global multi-project store.
 */
import {
  createPluginApp,
  HttpError,
  mountPluginRoutes,
  type PluginServerContext,
  parseJsonBody,
  v,
} from '@dirijen/web-sdk/server';
import {
  createTask,
  deleteColumn,
  deleteTask,
  type KanbanErrorCode,
  type KanbanResult,
  moveTask,
  resolveDefaultColumnId,
  restoreDefaultColumns,
  updateTask,
  upsertColumn,
} from './domain.ts';
import {
  buildProjectBoardView,
  createProject,
  deleteProject,
  listProjectSummaries,
  resolveProject,
  summarizeProject,
  updateProject,
} from './projects.ts';
import { registerKanbanAgentTools } from './server-tools.ts';
import {
  KANBAN_COLUMN_TONES,
  KANBAN_PRIORITIES,
  type KanbanActor,
  type KanbanColumnTone,
  type KanbanFilter,
  type KanbanPriority,
  normalizeSettings,
  PLUGIN_ID,
} from './shared.ts';
import { mutateGlobalProjectBoard, mutateGlobalWorkspace, readGlobalWorkspace } from './store.ts';

const HUMAN_ACTOR: KanbanActor = { kind: 'human', label: 'You' };

const prioritySchema = v.picklist([...KANBAN_PRIORITIES]);
const toneSchema = v.picklist([...KANBAN_COLUMN_TONES]);

const createProjectSchema = v.object({
  name: v.string(),
  id: v.optional(v.string()),
  key: v.optional(v.string()),
  description: v.optional(v.string()),
  setDefault: v.optional(v.boolean()),
});

const updateProjectSchema = v.object({
  name: v.optional(v.string()),
  description: v.optional(v.nullable(v.string())),
  setDefault: v.optional(v.boolean()),
});

const createTaskSchema = v.object({
  projectId: v.optional(v.string()),
  title: v.string(),
  description: v.optional(v.string()),
  columnId: v.optional(v.string()),
  priority: v.optional(prioritySchema),
  labels: v.optional(v.array(v.string())),
  assignee: v.optional(v.string()),
  index: v.optional(v.number()),
  expectedRevision: v.optional(v.number()),
});

const updateTaskSchema = v.object({
  projectId: v.optional(v.string()),
  title: v.optional(v.string()),
  description: v.optional(v.string()),
  priority: v.optional(prioritySchema),
  labels: v.optional(v.array(v.string())),
  assignee: v.optional(v.nullable(v.string())),
  archived: v.optional(v.boolean()),
  expectedRevision: v.optional(v.number()),
});

const moveTaskSchema = v.object({
  projectId: v.optional(v.string()),
  columnId: v.string(),
  index: v.optional(v.number()),
  expectedRevision: v.optional(v.number()),
});

const upsertColumnSchema = v.object({
  projectId: v.optional(v.string()),
  id: v.string(),
  title: v.string(),
  tone: v.optional(toneSchema),
  wipLimit: v.optional(v.nullable(v.number())),
  index: v.optional(v.number()),
  expectedRevision: v.optional(v.number()),
});

const restoreColumnsSchema = v.object({
  projectId: v.optional(v.string()),
});

type KanbanApp = ReturnType<typeof createPluginApp>;

function httpStatusFor(code: KanbanErrorCode): number {
  if (code === 'NOT_FOUND') return 404;
  if (code === 'VERSION_CONFLICT' || code === 'CONFLICT') return 409;
  if (code === 'LIMIT_EXCEEDED') return 400;
  return 400;
}

function unwrapHttp<T>(result: KanbanResult<T>): T {
  if (!result.ok) {
    throw new HttpError(httpStatusFor(result.code), result.code, result.message);
  }
  return result.value;
}

function optionalIntQuery(raw: string | undefined): number | undefined {
  if (raw === undefined || raw.trim() === '') return undefined;
  const parsed = Number(raw);
  return Number.isInteger(parsed) ? parsed : undefined;
}

function boardFilterFromQuery(
  query: Record<string, string | undefined>,
  defaultShowArchived: boolean,
): KanbanFilter {
  const priorityRaw = query['priority'];
  const priority =
    priorityRaw !== undefined && (KANBAN_PRIORITIES as readonly string[]).includes(priorityRaw)
      ? (priorityRaw as KanbanPriority)
      : undefined;
  const includeArchivedRaw = query['includeArchived'];
  const includeArchived =
    includeArchivedRaw === 'true' ? true : includeArchivedRaw === 'false' ? false : defaultShowArchived;
  return {
    columnId: query['columnId'],
    priority,
    label: query['label'],
    assignee: query['assignee'],
    query: query['query'],
    includeArchived,
  };
}

function registerProjectRoutes(app: KanbanApp, ctx: PluginServerContext): void {
  app.get('/projects', (c) => {
    const state = readGlobalWorkspace(ctx);
    return c.json({
      activeProjectId: state.activeProjectId,
      projects: listProjectSummaries(state),
      state,
    });
  });

  app.post('/projects', async (c) => {
    const body = await parseJsonBody(c, createProjectSchema);
    const result = unwrapHttp(mutateGlobalWorkspace(ctx, (state) => createProject(state, body)));
    return c.json(
      {
        state: result.state,
        project: summarizeProject(result.project, result.state.activeProjectId),
        projects: listProjectSummaries(result.state),
      },
      201,
    );
  });

  app.patch('/projects/:projectId', async (c) => {
    const projectId = c.req.param('projectId');
    const body = await parseJsonBody(c, updateProjectSchema);
    const result = unwrapHttp(mutateGlobalWorkspace(ctx, (state) => updateProject(state, projectId, body)));
    return c.json({
      state: result.state,
      project: summarizeProject(result.project, result.state.activeProjectId),
      projects: listProjectSummaries(result.state),
    });
  });

  app.delete('/projects/:projectId', (c) => {
    const projectId = c.req.param('projectId');
    const result = unwrapHttp(mutateGlobalWorkspace(ctx, (state) => deleteProject(state, projectId)));
    return c.json({
      state: result.state,
      deletedId: result.deletedId,
      activeProjectId: result.state.activeProjectId,
      projects: listProjectSummaries(result.state),
    });
  });
}

function registerBoardRoute(app: KanbanApp, ctx: PluginServerContext): void {
  app.get('/board', (c) => {
    const state = readGlobalWorkspace(ctx);
    const project = unwrapHttp(resolveProject(state, c.req.query('projectId')));
    const settings = normalizeSettings(ctx.scopedDb.settings());
    const query = c.req.query();
    return c.json(
      buildProjectBoardView(
        state,
        project,
        boardFilterFromQuery(query, settings.showArchivedByDefault === true),
      ),
    );
  });
}

function registerTaskRoutes(app: KanbanApp, ctx: PluginServerContext): void {
  app.post('/tasks', async (c) => {
    const body = await parseJsonBody(c, createTaskSchema);
    const settings = normalizeSettings(ctx.scopedDb.settings());
    const result = unwrapHttp(
      mutateGlobalProjectBoard(ctx, body.projectId, (board, project) =>
        createTask(
          board,
          {
            title: body.title,
            description: body.description,
            columnId: body.columnId ?? resolveDefaultColumnId(board, settings.defaultColumnId),
            priority: body.priority,
            labels: body.labels,
            assignee: body.assignee,
            index: body.index,
            expectedRevision: body.expectedRevision,
          },
          HUMAN_ACTOR,
          Date.now(),
          project.key,
        ),
      ),
    );
    return c.json(
      {
        state: result.state,
        projectId: result.project.id,
        board: result.board,
        task: result.task,
      },
      201,
    );
  });

  app.patch('/tasks/:id', async (c) => {
    const taskId = c.req.param('id');
    const body = await parseJsonBody(c, updateTaskSchema);
    const result = unwrapHttp(
      mutateGlobalProjectBoard(
        ctx,
        body.projectId,
        (board) => updateTask(board, taskId, body, HUMAN_ACTOR),
        taskId,
      ),
    );
    return c.json({
      state: result.state,
      projectId: result.project.id,
      board: result.board,
      task: result.task,
    });
  });

  app.post('/tasks/:id/move', async (c) => {
    const taskId = c.req.param('id');
    const body = await parseJsonBody(c, moveTaskSchema);
    const result = unwrapHttp(
      mutateGlobalProjectBoard(
        ctx,
        body.projectId,
        (board) =>
          moveTask(
            board,
            {
              taskId,
              columnId: body.columnId,
              index: body.index,
              expectedRevision: body.expectedRevision,
            },
            HUMAN_ACTOR,
          ),
        taskId,
      ),
    );
    return c.json({
      state: result.state,
      projectId: result.project.id,
      board: result.board,
      task: result.task,
    });
  });

  app.delete('/tasks/:id', (c) => {
    const taskId = c.req.param('id');
    const projectId = c.req.query('projectId');
    const expectedRevision = optionalIntQuery(c.req.query('expectedRevision'));
    const result = unwrapHttp(
      mutateGlobalProjectBoard(
        ctx,
        projectId,
        (board) => deleteTask(board, taskId, expectedRevision),
        taskId,
      ),
    );
    return c.json({
      state: result.state,
      projectId: result.project.id,
      board: result.board,
      deletedId: result.deletedId,
    });
  });
}

function registerColumnRoutes(app: KanbanApp, ctx: PluginServerContext): void {
  app.put('/columns', async (c) => {
    const body = await parseJsonBody(c, upsertColumnSchema);
    const result = unwrapHttp(
      mutateGlobalProjectBoard(ctx, body.projectId, (board) =>
        upsertColumn(board, {
          id: body.id,
          title: body.title,
          tone: body.tone as KanbanColumnTone | undefined,
          wipLimit: body.wipLimit,
          index: body.index,
          expectedRevision: body.expectedRevision,
        }),
      ),
    );
    return c.json({
      state: result.state,
      projectId: result.project.id,
      board: result.board,
      column: result.column,
    });
  });

  app.post('/columns/restore-defaults', async (c) => {
    const body = await parseJsonBody(c, restoreColumnsSchema, { optional: true });
    const result = unwrapHttp(
      mutateGlobalProjectBoard(ctx, body.projectId, (board) => restoreDefaultColumns(board)),
    );
    return c.json({
      state: result.state,
      projectId: result.project.id,
      board: result.board,
      restoredCount: result.restoredCount,
    });
  });

  app.delete('/columns/:id', (c) => {
    const columnId = c.req.param('id');
    const projectId = c.req.query('projectId');
    const moveTasksTo = c.req.query('moveTasksTo');
    const expectedRevision = optionalIntQuery(c.req.query('expectedRevision'));
    const result = unwrapHttp(
      mutateGlobalProjectBoard(ctx, projectId, (board) =>
        deleteColumn(board, columnId, moveTasksTo, expectedRevision),
      ),
    );
    return c.json({
      state: result.state,
      projectId: result.project.id,
      board: result.board,
      deletedId: result.deletedId,
      movedTasks: result.movedTasks,
    });
  });
}

export function onStart(ctx: PluginServerContext): void {
  registerKanbanAgentTools(ctx);

  const app = createPluginApp({
    onError: (error) => ctx.log?.error('kanban route failed', { error }),
  });

  registerProjectRoutes(app, ctx);
  registerBoardRoute(app, ctx);
  registerTaskRoutes(app, ctx);
  registerColumnRoutes(app, ctx);

  mountPluginRoutes(ctx, PLUGIN_ID, app, { label: PLUGIN_ID });
}

export default { onStart };
