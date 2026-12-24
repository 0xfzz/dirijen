/**
 * Built-in Pi MCP server discovery (`~/.pi/agent/mcp.json` and trusted `<cwd>/.pi/mcp.json`).
 *
 * Follows Pi's built-in MCP spec (`docs/mcp.md`), reading only Pi's built-in
 * `mcp.json` files (not third-party extension files like `mcp-adapter.json`).
 */

import { dirname, join, resolve } from 'node:path';
import {
  type AdapterIntegrationMethods,
  createAdapterIntegrationMethods,
  isRecord,
  mcpEnvRecord,
  mcpStatusesFromRecord,
  readJsonConfig,
  resolveHomeDir,
  str,
  updateJsonConfigObject,
} from '@dirijen/harness-kit';
import { realpath } from '@dirijen/platform/fs';
import type { McpServerSpec, McpServerStatus } from '@dirijen/protocol/adapter';
import { mergeMcpStatus } from '@dirijen/protocol/adapter';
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

async function resolveCanonicalDir(dir: string): Promise<string[]> {
  const resolved = resolve(dir);
  try {
    const canonical = await realpath(resolved);
    return canonical === resolved ? [canonical] : [canonical, resolved];
  } catch {
    return [resolved];
  }
}

/** Check Pi's `trust.json` ancestor chain to see whether `cwd` is trusted. */
export async function isPiProjectTrusted(agentDir: string, cwd: string): Promise<boolean> {
  const trustConfig = await readJsonConfig(join(agentDir, 'trust.json'));
  if (!trustConfig) return false;

  const startDirs = await resolveCanonicalDir(cwd);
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
  opts: { cwd?: string; env?: Record<string, string>; homeDir?: string } = {},
): Promise<McpServerStatus[]> {
  const agentDir = piAgentDir(opts.env, opts.homeDir);
  const userConfig = await readJsonConfig(join(agentDir, 'mcp.json'));
  const userServers = mergeMcpStatus(
    mcpStatusesFromRecord(collectValidServerRecord(userConfig?.['mcpServers'], 'user'), {
      source: 'config',
      scope: 'user',
    }),
  );

  if (!opts.cwd) return userServers;

  const trusted = await isPiProjectTrusted(agentDir, opts.cwd);
  if (!trusted) return userServers;

  const projectConfig = await readJsonConfig(join(opts.cwd, '.pi', 'mcp.json'));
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
    throw new Error(`MCP server '${server.name}' uses unsupported transport 'sse'`);
  }
  if (server.transport !== 'stdio') {
    if (!server.url) throw new Error(`MCP server '${server.name}' is missing its url`);
    return { type: 'streamable-http', url: server.url };
  }
  if (!server.command) throw new Error(`MCP server '${server.name}' is missing its command`);
  const env = mcpEnvRecord(server);
  return {
    command: server.command,
    ...(server.args && server.args.length > 0 ? { args: server.args } : {}),
    ...(env ? { env } : {}),
  };
}

/** Persist one MCP server in Pi's user `${agentDir}/mcp.json`. */
export async function installPiMcpServer(opts: {
  server: McpServerSpec;
  env?: Record<string, string>;
  homeDir?: string;
}): Promise<{ location: string }> {
  const path = join(piAgentDir(opts.env, opts.homeDir), 'mcp.json');
  await updateJsonConfigObject(path, (data) => {
    const servers = isRecord(data['mcpServers']) ? { ...data['mcpServers'] } : {};
    servers[opts.server.name] = piServerEntry(opts.server);
    data['mcpServers'] = servers;
  });
  return { location: path };
}

export function createPiIntegrationMethods(): AdapterIntegrationMethods {
  return createAdapterIntegrationMethods({
    skillDirs: ({ cwd, env }) => {
      const agentDir = piAgentDir(env);
      const home = resolveHomeDir(env);
      return [
        ...(cwd ? [join(cwd, '.pi', 'skills'), join(cwd, '.agents', 'skills')] : []),
        join(agentDir, 'skills'),
        join(home, '.agents', 'skills'),
      ];
    },
    listMcpServers: (opts) =>
      listPiMcpServers({
        ...(opts.cwd === undefined ? {} : { cwd: opts.cwd }),
        ...(opts.env === undefined ? {} : { env: opts.env }),
      }),
    installMcpServer: (opts) =>
      installPiMcpServer({
        server: opts.server,
        ...(opts.env === undefined ? {} : { env: opts.env }),
      }),
  });
}
