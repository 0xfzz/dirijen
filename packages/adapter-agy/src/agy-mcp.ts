/**
 * Antigravity (`agy`) MCP config discovery + CLI table fallback.
 */

import { join } from 'node:path';
import {
  type CliRunner,
  createCoreCliRunner,
  mcpStatusesFromRecord,
  normalizeMcpStatus,
  readJsonConfig,
  resolveHomeDir,
  sanitizeMcpTarget,
} from '@dirijen/adapter-utils';
import type { McpServerStatus } from '@dirijen/protocol/adapter';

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
  const home = resolveHomeDir(opts.env, opts.homeDir);
  const appDataDir = opts.appDataDir?.trim() || undefined;
  const configPath = appDataDir
    ? join(appDataDir, 'mcp_config.json')
    : join(home, '.gemini', 'antigravity', 'mcp_config.json');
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
