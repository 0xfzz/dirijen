/**
 * Pure Codex app-server list normalizers.
 *
 * Kept free of `@dirijen/exec`/transport imports so the rules can be exercised
 * directly by `formal/app-server.tla.ts`; `app-server.ts` delegates here.
 */

import type { McpServerSpec, Model, NativeSessionInfo } from '@dirijen/protocol/adapter';
import { isRecord } from '@dirijen/protocol/adapter';

const str = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined;

const num = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;

const obj = (value: unknown): Record<string, unknown> | undefined => (isRecord(value) ? value : undefined);

/** `thread/list` response -> native sessions (newest state carried by the server). */
export function threadsFromThreadList(page: unknown, cwd?: string): NativeSessionInfo[] {
  const data = obj(page)?.['data'];
  const rows = Array.isArray(data) ? data : [];
  return rows
    .map((raw) => obj(raw) ?? {})
    .filter((row) => (cwd === undefined ? true : str(row['cwd']) === cwd))
    .map((row) => {
      const updated = num(row['updatedAt']);
      const title = str(row['name']) ?? str(row['preview']);
      return {
        nativeId: str(row['id']) ?? '',
        ...(title === undefined ? {} : { title }),
        ...(str(row['cwd']) === undefined ? {} : { cwd: str(row['cwd']) as string }),
        ...(updated === undefined ? {} : { updatedAt: updated * 1000 }),
      };
    })
    .filter((info) => info.nativeId !== '');
}

/** `model/list` response -> model catalogue (hidden rows filtered, ids non-empty). */
export function modelsFromModelList(page: unknown): Model[] {
  const data = obj(page)?.['data'];
  return (Array.isArray(data) ? data : [])
    .map((raw) => obj(raw) ?? {})
    .filter((row) => row['hidden'] !== true)
    .map((row) => ({ id: str(row['model']) ?? str(row['id']) ?? '', name: str(row['displayName']) }))
    .filter((model) => model.id !== '')
    .map((model) => (model.name === undefined ? { id: model.id } : { id: model.id, name: model.name }));
}

function envConfig(
  entries: readonly { name: string; value: string }[] | undefined,
): Record<string, string> | undefined {
  if (entries === undefined || entries.length === 0) return undefined;
  const env: Record<string, string> = {};
  let count = 0;
  for (const entry of entries) {
    if (entry.name === '') continue;
    Object.defineProperty(env, entry.name, {
      value: entry.value,
      enumerable: true,
      writable: true,
      configurable: true,
    });
    count += 1;
  }
  return count > 0 ? env : undefined;
}

/**
 * Session MCP specs -> Codex thread `config.mcp_servers` overrides.
 *
 * Codex merges this partial config over the user's config for that thread only
 * and never writes it to `config.toml`. Returns `undefined` when there is
 * nothing to override.
 */
export function codexThreadMcpConfig(
  servers: readonly McpServerSpec[] | undefined,
): Record<string, unknown> | undefined {
  if (servers === undefined || servers.length === 0) return undefined;
  const out: Record<string, unknown> = {};
  let count = 0;
  for (const server of servers) {
    if (server.name === '') continue;
    const env = server.transport === 'stdio' ? envConfig(server.env) : undefined;
    const entry =
      server.transport === 'stdio'
        ? {
            command: server.command ?? '',
            ...(server.args !== undefined && server.args.length > 0 ? { args: [...server.args] } : {}),
            ...(env === undefined ? {} : { env }),
          }
        : { url: server.url ?? '' };
    Object.defineProperty(out, server.name, {
      value: entry,
      enumerable: true,
      writable: true,
      configurable: true,
    });
    count += 1;
  }
  return count > 0 ? out : undefined;
}
