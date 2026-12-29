/**
 * Claude Code MCP discovery + runtime init extraction.
 */

import { join } from 'node:path';
import {
  type AdapterIntegrationMethods,
  isRecord,
  type Line,
  mcpEnvRecord,
  mcpStatusesFromRecord,
  normalizeMcpStatus,
  resolveConfigDir,
  resolveHomeDir,
  str,
} from '@dirijen/harness-kit';
import { createCtx } from '@dirijen/platform';
import {
  type AdapterCtx,
  DirijenError,
  type McpServerSpec,
  type McpServerStatus,
  mergeMcpStatus,
} from '@dirijen/protocol/adapter';
import { claudeDescriptor } from './descriptor.ts';
import { createCtxIntegrationMethods } from './integration-methods.ts';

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

function withoutHomeEnv(env: Record<string, string | undefined>): Record<string, string | undefined> {
  const {
    HOME: _home,
    USERPROFILE: _userProfile,
    [claudeDescriptor.configDir.envVar]: _configDir,
    ...rest
  } = env;
  return rest;
}

async function readJsonObject(ctx: AdapterCtx, path: string): Promise<Record<string, unknown> | undefined> {
  let text: string;
  try {
    text = await ctx.fs.readFile(path, 'utf8');
  } catch (error) {
    if ((error as { code?: string }).code === 'ENOENT') return undefined;
    throw new DirijenError('ADAPTER_FAILED', `cannot read harness config: ${String(error)}`);
  }
  const parsed: unknown = JSON.parse(text);
  return isRecord(parsed) ? parsed : undefined;
}

async function updateJsonObjectExclusive(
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
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new DirijenError('ADAPTER_INVALID', 'existing harness config is not a valid JSON object');
    }
    if (!isRecord(parsed)) {
      throw new DirijenError('ADAPTER_INVALID', 'existing harness config is not a valid JSON object');
    }
    data = parsed;
  }
  mutate(data);
  await ctx.fs.write(path, `${JSON.stringify(data, null, 2)}\n`);
}

const pendingConfigWrites = new Map<string, Promise<void>>();

async function updateJsonObject(
  ctx: AdapterCtx,
  path: string,
  mutate: (data: Record<string, unknown>) => void,
): Promise<void> {
  const previous = pendingConfigWrites.get(path) ?? Promise.resolve();
  const update = () => updateJsonObjectExclusive(ctx, path, mutate);
  const current = previous.then(update, update);
  pendingConfigWrites.set(path, current);
  try {
    await current;
  } finally {
    if (pendingConfigWrites.get(path) === current) pendingConfigWrites.delete(path);
  }
}

/** Discover configured Claude MCP servers across `~/.claude.json` and `<cwd>/.mcp.json`. */
export async function listClaudeMcpServers(
  opts: { cwd?: string; env?: Record<string, string>; homeDir?: string; ctx?: AdapterCtx } = {},
): Promise<McpServerStatus[]> {
  const ctx = opts.ctx ?? createCtx({ quiet: true });
  const rawEnv = { ...ctx.env(), ...(opts.env ?? {}) };
  const isolatedHome = opts.homeDir !== undefined && opts.env === undefined;
  const env = isolatedHome ? withoutHomeEnv(rawEnv) : rawEnv;
  const homeDir = opts.homeDir ?? ctx.homeDir();
  const home = resolveHomeDir(env, homeDir);
  const configDir = resolveConfigDir({
    env,
    envVar: claudeDescriptor.configDir.envVar,
    defaultSubpath: claudeDescriptor.configDir.defaultSubpath,
    homeDir,
  });
  const [dirConfig, homeConfig, projectConfig] = await Promise.all([
    readJsonObject(ctx, join(configDir, claudeDescriptor.configDir.configFile)),
    readJsonObject(ctx, join(home, claudeDescriptor.configDir.configFile)),
    opts.cwd
      ? readJsonObject(ctx, join(opts.cwd, claudeDescriptor.projectConfigFile))
      : Promise.resolve(undefined),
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
    if (!server.url) {
      throw new DirijenError('ADAPTER_INVALID', `MCP server '${server.name}' is missing its url`);
    }
    return { type: server.transport, url: server.url };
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

async function claudeUserConfigPath(
  ctx: AdapterCtx,
  opts: {
    env?: Record<string, string>;
    homeDir?: string;
  },
): Promise<{ configDir: string; home: string; path: string }> {
  const rawEnv = { ...ctx.env(), ...(opts.env ?? {}) };
  const isolatedHome = opts.homeDir !== undefined && opts.env === undefined;
  const env = isolatedHome ? withoutHomeEnv(rawEnv) : rawEnv;
  const homeDir = opts.homeDir ?? ctx.homeDir();
  const home = resolveHomeDir(env, homeDir);
  const configDir = resolveConfigDir({
    env,
    envVar: claudeDescriptor.configDir.envVar,
    defaultSubpath: claudeDescriptor.configDir.defaultSubpath,
    homeDir,
  });
  const dirConfig = join(configDir, claudeDescriptor.configDir.configFile);
  const homeConfig = join(home, claudeDescriptor.configDir.configFile);
  for (const candidate of [dirConfig, homeConfig]) {
    if (
      await ctx.fs.stat(candidate).then(
        (info) => info.isFile(),
        () => false,
      )
    ) {
      return { configDir, home, path: candidate };
    }
  }
  const configuredDir = env[claudeDescriptor.configDir.envVar]?.trim();
  return { configDir, home, path: configuredDir ? dirConfig : homeConfig };
}

/** Persist one MCP server in Claude's user config (`~/.claude.json` / configured dir). */
export async function installClaudeMcpServer(opts: {
  server: McpServerSpec;
  env?: Record<string, string>;
  homeDir?: string;
  ctx?: AdapterCtx;
}): Promise<{ location: string }> {
  const ctx = opts.ctx ?? createCtx({ quiet: true });
  const target = await claudeUserConfigPath(ctx, {
    ...(opts.env === undefined ? {} : { env: opts.env }),
    ...(opts.homeDir === undefined ? {} : { homeDir: opts.homeDir }),
  });
  await updateJsonObject(ctx, target.path, (data) => {
    const servers = isRecord(data['mcpServers']) ? { ...data['mcpServers'] } : {};
    servers[opts.server.name] = claudeServerEntry(opts.server);
    data['mcpServers'] = servers;
  });
  return { location: target.path };
}

export function createClaudeIntegrationMethods(ctx?: AdapterCtx): AdapterIntegrationMethods {
  const runtime = ctx ?? createCtx({ quiet: true });
  const handlers = {
    skillDirs: ({ cwd, env }: { cwd?: string; env?: Record<string, string> }) => {
      const mergedEnv = { ...runtime.env(), ...(env ?? {}) };
      const home = resolveHomeDir(mergedEnv, runtime.homeDir());
      const configDir = resolveConfigDir({
        env: mergedEnv,
        envVar: claudeDescriptor.configDir.envVar,
        defaultSubpath: claudeDescriptor.configDir.defaultSubpath,
        homeDir: runtime.homeDir(),
      });
      return [
        ...(cwd
          ? [join(cwd, claudeDescriptor.configDir.defaultSubpath, 'skills'), join(cwd, '.agents', 'skills')]
          : []),
        join(configDir, 'skills'),
        join(home, '.agents', 'skills'),
      ];
    },
    listMcpServers: (opts: { cwd?: string; env?: Record<string, string> }) =>
      listClaudeMcpServers({
        ...(opts.cwd === undefined ? {} : { cwd: opts.cwd }),
        ...(opts.env === undefined ? {} : { env: opts.env }),
        ctx: runtime,
      }),
    installMcpServer: (opts: { server: McpServerSpec; cwd?: string; env?: Record<string, string> }) =>
      installClaudeMcpServer({
        server: opts.server,
        ...(opts.env === undefined ? {} : { env: opts.env }),
        ctx: runtime,
      }),
  };
  return createCtxIntegrationMethods(runtime, handlers);
}
