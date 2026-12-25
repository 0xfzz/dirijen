/**
 * Codex MCP mapping (`mcpServerStatus/list`, `mcpServer/startupStatus/updated`,
 * and `codex mcp list --json`).
 */

import { join } from 'node:path';
import {
  type AdapterIntegrationMethods,
  type CliRunner,
  createCoreCliRunner,
  isRecord,
  normalizeMcpStatus,
  resolveConfigDir,
  resolveHomeDir,
  sanitizeMcpTarget,
  str,
} from '@dirijen/harness-kit';
import { createCtx } from '@dirijen/platform';
import type { AdapterCtx, McpServerSpec, McpServerStatus } from '@dirijen/protocol/adapter';
import { DirijenError, mergeMcpStatus, parseJson } from '@dirijen/protocol/adapter';
import { codexDescriptor } from './descriptor.ts';
import { createCtxIntegrationMethods } from './integration-methods.ts';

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
  const parsed: unknown = parseJson(stdout);
  if (parsed === undefined) return [];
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
  ctx?: AdapterCtx;
}): Promise<{ location: string }> {
  if (opts.server.transport !== 'stdio' || !opts.server.command) {
    throw new DirijenError('ADAPTER_INVALID', 'only stdio MCP servers can be installed for this harness');
  }
  const ctx = opts.ctx ?? createCtx({ quiet: true });
  const run = opts.runCli ?? createCoreCliRunner(ctx);
  const argv = ['mcp', 'add', opts.server.name, '--', opts.server.command, ...(opts.server.args ?? [])];
  const result = await run(opts.binary ?? codexDescriptor.binary, argv, {
    ...(opts.cwd === undefined ? {} : { cwd: opts.cwd }),
    ...(opts.env === undefined ? {} : { env: opts.env }),
    timeoutMs: codexDescriptor.timeouts.mcpInstallMs,
  });
  if (result.exitCode !== 0) {
    throw new DirijenError(
      'ADAPTER_FAILED',
      `harness rejected MCP server configuration (exit ${result.exitCode})`,
    );
  }
  return { location: 'codex user config' };
}

export function createCodexIntegrationMethods(
  binary: string = codexDescriptor.binary,
  ctx?: AdapterCtx,
): AdapterIntegrationMethods {
  const runtime = ctx ?? createCtx({ quiet: true });
  return createCtxIntegrationMethods(runtime, {
    skillDirs: ({ cwd, env }) => {
      const codexHome = resolveConfigDir({
        ...(env === undefined ? {} : { env }),
        envVar: codexDescriptor.configDir.envVar,
        defaultSubpath: codexDescriptor.configDir.defaultSubpath,
        homeDir: runtime.homeDir(),
      });
      const home = resolveHomeDir(env, runtime.homeDir());
      return [
        ...(cwd
          ? [join(cwd, codexDescriptor.configDir.defaultSubpath, 'skills'), join(cwd, '.agents', 'skills')]
          : []),
        join(codexHome, 'skills'),
        join(home, '.agents', 'skills'),
      ];
    },
    listMcpServers: (opts) =>
      listCodexMcpServers({
        binary,
        ...(opts.cwd === undefined ? {} : { cwd: opts.cwd }),
        ...(opts.env === undefined ? {} : { env: opts.env }),
        ctx: runtime,
      }),
    installMcpServer: (opts) =>
      installCodexMcpServer({
        server: opts.server,
        binary,
        ...(opts.cwd === undefined ? {} : { cwd: opts.cwd }),
        ...(opts.env === undefined ? {} : { env: opts.env }),
        ctx: runtime,
      }),
  });
}

/** Discover configured Codex MCP servers via `codex mcp list --json`. */
export async function listCodexMcpServers(
  opts: {
    cwd?: string;
    env?: Record<string, string>;
    binary?: string;
    runCli?: CliRunner;
    ctx?: AdapterCtx;
  } = {},
): Promise<McpServerStatus[]> {
  try {
    const run = opts.runCli ?? createCoreCliRunner(opts.ctx ?? createCtx({ quiet: true }));
    const { exitCode, stdout } = await run(opts.binary ?? codexDescriptor.binary, ['mcp', 'list', '--json'], {
      ...(opts.cwd === undefined ? {} : { cwd: opts.cwd }),
      ...(opts.env === undefined ? {} : { env: opts.env }),
      timeoutMs: codexDescriptor.timeouts.mcpListMs,
    });
    if (exitCode !== 0) return [];
    return parseCodexMcpListJson(stdout);
  } catch {
    return [];
  }
}
