/**
 * Per-session MCP status resolution and `CreateSession.mcpServers` seeding.
 */

import type { AdapterCtx, AgentAdapter, AgentSession, McpServerSpec, Session } from '@dirijen/protocol';
import { type McpServerStatus, mergeMcpStatus } from '@dirijen/protocol';
import type { Bus } from '../../bus.ts';
import type { Lifecycle } from './lifecycle.ts';
import { mergeSessionMcpServers, sanitizeHostMcpStatus, sanitizeMcpSpecTarget } from './mcp-surface.ts';

/** Seed initial `session`-scoped status entries when `CreateSession.mcpServers` is supplied. */
export function seedSessionMcpStatus(
  specs?: readonly McpServerSpec[],
  options: { readonly scope?: string } = {},
): McpServerStatus[] | undefined {
  if (!specs || specs.length === 0) return undefined;
  return specs.map((spec) => {
    const target = sanitizeMcpSpecTarget(spec);
    return {
      name: spec.name,
      status: 'configured',
      source: 'session',
      transport: spec.transport,
      scope: options.scope ?? 'session',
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
  log?: AdapterCtx['log'];
  refresh?: boolean;
  /** Memory-only host-injected specs (sanitized status only; never persisted). */
  hostMcpServers?: readonly McpServerSpec[] | undefined;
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
  const hostApplied = mergeSessionMcpServers({
    adapter,
    ...(deps.hostMcpServers !== undefined ? { host: deps.hostMcpServers } : {}),
  }).hostApplied;
  const hostSeeded = sanitizeHostMcpStatus(hostApplied, { source: 'session', scope: 'host' });
  const [configServers, liveServers] = await Promise.all([
    adapter.listMcpServers
      ? adapter
          .listMcpServers({ cwd: session.cwd, ...(env !== undefined ? { env } : {}) })
          .catch((error: unknown) => {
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

  const merged = mergeMcpStatus(configServers, seeded, hostSeeded, preservedRuntime);
  const changed = JSON.stringify(session.mcpStatus) !== JSON.stringify(merged);
  session.mcpStatus = merged;
  if (changed) {
    bus.publishRuntime({ type: 'session.mcpServers', sessionId: session.id, servers: merged }, session.id);
    lifecycle.touch(session);
  }
  return merged;
}
