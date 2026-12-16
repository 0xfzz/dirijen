/**
 * Codex MCP mapping (`mcpServerStatus/list`, `mcpServer/startupStatus/updated`,
 * and `codex mcp list --json`).
 */

import {
  type CliRunner,
  createCoreCliRunner,
  isRecord,
  normalizeMcpStatus,
  sanitizeMcpTarget,
  str,
} from '@dirijen/exec';
import { type McpServerStatus, mergeMcpStatus } from '@dirijen/protocol/adapter';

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
