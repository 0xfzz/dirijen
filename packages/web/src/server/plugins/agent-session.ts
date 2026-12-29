/**
 * Host registry for plugin session contributions (`agent:session`).
 *
 * Composition rules, enforced here and nowhere else:
 *  - core entries come first and always win; a plugin entry can only be added after them;
 *  - a plugin MCP server whose name is taken is renamed `<pluginId>-<name>`, or dropped
 *    when that is taken too (logged either way);
 *  - a plugin cannot set a reserved `DIRIJEN_*` variable, a variable core already set, or
 *    a variable that changes how processes are found or loaded;
 *  - a contributor that throws is skipped, because an agent must still launch;
 *  - contributors see only the session id, adapter and working directory.
 */

import type { McpServerSpec } from '@dirijen/protocol';
import {
  AGENT_SESSION_MAX_ENV_VALUE_CHARS,
  AGENT_SESSION_MAX_ENV_VARS,
  AGENT_SESSION_MAX_MCP_SERVERS,
  AGENT_SESSION_RESERVED_ENV_PREFIX,
  type AgentSessionContext,
  type AgentSessionContributor,
  type AgentSessionMcpServer,
} from '@dirijen/web-sdk/server';

const SERVER_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,47}$/;
const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
/** Variables that change which binaries or libraries a process loads. */
const LOADER_ENV_RE = /^(PATH|HOME|NODE_OPTIONS|BUN_OPTIONS|LD_.*|DYLD_.*)$/;

export interface AgentSessionRegistry {
  /** Add a contributor owned by `pluginId`; the returned function removes it. */
  register(pluginId: string, contributor: AgentSessionContributor): () => void;
  /** Core MCP specs followed by every accepted plugin spec. */
  mcpServers(ctx: AgentSessionContext, core: readonly McpServerSpec[] | undefined): readonly McpServerSpec[];
  /** Core env followed by every accepted plugin variable that core did not already set. */
  env(ctx: AgentSessionContext, core: Readonly<Record<string, string>> | undefined): Record<string, string>;
}

export interface AgentSessionRegistryOptions {
  readonly warn?: (message: string) => void;
}

interface Entry {
  readonly pluginId: string;
  readonly contributor: AgentSessionContributor;
}

function toSpec(server: AgentSessionMcpServer, name: string): McpServerSpec | undefined {
  if (server.transport === 'stdio') {
    if (typeof server.command !== 'string' || server.command.trim() === '') return undefined;
    const env = Object.entries(server.env ?? {})
      .filter(([key, value]) => ENV_NAME_RE.test(key) && typeof value === 'string')
      .map(([key, value]) => ({ name: key, value }));
    return {
      name,
      transport: 'stdio',
      command: server.command,
      args: (server.args ?? []).filter((arg): arg is string => typeof arg === 'string'),
      ...(env.length > 0 ? { env } : {}),
    };
  }
  if (typeof server.url !== 'string') return undefined;
  try {
    const url = new URL(server.url);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
  } catch {
    return undefined;
  }
  return { name, transport: server.transport, url: server.url };
}

/** The spec to add for an offered server, or why it was dropped (for the log). */
function acceptServer(
  pluginId: string,
  server: AgentSessionMcpServer,
  taken: ReadonlySet<string>,
): { readonly spec: McpServerSpec } | { readonly dropped: string } {
  if (!SERVER_NAME_RE.test(server.name)) return { dropped: 'an MCP server with an invalid name' };
  const name = taken.has(server.name) ? `${pluginId}-${server.name}` : server.name;
  if (taken.has(name) || !SERVER_NAME_RE.test(name)) {
    return { dropped: `MCP server '${server.name}' clashes with an existing one` };
  }
  const spec = toSpec(server, name);
  return spec === undefined ? { dropped: `MCP server '${server.name}' is malformed` } : { spec };
}

/** Whether a plugin may not set `key`: invalid, reserved, loader-affecting, oversized, or already set. */
function envRefused(key: string, value: unknown, merged: Readonly<Record<string, string>>): boolean {
  return (
    !ENV_NAME_RE.test(key) ||
    key.startsWith(AGENT_SESSION_RESERVED_ENV_PREFIX) ||
    LOADER_ENV_RE.test(key) ||
    typeof value !== 'string' ||
    value.length > AGENT_SESSION_MAX_ENV_VALUE_CHARS ||
    key in merged
  );
}

export function createAgentSessionRegistry(options: AgentSessionRegistryOptions = {}): AgentSessionRegistry {
  const warn = options.warn ?? (() => undefined);
  const entries: Entry[] = [];

  const ask = <T>(entry: Entry, run: (contributor: AgentSessionContributor) => T): T | undefined => {
    try {
      return run(entry.contributor);
    } catch (error) {
      warn(`plugin '${entry.pluginId}' session contribution failed: ${String(error)}`);
      return undefined;
    }
  };

  return {
    register(pluginId, contributor) {
      const entry: Entry = { pluginId, contributor };
      entries.push(entry);
      return () => {
        const index = entries.indexOf(entry);
        if (index >= 0) entries.splice(index, 1);
      };
    },

    mcpServers(ctx, core) {
      const merged: McpServerSpec[] = [...(core ?? [])];
      const taken = new Set(merged.map((spec) => spec.name));
      for (const entry of [...entries]) {
        const offered = (ask(entry, (c) => c.mcpServers?.(ctx)) ?? []).slice(
          0,
          AGENT_SESSION_MAX_MCP_SERVERS,
        );
        for (const server of offered) {
          const accepted = acceptServer(entry.pluginId, server, taken);
          if ('dropped' in accepted) {
            warn(`plugin '${entry.pluginId}' offered ${accepted.dropped}; dropped`);
            continue;
          }
          if (accepted.spec.name !== server.name)
            warn(`plugin '${entry.pluginId}' MCP server renamed to '${accepted.spec.name}'`);
          taken.add(accepted.spec.name);
          merged.push(accepted.spec);
        }
      }
      return merged;
    },

    env(ctx, core) {
      const merged: Record<string, string> = { ...(core ?? {}) };
      for (const entry of [...entries]) {
        const offered = Object.entries(ask(entry, (c) => c.env?.(ctx)) ?? {}).slice(
          0,
          AGENT_SESSION_MAX_ENV_VARS,
        );
        for (const [key, value] of offered) {
          if (envRefused(key, value, merged))
            warn(`plugin '${entry.pluginId}' environment variable '${key}' refused`);
          else merged[key] = value;
        }
      }
      return merged;
    },
  };
}
