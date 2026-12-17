/**
 * Antigravity (`agy`) MCP config discovery + CLI table fallback.
 */

import { join } from 'node:path';
import {
  type AdapterIntegrationMethods,
  type CliRunner,
  createAdapterIntegrationMethods,
  createCoreCliRunner,
  isRecord,
  mcpEnvRecord,
  mcpStatusesFromRecord,
  normalizeMcpStatus,
  readJsonConfig,
  resolveHomeDir,
  sanitizeMcpTarget,
  updateJsonConfigObject,
} from '@dirijen/adapter-utils';
import type { McpServerSpec, McpServerStatus } from '@dirijen/protocol/adapter';

/** Parse `agy mcp list` whitespace/tab table when `mcp_config.json` is unavailable. */
export function parseAgyMcpTable(stdout: string): McpServerStatus[] {
  const lines = stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const out: McpServerStatus[] = [];

  for (const line of lines) {
    if (/^NAME\s+TYPE\s+STATUS\b/i.test(line)) continue;
    const cols = line.split(/\t+|\s{2,}/).map((c) => c.trim());
    const [name, typeRaw, statusRaw, targetRaw] = cols;
    if (!name || !typeRaw || !statusRaw) continue;

    const kind = typeRaw.toLowerCase();
    const transport: McpServerStatus['transport'] =
      kind === 'sse' ? 'sse' : kind === 'http' ? 'http' : 'stdio';
    const isUrl = Boolean(targetRaw && /^https?:\/\//i.test(targetRaw));
    const parts = targetRaw && !isUrl ? targetRaw.split(/\s+/) : undefined;
    const command = parts?.[0];
    const target = sanitizeMcpTarget({
      ...(isUrl && targetRaw !== undefined ? { url: targetRaw } : {}),
      ...(command === undefined ? {} : { command, args: parts?.slice(1) ?? [] }),
    });

    out.push({
      name,
      status: normalizeMcpStatus(statusRaw),
      source: 'config',
      scope: 'user',
      transport,
      ...(target ? { target } : {}),
    });
  }
  return out;
}

function agyMcpConfigPath(opts: {
  env?: Record<string, string>;
  homeDir?: string;
  appDataDir?: string;
}): string {
  const appDataDir = opts.appDataDir?.trim() || opts.env?.['AGY_APP_DATA_DIR']?.trim();
  if (appDataDir) return join(appDataDir, 'mcp_config.json');
  const home = resolveHomeDir(opts.env, opts.homeDir);
  return join(home, '.gemini', 'antigravity', 'mcp_config.json');
}

/** Discover configured Antigravity MCP servers from `~/.gemini/antigravity/mcp_config.json`. */
export async function listAgyMcpServers(
  opts: {
    env?: Record<string, string>;
    homeDir?: string;
    appDataDir?: string;
    binary?: string;
    runListCli?: () => Promise<string>;
    runCli?: CliRunner;
  } = {},
): Promise<McpServerStatus[]> {
  const appDataDir = opts.appDataDir?.trim() || opts.env?.['AGY_APP_DATA_DIR']?.trim() || undefined;
  const configPath = agyMcpConfigPath(opts);
  const config = await readJsonConfig(configPath);
  if (config?.['mcpServers']) {
    return mcpStatusesFromRecord(config['mcpServers'], { source: 'config', scope: 'user' });
  }

  try {
    if (opts.runListCli) {
      return parseAgyMcpTable(await opts.runListCli());
    }
    const run = opts.runCli ?? createCoreCliRunner();
    const args = ['mcp', 'list'];
    if (appDataDir) args.push('--app-data-dir', appDataDir);
    const { exitCode, stdout } = await run(opts.binary ?? 'agy', args, {
      ...(opts.env === undefined ? {} : { env: opts.env }),
      timeoutMs: 3_000,
    });
    return exitCode === 0 ? parseAgyMcpTable(stdout) : [];
  } catch {
    return [];
  }
}

function agyServerEntry(server: McpServerSpec): Record<string, unknown> {
  if (server.transport !== 'stdio') {
    if (!server.url) throw new Error(`MCP server '${server.name}' is missing its url`);
    return { url: server.url };
  }
  if (!server.command) throw new Error(`MCP server '${server.name}' is missing its command`);
  const env = mcpEnvRecord(server);
  return {
    command: server.command,
    ...(server.args && server.args.length > 0 ? { args: server.args } : {}),
    ...(env ? { env } : {}),
  };
}

/** Persist one MCP server in Antigravity's user `mcp_config.json`. */
export async function installAgyMcpServer(opts: {
  server: McpServerSpec;
  env?: Record<string, string>;
  homeDir?: string;
  appDataDir?: string;
}): Promise<{ location: string }> {
  const path = agyMcpConfigPath(opts);
  await updateJsonConfigObject(path, (data) => {
    const servers = isRecord(data['mcpServers']) ? { ...data['mcpServers'] } : {};
    servers[opts.server.name] = agyServerEntry(opts.server);
    data['mcpServers'] = servers;
  });
  return { location: path };
}

export function createAgyIntegrationMethods(appDataDir?: string): AdapterIntegrationMethods {
  return createAdapterIntegrationMethods({
    skillDirs: ({ cwd, env }) => {
      const home = resolveHomeDir(env);
      const profile = appDataDir?.trim() || env?.['AGY_APP_DATA_DIR']?.trim() || undefined;
      const userGeminiDir = profile ? join(profile, '..') : join(home, '.gemini', 'antigravity');
      return [
        ...(cwd ? [join(cwd, '.agent', 'skills'), join(cwd, '.agents', 'skills')] : []),
        ...(profile ? [join(profile, 'skills')] : []),
        join(userGeminiDir, 'skills'),
        join(home, '.agents', 'skills'),
      ];
    },
    listMcpServers: (opts) =>
      listAgyMcpServers({
        ...(opts.env === undefined ? {} : { env: opts.env }),
        ...(appDataDir === undefined ? {} : { appDataDir }),
      }),
    installMcpServer: (opts) =>
      installAgyMcpServer({
        server: opts.server,
        ...(opts.env === undefined ? {} : { env: opts.env }),
        ...(appDataDir === undefined ? {} : { appDataDir }),
      }),
  });
}
