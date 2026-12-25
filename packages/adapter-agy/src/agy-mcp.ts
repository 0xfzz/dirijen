/**
 * Antigravity (`agy`) MCP config discovery + CLI table fallback.
 */

import { join } from 'node:path';
import {
  type AdapterIntegrationMethods,
  type CliRunner,
  createCoreCliRunner,
  isRecord,
  mcpEnvRecord,
  mcpStatusesFromRecord,
  normalizeMcpStatus,
  readJsonConfig,
  resolveHomeDir,
  sanitizeMcpTarget,
} from '@dirijen/harness-kit';
import { createCtx } from '@dirijen/platform';
import type { AdapterCtx, McpServerSpec, McpServerStatus } from '@dirijen/protocol/adapter';
import { DirijenError, parseJson } from '@dirijen/protocol/adapter';
import { agyDescriptor } from './descriptor.ts';
import { createCtxIntegrationMethods } from './integration-methods.ts';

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
  ctx?: AdapterCtx;
}): string {
  const appDataDir = opts.appDataDir?.trim() || opts.env?.[agyDescriptor.appDataDirEnv]?.trim();
  if (appDataDir) return join(appDataDir, agyDescriptor.mcpConfigFile);
  const home = resolveHomeDir(opts.env, opts.homeDir ?? opts.ctx?.homeDir());
  return join(home, agyDescriptor.defaultHomeSubpath, agyDescriptor.appDir, agyDescriptor.mcpConfigFile);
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
    ctx?: AdapterCtx;
  } = {},
): Promise<McpServerStatus[]> {
  const ctx = opts.ctx ?? createCtx({ quiet: true });
  const appDataDir = opts.appDataDir?.trim() || opts.env?.[agyDescriptor.appDataDirEnv]?.trim() || undefined;
  const configPath = agyMcpConfigPath({ ...opts, ctx });
  const config = await readJsonConfig(configPath, { ctx });
  if (config?.['mcpServers']) {
    return mcpStatusesFromRecord(config['mcpServers'], { source: 'config', scope: 'user' });
  }

  try {
    if (opts.runListCli) {
      return parseAgyMcpTable(await opts.runListCli());
    }
    const run = opts.runCli ?? createCoreCliRunner(ctx);
    const args = ['mcp', 'list'];
    if (appDataDir) args.push(agyDescriptor.appDataDirFlag, appDataDir);
    const { exitCode, stdout } = await run(opts.binary ?? agyDescriptor.binary, args, {
      ...(opts.env === undefined ? {} : { env: opts.env }),
      timeoutMs: agyDescriptor.timeouts.mcpListMs,
    });
    return exitCode === 0 ? parseAgyMcpTable(stdout) : [];
  } catch {
    return [];
  }
}

function agyServerEntry(server: McpServerSpec): Record<string, unknown> {
  if (server.transport !== 'stdio') {
    if (!server.url) {
      throw new DirijenError('ADAPTER_INVALID', `MCP server '${server.name}' is missing its url`);
    }
    return { url: server.url };
  }
  if (!server.command) {
    throw new DirijenError('ADAPTER_INVALID', `MCP server '${server.name}' is missing its command`);
  }
  const env = mcpEnvRecord(server);
  return {
    command: server.command,
    ...(server.args && server.args.length > 0 ? { args: server.args } : {}),
    ...(env ? { env } : {}),
  };
}

/** Persist one MCP server in Antigravity's user `mcp_config.json`. */
async function updateJsonConfigObject(
  ctx: AdapterCtx,
  path: string,
  mutate: (data: Record<string, unknown>) => void,
): Promise<void> {
  let data: Record<string, unknown> = {};
  let text: string | undefined;
  try {
    text = await ctx.fs.readFile(path, 'utf8');
  } catch (error) {
    if ((error as { code?: string }).code !== 'ENOENT') {
      throw new DirijenError('ADAPTER_FAILED', 'cannot read existing harness config');
    }
  }
  if (text !== undefined) {
    const parsed: unknown = parseJson(text);
    if (!isRecord(parsed)) {
      throw new DirijenError('ADAPTER_INVALID', 'existing harness config is not a valid JSON object');
    }
    data = parsed;
  }
  mutate(data);
  await ctx.fs.write(path, `${JSON.stringify(data, null, 2)}\n`);
}

export async function installAgyMcpServer(opts: {
  server: McpServerSpec;
  env?: Record<string, string>;
  homeDir?: string;
  appDataDir?: string;
  ctx?: AdapterCtx;
}): Promise<{ location: string }> {
  const ctx = opts.ctx ?? createCtx({ quiet: true });
  const path = agyMcpConfigPath({ ...opts, ctx });
  await updateJsonConfigObject(ctx, path, (data) => {
    const servers = isRecord(data['mcpServers']) ? { ...data['mcpServers'] } : {};
    servers[opts.server.name] = agyServerEntry(opts.server);
    data['mcpServers'] = servers;
  });
  return { location: path };
}

export function createAgyIntegrationMethods(
  appDataDir?: string,
  ctx?: AdapterCtx,
): AdapterIntegrationMethods {
  const runtime = ctx ?? createCtx({ quiet: true });
  return createCtxIntegrationMethods(runtime, {
    skillDirs: ({ cwd, env }) => {
      const home = resolveHomeDir(env, runtime.homeDir());
      const profile = appDataDir?.trim() || env?.[agyDescriptor.appDataDirEnv]?.trim() || undefined;
      const userGeminiDir = profile
        ? join(profile, '..')
        : join(home, agyDescriptor.defaultHomeSubpath, agyDescriptor.appDir);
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
        ctx: runtime,
      }),
    installMcpServer: (opts) =>
      installAgyMcpServer({
        server: opts.server,
        ...(opts.env === undefined ? {} : { env: opts.env }),
        ...(appDataDir === undefined ? {} : { appDataDir }),
        ctx: runtime,
      }),
  });
}
