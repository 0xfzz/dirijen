/**
 * One-time migration from legacy JSON / NDJSON state files (`sessions.json`,
 * `attention.json`, `events.ndjson`) into a fresh SQLite store.
 */

import type { Session } from '../contract/api.ts';
import type { PendingAttention } from '../contract/attention.ts';
import type { StreamItem } from '../contract/events.ts';
import type { SqlDatabase, SqlStatement } from '../contract/sql.ts';
import type { CoreCtx } from './ctx.ts';

const LEGACY_SESSIONS = 'sessions.json';
const LEGACY_ATTENTION = 'attention.json';
const LEGACY_LOG = 'events.ndjson';

export const eventMeta = (item: StreamItem): { sessionId: string | null; eventType: string } => ({
  sessionId: item.sessionId ?? null,
  eventType: String((item.event as { type?: unknown } | undefined)?.type ?? ''),
});

async function readLegacyJson<T>(ctx: CoreCtx, path: string, name: string, fallback: T): Promise<T> {
  if (!(await ctx.fs.exists(path))) return fallback;
  try {
    return JSON.parse(await ctx.fs.read(path)) as T;
  } catch (error) {
    ctx.log.warn({ msg: `could not read legacy ${name}`, error: String(error) });
    return fallback;
  }
}

async function streamLegacyLog(ctx: CoreCtx, path: string, retain: number): Promise<StreamItem[]> {
  if (!(await ctx.fs.exists(path))) return [];
  const ring: StreamItem[] = [];
  for await (const line of ctx.fs.readLines(path)) {
    if (!line.trim()) continue;
    try {
      ring.push(JSON.parse(line) as StreamItem);
      if (ring.length > retain) ring.shift();
    } catch {
      ctx.log.warn({ msg: 'skipping malformed legacy log line', length: line.length });
    }
  }
  return ring;
}

export interface MigrateLegacyOptions {
  ctx: CoreCtx;
  db: SqlDatabase;
  dir: string;
  retain: number;
  upsertSessionStmt: SqlStatement;
  upsertAttentionStmt: SqlStatement;
  insertEventStmt: SqlStatement;
}

/** Import legacy JSON/NDJSON state files into SQLite when all core tables are empty. */
export async function migrateLegacyState(opts: MigrateLegacyOptions): Promise<void> {
  const { ctx, db, dir, retain, upsertSessionStmt, upsertAttentionStmt, insertEventStmt } = opts;
  const sessionCount = (db.prepare('SELECT COUNT(*) AS n FROM core_sessions').get() as { n: number }).n;
  const attentionCount = (db.prepare('SELECT COUNT(*) AS n FROM core_attention').get() as { n: number }).n;
  const eventCount = (db.prepare('SELECT COUNT(*) AS n FROM core_events').get() as { n: number }).n;

  if (sessionCount !== 0 || attentionCount !== 0 || eventCount !== 0) return;

  const legacySessions = await readLegacyJson<Session[]>(
    ctx,
    `${dir}/${LEGACY_SESSIONS}`,
    LEGACY_SESSIONS,
    [],
  );
  const legacyAttention = await readLegacyJson<PendingAttention[]>(
    ctx,
    `${dir}/${LEGACY_ATTENTION}`,
    LEGACY_ATTENTION,
    [],
  );
  const legacyLog = await streamLegacyLog(ctx, `${dir}/${LEGACY_LOG}`, retain);

  if (legacySessions.length === 0 && legacyAttention.length === 0 && legacyLog.length === 0) return;

  db.exec('BEGIN IMMEDIATE;');
  try {
    for (const s of legacySessions) {
      const normalized: Session = {
        ...s,
        commands: s.commands ?? [],
        forkFrom: s.forkFrom ?? null,
      };
      upsertSessionStmt.run(normalized.id, JSON.stringify(normalized), normalized.updatedAt);
    }
    for (const r of legacyAttention) {
      upsertAttentionStmt.run(r.request.id, r.request.sessionId, JSON.stringify(r));
    }
    for (const item of legacyLog) {
      const { sessionId, eventType } = eventMeta(item);
      insertEventStmt.run(item.seq, sessionId, item.stream, eventType, JSON.stringify(item));
    }
    db.exec('COMMIT;');
  } catch (error) {
    db.exec('ROLLBACK;');
    throw error;
  }

  ctx.log.info({
    msg: 'migrated legacy core state to sqlite',
    sessions: legacySessions.length,
    attention: legacyAttention.length,
    events: legacyLog.length,
  });
}
