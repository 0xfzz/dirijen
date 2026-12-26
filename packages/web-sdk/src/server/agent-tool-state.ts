/**
 * Scoped KV state views for agent tool handlers.
 */
import type { PluginKvScope } from '../contracts/plugins.ts';
import { HttpError } from '../shared/http-error.ts';
import {
  type AgentToolState,
  type AgentToolStateBackend,
  type AgentToolStateOptions,
  type AgentToolStateScope,
  type AgentToolStateScopeName,
  PLUGIN_ID_RE,
} from './agent-tool-types.ts';

const assertStateIdentifier = (value: string, label: string): string => {
  const trimmed = value.trim();
  if (trimmed === '') {
    throw new HttpError(400, 'INVALID_AGENT_TOOL_CONTEXT', `${label} must be a non-empty string`);
  }
  return trimmed;
};

const assertStatePluginId = (pluginId: string): void => {
  if (!PLUGIN_ID_RE.test(pluginId)) {
    throw new HttpError(
      400,
      'INVALID_AGENT_TOOL_CONTEXT',
      `invalid plugin id '${pluginId}' for agent tool state`,
    );
  }
};

const denyReadOnlyMutation = (scope: AgentToolStateScopeName, action: string): never => {
  throw new HttpError(
    403,
    'AGENT_TOOL_READ_ONLY',
    `read-only agent tool cannot ${action} state scope '${scope}'`,
  );
};

const createStateScopeView = (
  backend: AgentToolStateBackend,
  pluginId: string,
  scope: AgentToolStateScopeName,
  scopeKey: PluginKvScope,
  readOnly: boolean,
): AgentToolStateScope =>
  Object.freeze({
    scope,
    scopeKey,
    readOnly,
    get: (key: string): unknown => backend.get(pluginId, scopeKey, key),
    set: (key: string, value: unknown): void => {
      if (readOnly) denyReadOnlyMutation(scope, 'write');
      backend.set(pluginId, scopeKey, key, value);
    },
    delete: (key: string): boolean => {
      if (readOnly) denyReadOnlyMutation(scope, 'delete from');
      return backend.delete(pluginId, scopeKey, key);
    },
    keys: (): readonly string[] => Object.freeze([...backend.keys(pluginId, scopeKey)]),
    all: (): Record<string, unknown> => Object.fromEntries(Object.entries(backend.all(pluginId, scopeKey))),
  });

/** Build strict scope views over the owning plugin's `plugin_kv` rows. */
export function createAgentToolState(options: AgentToolStateOptions): AgentToolState {
  assertStatePluginId(options.pluginId);
  const pluginId = options.pluginId;
  const sessionId = assertStateIdentifier(options.sessionId, 'sessionId');
  const workspaceId =
    options.workspaceId === undefined ? undefined : assertStateIdentifier(options.workspaceId, 'workspaceId');
  const view = (scope: AgentToolStateScopeName, scopeKey: PluginKvScope): AgentToolStateScope =>
    createStateScopeView(options.backend, pluginId, scope, scopeKey, options.readOnly);

  return Object.freeze({
    global: view('global', 'global'),
    ...(workspaceId !== undefined
      ? { workspace: view('workspace', `workspace:${workspaceId}` as const) }
      : {}),
    session: view('session', `session:${sessionId}` as const),
  });
}
