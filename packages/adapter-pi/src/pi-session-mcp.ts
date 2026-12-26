/**
 * Session-scoped MCP delivery for Pi.
 *
 * Pi reads persistent `mcp.json` files at startup, while extensions can add
 * servers for one process with `pi.registerMcpServer()`. The adapter passes the
 * session's specs through an env var to the shipped extension and launches Pi
 * with `--extension`, so no user or project config is written.
 */
import { mcpEnvRecord } from '@dirijen/harness-kit';
import { moduleRelativePath } from '@dirijen/platform';
import type { McpServerSpec } from '@dirijen/protocol/adapter';

export const PI_SESSION_MCP_ENV = 'DIRIJEN_PI_MCP_SERVERS';

/** Absolute path of the extension file passed to `pi --extension`. */
export const PI_SESSION_MCP_EXTENSION_PATH = moduleRelativePath(
  import.meta.url,
  'pi-session-mcp-extension.ts',
);

export interface PiSessionMcpEntry {
  readonly name: string;
  readonly config: Record<string, unknown>;
}

function stdioEntry(name: string, server: McpServerSpec): PiSessionMcpEntry | undefined {
  const command = server.command?.trim() ?? '';
  if (command === '') return undefined;
  const env = mcpEnvRecord(server);
  const args = server.args !== undefined && server.args.length > 0 ? [...server.args] : undefined;
  return {
    name,
    config: {
      command,
      ...(args !== undefined ? { args } : {}),
      ...(env !== undefined ? { env } : {}),
      exposure: 'direct',
    },
  };
}

function httpEntry(name: string, server: McpServerSpec): PiSessionMcpEntry | undefined {
  const url = server.url?.trim() ?? '';
  if (url === '') return undefined;
  return {
    name,
    config: { type: 'streamable-http', url, exposure: 'direct' },
  };
}

/**
 * Convert Dirijen session specs into Pi `registerMcpServer` entries. Entries
 * Pi cannot represent (legacy SSE transport, blank name/command/url) are
 * skipped so one bad spec never blocks the rest of the session surface.
 */
export function piSessionMcpEntries(servers: readonly McpServerSpec[] | undefined): PiSessionMcpEntry[] {
  const entries: PiSessionMcpEntry[] = [];
  for (const server of servers ?? []) {
    const name = server.name.trim();
    if (name === '' || server.transport === 'sse') continue;
    const entry = server.transport === 'stdio' ? stdioEntry(name, server) : httpEntry(name, server);
    if (entry !== undefined) entries.push(entry);
  }
  return entries;
}
