/**
 * OpenCode MCP config discovery (`opencode.json` / `opencode.jsonc`, user + project).
 */

import { join } from 'node:path';
import {
  type AdapterIntegrationMethods,
  isRecord,
  mcpEnvRecord,
  mcpStatusesFromRecord,
  parseJsonc,
  resolveHomeDir,
} from '@dirijen/harness-kit';
import { createCtx } from '@dirijen/platform';
import {
  type AdapterCtx,
  DirijenError,
  type McpServerSpec,
  type McpServerStatus,
  mergeMcpStatus,
  parseJson,
} from '@dirijen/protocol/adapter';
import { opencodeDescriptor } from './descriptor.ts';
import { createCtxIntegrationMethods } from './integration-methods.ts';

function withoutHomeEnv(env: Record<string, string | undefined>): Record<string, string | undefined> {
  const {
    HOME: _home,
    USERPROFILE: _userProfile,
    [opencodeDescriptor.configDir.envVar]: _xdgConfig,
    [opencodeDescriptor.dataDir.envVar]: _xdgData,
    ...rest
  } = env;
  return rest;
}

async function readJsonObject(
  ctx: AdapterCtx,
  path: string,
  allowJsonc = false,
): Promise<Record<string, unknown> | undefined> {
  try {
    const raw = await ctx.fs.readFile(path, 'utf8');
    const parsed: unknown = allowJsonc ? parseJsonc(raw) : parseJson(raw);
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

async function updateJsonObject(
  ctx: AdapterCtx,
  path: string,
  mutate: (data: Record<string, unknown>) => void,
  opts: { allowJsonc?: boolean } = {},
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
    const parsed: unknown = opts.allowJsonc === true ? parseJsonc(text) : parseJson(text);
    if (!isRecord(parsed)) {
      throw new DirijenError('ADAPTER_INVALID', 'existing harness config is not a valid JSON object');
    }
    data = parsed;
  }
  mutate(data);
  await ctx.fs.write(path, `${JSON.stringify(data, null, 2)}\n`);
}

async function readScopeConfigs(ctx: AdapterCtx, dir: string, scope: string): Promise<McpServerStatus[]> {
  const [jsonCfg, jsoncCfg] = await Promise.all([
    readJsonObject(ctx, join(dir, opencodeDescriptor.configFiles[0])),
    readJsonObject(ctx, join(dir, opencodeDescriptor.configFiles[1]), true),
  ]);
  return mergeMcpStatus(
    mcpStatusesFromRecord(jsonCfg?.['mcp'], { source: 'config', scope }),
    mcpStatusesFromRecord(jsoncCfg?.['mcp'], { source: 'config', scope }),
  );
}

/** Discover configured OpenCode MCP servers across user config and optional project `cwd`. */
export async function listOpencodeMcpServers(
  opts: { cwd?: string; env?: Record<string, string>; homeDir?: string; ctx?: AdapterCtx } = {},
): Promise<McpServerStatus[]> {
  const ctx = opts.ctx ?? createCtx({ quiet: true });
  const rawEnv = { ...ctx.env(), ...(opts.env ?? {}) };
  const env = opts.homeDir !== undefined && opts.env === undefined ? withoutHomeEnv(rawEnv) : rawEnv;
  const home = resolveHomeDir(env, opts.homeDir ?? ctx.homeDir());
  const xdgConfig =
    env[opencodeDescriptor.configDir.envVar] ?? join(home, opencodeDescriptor.configDir.defaultSubpath);
  const userDir = join(xdgConfig, opencodeDescriptor.appDir);

  const [userServers, projectServers] = await Promise.all([
    readScopeConfigs(ctx, userDir, 'user'),
    opts.cwd ? readScopeConfigs(ctx, opts.cwd, 'project') : Promise.resolve([]),
  ]);

  return mergeMcpStatus(userServers, projectServers);
}

function opencodeUserDir(home: string, env?: Record<string, string | undefined>): string {
  const xdgConfig =
    env?.[opencodeDescriptor.configDir.envVar] ?? join(home, opencodeDescriptor.configDir.defaultSubpath);
  return join(xdgConfig, opencodeDescriptor.appDir);
}

async function opencodeConfigPath(
  ctx: AdapterCtx,
  dir: string,
): Promise<{ path: string; allowJsonc: boolean }> {
  for (const name of opencodeDescriptor.configFiles) {
    const candidate = join(dir, name);
    if (
      await ctx.fs.stat(candidate).then(
        (info) => info.isFile(),
        () => false,
      )
    ) {
      return { path: candidate, allowJsonc: name.endsWith('.jsonc') };
    }
  }
  return { path: join(dir, opencodeDescriptor.configFiles[0]), allowJsonc: false };
}

function opencodeServerEntry(server: McpServerSpec): Record<string, unknown> {
  if (server.transport === 'stdio') {
    if (!server.command) {
      throw new DirijenError('ADAPTER_INVALID', `MCP server '${server.name}' is missing its command`);
    }
    const environment = mcpEnvRecord(server);
    return {
      type: 'local',
      command: [server.command, ...(server.args ?? [])],
      enabled: true,
      ...(environment ? { environment } : {}),
    };
  }
  if (!server.url) {
    throw new DirijenError('ADAPTER_INVALID', `MCP server '${server.name}' is missing its url`);
  }
  return { type: 'remote', url: server.url, enabled: true };
}

/** Persist one MCP server in OpenCode's user config (`opencode.json`/`.jsonc`). */
export async function installOpencodeMcpServer(opts: {
  server: McpServerSpec;
  env?: Record<string, string>;
  homeDir?: string;
  ctx?: AdapterCtx;
}): Promise<{ location: string }> {
  const ctx = opts.ctx ?? createCtx({ quiet: true });
  const rawEnv = { ...ctx.env(), ...(opts.env ?? {}) };
  const env = opts.homeDir !== undefined && opts.env === undefined ? withoutHomeEnv(rawEnv) : rawEnv;
  const home = resolveHomeDir(env, opts.homeDir ?? ctx.homeDir());
  const target = await opencodeConfigPath(ctx, opencodeUserDir(home, env));
  await updateJsonObject(
    ctx,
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

export function createOpencodeIntegrationMethods(ctx?: AdapterCtx): AdapterIntegrationMethods {
  const runtime = ctx ?? createCtx({ quiet: true });
  return createCtxIntegrationMethods(runtime, {
    skillDirs: ({ cwd, env }) => {
      const mergedEnv = { ...runtime.env(), ...(env ?? {}) };
      const home = resolveHomeDir(mergedEnv, runtime.homeDir());
      return [
        ...(cwd ? [join(cwd, '.opencode', 'skills'), join(cwd, '.agents', 'skills')] : []),
        join(opencodeUserDir(home, mergedEnv), 'skills'),
        join(home, '.agents', 'skills'),
      ];
    },
    listMcpServers: (opts) =>
      listOpencodeMcpServers({
        ...(opts.cwd === undefined ? {} : { cwd: opts.cwd }),
        ...(opts.env === undefined ? {} : { env: opts.env }),
        ctx: runtime,
      }),
    installMcpServer: (opts) =>
      installOpencodeMcpServer({
        server: opts.server,
        ...(opts.env === undefined ? {} : { env: opts.env }),
        ctx: runtime,
      }),
  });
}
