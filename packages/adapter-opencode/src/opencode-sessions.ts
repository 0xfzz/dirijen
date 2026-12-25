/**
 * opencode's own sessions, read via `opencode acp` (`session/list`), so a client
 * can import one and continue it.
 *
 * In OpenCode v2 (`2.4.3`), `opencode db` was removed and `opencode session list`
 * only queries the current project directory. Over ACP, `session/list` supports
 * both all-project listing and `{ cwd }` scoping directly, paginates newest-first
 * with `nextCursor`, and marks subagent child sessions in
 * `_meta['opencode/child-session']` so we can exclude them cleanly.
 */

import { acpInitializeParams, acpSessionListParams } from '@dirijen/acp';
import { isRecord, type JsonRpcStdioTransport, startJsonRpcStdioTransport } from '@dirijen/harness-kit';
import { createCtx } from '@dirijen/platform';
import type { AdapterCtx, NativeSessionInfo } from '@dirijen/protocol/adapter';
import { opencodeDescriptor } from './descriptor.ts';

const LIST_LIMIT = opencodeDescriptor.limits.listLimit;
const MAX_PAGES = opencodeDescriptor.limits.maxPages;
const LIST_TIMEOUT_MS = opencodeDescriptor.timeouts.listMs;

function parseUpdatedAt(raw: unknown): number | undefined {
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  if (typeof raw === 'string' && raw.trim() !== '') {
    const parsed = Date.parse(raw);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

/**
 * Raw entries from ACP `session/list` (`result.sessions`) -> sessions.
 * Pure, so it is tested against recorded JSON with no binary.
 *
 * Drops child/subagent sessions (`_meta['opencode/child-session']`) and
 * omits blank titles rather than emitting empty strings.
 */
export function sessionsFromAcpList(sessions: unknown, cwd?: string): NativeSessionInfo[] {
  if (!Array.isArray(sessions)) return [];
  const found: NativeSessionInfo[] = [];
  for (const raw of sessions) {
    if (!isRecord(raw)) continue;
    const id = typeof raw['sessionId'] === 'string' ? raw['sessionId'] : '';
    if (id === '') continue;
    if (isRecord(raw['_meta']) && raw['_meta']['opencode/child-session'] !== undefined) continue;
    const directory = typeof raw['cwd'] === 'string' && raw['cwd'] !== '' ? raw['cwd'] : undefined;
    if (cwd !== undefined && directory !== cwd) continue;
    const title =
      typeof raw['title'] === 'string' && raw['title'].trim() !== '' ? raw['title'].trim() : undefined;
    const updatedAt = parseUpdatedAt(raw['updatedAt']);
    found.push({
      nativeId: id,
      ...(title === undefined ? {} : { title }),
      ...(directory === undefined ? {} : { cwd: directory }),
      ...(updatedAt === undefined ? {} : { updatedAt }),
    });
  }
  return found;
}

/**
 * The sessions opencode has saved, listed over ACP `session/list`.
 * Returns `[]` rather than throwing: listing is a read.
 */
export async function listOpencodeSessions(opts: {
  cwd?: string;
  env?: Record<string, string>;
  binary?: string;
  /** The runtime to spawn with. Defaults to a quiet context; the process group is its own. */
  ctx?: AdapterCtx;
  /** Cancels the listing and stops the whole process tree. */
  signal?: AbortSignal;
}): Promise<NativeSessionInfo[]> {
  const binary = opts.binary ?? opencodeDescriptor.binary;
  const ctx = opts.ctx ?? createCtx({ quiet: true });
  let transport: JsonRpcStdioTransport | undefined;
  // Replies are matched by JSON-RPC id; the transport also drains stderr and fails
  // pending requests when the child exits.
  const onMessage = (msg: Record<string, unknown>): void => {
    if (typeof msg['id'] !== 'number') return;
    transport?.resolvePending(String(msg['id']), msg);
  };
  // `opencode acp` does not accept `--standalone` and runs standalone over stdio.
  const argv = [binary, ...opencodeDescriptor.acpArgs];
  const started = startJsonRpcStdioTransport({
    ctx,
    argv,
    ...(opts.env === undefined ? {} : { env: opts.env }),
    label: argv.join(' '),
    onMessage,
  });
  transport = started;
  const onAbort = (): void => void started.close();
  if (opts.signal?.aborted) onAbort();
  else opts.signal?.addEventListener('abort', onAbort, { once: true });

  let nextId = 1;
  const request = (method: string, params: unknown): Promise<Record<string, unknown>> => {
    const id = nextId++;
    return started.request<Record<string, unknown>>(String(id), method, {
      jsonrpc: '2.0',
      id,
      method,
      params,
    });
  };

  const timeout = AbortSignal.timeout(LIST_TIMEOUT_MS);
  const onTimeout = (): void => void started.close();
  timeout.addEventListener('abort', onTimeout, { once: true });
  if (timeout.aborted) onTimeout();

  try {
    const init = await request('initialize', acpInitializeParams());
    if (isRecord(init['error'])) return [];

    const out: NativeSessionInfo[] = [];
    const seen = new Set<string>();
    let cursor: string | undefined;

    for (let page = 0; page < MAX_PAGES && out.length < LIST_LIMIT; page++) {
      const reply = await request(
        'session/list',
        acpSessionListParams({
          ...(opts.cwd === undefined ? {} : { cwd: opts.cwd }),
          ...(cursor === undefined ? {} : { cursor }),
        }),
      );
      if (isRecord(reply['error']) || !isRecord(reply['result'])) break;

      for (const item of sessionsFromAcpList(reply['result']['sessions'], opts.cwd)) {
        if (seen.has(item.nativeId)) continue;
        seen.add(item.nativeId);
        out.push(item);
        if (out.length >= LIST_LIMIT) break;
      }

      const next =
        typeof reply['result']['nextCursor'] === 'string' && reply['result']['nextCursor'] !== ''
          ? reply['result']['nextCursor']
          : undefined;
      if (!next || next === cursor) break;
      cursor = next;
    }
    return out;
  } catch {
    return [];
  } finally {
    timeout.removeEventListener('abort', onTimeout);
    opts.signal?.removeEventListener('abort', onAbort);
    await started.close();
  }
}
