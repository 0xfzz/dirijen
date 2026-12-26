/**
 * Plugin agent-tool meta-tools (`plugin_guide`, `plugin_execute`).
 *
 * Plugin tools stay behind two stable MCP tools (DC-2) and are forwarded over
 * the host bridge `/v1/plugin`; recall-only hosts return `PLUGINS_UNAVAILABLE`.
 */
import type { BridgeClient } from './bridge-client.ts';
import { type McpToolSpec, requireToolSpec } from './operations.ts';
import {
  extractActivePluginsFromGuideResult,
  formatPluginExecuteDescription,
  formatPluginGuideDescription,
} from './plugin-description.ts';
import { isPlainRecord, McpToolError, type McpToolHandler } from './protocol.ts';
import type { ToolDescriptionResolver } from './server.ts';

const PLUGIN_DESCRIPTION_TIMEOUT_MS = 2_000;

export interface PluginToolOptions {
  readonly bridge: BridgeClient;
}

export interface RegisteredPluginTool {
  readonly spec: McpToolSpec;
  readonly handler: McpToolHandler;
}

function optionalPlugin(args: Record<string, unknown>): string | undefined {
  const value = args['plugin'];
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value.trim() === '') {
    throw new McpToolError('INVALID_PARAMS', "'plugin' must be a non-empty string");
  }
  return value.trim();
}

function guideHandler(options: PluginToolOptions): McpToolHandler {
  return async (args, context) => {
    const plugin = optionalPlugin(args);
    return options.bridge.callPlugin(
      { action: 'guide', ...(plugin !== undefined ? { plugin } : {}) },
      { signal: context.signal },
    );
  };
}

function executeHandler(options: PluginToolOptions): McpToolHandler {
  return async (args, context) => {
    const tool = args['tool'];
    if (typeof tool !== 'string' || tool.trim() === '') {
      throw new McpToolError('INVALID_PARAMS', "'tool' must be a non-empty plugin tool name");
    }
    const trimmedTool = tool.trim();
    if (trimmedTool === 'plugin_guide' || trimmedTool === 'plugin_execute') {
      throw new McpToolError('INVALID_PARAMS', 'plugin meta-tools cannot be invoked recursively');
    }
    const plugin = optionalPlugin(args);
    const rawArgs = args['args'];
    if (rawArgs !== undefined && !isPlainRecord(rawArgs)) {
      throw new McpToolError('INVALID_PARAMS', "'args' must be a JSON object");
    }
    const toolArgs: Record<string, unknown> = isPlainRecord(rawArgs) ? rawArgs : {};
    return options.bridge.callPlugin(
      {
        action: 'execute',
        ...(plugin !== undefined ? { plugin } : {}),
        tool: trimmedTool,
        args: toolArgs,
      },
      { signal: context.signal, timeoutMs: 125_000 },
    );
  };
}

export function createPluginTools(options: PluginToolOptions): readonly RegisteredPluginTool[] {
  return [
    { spec: requireToolSpec('plugin_guide'), handler: guideHandler(options) },
    { spec: requireToolSpec('plugin_execute'), handler: executeHandler(options) },
  ];
}

/**
 * Enrich `plugin_guide` / `plugin_execute` descriptions on `tools/list` with
 * active plugins holding `agent:tools`. Performs at most one bounded bridge
 * call per `tools/list` and fails soft back to static descriptions on error.
 */
export function createPluginDescriptionResolver(options: PluginToolOptions): ToolDescriptionResolver {
  const guideSpec = requireToolSpec('plugin_guide');
  const executeSpec = requireToolSpec('plugin_execute');
  return async (context) => {
    if (!options.bridge.configured) return new Map();
    try {
      const raw = await options.bridge.callPlugin(
        { action: 'guide' },
        { signal: context.signal, timeoutMs: PLUGIN_DESCRIPTION_TIMEOUT_MS },
      );
      const plugins = extractActivePluginsFromGuideResult(raw);
      if (plugins.length === 0) return new Map();
      return new Map<string, string>([
        ['plugin_guide', formatPluginGuideDescription(guideSpec.description, plugins)],
        ['plugin_execute', formatPluginExecuteDescription(executeSpec.description, plugins)],
      ]);
    } catch {
      return new Map();
    }
  };
}
