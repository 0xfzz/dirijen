/**
 * Plugin agent-tool meta-tools (`plugin_guide`, `plugin_execute`).
 *
 * Plugin tools stay behind two stable MCP tools (DC-2) and are forwarded over
 * the host bridge `/v1/plugin`; recall-only hosts return `PLUGINS_UNAVAILABLE`.
 * `tools/list` descriptions remain permanently static and neutral — active
 * plugin discovery is session-scoped through `plugin_guide`, never leaked via
 * the shared tool catalog.
 */
import type { BridgeClient } from './bridge-client.ts';
import { type McpToolSpec, requireToolSpec } from './operations.ts';
import { isPlainRecord, McpToolError, type McpToolHandler } from './protocol.ts';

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
