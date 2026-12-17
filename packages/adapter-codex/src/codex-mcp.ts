/**
 * Codex MCP mapping (`mcpServerStatus/list`, `mcpServer/startupStatus/updated`,
 * and `codex mcp list --json`).
 */

import { join } from 'node:path';
import {
  type AdapterIntegrationMethods,
  type CliRunner,
  createAdapterIntegrationMethods,
  createCoreCliRunner,
  isRecord,
  normalizeMcpStatus,
  resolveConfigDir,
  resolveHomeDir,
  sanitizeMcpTarget,
  str,
} from '@dirijen/exec';
import { type McpServerSpec, type McpServerStatus, mergeMcpStatus } from '@dirijen/protocol/adapter';

function toolNamesFrom(raw: unknown): string[] | undefined {
  if (Array.isArray(raw)) {
    const names = raw.filter((item): item is string => typeof item === 'string');
    return names.length > 0 ? names : undefined;
  }
  if (isRecord(raw)) {
    const names = Object.keys(raw);
    return names.length > 0 ? names.sort() : undefined;
  }
  return undefined;
}

/** Map `codex app-server` `mcpServerStatus/list` RPC response into `McpServerStatus[]`. */
export function mcpStatusesFromListResponse(response: unknown): McpServerStatus[] {
  if (!isRecord(response) || !Array.isArray(response['data'])) return [];
  const out: McpServerStatus[] = [];

  for (const row of response['data']) {
    if (!isRecord(row)) continue;
    const name = str(row['name']);
    if (!name) continue;

    let status = normalizeMcpStatus(row['runtimeStatus']);
    if (status === 'configured' && row['authStatus'] === 'notLoggedIn') {
      status = 'needs_auth';
    }

    const origin = str(row['httpOrigin']);
    const target = origin ? sanitizeMcpTarget({ url: origin }) : undefined;
    const tools = toolNamesFrom(row['tools']);
    const error = str(row['toolsError']);

    out.push({
      name,
      status,
      source: 'runtime',
      ...(origin ? { transport: 'http' as const, ...(target ? { target } : {}) } : {}),
      ...(tools ? { tools } : {}),
      ...(error ? { error } : {}),
    });
  }
  return out;
}

/** Fold one `mcpServer/startupStatus/updated` notification onto current session MCP state. */
export function applyMcpStartupUpdate(
  current: readonly McpServerStatus[],
  params: unknown,
): McpServerStatus[] | undefined {
  if (!isRecord(params)) return undefined;
  const name = str(params['name']);
  if (!name) return undefined;

  const status = normalizeMcpStatus(params['status']);
  const error = str(params['error']) ?? str(params['failureReason']);
  const update: McpServerStatus = {
    name,
    status,
    source: 'runtime',
    ...(error ? { error } : {}),
  };
  return mergeMcpStatus(current, [update]);
}

/** Parse `codex mcp list --json` output cleanly, redacting credentials. */
export function parseCodexMcpListJson(stdout: string): McpServerStatus[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return [];
  }
  const rows = Array.isArray(parsed)
    ? parsed
    : isRecord(parsed) && Array.isArray(parsed['servers'])
      ? parsed['servers']
      : [];

  const out: McpServerStatus[] = [];
  for (const row of rows) {
    if (!isRecord(row)) continue;
    const name = str(row['name']);
    if (!name) continue;

    const transportObj = isRecord(row['transport']) ? row['transport'] : row;
    const url = str(transportObj['url']);
    const command = str(transportObj['command']);
    const args = Array.isArray(transportObj['args'])
      ? transportObj['args'].filter((v): v is string => typeof v === 'string')
      : undefined;
    const transportType = str(transportObj['type']);
    const transport: McpServerStatus['transport'] =
      transportType === 'sse'
        ? 'sse'
        : url || transportType === 'http' || transportType === 'streamable_http'
          ? 'http'
          : command
            ? 'stdio'
            : undefined;
    const disabled = row['enabled'] === false || row['disabled'] === true;
    const target = sanitizeMcpTarget({
      ...(command === undefined ? {} : { command }),
      ...(args === undefined ? {} : { args }),
      ...(url === undefined ? {} : { url }),
    });

    out.push({
      name,
      status: disabled ? 'disabled' : 'configured',
      source: 'config',
      scope: 'user',
      ...(transport ? { transport } : {}),
      ...(target ? { target } : {}),
    });
  }
  return out;
}

/** Persist one MCP stdio server through the harness's own config command. */
export async function installCodexMcpServer(opts: {
  server: McpServerSpec;
  cwd?: string;
  env?: Record<string, string>;
  binary?: string;
  runCli?: CliRunner;
}): Promise<{ location: string }> {
  if (opts.server.transport !== 'stdio' || !opts.server.command) {
    throw new Error('only stdio MCP servers can be installed for this harness');
  }
  const run = opts.runCli ?? createCoreCliRunner();
  const argv = ['mcp', 'add', opts.server.name, '--', opts.server.command, ...(opts.server.args ?? [])];
  const result = await run(opts.binary ?? 'codex', argv, {
    ...(opts.cwd === undefined ? {} : { cwd: opts.cwd }),
    ...(opts.env === undefined ? {} : { env: opts.env }),
    timeoutMs: 10_000,
  });
  if (result.exitCode !== 0) {
    throw new Error(`harness rejected MCP server configuration (exit ${result.exitCode})`);
  }
  return { location: 'codex user config' };
}

export function createCodexIntegrationMethods(binary = 'codex'): AdapterIntegrationMethods {
  return createAdapterIntegrationMethods({
    skillDirs: ({ cwd, env }) => {
      const codexHome = resolveConfigDir({
        ...(env === undefined ? {} : { env }),
        envVar: 'CODEX_HOME',
        defaultSubpath: '.codex',
      });
      const home = resolveHomeDir(env);
      return [
        ...(cwd ? [join(cwd, '.codex', 'skills'), join(cwd, '.agents', 'skills')] : []),
        join(codexHome, 'skills'),
        join(home, '.agents', 'skills'),
      ];
    },
    listMcpServers: (opts) =>
      listCodexMcpServers({
        binary,
        ...(opts.cwd === undefined ? {} : { cwd: opts.cwd }),
        ...(opts.env === undefined ? {} : { env: opts.env }),
      }),
    installMcpServer: (opts) =>
      installCodexMcpServer({
        server: opts.server,
        binary,
        ...(opts.cwd === undefined ? {} : { cwd: opts.cwd }),
        ...(opts.env === undefined ? {} : { env: opts.env }),
      }),
  });
}

/** Discover configured Codex MCP servers via `codex mcp list --json`. */
export async function listCodexMcpServers(
  opts: { cwd?: string; env?: Record<string, string>; binary?: string; runCli?: CliRunner } = {},
): Promise<McpServerStatus[]> {
  try {
    const run = opts.runCli ?? createCoreCliRunner();
    const { exitCode, stdout } = await run(opts.binary ?? 'codex', ['mcp', 'list', '--json'], {
      ...(opts.cwd === undefined ? {} : { cwd: opts.cwd }),
      ...(opts.env === undefined ? {} : { env: opts.env }),
      timeoutMs: 3_000,
    });
    if (exitCode !== 0) return [];
    return parseCodexMcpListJson(stdout);
  } catch {
    return [];
  }
}
