/**
 * Per-plugin serial task queue, timeout/abort settlement, and execution stages
 * for `plugin_execute`.
 */

import { sanitizeToolError, serializeToolResult, taskErrorResponse } from './plugin-dispatch-audit.ts';
import {
  type EngineContext,
  runAfterHookFailure,
  runAfterSuccessStage,
  runBeforeStage,
  runHandlerStage,
} from './plugin-dispatch-engine-context.ts';
import { checkExecutableTask, type ParsedExecuteRequest } from './plugin-dispatch-resolve.ts';
import type {
  ExecuteTask,
  PluginAgentToolError,
  PluginExecuteResponse,
  QueueState,
  RegisteredToolRef,
} from './plugin-dispatch-types.ts';

const shiftRunnable = (queue: ExecuteTask[]): ExecuteTask | undefined => {
  while (queue.length > 0) {
    const next = queue.shift();
    if (next !== undefined && !next.completed) return next;
  }
  return undefined;
};

function notifyAfterFailure(ctx: EngineContext, task: ExecuteTask, error: PluginAgentToolError): void {
  if (!task.handlerStarted) return;
  void runAfterHookFailure(ctx, task, task.args, error).catch(() => undefined);
}

function scheduleTaskTimeout(ctx: EngineContext, task: ExecuteTask): void {
  const timeoutMs = task.entry.timeoutMs;
  task.timer = setTimeout(() => {
    if (task.completed) return;
    task.controller.abort();
    const error: PluginAgentToolError = {
      code: 'AGENT_TOOL_TIMEOUT',
      message: `agent tool '${task.canonicalId}' timed out after ${timeoutMs}ms`,
    };
    finishTask(ctx, task, taskErrorResponse(task, error));
    notifyAfterFailure(ctx, task, error);
  }, timeoutMs);
}

function cleanupTaskResources(ctx: EngineContext, task: ExecuteTask): void {
  if (task.timer !== undefined) {
    clearTimeout(task.timer);
    task.timer = undefined;
  }
  if (task.externalSignal !== undefined && task.externalAbortListener !== undefined) {
    task.externalSignal.removeEventListener('abort', task.externalAbortListener);
  }
  if (task.started) return;
  const state = ctx.queueStates.get(task.pluginId);
  if (state === undefined) return;
  const idx = state.queue.indexOf(task);
  if (idx >= 0) state.queue.splice(idx, 1);
}

function auditTaskCompletion(ctx: EngineContext, task: ExecuteTask, response: PluginExecuteResponse): void {
  const durationMs = Math.max(0, ctx.now() - task.startedAt);
  const ok = response.ok;
  ctx.writeAudit({
    pluginId: task.pluginId,
    toolName: task.toolName,
    canonicalId: task.canonicalId,
    sessionId: task.sessionId,
    callId: task.callId,
    args: task.argsForAudit,
    ok,
    ...(ok ? {} : { errorCode: response.error.code }),
    durationMs,
    message: `plugin agent tool '${task.canonicalId}' ${
      ok ? 'completed' : `failed (${response.error.code})`
    }`,
  });
}

function releaseTask(ctx: EngineContext, task: ExecuteTask): void {
  if (task.released) return;
  task.released = true;
  const state = ctx.queueStates.get(task.pluginId);
  if (state === undefined) return;
  if (state.active === task) {
    state.active = null;
    pump(ctx, task.pluginId);
  }
}

function finishTask(ctx: EngineContext, task: ExecuteTask, response: PluginExecuteResponse): void {
  if (task.completed) return;
  task.completed = true;
  cleanupTaskResources(ctx, task);
  auditTaskCompletion(ctx, task, response);
  task.resolve(response);
  releaseTask(ctx, task);
}

function failTask(ctx: EngineContext, task: ExecuteTask, error: PluginAgentToolError): void {
  finishTask(ctx, task, taskErrorResponse(task, error));
}

function pump(ctx: EngineContext, pluginId: string): void {
  const state = ctx.queueStates.get(pluginId);
  if (state === undefined || state.active !== null) return;
  const next = shiftRunnable(state.queue);
  if (next === undefined) return;
  state.active = next;
  next.started = true;
  void runTask(ctx, next);
}

async function runTask(ctx: EngineContext, task: ExecuteTask): Promise<void> {
  task.startedAt = ctx.now();
  scheduleTaskTimeout(ctx, task);
  try {
    const initialProblem = checkExecutableTask(task, ctx.deps.registry, ctx.deps.listPlugins);
    if (initialProblem !== undefined) {
      failTask(ctx, task, initialProblem);
      return;
    }
    const before = await runBeforeStage(ctx, task);
    if (before.kind === 'completed') return;
    if (before.kind === 'failure') {
      finishTask(ctx, task, before.response);
      return;
    }
    const handlerStage = await runHandlerStage(ctx, task, before.args);
    if (handlerStage.kind === 'completed') return;
    if (handlerStage.kind === 'failure') {
      finishTask(ctx, task, handlerStage.response);
      return;
    }
    const rawSerialized = serializeToolResult(handlerStage.rawResult);
    if (!rawSerialized.ok) {
      await runAfterHookFailure(ctx, task, before.args, rawSerialized.error);
      if (task.completed) return;
      failTask(ctx, task, rawSerialized.error);
      return;
    }
    const after = await runAfterSuccessStage(ctx, task, before.args, rawSerialized.value);
    if (after.kind === 'completed') return;
    const serialized = serializeToolResult(after.result);
    if (!serialized.ok) {
      failTask(ctx, task, serialized.error);
      return;
    }
    finishTask(ctx, task, {
      ok: true,
      pluginId: task.pluginId,
      toolName: task.toolName,
      canonicalId: task.canonicalId,
      callId: task.callId,
      result: serialized.value,
      durationMs: Math.max(0, ctx.now() - task.startedAt),
    });
  } catch (error) {
    if (task.completed) return;
    failTask(ctx, task, sanitizeToolError(error));
  }
}

function createAbortHandler(ctx: EngineContext, task: ExecuteTask): () => void {
  return () => {
    if (task.completed) return;
    task.controller.abort();
    const error: PluginAgentToolError = {
      code: 'AGENT_TOOL_ABORTED',
      message: `agent tool '${task.canonicalId}' was cancelled`,
    };
    finishTask(ctx, task, taskErrorResponse(task, error));
    notifyAfterFailure(ctx, task, error);
  };
}

export function enqueueTask(
  ctx: EngineContext,
  ref: RegisteredToolRef,
  input: ParsedExecuteRequest,
  args: unknown,
  state: QueueState,
): Promise<PluginExecuteResponse> {
  return new Promise<PluginExecuteResponse>((resolve) => {
    const controller = new AbortController();
    const task: ExecuteTask = {
      pluginId: ref.pluginId,
      toolName: ref.toolName,
      canonicalId: ref.canonicalId,
      generation: ref.generation,
      entry: ref.entry,
      sessionId: input.sessionId,
      workspaceId: input.workspaceId,
      cwd: input.cwd,
      callId: input.callId,
      args,
      argsForAudit: args,
      controller,
      resolve,
      completed: false,
      released: false,
      started: false,
      handlerStarted: false,
      startedAt: ctx.now(),
      durationMs: 0,
      timer: undefined,
      externalSignal: undefined,
      externalAbortListener: undefined,
      lastError: undefined,
    };
    if (input.signal !== undefined) {
      const onAbort = createAbortHandler(ctx, task);
      task.externalSignal = input.signal;
      task.externalAbortListener = onAbort;
      input.signal.addEventListener('abort', onAbort, { once: true });
      if (input.signal.aborted) {
        onAbort();
        return;
      }
    }
    state.queue.push(task);
    pump(ctx, ref.pluginId);
  });
}

const cancelTask = (ctx: EngineContext, task: ExecuteTask, message: string): void => {
  task.controller.abort();
  const error: PluginAgentToolError = { code: 'STALE_GENERATION', message };
  finishTask(ctx, task, taskErrorResponse(task, error));
  notifyAfterFailure(ctx, task, error);
};

export function cancelPluginCallsRequest(ctx: EngineContext, pluginId: string, reason?: string): void {
  const state = ctx.queueStates.get(pluginId);
  if (state === undefined) return;
  const message = reason ?? `plugin '${pluginId}' is no longer active`;
  const pending = state.queue.splice(0, state.queue.length);
  for (let i = 0; i < pending.length; i += 1) {
    const task = pending[i];
    if (task !== undefined) cancelTask(ctx, task, message);
  }
  const active = state.active;
  if (active !== null) cancelTask(ctx, active, message);
}
