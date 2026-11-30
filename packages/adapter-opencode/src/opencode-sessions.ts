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
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import type { NativeSessionInfo } from '@dirijen/core/adapter';

const LIST_LIMIT = 200;
const MAX_PAGES = 10;
const LIST_TIMEOUT_MS = 30_000;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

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
    if (!isObj(raw)) continue;
    const id = typeof raw.sessionId === 'string' ? raw.sessionId : '';
    if (id === '') continue;
    if (isObj(raw._meta) && raw._meta['opencode/child-session'] !== undefined) continue;
    const directory = typeof raw.cwd === 'string' && raw.cwd !== '' ? raw.cwd : undefined;
    if (cwd !== undefined && directory !== cwd) continue;
    const title = typeof raw.title === 'string' && raw.title.trim() !== '' ? raw.title.trim() : undefined;
    const updatedAt = parseUpdatedAt(raw.updatedAt);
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
}): Promise<NativeSessionInfo[]> {
  const child = spawn('opencode', ['acp'], {
    env: { ...process.env, ...opts.env },
    stdio: ['pipe', 'pipe', 'ignore'],
  });

  let nextId = 1;
  const pending = new Map<number, { resolve: (msg: Obj) => void; reject: (err: Error) => void }>();
  const rl = createInterface({ input: child.stdout });

  const failAll = (err: Error) => {
    for (const entry of pending.values()) entry.reject(err);
    pending.clear();
  };

  rl.on('line', (line) => {
    if (!line.trim()) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      return;
    }
    if (!isObj(parsed) || typeof parsed.id !== 'number') return;
    const entry = pending.get(parsed.id);
    if (!entry) return;
    pending.delete(parsed.id);
    entry.resolve(parsed);
  });

  child.on('error', (err) => failAll(err));
  child.on('exit', () => failAll(new Error('opencode acp exited')));

  const request = (method: string, params: unknown): Promise<Obj> =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`, (err) => {
        if (!err) return;
        pending.delete(id);
        reject(err);
      });
    });

  const timer = setTimeout(() => {
    failAll(new Error('opencode session/list timed out'));
    child.kill();
  }, LIST_TIMEOUT_MS);
  timer.unref();

  try {
    const init = await request('initialize', { protocolVersion: 1, clientCapabilities: {} });
    if (isObj(init.error)) return [];

    const out: NativeSessionInfo[] = [];
    const seen = new Set<string>();
    let cursor: string | undefined;

    for (let page = 0; page < MAX_PAGES && out.length < LIST_LIMIT; page++) {
      const params: Record<string, unknown> = {};
      if (opts.cwd !== undefined) params.cwd = opts.cwd;
      if (cursor !== undefined) params.cursor = cursor;

      const reply = await request('session/list', params);
      if (isObj(reply.error) || !isObj(reply.result)) break;

      for (const item of sessionsFromAcpList(reply.result.sessions, opts.cwd)) {
        if (seen.has(item.nativeId)) continue;
        seen.add(item.nativeId);
        out.push(item);
        if (out.length >= LIST_LIMIT) break;
      }

      const next =
        typeof reply.result.nextCursor === 'string' && reply.result.nextCursor !== ''
          ? reply.result.nextCursor
          : undefined;
      if (!next || next === cursor) break;
      cursor = next;
    }
    return out;
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
    rl.close();
    child.stdin.end();
    child.kill();
  }
}
