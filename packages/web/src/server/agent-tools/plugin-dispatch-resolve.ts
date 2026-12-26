/**
 * Request parsing, tool reference resolution, and executable-state guards for
 * `plugin_execute`.
 */
import { isRecord } from '@dirijen/protocol';
import { hasGrantedCapability } from '@dirijen/web-sdk';
import type { AgentToolRegistry, PluginSnapshot } from '@dirijen/web-sdk/server';
import type { ExecuteTask, PluginAgentToolError, RegisteredToolRef } from './plugin-dispatch-types.ts';

export interface ParsedExecuteRequest {
  readonly plugin: unknown;
  readonly tool: unknown;
  readonly args: unknown;
  readonly sessionId: string;
  readonly workspaceId: string | undefined;
  readonly cwd: string;
  readonly callId: string;
  readonly signal: AbortSignal | undefined;
}

export type ParseExecuteResult =
  | { readonly ok: true; readonly request: ParsedExecuteRequest }
  | { readonly ok: false; readonly error: PluginAgentToolError };

export interface ToolResolutionFailure {
  readonly ok: false;
  readonly error: PluginAgentToolError;
  readonly pluginId?: string;
  readonly toolName?: string;
}

export type ToolResolution = { readonly ok: true; readonly ref: RegisteredToolRef } | ToolResolutionFailure;

const invalidRequest = (message: string): PluginAgentToolError => ({
  code: 'INVALID_REQUEST',
  message,
});

const readOptionalString = (
  raw: Record<string, unknown>,
  key: 'cwd' | 'workspaceId' | 'callId',
):
  | { readonly ok: true; readonly value: string | undefined }
  | { readonly ok: false; readonly error: PluginAgentToolError } => {
  const value = raw[key];
  if (value === undefined) return { ok: true, value: undefined };
  if (typeof value !== 'string') {
    return { ok: false, error: invalidRequest(`${key} must be a string`) };
  }
  return { ok: true, value };
};

const readSignal = (
  raw: Record<string, unknown>,
):
  | { readonly ok: true; readonly value: AbortSignal | undefined }
  | { readonly ok: false; readonly error: PluginAgentToolError } => {
  const value = raw['signal'];
  if (value === undefined) return { ok: true, value: undefined };
  if (!(value instanceof AbortSignal)) {
    return { ok: false, error: invalidRequest('signal must be an AbortSignal') };
  }
  return { ok: true, value };
};

export const parseExecuteRequest = (
  request: unknown,
  defaultCwd: string,
  nextCallId: () => string,
): ParseExecuteResult => {
  const raw: unknown = request;
  if (!isRecord(raw)) {
    return { ok: false, error: invalidRequest('execute request must be an object') };
  }
  const rawSessionId = raw['sessionId'];
  if (typeof rawSessionId !== 'string' || rawSessionId.trim() === '') {
    return { ok: false, error: invalidRequest('sessionId must be a non-empty string') };
  }
  const cwdField = readOptionalString(raw, 'cwd');
  if (!cwdField.ok) return cwdField;
  const workspaceField = readOptionalString(raw, 'workspaceId');
  if (!workspaceField.ok) return workspaceField;
  const callIdField = readOptionalString(raw, 'callId');
  if (!callIdField.ok) return callIdField;
  const signalField = readSignal(raw);
  if (!signalField.ok) return signalField;

  const workspaceRaw = workspaceField.value?.trim();
  const cwdRaw = cwdField.value?.trim();
  const callIdRaw = callIdField.value?.trim();
  return {
    ok: true,
    request: {
      plugin: raw['plugin'],
      tool: raw['tool'],
      args: raw['args'],
      sessionId: rawSessionId.trim(),
      workspaceId: workspaceRaw === undefined || workspaceRaw === '' ? undefined : workspaceRaw,
      cwd: cwdRaw === undefined || cwdRaw === '' ? defaultCwd : cwdRaw,
      callId: callIdRaw === undefined || callIdRaw === '' ? nextCallId() : callIdRaw,
      signal: signalField.value,
    },
  };
};

const resolutionFailure = (
  code: string,
  message: string,
  context: { readonly pluginId?: string; readonly toolName?: string } = {},
): ToolResolutionFailure => ({
  ok: false,
  error: { code, message },
  ...(context.pluginId !== undefined ? { pluginId: context.pluginId } : {}),
  ...(context.toolName !== undefined ? { toolName: context.toolName } : {}),
});

const parseProvidedPluginTarget = (
  requestedPlugin: string,
  requestedTool: string,
): { readonly ok: true; readonly pluginId: string; readonly toolName: string } | ToolResolutionFailure => {
  const prefix = `${requestedPlugin}.`;
  if (requestedTool.startsWith(prefix)) {
    return { ok: true, pluginId: requestedPlugin, toolName: requestedTool.slice(prefix.length) };
  }
  if (requestedTool.includes('.')) {
    return resolutionFailure(
      'AMBIGUOUS_TOOL',
      `tool '${requestedTool}' does not belong to plugin '${requestedPlugin}'`,
      { pluginId: requestedPlugin },
    );
  }
  return { ok: true, pluginId: requestedPlugin, toolName: requestedTool };
};

const parseCanonicalTarget = (
  requestedTool: string,
): { readonly ok: true; readonly pluginId: string; readonly toolName: string } | ToolResolutionFailure => {
  const dot = requestedTool.indexOf('.');
  const pluginId = requestedTool.slice(0, dot).trim();
  const toolName = requestedTool.slice(dot + 1).trim();
  if (pluginId === '' || toolName === '') {
    return resolutionFailure(
      'INVALID_REQUEST',
      'canonical tool reference must look like <pluginId>.<toolName>',
    );
  }
  return { ok: true, pluginId, toolName };
};

const resolveUniqueBareTarget = (
  plugins: readonly PluginSnapshot[],
  registry: AgentToolRegistry,
  requestedTool: string,
): { readonly ok: true; readonly pluginId: string; readonly toolName: string } | ToolResolutionFailure => {
  if (requestedTool === 'plugin_guide' || requestedTool === 'plugin_execute') {
    return resolutionFailure(
      'AGENT_TOOL_RECURSION',
      `meta-tool '${requestedTool}' cannot be invoked recursively through plugin_execute`,
    );
  }
  const matches = plugins
    .filter(
      (snapshot) =>
        snapshot.status === 'active' &&
        hasGrantedCapability(snapshot.grantedCaps, 'agent:tools') &&
        registry.getTool(snapshot.id, requestedTool) !== undefined,
    )
    .map((snapshot) => snapshot.id);
  if (matches.length === 0) {
    return resolutionFailure('TOOL_NOT_FOUND', `no active plugin exposes agent tool '${requestedTool}'`, {
      toolName: requestedTool,
    });
  }
  if (matches.length > 1) {
    return resolutionFailure(
      'AMBIGUOUS_TOOL',
      `agent tool '${requestedTool}' is exposed by multiple plugins: ${matches.join(', ')}`,
      { toolName: requestedTool },
    );
  }
  const only = matches[0];
  if (only === undefined) {
    return resolutionFailure('TOOL_NOT_FOUND', `no active plugin exposes agent tool '${requestedTool}'`, {
      toolName: requestedTool,
    });
  }
  return { ok: true, pluginId: only, toolName: requestedTool };
};

const parseToolTarget = (
  requestedPlugin: string | undefined,
  requestedTool: string,
  plugins: readonly PluginSnapshot[],
  registry: AgentToolRegistry,
): { readonly ok: true; readonly pluginId: string; readonly toolName: string } | ToolResolutionFailure => {
  if (requestedPlugin !== undefined) {
    return parseProvidedPluginTarget(requestedPlugin, requestedTool);
  }
  if (requestedTool.includes('.')) {
    return parseCanonicalTarget(requestedTool);
  }
  return resolveUniqueBareTarget(plugins, registry, requestedTool);
};

const pluginTargetError = (
  snapshot: PluginSnapshot | undefined,
  pluginId: string,
  toolName: string,
): ToolResolutionFailure | undefined => {
  if (snapshot === undefined) {
    return resolutionFailure('PLUGIN_NOT_FOUND', `unknown plugin '${pluginId}'`, {
      pluginId,
      toolName,
    });
  }
  if (snapshot.status !== 'active') {
    return resolutionFailure('PLUGIN_INACTIVE', `plugin '${pluginId}' is not active`, {
      pluginId,
      toolName,
    });
  }
  if (!hasGrantedCapability(snapshot.grantedCaps, 'agent:tools')) {
    return resolutionFailure('CAPABILITY_DENIED', `plugin '${pluginId}' lacks capability 'agent:tools'`, {
      pluginId,
      toolName,
    });
  }
  return undefined;
};

const resolveActiveToolRef = (
  registry: AgentToolRegistry,
  pluginId: string,
  toolName: string,
): ToolResolution => {
  const generation = registry.currentGeneration(pluginId);
  if (generation === undefined) {
    return resolutionFailure('STALE_GENERATION', `plugin '${pluginId}' has no active agent tool generation`, {
      pluginId,
      toolName,
    });
  }
  const entry = registry.getTool(pluginId, toolName);
  if (entry === undefined) {
    return resolutionFailure(
      'TOOL_NOT_FOUND',
      `plugin '${pluginId}' does not expose agent tool '${toolName}'`,
      { pluginId, toolName },
    );
  }
  return {
    ok: true,
    ref: { pluginId, toolName, canonicalId: entry.id, generation, entry },
  };
};

export const resolveToolReference = (
  plugins: readonly PluginSnapshot[],
  registry: AgentToolRegistry,
  rawPlugin: unknown,
  rawTool: unknown,
): ToolResolution => {
  if (typeof rawTool !== 'string' || rawTool.trim() === '') {
    return resolutionFailure('INVALID_REQUEST', 'tool field must be a non-empty string');
  }
  if (rawPlugin !== undefined && typeof rawPlugin !== 'string') {
    return resolutionFailure('INVALID_REQUEST', 'plugin field must be a string');
  }
  const requestedTool = rawTool.trim();
  const requestedPlugin = rawPlugin === undefined ? undefined : rawPlugin.trim();
  if (requestedPlugin !== undefined && requestedPlugin === '') {
    return resolutionFailure('INVALID_REQUEST', 'plugin field must not be empty');
  }
  const target = parseToolTarget(requestedPlugin, requestedTool, plugins, registry);
  if (!target.ok) return target;
  if (target.pluginId === '' || target.toolName === '') {
    return resolutionFailure('INVALID_REQUEST', 'plugin and tool must be non-empty');
  }
  const snapshot = plugins.find((plugin) => plugin.id === target.pluginId);
  const targetError = pluginTargetError(snapshot, target.pluginId, target.toolName);
  if (targetError !== undefined) return targetError;
  return resolveActiveToolRef(registry, target.pluginId, target.toolName);
};

export const checkExecutableTask = (
  task: ExecuteTask,
  registry: AgentToolRegistry,
  listPlugins: () => readonly PluginSnapshot[],
): PluginAgentToolError | undefined => {
  const snapshot = listPlugins().find((plugin) => plugin.id === task.pluginId);
  if (snapshot === undefined) {
    return { code: 'PLUGIN_NOT_FOUND', message: `unknown plugin '${task.pluginId}'` };
  }
  if (snapshot.status !== 'active') {
    return { code: 'PLUGIN_INACTIVE', message: `plugin '${task.pluginId}' is not active` };
  }
  if (!hasGrantedCapability(snapshot.grantedCaps, 'agent:tools')) {
    return {
      code: 'CAPABILITY_DENIED',
      message: `plugin '${task.pluginId}' lacks capability 'agent:tools'`,
    };
  }
  if (!registry.isGenerationActive(task.pluginId, task.generation)) {
    return {
      code: 'STALE_GENERATION',
      message: `agent tool '${task.canonicalId}' belongs to a retired plugin generation`,
    };
  }
  const current = registry.getTool(task.pluginId, task.toolName);
  if (current === undefined || current !== task.entry) {
    return {
      code: 'TOOL_NOT_FOUND',
      message: `plugin '${task.pluginId}' no longer exposes agent tool '${task.toolName}'`,
    };
  }
  return undefined;
};
