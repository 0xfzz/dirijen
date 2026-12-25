/**
 * One-time migration from legacy JSON / NDJSON state files (`sessions.json`,
 * `attention.json`, `events.ndjson`) into a fresh SQLite store.
 */

import { readJsonFrom, type SqlDatabase, type SqlStatement } from '@dirijen/platform';
import type { AdapterCtx, Session, StreamItem } from '@dirijen/protocol';
import { RingBuffer } from './ring-buffer.ts';
import { STORE_SQL } from './store/queries.ts';
import {
  decodePendingAttentionRecord,
  decodeSessionRecord,
  decodeStreamItemRecord,
} from './store-validators.ts';

const LEGACY_SESSIONS = 'sessions.json';
const LEGACY_ATTENTION = 'attention.json';
const LEGACY_LOG = 'events.ndjson';

export const eventMeta = (item: StreamItem): { sessionId: string | null; eventType: string } => ({
  sessionId: item.sessionId ?? null,
  eventType: item.event.type,
});

async function readLegacyJson(ctx: AdapterCtx, path: string, name: string): Promise<unknown> {
  if (!(await ctx.fs.exists(path))) return undefined;
  try {
    return await readJsonFrom(ctx.fs, path);
  } catch (error) {
    ctx.log.warn({ msg: `could not read legacy ${name}`, error: String(error) });
    return undefined;
  }
}

async function streamLegacyLog(ctx: AdapterCtx, path: string, retain: number): Promise<StreamItem[]> {
  if (!(await ctx.fs.exists(path))) return [];
  const ring = new RingBuffer<StreamItem>(retain);
  for await (const line of ctx.fs.readLines(path)) {
    if (!line.trim()) continue;
    try {
      const parsed: unknown = JSON.parse(line);
      const decoded = decodeStreamItemRecord(parsed);
      if (decoded === undefined) {
        ctx.log.warn({ msg: 'skipping malformed legacy log line', length: line.length });
        continue;
      }
      ring.push(decoded);
    } catch {
      ctx.log.warn({ msg: 'skipping malformed legacy log line', length: line.length });
    }
  }
  return ring.toArray();
}

export interface MigrateLegacyOptions {
  ctx: AdapterCtx;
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
  const count = (sql: string): number => (db.prepare(sql).get() as { n?: number } | undefined)?.n ?? 0;
  const sessionCount = count(STORE_SQL.countSessions);
  const attentionCount = count(STORE_SQL.countAttention);
  const eventCount = count(STORE_SQL.countEvents);

  if (sessionCount !== 0 || attentionCount !== 0 || eventCount !== 0) return;

  const rawSessions = await readLegacyJson(ctx, `${dir}/${LEGACY_SESSIONS}`, LEGACY_SESSIONS);
  const legacySessions: Session[] = (Array.isArray(rawSessions) ? rawSessions : [])
    .map(decodeSessionRecord)
    .filter((session): session is Session => session !== undefined);
  const rawAttention = await readLegacyJson(ctx, `${dir}/${LEGACY_ATTENTION}`, LEGACY_ATTENTION);
  const legacyAttention = (Array.isArray(rawAttention) ? rawAttention : [])
    .map(decodePendingAttentionRecord)
    .filter((entry): entry is NonNullable<typeof entry> => entry !== undefined);
  const legacyLog = await streamLegacyLog(ctx, `${dir}/${LEGACY_LOG}`, retain);

  if (legacySessions.length === 0 && legacyAttention.length === 0 && legacyLog.length === 0) return;

  db.exec('BEGIN IMMEDIATE;');
  try {
    for (const s of legacySessions) {
      upsertSessionStmt.run(s.id, JSON.stringify(s), s.updatedAt);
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
