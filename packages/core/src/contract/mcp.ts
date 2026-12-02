/**
 * MCP server inspection contract (Interface A + B).
 *
 * Pure value types and deterministic precedence merge shared by core and
 * consumers. Adapters emit `mcp.servers` events or implement `listMcpServers`;
 * core merges runtime > session > config without knowing any harness vendor.
 */

export type McpServerConnectionState =
  | 'connected'
  | 'connecting'
  | 'failed'
  | 'needs_auth'
  | 'disabled'
  | 'configured';

export type McpServerSource = 'runtime' | 'config' | 'session';

export interface McpServerStatus {
  name: string;
  status: McpServerConnectionState;
  source: McpServerSource;
  transport?: 'stdio' | 'http' | 'sse';
  /** Redacted command/basename or URL origin — never raw env secrets or tokens. */
  target?: string;
  /** Origin label such as `user`, `project`, `claudeai`, or `dynamic`. */
  scope?: string;
  tools?: string[];
  error?: string;
}

const SOURCE_PRIORITY: Readonly<Record<McpServerSource, number>> = {
  config: 1,
  session: 2,
  runtime: 3,
};

function combineMcpEntries(winner: McpServerStatus, fallback: McpServerStatus): McpServerStatus {
  const transport = winner.transport ?? fallback.transport;
  const target = winner.target ?? fallback.target;
  const scope = winner.scope ?? fallback.scope;
  const tools = winner.tools ?? fallback.tools;
  return {
    name: winner.name,
    status: winner.status,
    source: winner.source,
    ...(transport !== undefined ? { transport } : {}),
    ...(target !== undefined ? { target } : {}),
    ...(scope !== undefined ? { scope } : {}),
    ...(tools !== undefined ? { tools: [...tools] } : {}),
    ...(winner.error !== undefined ? { error: winner.error } : {}),
  };
}

/**
 * Pure deterministic merge: higher-trust sources (`runtime` > `session` > `config`)
 * win per server `name`, preserving missing metadata (`transport`/`target`/`scope`/`tools`)
 * from lower-trust entries without keeping stale status or errors. Equal-priority later
 * entries supersede earlier ones.
 */
export function mergeMcpStatus(
  ...layers: ReadonlyArray<readonly McpServerStatus[] | undefined>
): McpServerStatus[] {
  const byName = new Map<string, McpServerStatus>();

  for (const layer of layers) {
    if (!layer) continue;
    for (const candidate of layer) {
      if (!candidate.name) continue;
      const current = byName.get(candidate.name);
      if (!current) {
        byName.set(candidate.name, {
          ...candidate,
          ...(candidate.tools !== undefined ? { tools: [...candidate.tools] } : {}),
        });
        continue;
      }
      const next =
        SOURCE_PRIORITY[candidate.source] >= SOURCE_PRIORITY[current.source]
          ? combineMcpEntries(candidate, current)
          : combineMcpEntries(current, candidate);
      byName.set(candidate.name, next);
    }
  }

  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}
