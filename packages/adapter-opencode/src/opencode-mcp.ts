/**
 * OpenCode MCP config discovery (`opencode.json` / `opencode.jsonc`, user + project).
 */

import { join } from 'node:path';
import {
  type AdapterIntegrationMethods,
  createAdapterIntegrationMethods,
  isRecord,
  mcpEnvRecord,
  mcpStatusesFromRecord,
  readJsonConfig,
  resolveHomeDir,
  updateJsonConfigObject,
} from '@dirijen/exec';
import { stat } from '@dirijen/platform/fs';
import { type McpServerSpec, type McpServerStatus, mergeMcpStatus } from '@dirijen/protocol/adapter';

async function readScopeConfigs(dir: string, scope: string): Promise<McpServerStatus[]> {
  const [jsonCfg, jsoncCfg] = await Promise.all([
    readJsonConfig(join(dir, 'opencode.json')),
    readJsonConfig(join(dir, 'opencode.jsonc'), { allowJsonc: true }),
  ]);
  return mergeMcpStatus(
    mcpStatusesFromRecord(jsonCfg?.['mcp'], { source: 'config', scope }),
    mcpStatusesFromRecord(jsoncCfg?.['mcp'], { source: 'config', scope }),
  );
}

/** Discover configured OpenCode MCP servers across user config and optional project `cwd`. */
export async function listOpencodeMcpServers(
  opts: { cwd?: string; env?: Record<string, string>; homeDir?: string } = {},
): Promise<McpServerStatus[]> {
  const home = resolveHomeDir(opts.env, opts.homeDir);
  const xdgConfig = opts.env?.['XDG_CONFIG_HOME'] ?? join(home, '.config');
  const userDir = join(xdgConfig, 'opencode');

  const [userServers, projectServers] = await Promise.all([
    readScopeConfigs(userDir, 'user'),
    opts.cwd ? readScopeConfigs(opts.cwd, 'project') : Promise.resolve([]),
  ]);

  return mergeMcpStatus(userServers, projectServers);
}

function opencodeUserDir(home: string, env?: Record<string, string>): string {
  const xdgConfig = env?.['XDG_CONFIG_HOME'] ?? join(home, '.config');
  return join(xdgConfig, 'opencode');
}

async function opencodeConfigPath(dir: string): Promise<{ path: string; allowJsonc: boolean }> {
  for (const name of ['opencode.json', 'opencode.jsonc']) {
    const candidate = join(dir, name);
    if (
      await stat(candidate).then(
        (info) => info.isFile(),
        () => false,
      )
    ) {
      return { path: candidate, allowJsonc: name.endsWith('.jsonc') };
    }
  }
  return { path: join(dir, 'opencode.json'), allowJsonc: false };
}

function opencodeServerEntry(server: McpServerSpec): Record<string, unknown> {
  if (server.transport === 'stdio') {
    if (!server.command) throw new Error(`MCP server '${server.name}' is missing its command`);
    const environment = mcpEnvRecord(server);
    return {
      type: 'local',
      command: [server.command, ...(server.args ?? [])],
      enabled: true,
      ...(environment ? { environment } : {}),
    };
  }
  if (!server.url) throw new Error(`MCP server '${server.name}' is missing its url`);
  return { type: 'remote', url: server.url, enabled: true };
}

/** Persist one MCP server in OpenCode's user config (`opencode.json`/`.jsonc`). */
export async function installOpencodeMcpServer(opts: {
  server: McpServerSpec;
  env?: Record<string, string>;
  homeDir?: string;
}): Promise<{ location: string }> {
  const home = resolveHomeDir(opts.env, opts.homeDir);
  const target = await opencodeConfigPath(opencodeUserDir(home, opts.env));
  await updateJsonConfigObject(
    target.path,
    (data) => {
      const servers = isRecord(data['mcp']) ? { ...data['mcp'] } : {};
      servers[opts.server.name] = opencodeServerEntry(opts.server);
      data['mcp'] = servers;
    },
    { allowJsonc: target.allowJsonc },
  );
  return { location: target.path };
}

export function createOpencodeIntegrationMethods(): AdapterIntegrationMethods {
  return createAdapterIntegrationMethods({
    skillDirs: ({ cwd, env }) => {
      const home = resolveHomeDir(env);
      return [
        ...(cwd ? [join(cwd, '.opencode', 'skills'), join(cwd, '.agents', 'skills')] : []),
        join(opencodeUserDir(home, env), 'skills'),
        join(home, '.agents', 'skills'),
      ];
    },
    listMcpServers: (opts) =>
      listOpencodeMcpServers({
        ...(opts.cwd === undefined ? {} : { cwd: opts.cwd }),
        ...(opts.env === undefined ? {} : { env: opts.env }),
      }),
    installMcpServer: (opts) =>
      installOpencodeMcpServer({
        server: opts.server,
        ...(opts.env === undefined ? {} : { env: opts.env }),
      }),
  });
}
