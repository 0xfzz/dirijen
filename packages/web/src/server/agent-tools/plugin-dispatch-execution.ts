/**
 * `plugin_execute` request gate: parse/validate/resolve, reject with audit, and
 * enqueue into the per-plugin task runner.
 */

import { AGENT_TOOL_MAX_QUEUED_PER_PLUGIN, validateAgentToolArgs } from '@dirijen/web-sdk/server';
import { createAuditWriter, errorResponse } from './plugin-dispatch-audit.ts';
import {
  createEngineContext,
  type EngineContext,
  isQueueFull,
  queueStateFor,
} from './plugin-dispatch-engine-context.ts';
import {
  type ParsedExecuteRequest,
  parseExecuteRequest,
  resolveToolReference,
  type ToolResolutionFailure,
} from './plugin-dispatch-resolve.ts';
import { cancelPluginCallsRequest, enqueueTask } from './plugin-dispatch-task-runner.ts';
import type {
  ExecutionContextStore,
  PluginAgentToolDispatcher,
  PluginAgentToolDispatcherDeps,
  PluginExecuteResponse,
  RegisteredToolRef,
} from './plugin-dispatch-types.ts';
import type { PluginExecutionGrantStore, PluginGrantDecision } from './plugin-execution-grants.ts';

const rejectResolution = (
  ctx: EngineContext,
  resolved: ToolResolutionFailure,
  input: ParsedExecuteRequest,
): PluginExecuteResponse => {
  ctx.writeAudit({
    ...(resolved.pluginId !== undefined ? { pluginId: resolved.pluginId } : {}),
    ...(resolved.toolName !== undefined ? { toolName: resolved.toolName } : {}),
    sessionId: input.sessionId,
    callId: input.callId,
    args: input.args,
    ok: false,
    errorCode: resolved.error.code,
    durationMs: 0,
    message: `plugin agent tool rejected (${resolved.error.code})`,
  });
  return errorResponse(resolved.error, {
    ...(resolved.pluginId !== undefined ? { pluginId: resolved.pluginId } : {}),
    ...(resolved.toolName !== undefined ? { toolName: resolved.toolName } : {}),
    callId: input.callId,
  });
};

const rejectGrant = (
  ctx: EngineContext,
  ref: RegisteredToolRef,
  input: ParsedExecuteRequest,
  args: unknown,
  decision: Extract<PluginGrantDecision, { readonly allowed: false }>,
): PluginExecuteResponse => {
  ctx.writeAudit({
    pluginId: ref.pluginId,
    toolName: ref.toolName,
    canonicalId: ref.canonicalId,
    sessionId: input.sessionId,
    callId: input.callId,
    ...(args !== undefined ? { args } : {}),
    ok: false,
    errorCode: decision.code,
    durationMs: 0,
    message: `plugin agent tool '${ref.canonicalId}' rejected (${decision.code})`,
  });
  return errorResponse(
    {
      code: decision.code,
      message: decision.message,
      nextStep: decision.nextStep,
    },
    {
      pluginId: ref.pluginId,
      toolName: ref.toolName,
      canonicalId: ref.canonicalId,
      callId: input.callId,
    },
  );
};

const rejectInvalidArgs = (
  ctx: EngineContext,
  ref: RegisteredToolRef,
  input: ParsedExecuteRequest,
  args: unknown,
  errors: readonly string[],
): PluginExecuteResponse => {
  ctx.writeAudit({
    pluginId: ref.pluginId,
    toolName: ref.toolName,
    canonicalId: ref.canonicalId,
    sessionId: input.sessionId,
    callId: input.callId,
    args,
    ok: false,
    errorCode: 'INVALID_ARGS',
    durationMs: 0,
    message: `plugin agent tool '${ref.canonicalId}' rejected (INVALID_ARGS)`,
  });
  return errorResponse(
    {
      code: 'INVALID_ARGS',
      message: `invalid arguments for '${ref.canonicalId}': ${errors.join('; ')}`,
    },
    {
      pluginId: ref.pluginId,
      toolName: ref.toolName,
      canonicalId: ref.canonicalId,
      callId: input.callId,
    },
  );
};

const rejectPreDispatchAbort = (
  ctx: EngineContext,
  ref: RegisteredToolRef,
  input: ParsedExecuteRequest,
  args: unknown,
): PluginExecuteResponse => {
  ctx.writeAudit({
    pluginId: ref.pluginId,
    toolName: ref.toolName,
    canonicalId: ref.canonicalId,
    sessionId: input.sessionId,
    callId: input.callId,
    args,
    ok: false,
    errorCode: 'AGENT_TOOL_ABORTED',
    durationMs: 0,
    message: `plugin agent tool '${ref.canonicalId}' cancelled before dispatch`,
  });
  return errorResponse(
    { code: 'AGENT_TOOL_ABORTED', message: `agent tool '${ref.canonicalId}' was cancelled` },
    {
      pluginId: ref.pluginId,
      toolName: ref.toolName,
      canonicalId: ref.canonicalId,
      callId: input.callId,
    },
  );
};

const rejectQueueFull = (
  ctx: EngineContext,
  ref: RegisteredToolRef,
  input: ParsedExecuteRequest,
  args: unknown,
): PluginExecuteResponse => {
  ctx.writeAudit({
    pluginId: ref.pluginId,
    toolName: ref.toolName,
    canonicalId: ref.canonicalId,
    sessionId: input.sessionId,
    callId: input.callId,
    args,
    ok: false,
    errorCode: 'AGENT_TOOL_QUEUE_FULL',
    durationMs: 0,
    message: `plugin agent tool '${ref.canonicalId}' rejected (AGENT_TOOL_QUEUE_FULL)`,
  });
  return errorResponse(
    {
      code: 'AGENT_TOOL_QUEUE_FULL',
      message: `agent tool queue for plugin '${ref.pluginId}' is full (${AGENT_TOOL_MAX_QUEUED_PER_PLUGIN})`,
    },
    {
      pluginId: ref.pluginId,
      toolName: ref.toolName,
      canonicalId: ref.canonicalId,
      callId: input.callId,
    },
  );
};

const executeRequest = async (ctx: EngineContext, request: unknown): Promise<PluginExecuteResponse> => {
  if (ctx.executionStorage.getStore() !== undefined) {
    return errorResponse({
      code: 'AGENT_TOOL_RECURSION',
      message: 'plugin tools cannot call plugin_execute recursively',
    });
  }
  const parsed = parseExecuteRequest(request, ctx.deps.defaultCwd, ctx.nextCallId);
  if (!parsed.ok) return errorResponse(parsed.error);
  const input = parsed.request;
  const resolved = resolveToolReference(ctx.deps.listPlugins(), ctx.deps.registry, input.plugin, input.tool);
  if (!resolved.ok) return rejectResolution(ctx, resolved, input);
  const { ref } = resolved;
  const decision = ctx.grantStore.isAuthorized(
    input.sessionId,
    ref.pluginId,
    ref.toolName,
    ref.entry.readOnly,
  );
  if (!decision.allowed) return rejectGrant(ctx, ref, input, input.args, decision);
  const args = input.args === undefined ? {} : input.args;
  const validation = validateAgentToolArgs(ref.entry.inputSchema, args);
  if (!validation.ok) return rejectInvalidArgs(ctx, ref, input, args, validation.errors);
  if (input.signal?.aborted === true) return rejectPreDispatchAbort(ctx, ref, input, args);
  const state = queueStateFor(ctx, ref.pluginId);
  if (isQueueFull(state)) return rejectQueueFull(ctx, ref, input, args);
  return enqueueTask(ctx, ref, input, args, state);
};

export function createPluginExecutionEngine(
  deps: PluginAgentToolDispatcherDeps,
  executionStorage: ExecutionContextStore,
  grantStore: PluginExecutionGrantStore,
): Pick<PluginAgentToolDispatcher, 'execute' | 'cancelPluginCalls'> {
  const ctx = createEngineContext(deps, executionStorage, createAuditWriter(deps), grantStore);
  return {
    execute: (request) => executeRequest(ctx, request),
    cancelPluginCalls: (pluginId, reason) => cancelPluginCallsRequest(ctx, pluginId, reason),
  };
}
