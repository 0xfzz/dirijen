/**
 * Claude Code MCP discovery + runtime init extraction.
 */

import { join } from 'node:path';
import {
  type AdapterIntegrationMethods,
  createAdapterIntegrationMethods,
  isRecord,
  type Line,
  mcpEnvRecord,
  mcpStatusesFromRecord,
  normalizeMcpStatus,
  readJsonConfig,
  resolveConfigDir,
  resolveHomeDir,
  str,
  updateJsonConfigObject,
} from '@dirijen/exec';
import { stat } from '@dirijen/platform/fs';
import { type McpServerSpec, type McpServerStatus, mergeMcpStatus } from '@dirijen/protocol/adapter';

const normalizeServerKey = (name: string): string => name.replace(/[^a-zA-Z0-9_-]/g, '_');

/** Group `mcp__<server>__<tool>` entries emitted in Claude's `system/init.tools`. */
function groupClaudeMcpTools(rawTools: unknown, serverNames: readonly string[]): Map<string, string[]> {
  const byServer = new Map<string, string[]>();
  if (!Array.isArray(rawTools)) return byServer;

  // Match longest normalized prefix first so `foo_bar` beats `foo`.
  const prefixes = serverNames
    .map((name) => ({ name, prefix: `mcp__${normalizeServerKey(name)}__` }))
    .sort((a, b) => b.prefix.length - a.prefix.length);

  for (const rawTool of rawTools) {
    if (typeof rawTool !== 'string' || !rawTool.startsWith('mcp__')) continue;
    const matched = prefixes.find((entry) => rawTool.startsWith(entry.prefix));
    if (!matched) continue;
    const toolName = rawTool.slice(matched.prefix.length);
    if (!toolName) continue;
    const list = byServer.get(matched.name) ?? [];
    list.push(toolName);
    byServer.set(matched.name, list);
  }
  return byServer;
}

/** Extract runtime MCP connection statuses from Claude's `system/init` NDJSON frame. */
export function extractClaudeMcpServers(line: Line): McpServerStatus[] | undefined {
  if (line['type'] !== 'system' || line['subtype'] !== 'init') return undefined;
  if (!Array.isArray(line['mcp_servers'])) return undefined;

  const records = line['mcp_servers'].filter((entry): entry is Record<string, unknown> => isRecord(entry));
  const names = records.map((entry) => str(entry['name'])).filter((n): n is string => Boolean(n));
  const toolGroups = groupClaudeMcpTools(line['tools'], names);

  const out: McpServerStatus[] = [];
  for (const entry of records) {
    const name = str(entry['name']);
    if (!name) continue;
    const scope = str(entry['source']);
    const error = str(entry['error']);
    const tools = toolGroups.get(name);
    out.push({
      name,
      status: normalizeMcpStatus(entry['status']),
      source: 'runtime',
      ...(scope ? { scope } : {}),
      ...(tools ? { tools } : {}),
      ...(error ? { error } : {}),
    });
  }
  return out;
}

/** Discover configured Claude MCP servers across `~/.claude.json` and `<cwd>/.mcp.json`. */
export async function listClaudeMcpServers(
  opts: { cwd?: string; env?: Record<string, string>; homeDir?: string } = {},
): Promise<McpServerStatus[]> {
  const home = resolveHomeDir(opts.env, opts.homeDir);
  const configDir = resolveConfigDir({
    ...(opts.env === undefined ? {} : { env: opts.env }),
    envVar: 'CLAUDE_CONFIG_DIR',
    defaultSubpath: '.claude',
    ...(opts.homeDir === undefined ? {} : { homeDir: opts.homeDir }),
  });
  const [dirConfig, homeConfig, projectConfig] = await Promise.all([
    readJsonConfig(join(configDir, '.claude.json')),
    readJsonConfig(join(home, '.claude.json')),
    opts.cwd ? readJsonConfig(join(opts.cwd, '.mcp.json')) : Promise.resolve(undefined),
  ]);
  const userConfig = dirConfig ?? homeConfig;

  const userServers = mcpStatusesFromRecord(userConfig?.['mcpServers'], {
    source: 'config',
    scope: 'user',
  });

  const projectMap =
    opts.cwd && isRecord(userConfig?.['projects']) ? userConfig['projects'][opts.cwd] : undefined;
  const projectLocal = isRecord(projectMap) ? projectMap : undefined;
  const disabledSet = new Set(
    Array.isArray(projectLocal?.['disabledMcpServers'])
      ? projectLocal['disabledMcpServers'].filter((v): v is string => typeof v === 'string')
      : [],
  );

  const localServers = mcpStatusesFromRecord(projectLocal?.['mcpServers'], {
    source: 'config',
    scope: 'local',
  });
  const projectServers = mcpStatusesFromRecord(projectConfig?.['mcpServers'], {
    source: 'config',
    scope: 'project',
  });

  const merged = mergeMcpStatus(userServers, projectServers, localServers);
  if (disabledSet.size === 0) return merged;
  return merged.map((entry) => (disabledSet.has(entry.name) ? { ...entry, status: 'disabled' } : entry));
}

function claudeServerEntry(server: McpServerSpec): Record<string, unknown> {
  if (server.transport !== 'stdio') {
    if (!server.url) throw new Error(`MCP server '${server.name}' is missing its url`);
    return { type: server.transport, url: server.url };
  }
  if (!server.command) throw new Error(`MCP server '${server.name}' is missing its command`);
  const env = mcpEnvRecord(server);
  return {
    command: server.command,
    ...(server.args && server.args.length > 0 ? { args: server.args } : {}),
    ...(env ? { env } : {}),
  };
}

async function claudeUserConfigPath(opts: {
  env?: Record<string, string>;
  homeDir?: string;
}): Promise<{ configDir: string; home: string; path: string }> {
  const home = resolveHomeDir(opts.env, opts.homeDir);
  const configDir = resolveConfigDir({
    ...(opts.env === undefined ? {} : { env: opts.env }),
    envVar: 'CLAUDE_CONFIG_DIR',
    defaultSubpath: '.claude',
    ...(opts.homeDir === undefined ? {} : { homeDir: opts.homeDir }),
  });
  const dirConfig = join(configDir, '.claude.json');
  const homeConfig = join(home, '.claude.json');
  for (const candidate of [dirConfig, homeConfig]) {
    if (
      await stat(candidate).then(
        (info) => info.isFile(),
        () => false,
      )
    ) {
      return { configDir, home, path: candidate };
    }
  }
  const configuredDir = opts.env?.['CLAUDE_CONFIG_DIR']?.trim();
  return { configDir, home, path: configuredDir ? dirConfig : homeConfig };
}

/** Persist one MCP server in Claude's user config (`~/.claude.json` / configured dir). */
export async function installClaudeMcpServer(opts: {
  server: McpServerSpec;
  env?: Record<string, string>;
  homeDir?: string;
}): Promise<{ location: string }> {
  const target = await claudeUserConfigPath({
    ...(opts.env === undefined ? {} : { env: opts.env }),
    ...(opts.homeDir === undefined ? {} : { homeDir: opts.homeDir }),
  });
  await updateJsonConfigObject(target.path, (data) => {
    const servers = isRecord(data['mcpServers']) ? { ...data['mcpServers'] } : {};
    servers[opts.server.name] = claudeServerEntry(opts.server);
    data['mcpServers'] = servers;
  });
  return { location: target.path };
}

export function createClaudeIntegrationMethods(): AdapterIntegrationMethods {
  return createAdapterIntegrationMethods({
    skillDirs: ({ cwd, env }) => {
      const home = resolveHomeDir(env);
      const configDir = resolveConfigDir({
        ...(env === undefined ? {} : { env }),
        envVar: 'CLAUDE_CONFIG_DIR',
        defaultSubpath: '.claude',
      });
      return [
        ...(cwd ? [join(cwd, '.claude', 'skills'), join(cwd, '.agents', 'skills')] : []),
        join(configDir, 'skills'),
        join(home, '.agents', 'skills'),
      ];
    },
    listMcpServers: (opts) =>
      listClaudeMcpServers({
        ...(opts.cwd === undefined ? {} : { cwd: opts.cwd }),
        ...(opts.env === undefined ? {} : { env: opts.env }),
      }),
    installMcpServer: (opts) =>
      installClaudeMcpServer({
        server: opts.server,
        ...(opts.env === undefined ? {} : { env: opts.env }),
      }),
  });
}
