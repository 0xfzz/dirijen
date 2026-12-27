/**
 * Shared engine context plus hook/handler stage helpers for `plugin_execute`.
 */
import { errorMessage } from '@dirijen/protocol';
import type {
  AgentToolHandlerContext,
  AgentToolStateBackend,
  AgentToolsAfterExecutePayload,
  AgentToolsBeforeExecutePayload,
  PluginScopedDb,
  PluginScopedLogger,
} from '@dirijen/web-sdk/server';
import {
  AGENT_TOOL_MAX_QUEUED_PER_PLUGIN,
  createAgentToolState,
  HttpError,
  runAfter,
  runBefore,
  validateAgentToolArgs,
} from '@dirijen/web-sdk/server';
import type { PluginEventBus } from '../plugins/events.ts';
import type { AuditInput } from './plugin-dispatch-audit.ts';
import {
  sanitizeBeforeHookError,
  sanitizeErrorText,
  sanitizeToolError,
  taskErrorResponse,
} from './plugin-dispatch-audit.ts';
import { checkExecutableTask } from './plugin-dispatch-resolve.ts';
import type {
  ExecuteTask,
  ExecutionContext,
  ExecutionContextStore,
  PluginAgentToolDispatcherDeps,
  PluginAgentToolError,
  PluginExecuteResponse,
  QueueState,
} from './plugin-dispatch-types.ts';
import type { PluginExecutionGrantStore } from './plugin-execution-grants.ts';

export interface EngineContext {
  readonly deps: PluginAgentToolDispatcherDeps;
  readonly executionStorage: ExecutionContextStore;
  readonly grantStore: PluginExecutionGrantStore;
  readonly now: () => number;
  readonly queueStates: Map<string, QueueState>;
  readonly scopedDbs: Map<string, PluginScopedDb>;
  readonly loggers: Map<string, PluginScopedLogger>;
  readonly writeAudit: (input: AuditInput) => void;
  nextCallId(): string;
}

export type BeforeStageResult =
  | { readonly kind: 'completed' }
  | { readonly kind: 'failure'; readonly response: PluginExecuteResponse }
  | { readonly kind: 'ok'; readonly args: unknown };

export type HandlerStageResult =
  | { readonly kind: 'completed' }
  | { readonly kind: 'failure'; readonly response: PluginExecuteResponse }
  | { readonly kind: 'ok'; readonly rawResult: unknown };

export type AfterStageResult =
  | { readonly kind: 'completed' }
  | { readonly kind: 'ok'; readonly result: unknown };

export const createEngineContext = (
  deps: PluginAgentToolDispatcherDeps,
  executionStorage: ExecutionContextStore,
  writeAudit: (input: AuditInput) => void,
  grantStore: PluginExecutionGrantStore,
): EngineContext => {
  const now = deps.now ?? Date.now;
  let callSequence = 0;
  return {
    deps,
    executionStorage,
    grantStore,
    now,
    queueStates: new Map<string, QueueState>(),
    scopedDbs: new Map<string, PluginScopedDb>(),
    loggers: new Map<string, PluginScopedLogger>(),
    writeAudit,
    nextCallId: () => {
      callSequence += 1;
      return `atool_${callSequence.toString(36)}_${now().toString(36)}`;
    },
  };
};

export const executionContextOf = (task: ExecuteTask): ExecutionContext => ({
  pluginId: task.pluginId,
  toolName: task.toolName,
  callId: task.callId,
});

const assertScopedPlugin = (expected: string, actual: string): void => {
  if (actual !== expected) {
    throw new HttpError(403, 'AGENT_TOOL_SCOPE_DENIED', 'cross-plugin state access denied');
  }
};

const sessionIdFromScope = (scope: string): string | undefined =>
  scope.startsWith('session:') ? scope.slice('session:'.length) : undefined;

const createScopedStateBackend = (
  taskPluginId: string,
  db: PluginScopedDb,
  events: PluginEventBus,
): AgentToolStateBackend => ({
  get: (pluginId, scope, key) => {
    assertScopedPlugin(taskPluginId, pluginId);
    return db.get(key, scope);
  },
  set: (pluginId, scope, key, value) => {
    assertScopedPlugin(taskPluginId, pluginId);
    db.set(key, value, scope);
    const sessionId = sessionIdFromScope(scope);
    events.publish(
      pluginId,
      'plugin.kv.updated',
      { scope, key, value },
      ...(sessionId !== undefined ? [{ sessionId }] : []),
    );
  },
  delete: (pluginId, scope, key) => {
    assertScopedPlugin(taskPluginId, pluginId);
    const deleted = db.delete(key, scope);
    if (deleted) {
      const sessionId = sessionIdFromScope(scope);
      events.publish(
        pluginId,
        'plugin.kv.updated',
        { scope, key, deleted: true },
        ...(sessionId !== undefined ? [{ sessionId }] : []),
      );
    }
    return deleted;
  },
  keys: (pluginId, scope) => {
    assertScopedPlugin(taskPluginId, pluginId);
    return db.keys(scope);
  },
  all: (pluginId, scope) => {
    assertScopedPlugin(taskPluginId, pluginId);
    return db.all(scope);
  },
});

const scopedDbFor = (ctx: EngineContext, pluginId: string): PluginScopedDb => {
  let db = ctx.scopedDbs.get(pluginId);
  if (db === undefined) {
    db = ctx.deps.scopedDb(pluginId);
    ctx.scopedDbs.set(pluginId, db);
  }
  return db;
};

const loggerFor = (ctx: EngineContext, pluginId: string): PluginScopedLogger => {
  let logger = ctx.loggers.get(pluginId);
  if (logger !== undefined) return logger;
  const source = `plugin:${pluginId}` as const;
  logger = Object.freeze<PluginScopedLogger>({
    debug: (message, data) =>
      ctx.deps.logBuffer.push({ level: 'debug', source, message, ...(data ? { data } : {}) }),
    info: (message, data) =>
      ctx.deps.logBuffer.push({ level: 'info', source, message, ...(data ? { data } : {}) }),
    warn: (message, data) =>
      ctx.deps.logBuffer.push({ level: 'warn', source, message, ...(data ? { data } : {}) }),
    error: (message, data) =>
      ctx.deps.logBuffer.push({ level: 'error', source, message, ...(data ? { data } : {}) }),
  });
  ctx.loggers.set(pluginId, logger);
  return logger;
};

const safePluginSettings = (ctx: EngineContext, pluginId: string): unknown => {
  try {
    return ctx.deps.getPluginSettings(pluginId);
  } catch {
    return {};
  }
};

export const queueStateFor = (ctx: EngineContext, pluginId: string): QueueState => {
  let state = ctx.queueStates.get(pluginId);
  if (state === undefined) {
    state = { active: null, queue: [] };
    ctx.queueStates.set(pluginId, state);
  }
  return state;
};

export const isQueueFull = (state: QueueState): boolean =>
  (state.active === null ? 0 : 1) + state.queue.length >= AGENT_TOOL_MAX_QUEUED_PER_PLUGIN;

const buildBeforePayload = (task: ExecuteTask): AgentToolsBeforeExecutePayload => ({
  pluginId: task.pluginId,
  toolName: task.toolName,
  canonicalId: task.canonicalId,
  sessionId: task.sessionId,
  ...(task.workspaceId !== undefined ? { workspaceId: task.workspaceId } : {}),
  cwd: task.cwd,
  callId: task.callId,
  readOnly: task.entry.readOnly,
  args: task.args,
});

interface AfterExecuteDetails {
  readonly args: unknown;
  readonly ok: boolean;
  readonly result: unknown;
  readonly error: PluginAgentToolError | undefined;
}

const afterExecutePayload = (
  ctx: EngineContext,
  task: ExecuteTask,
  details: AfterExecuteDetails,
): AgentToolsAfterExecutePayload => ({
  pluginId: task.pluginId,
  toolName: task.toolName,
  canonicalId: task.canonicalId,
  sessionId: task.sessionId,
  ...(task.workspaceId !== undefined ? { workspaceId: task.workspaceId } : {}),
  cwd: task.cwd,
  callId: task.callId,
  readOnly: task.entry.readOnly,
  args: details.args,
  ok: details.ok,
  ...(details.ok ? { result: details.result } : {}),
  ...(details.error !== undefined ? { error: details.error } : {}),
  durationMs: Math.max(0, ctx.now() - task.startedAt),
});

const logAfterHookFailure = (ctx: EngineContext, task: ExecuteTask, hookError: unknown): void => {
  ctx.deps.logBuffer.push({
    level: 'warn',
    source: 'web',
    message: `agentTools.afterExecute hook failed for '${task.canonicalId}'`,
    data: { error: sanitizeErrorText(errorMessage(hookError)) },
  });
};

const buildHandlerContext = (ctx: EngineContext, task: ExecuteTask): AgentToolHandlerContext => {
  const state = createAgentToolState({
    pluginId: task.pluginId,
    sessionId: task.sessionId,
    ...(task.workspaceId !== undefined ? { workspaceId: task.workspaceId } : {}),
    readOnly: task.entry.readOnly,
    backend: createScopedStateBackend(task.pluginId, scopedDbFor(ctx, task.pluginId), ctx.deps.events),
  });
  return {
    pluginId: task.pluginId,
    toolName: task.toolName,
    sessionId: task.sessionId,
    ...(task.workspaceId !== undefined ? { workspaceId: task.workspaceId } : {}),
    cwd: task.cwd,
    callId: task.callId,
    settings: safePluginSettings(ctx, task.pluginId),
    log: loggerFor(ctx, task.pluginId),
    signal: task.controller.signal,
    state,
  };
};

export const runAfterHookFailure = async (
  ctx: EngineContext,
  task: ExecuteTask,
  args: unknown,
  mapped: PluginAgentToolError,
): Promise<void> => {
  await ctx.executionStorage.run(executionContextOf(task), async () => {
    try {
      await runAfter(
        ctx.deps.hooks,
        'agentTools.afterExecute',
        afterExecutePayload(ctx, task, { args, ok: false, result: undefined, error: mapped }),
      );
    } catch (hookError) {
      logAfterHookFailure(ctx, task, hookError);
    }
  });
};

export const runBeforeStage = async (ctx: EngineContext, task: ExecuteTask): Promise<BeforeStageResult> => {
  let resolvedPayload: AgentToolsBeforeExecutePayload;
  try {
    resolvedPayload = await ctx.executionStorage.run(executionContextOf(task), () =>
      runBefore(ctx.deps.hooks, 'agentTools.beforeExecute', buildBeforePayload(task)),
    );
  } catch (error) {
    if (task.completed) return { kind: 'completed' };
    return { kind: 'failure', response: taskErrorResponse(task, sanitizeBeforeHookError(error)) };
  }
  if (task.completed) return { kind: 'completed' };
  const resolvedArgs = resolvedPayload.args;
  task.args = resolvedArgs;
  task.argsForAudit = resolvedArgs;
  const validation = validateAgentToolArgs(task.entry.inputSchema, resolvedArgs);
  if (!validation.ok) {
    return {
      kind: 'failure',
      response: taskErrorResponse(task, {
        code: 'INVALID_ARGS',
        message: `arguments are not valid after beforeExecute hook: ${validation.errors.join('; ')}`,
      }),
    };
  }
  const stillExecutable = checkExecutableTask(task, ctx.deps.registry, ctx.deps.listPlugins);
  if (stillExecutable !== undefined) {
    return { kind: 'failure', response: taskErrorResponse(task, stillExecutable) };
  }
  return { kind: 'ok', args: resolvedArgs };
};

export const runHandlerStage = async (
  ctx: EngineContext,
  task: ExecuteTask,
  args: unknown,
): Promise<HandlerStageResult> => {
  const context = buildHandlerContext(ctx, task);
  task.handlerStarted = true;
  let rawResult: unknown;
  try {
    rawResult = await ctx.executionStorage.run(executionContextOf(task), () =>
      task.entry.handler(args, context),
    );
  } catch (error) {
    if (task.completed) return { kind: 'completed' };
    const mapped = sanitizeToolError(error);
    task.lastError = mapped;
    const failure = taskErrorResponse(task, mapped);
    await runAfterHookFailure(ctx, task, args, mapped);
    if (task.completed) return { kind: 'completed' };
    return { kind: 'failure', response: failure };
  }
  if (task.completed) return { kind: 'completed' };
  return { kind: 'ok', rawResult };
};

export const runAfterSuccessStage = async (
  ctx: EngineContext,
  task: ExecuteTask,
  args: unknown,
  rawResult: unknown,
): Promise<AfterStageResult> => {
  try {
    const after = await ctx.executionStorage.run(executionContextOf(task), () =>
      runAfter(
        ctx.deps.hooks,
        'agentTools.afterExecute',
        afterExecutePayload(ctx, task, { args, ok: true, result: rawResult, error: undefined }),
      ),
    );
    if (task.completed) return { kind: 'completed' };
    return { kind: 'ok', result: Object.hasOwn(after, 'result') ? after.result : rawResult };
  } catch (hookError) {
    logAfterHookFailure(ctx, task, hookError);
    if (task.completed) return { kind: 'completed' };
    return { kind: 'ok', result: rawResult };
  }
};
