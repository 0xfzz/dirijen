/**
 * Per-session MCP status resolution and `CreateSession.mcpServers` seeding.
 */

import type { AgentAdapter, AgentSession, McpServerSpec } from '../../contract/adapter.ts';
import type { Session } from '../../contract/api.ts';
import { type McpServerStatus, mergeMcpStatus } from '../../contract/mcp.ts';
import type { Bus } from '../bus.ts';
import type { CoreCtx } from '../ctx.ts';
import type { Lifecycle } from './lifecycle.ts';

function sanitizeSpecTarget(spec: McpServerSpec): string | undefined {
  if (spec.url) {
    try {
      return new URL(spec.url).origin;
    } catch {
      return spec.url.split('?')[0]?.split('#')[0];
    }
  }
  if (!spec.command) return undefined;
  const binary = spec.command.split('/').pop() ?? spec.command;
  const firstArg = spec.args?.[0];
  return firstArg && !firstArg.startsWith('-') && !firstArg.includes('=') ? `${binary} ${firstArg}` : binary;
}

/** Seed initial `session`-scoped status entries when `CreateSession.mcpServers` is supplied. */
export function seedSessionMcpStatus(specs?: readonly McpServerSpec[]): McpServerStatus[] | undefined {
  if (!specs || specs.length === 0) return undefined;
  return specs.map((spec) => {
    const target = sanitizeSpecTarget(spec);
    return {
      name: spec.name,
      status: 'configured',
      source: 'session',
      transport: spec.transport,
      scope: 'session',
      ...(target ? { target } : {}),
    };
  });
}

export interface ResolveMcpDeps {
  session: Session;
  adapter: AgentAdapter;
  handle: AgentSession | undefined;
  env?: Record<string, string>;
  bus: Bus;
  lifecycle: Lifecycle;
  log?: CoreCtx['log'];
  refresh?: boolean;
}

/**
 * Resolve MCP servers for a session, caching onto `session.mcpStatus`.
 * Queries open live handles (`handle.mcpServers`) and adapter config (`adapter.listMcpServers`),
 * preserving earlier runtime state when no live query method exists.
 */
export async function resolveSessionMcp(deps: ResolveMcpDeps): Promise<McpServerStatus[]> {
  const { session, adapter, handle, env, bus, lifecycle, log, refresh = false } = deps;
  if (!refresh && session.mcpStatus !== undefined) {
    return session.mcpStatus;
  }

  const seeded = seedSessionMcpStatus(session.mcpServers);
  const [configServers, liveServers] = await Promise.all([
    adapter.listMcpServers
      ? adapter.listMcpServers({ cwd: session.cwd, env }).catch((error: unknown) => {
          log?.debug({ msg: 'adapter.listMcpServers failed', adapterId: adapter.id, error: String(error) });
          return undefined;
        })
      : Promise.resolve(undefined),
    handle?.mcpServers
      ? handle.mcpServers().catch((error: unknown) => {
          log?.debug({ msg: 'handle.mcpServers failed', sessionId: session.id, error: String(error) });
          return undefined;
        })
      : Promise.resolve(undefined),
  ]);

  const preservedRuntime = liveServers ?? session.mcpStatus?.filter((entry) => entry.source === 'runtime');

  const merged = mergeMcpStatus(configServers, seeded, preservedRuntime);
  const changed = JSON.stringify(session.mcpStatus) !== JSON.stringify(merged);
  session.mcpStatus = merged;
  if (changed) {
    bus.publishRuntime({ type: 'session.mcpServers', sessionId: session.id, servers: merged }, session.id);
    lifecycle.touch(session);
  }
  return merged;
}
