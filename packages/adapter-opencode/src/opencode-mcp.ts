/**
 * OpenCode MCP config discovery (`opencode.json` / `opencode.jsonc`, user + project).
 */

import { homedir } from 'node:os';
import { join } from 'node:path';
import { type McpServerStatus, mergeMcpStatus } from '@dirijen/core/adapter';
import { mcpStatusesFromRecord, readJsonConfig } from '@dirijen/exec';

async function readScopeConfigs(dir: string, scope: string): Promise<McpServerStatus[]> {
  const [jsonCfg, jsoncCfg] = await Promise.all([
    readJsonConfig(join(dir, 'opencode.json')),
    readJsonConfig(join(dir, 'opencode.jsonc'), { allowJsonc: true }),
  ]);
  return mergeMcpStatus(
    mcpStatusesFromRecord(jsonCfg?.mcp, { source: 'config', scope }),
    mcpStatusesFromRecord(jsoncCfg?.mcp, { source: 'config', scope }),
  );
}

/** Discover configured OpenCode MCP servers across user config and optional project `cwd`. */
export async function listOpencodeMcpServers(
  opts: { cwd?: string; env?: Record<string, string>; homeDir?: string } = {},
): Promise<McpServerStatus[]> {
  const home = opts.homeDir ?? homedir();
  const xdgConfig = opts.env?.XDG_CONFIG_HOME ?? join(home, '.config');
  const userDir = join(xdgConfig, 'opencode');

  const [userServers, projectServers] = await Promise.all([
    readScopeConfigs(userDir, 'user'),
    opts.cwd ? readScopeConfigs(opts.cwd, 'project') : Promise.resolve([]),
  ]);

  return mergeMcpStatus(userServers, projectServers);
}
