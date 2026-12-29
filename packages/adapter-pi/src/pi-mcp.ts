/**
 * Built-in Pi MCP server discovery (`~/.pi/agent/mcp.json` and trusted `<cwd>/.pi/mcp.json`).
 *
 * Follows Pi's built-in MCP spec (`docs/mcp.md`), reading only Pi's built-in
 * `mcp.json` files (not third-party extension files like `mcp-adapter.json`).
 */

import { dirname, join, resolve } from 'node:path';
import {
  type AdapterIntegrationMethods,
  isRecord,
  mcpEnvRecord,
  mcpStatusesFromRecord,
  readJsonConfig,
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
  parseJson,
} from '@dirijen/protocol/adapter';
import { PI_DESCRIPTOR } from './descriptor.ts';
import { createCtxIntegrationMethods } from './integration-methods.ts';
import { piAgentDir } from './pi-sessions.ts';

const OVERRIDE_KEYS = new Set(['enabled', 'exposure', 'toolExposure']);
const VALID_TRANSPORTS = new Set(['stdio', 'http', 'streamable-http']);

function isProjectOverrideEntry(entry: Record<string, unknown>): boolean {
  if (entry['command'] !== undefined || entry['url'] !== undefined || entry['type'] !== undefined) {
    return false;
  }
  const keys = Object.keys(entry);
  return keys.length > 0 && keys.every((key) => OVERRIDE_KEYS.has(key));
}

function isValidBuiltInEntry(entry: Record<string, unknown>, scope: 'user' | 'project'): boolean {
  const rawType = str(entry['type'])?.trim().toLowerCase();
  if (rawType !== undefined && !VALID_TRANSPORTS.has(rawType)) {
    // Pi built-in MCP rejects legacy `sse` and unknown types.
    return false;
  }
  if (scope === 'project' && entry['auth'] !== undefined) {
    // `auth.provider` is forbidden in project-local `.pi/mcp.json`.
    return false;
  }
  const hasCommand = str(entry['command']) !== undefined || Array.isArray(entry['command']);
  const hasUrl = str(entry['url']) !== undefined;
  return hasCommand || hasUrl;
}

function collectValidServerRecord(raw: unknown, scope: 'user' | 'project'): Record<string, unknown> {
  if (!isRecord(raw)) return {};
  const valid: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(raw)) {
    if (!name || !isRecord(value)) continue;
    if (!isValidBuiltInEntry(value, scope)) continue;
    valid[name] = value;
  }
  return valid;
}

async function resolveCanonicalDir(ctx: AdapterCtx, dir: string): Promise<string[]> {
  const resolved = resolve(dir);
  try {
    const canonical = await ctx.fs.realpath(resolved);
    return canonical === resolved ? [canonical] : [canonical, resolved];
  } catch {
    return [resolved];
  }
}

/** Check Pi's `trust.json` ancestor chain to see whether `cwd` is trusted. */
export async function isPiProjectTrusted(agentDir: string, cwd: string, ctx?: AdapterCtx): Promise<boolean> {
  const runtime = ctx ?? createCtx({ quiet: true });
  const trustConfig = await readJsonConfig(join(agentDir, PI_DESCRIPTOR.paths.trustFile), { ctx: runtime });
  if (!trustConfig) return false;

  const startDirs = await resolveCanonicalDir(runtime, cwd);
  for (const startDir of startDirs) {
    let currentDir = startDir;
    for (;;) {
      const decision = trustConfig[currentDir];
      if (decision === true) return true;
      if (decision === false) return false;
      const parentDir = dirname(currentDir);
      if (parentDir === currentDir) break;
      currentDir = parentDir;
    }
  }
  return false;
}

/**
 * Discover Pi's built-in MCP servers across `${agentDir}/mcp.json` and, when the
 * workspace directory is trusted in `${agentDir}/trust.json`, `<cwd>/.pi/mcp.json`.
 */
export async function listPiMcpServers(
  opts: { cwd?: string; env?: Record<string, string>; homeDir?: string; ctx?: AdapterCtx } = {},
): Promise<McpServerStatus[]> {
  const ctx = opts.ctx ?? createCtx({ quiet: true });
  const agentDir = piAgentDir(opts.env, opts.homeDir ?? ctx.homeDir(), ctx);
  const userConfig = await readJsonConfig(join(agentDir, PI_DESCRIPTOR.paths.mcpFile), { ctx });
  const userServers = mergeMcpStatus(
    mcpStatusesFromRecord(collectValidServerRecord(userConfig?.['mcpServers'], 'user'), {
      source: 'config',
      scope: 'user',
    }),
  );

  if (!opts.cwd) return userServers;

  const trusted = await isPiProjectTrusted(agentDir, opts.cwd, ctx);
  if (!trusted) return userServers;

  const projectConfig = await readJsonConfig(
    join(opts.cwd, PI_DESCRIPTOR.paths.projectDir, PI_DESCRIPTOR.paths.mcpFile),
    { ctx },
  );
  if (!isRecord(projectConfig?.['mcpServers'])) return userServers;

  const userByName = new Map(userServers.map((server) => [server.name, server]));
  const projectFullRaw: Record<string, unknown> = {};
  const projectOverrides: McpServerStatus[] = [];

  for (const [name, value] of Object.entries(projectConfig['mcpServers'])) {
    if (!name || !isRecord(value)) continue;
    if (isProjectOverrideEntry(value)) {
      const base = userByName.get(name);
      if (!base) continue;
      projectOverrides.push({
        ...base,
        scope: 'project',
        status: value['enabled'] === false ? 'disabled' : 'configured',
      });
      continue;
    }
    if (isValidBuiltInEntry(value, 'project')) {
      projectFullRaw[name] = value;
    }
  }

  const projectFull = mcpStatusesFromRecord(projectFullRaw, {
    source: 'config',
    scope: 'project',
  });

  return mergeMcpStatus(userServers, projectOverrides, projectFull);
}

function piServerEntry(server: McpServerSpec): Record<string, unknown> {
  if (server.transport === 'sse') {
    throw new DirijenError('INVALID_STATE', `MCP server '${server.name}' uses unsupported transport 'sse'`);
  }
  if (server.transport !== 'stdio') {
    if (!server.url) {
      throw new DirijenError('INVALID_STATE', `MCP server '${server.name}' is missing its url`);
    }
    return { type: 'streamable-http', url: server.url };
  }
  if (!server.command) {
    throw new DirijenError('INVALID_STATE', `MCP server '${server.name}' is missing its command`);
  }
  const env = mcpEnvRecord(server);
  return {
    command: server.command,
    ...(server.args && server.args.length > 0 ? { args: server.args } : {}),
    ...(env ? { env } : {}),
  };
}

async function updateJsonConfigObjectExclusive(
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
      throw new DirijenError('INVALID_STATE', 'cannot read existing harness config');
    }
  }
  if (text !== undefined) {
    const parsed = parseJson(text);
    if (!isRecord(parsed)) {
      throw new DirijenError('INVALID_STATE', 'existing harness config is not a valid JSON object');
    }
    data = parsed;
  }
  mutate(data);
  await ctx.fs.write(path, `${JSON.stringify(data, null, 2)}\n`);
}

const pendingConfigWrites = new Map<string, Promise<void>>();

async function updateJsonConfigObject(
  ctx: AdapterCtx,
  path: string,
  mutate: (data: Record<string, unknown>) => void,
): Promise<void> {
  const previous = pendingConfigWrites.get(path) ?? Promise.resolve();
  const update = () => updateJsonConfigObjectExclusive(ctx, path, mutate);
  const current = previous.then(update, update);
  pendingConfigWrites.set(path, current);
  try {
    await current;
  } finally {
    if (pendingConfigWrites.get(path) === current) pendingConfigWrites.delete(path);
  }
}

/** Persist one MCP server in Pi's user `${agentDir}/mcp.json`. */
export async function installPiMcpServer(opts: {
  server: McpServerSpec;
  env?: Record<string, string>;
  homeDir?: string;
  ctx?: AdapterCtx;
}): Promise<{ location: string }> {
  const ctx = opts.ctx ?? createCtx({ quiet: true });
  const path = join(piAgentDir(opts.env, opts.homeDir ?? ctx.homeDir(), ctx), PI_DESCRIPTOR.paths.mcpFile);
  await updateJsonConfigObject(ctx, path, (data) => {
    const servers = isRecord(data['mcpServers']) ? { ...data['mcpServers'] } : {};
    servers[opts.server.name] = piServerEntry(opts.server);
    data['mcpServers'] = servers;
  });
  return { location: path };
}

export function createPiIntegrationMethods(ctx?: AdapterCtx): AdapterIntegrationMethods {
  const runtime = ctx ?? createCtx({ quiet: true });
  return createCtxIntegrationMethods(runtime, {
    skillDirs: ({ cwd, env }) => {
      const agentDir = piAgentDir(env, runtime.homeDir(), runtime);
      const home = resolveHomeDir(env, runtime.homeDir());
      return [
        ...(cwd
          ? [
              join(cwd, PI_DESCRIPTOR.paths.projectDir, PI_DESCRIPTOR.paths.skillsDirName),
              join(cwd, PI_DESCRIPTOR.paths.agentsDir, PI_DESCRIPTOR.paths.skillsDirName),
            ]
          : []),
        join(agentDir, PI_DESCRIPTOR.paths.skillsDirName),
        join(home, PI_DESCRIPTOR.paths.agentsDir, PI_DESCRIPTOR.paths.skillsDirName),
      ];
    },
    listMcpServers: (opts) =>
      listPiMcpServers({
        ...(opts.cwd === undefined ? {} : { cwd: opts.cwd }),
        ...(opts.env === undefined ? {} : { env: opts.env }),
        ctx: runtime,
      }),
    installMcpServer: (opts) =>
      installPiMcpServer({
        server: opts.server,
        ...(opts.env === undefined ? {} : { env: opts.env }),
        ctx: runtime,
      }),
  });
}
