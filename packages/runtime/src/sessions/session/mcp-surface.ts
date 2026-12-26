/**
 * Pure, memory-only MCP launch surface merging.
 *
 * Host-injected specs live only in memory for one session launch: they are
 * never written to `core_sessions`, events, logs, or SQLite, and capability
 * gating skips them for adapters that cannot consume session-scoped MCP.
 */
import type { AgentAdapter, McpServerSpec, McpServerStatus } from '@dirijen/protocol';

/** Reserved host server name; the host spec deterministically wins over persisted specs. */
export const HOST_MCP_SERVER_NAME = 'dirijen';

export interface SessionMcpMergeInput {
  readonly adapter: Pick<AgentAdapter, 'capabilities'>;
  readonly persisted?: readonly McpServerSpec[];
  readonly host?: readonly McpServerSpec[];
}

export interface SessionMcpMergeResult {
  /** Effective launch specs: deduped by name, host spec overriding same-name persisted specs. */
  readonly servers: readonly McpServerSpec[];
  /** Host specs actually applied (empty when the adapter lacks `capabilities.mcp`). */
  readonly hostApplied: readonly McpServerSpec[];
  readonly hostSupported: boolean;
  readonly omittedUnsupportedHost: boolean;
}

function validSpecs(specs: readonly McpServerSpec[] | undefined): McpServerSpec[] {
  return (specs ?? []).filter((spec) => typeof spec.name === 'string' && spec.name.trim() !== '');
}

/**
 * Merge persisted and host-only MCP specs:
 * - skip host specs when `adapter.capabilities.mcp !== true`;
 * - dedupe by name (last persisted wins, then host specs override same names);
 * - never mutate the input arrays or specs.
 */
export function mergeSessionMcpServers(input: SessionMcpMergeInput): SessionMcpMergeResult {
  const persisted = validSpecs(input.persisted);
  const hostSupported = input.adapter.capabilities.mcp === true;
  const requestedHost = validSpecs(input.host);
  const hostApplied = hostSupported ? requestedHost : [];
  const byName = new Map<string, McpServerSpec>();
  for (const spec of persisted) byName.set(spec.name, spec);
  for (const spec of hostApplied) byName.set(spec.name, spec);
  return {
    servers: [...byName.values()],
    hostApplied,
    hostSupported,
    omittedUnsupportedHost: !hostSupported && requestedHost.length > 0,
  };
}

export interface HostMcpStatusSeedOptions {
  readonly source?: McpServerStatus['source'];
  readonly scope?: string;
  readonly status?: McpServerStatus['status'];
}

/** Target shown in sanitized MCP status: never env, tokens, or URL credentials/query. */
export function sanitizeMcpSpecTarget(spec: McpServerSpec): string | undefined {
  if (spec.url) {
    try {
      const parsed = new URL(spec.url);
      return parsed.origin !== 'null' && parsed.host !== '' ? parsed.origin : `${parsed.protocol}//`;
    } catch {
      const withoutSuffix = spec.url.split(/[?#]/, 1)[0] ?? '';
      const stripped = withoutSuffix.replace(/^([A-Za-z][A-Za-z0-9+.-]*:\/\/)[^/]*@/, '$1');
      if (stripped === '' || /^[A-Za-z][A-Za-z0-9+.-]*:\/\/$/.test(stripped)) return undefined;
      return stripped;
    }
  }
  if (!spec.command) return undefined;
  const binary = spec.command.split(/[\\/]/).pop() ?? spec.command;
  const firstArg = spec.args?.[0];
  const scopedPackage = /^@[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;
  const safeArg =
    firstArg !== undefined &&
    firstArg !== '' &&
    !firstArg.startsWith('-') &&
    !firstArg.includes('=') &&
    !firstArg.includes('\\') &&
    (!firstArg.includes('/') || (scopedPackage.test(firstArg) && !firstArg.startsWith('@@')))
      ? firstArg
      : undefined;
  return safeArg !== undefined ? `${binary} ${safeArg}` : binary;
}

/**
 * SanitizedName/transport/target status entries for host-injected specs.
 * Secrets stay in the ephemeral launch spec and can never enter status.
 */
export function sanitizeHostMcpStatus(
  specs: readonly McpServerSpec[] | undefined,
  options: HostMcpStatusSeedOptions = {},
): McpServerStatus[] {
  return validSpecs(specs).map((spec) => {
    const target = sanitizeMcpSpecTarget(spec);
    return {
      name: spec.name,
      status: options.status ?? 'configured',
      source: options.source ?? 'session',
      transport: spec.transport,
      scope: options.scope ?? 'host',
      ...(target !== undefined ? { target } : {}),
    };
  });
}

/** True when a host spec targets the reserved `dirijen` server name. */
export function isHostMcpSpec(spec: McpServerSpec): boolean {
  return spec.name === HOST_MCP_SERVER_NAME;
}
