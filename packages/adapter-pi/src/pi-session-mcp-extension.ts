/**
 * Pi extension that registers the session's Dirijen MCP servers in memory.
 *
 * Launched by the adapter with `pi --extension`; the entries arrive as JSON in
 * DIRIJEN_PI_MCP_SERVERS. Registrations are never saved to mcp.json and vanish
 * with the Pi process. Kept self-contained with no imports so Pi's extension
 * loader can load it from any install location.
 */

interface PiMcpExtensionApi {
  registerMcpServer?: (name: string, config: Record<string, unknown>) => void;
}

interface PiSessionMcpEntry {
  readonly name: string;
  readonly config: Record<string, unknown>;
}

function isEntry(value: unknown): value is PiSessionMcpEntry {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as { readonly name?: unknown; readonly config?: unknown };
  return (
    typeof record.name === 'string' &&
    record.name.trim() !== '' &&
    typeof record.config === 'object' &&
    record.config !== null &&
    !Array.isArray(record.config)
  );
}

function entriesFromEnv(raw: string | undefined): PiSessionMcpEntry[] {
  if (raw === undefined || raw.trim() === '') return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  return Array.isArray(parsed) ? parsed.filter(isEntry) : [];
}

export default function registerDirijenSessionMcp(pi: PiMcpExtensionApi): void {
  if (typeof pi.registerMcpServer !== 'function') return;
  const raw = typeof process === 'undefined' ? undefined : process.env['DIRIJEN_PI_MCP_SERVERS'];
  for (const entry of entriesFromEnv(raw)) {
    try {
      pi.registerMcpServer(entry.name, entry.config);
    } catch {
      // Pi reports invalid or conflicting registrations itself; skip and keep the session usable.
    }
  }
}
