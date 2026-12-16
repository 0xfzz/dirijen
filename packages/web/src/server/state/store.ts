/**
 * SQLite-backed persistence adapter for `@dirijen/web` workspaces, strict
 * non-orphan session metadata, per-session composer drafts, and prompt history.
 *
 * Uses `@dirijen/protocol`'s portable `SqlDriver` (`bun:sqlite` on Bun, `node:sqlite` on Node, WAL + foreign keys) with
 * one-time automatic migration from legacy `workspaces.json` / `ui-sessions.json`
 * files when first opened on an existing state directory.
 */

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Pane, PromptHistoryEntry, PromptReference, SessionDraft } from '@dirijen/web-sdk';
import { openWebDatabase, type WebDatabase } from './sqlite-db.ts';

export interface StateSnapshot<W, M> {
  readonly workspaces: readonly W[];
  readonly meta: Record<string, M>;
  readonly panes?: readonly Pane[];
}

export interface StateStore<W, M> {
  load(): Promise<{ readonly workspaces: W[]; readonly meta: Record<string, M>; readonly panes?: Pane[] }>;
  save(snapshot: StateSnapshot<W, M>): Promise<void>;
  getDraft?(sessionId: string): SessionDraft | null;
  saveDraft?(sessionId: string, text: string, references: readonly PromptReference[]): SessionDraft | null;
  clearDraft?(sessionId: string): void;
  recordPromptHistory?(sessionId: string, workspaceId: string, text: string, createdAt?: number): void;
  listPromptHistory?(opts?: {
    sessionId?: string;
    workspaceId?: string;
    q?: string;
    limit?: number;
  }): PromptHistoryEntry[];
  close?(): Promise<void>;
}

interface SqliteMetaLike {
  workspaceId: string;
  seen?: boolean;
  unreadTurn?: boolean;
  archived?: boolean;
  customTitle?: string;
  titleSource?: 'user' | 'harness';
  promptAttachments?: unknown;
  turnAttachments?: unknown;
}

interface SqliteWorkspaceLike {
  id: string;
  name: string;
  createdAt: number;
  panes?: readonly unknown[] | undefined;
}

async function readLegacyJson<T>(filePath: string, fallback: T): Promise<T> {
  try {
    return JSON.parse(await readFile(filePath, 'utf8')) as T;
  } catch {
    return fallback;
  }
}

export function createSqliteStateStore<W extends SqliteWorkspaceLike, M extends SqliteMetaLike>(
  stateDir?: string,
  injectedDb?: WebDatabase,
): StateStore<W, M> {
  let webDb: WebDatabase | null = injectedDb ?? null;

  const ensureDb = async (): Promise<WebDatabase> => {
    if (!webDb) {
      webDb = await openWebDatabase(stateDir, true);
    }
    return webDb;
  };

  return {
    async load() {
      const { db } = await ensureDb();

      const wsCount = (db.prepare('SELECT COUNT(*) AS n FROM workspaces').get() as { n: number }).n;
      const metaCount = (db.prepare('SELECT COUNT(*) AS n FROM session_meta').get() as { n: number }).n;

      // One-time import from legacy `workspaces.json` + `ui-sessions.json` when tables are fresh.
      if (wsCount === 0 && metaCount === 0 && stateDir) {
        const legacyWs = await readLegacyJson<Array<{ id?: string; name?: string; createdAt?: number }>>(
          join(stateDir, 'workspaces.json'),
          [],
        );
        const legacyMeta = await readLegacyJson<Record<string, Partial<M>>>(
          join(stateDir, 'ui-sessions.json'),
          {},
        );
        if (legacyWs.length > 0 || Object.keys(legacyMeta).length > 0) {
          db.exec('BEGIN IMMEDIATE;');
          try {
            const insertWs = db.prepare(
              'INSERT OR IGNORE INTO workspaces (id, name, created_at) VALUES (?, ?, ?)',
            );
            const knownIds = new Set<string>();
            for (const w of legacyWs) {
              if (!w?.id || typeof w.id !== 'string') continue;
              const id = w.id.trim();
              if (!id) continue;
              const name = typeof w.name === 'string' && w.name.trim() !== '' ? w.name.trim() : id;
              insertWs.run(id, name, typeof w.createdAt === 'number' ? w.createdAt : Date.now());
              knownIds.add(id);
            }

            let fallbackId: string | null = null;
            const ensureFallbackWorkspace = (): string => {
              if (fallbackId) return fallbackId;
              fallbackId = knownIds.has('ws_imported') ? `ws_imported_${Date.now()}` : 'ws_imported';
              insertWs.run(fallbackId, 'Imported', Date.now());
              knownIds.add(fallbackId);
              return fallbackId;
            };

            const insertMeta = db.prepare(
              `INSERT OR REPLACE INTO session_meta (
                session_id, workspace_id, seen, unread_turn, archived,
                custom_title, title_source, prompt_attachments_json
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            );
            for (const [sessionId, entry] of Object.entries(legacyMeta)) {
              const rawWsId = typeof entry.workspaceId === 'string' ? entry.workspaceId.trim() : '';
              const wsId = rawWsId !== '' && knownIds.has(rawWsId) ? rawWsId : ensureFallbackWorkspace();
              const attPayload =
                entry.promptAttachments !== undefined || entry.turnAttachments !== undefined
                  ? JSON.stringify({
                      ...(entry.promptAttachments !== undefined
                        ? { promptAttachments: entry.promptAttachments }
                        : {}),
                      ...(entry.turnAttachments !== undefined
                        ? { turnAttachments: entry.turnAttachments }
                        : {}),
                    })
                  : null;
              insertMeta.run(
                sessionId,
                wsId,
                entry.seen ? 1 : 0,
                entry.unreadTurn ? 1 : 0,
                entry.archived ? 1 : 0,
                entry.customTitle ?? null,
                entry.titleSource ?? null,
                attPayload,
              );
            }

            db.exec('COMMIT;');
          } catch (error) {
            db.exec('ROLLBACK;');
            throw error;
          }
        }
      }

      const wsRows = db
        .prepare('SELECT id, name, created_at, panes_json FROM workspaces ORDER BY created_at ASC, rowid ASC')
        .all() as Array<{ id: string; name: string; created_at: number; panes_json: string | null }>;
      const workspaces: SqliteWorkspaceLike[] = wsRows.map((row): SqliteWorkspaceLike => {
        let parsedPanes: unknown[] | undefined;
        if (row.panes_json) {
          try {
            const raw = JSON.parse(row.panes_json) as unknown;
            if (Array.isArray(raw) && raw.length > 0) parsedPanes = raw;
          } catch (error) {
            console.warn(
              `[state-store] malformed workspaces.panes_json for '${row.id}':`,
              error instanceof Error ? error.message : String(error),
            );
            parsedPanes = undefined;
          }
        }
        return {
          id: row.id,
          name: row.name,
          createdAt: row.created_at,
          ...(parsedPanes !== undefined ? { panes: parsedPanes } : {}),
        };
      });
      const typedWorkspaces = workspaces as W[];

      const metaRows = db.prepare('SELECT * FROM session_meta').all() as Array<{
        session_id: string;
        workspace_id: string;
        seen: number;
        unread_turn: number;
        archived: number;
        custom_title: string | null;
        title_source: string | null;
        prompt_attachments_json: string | null;
      }>;
      const meta: Record<string, M> = {};
      for (const row of metaRows) {
        let extraAttachments: Record<string, unknown> = {};
        if (row.prompt_attachments_json) {
          try {
            extraAttachments = JSON.parse(row.prompt_attachments_json) as Record<string, unknown>;
          } catch (error) {
            console.warn(
              `[state-store] malformed session_meta.prompt_attachments_json for '${row.session_id}':`,
              error instanceof Error ? error.message : String(error),
            );
            extraAttachments = {};
          }
        }
        meta[row.session_id] = {
          workspaceId: row.workspace_id,
          ...(row.seen === 1 ? { seen: true } : { seen: false }),
          ...(row.unread_turn === 1 ? { unreadTurn: true } : { unreadTurn: false }),
          ...(row.archived === 1 ? { archived: true } : {}),
          ...(row.custom_title !== null ? { customTitle: row.custom_title } : {}),
          ...(row.title_source === 'user' || row.title_source === 'harness'
            ? { titleSource: row.title_source }
            : {}),
          ...extraAttachments,
        } as M;
      }

      const paneRows = db
        .prepare(
          'SELECT id, name, session_ids_json, settings_json, created_at FROM panes ORDER BY created_at ASC, rowid ASC',
        )
        .all() as Array<{
        id: string;
        name: string;
        session_ids_json: string;
        settings_json: string | null;
        created_at: number;
      }>;
      const panes: Pane[] = [];
      for (const row of paneRows) {
        let sessionIds: string[] = [];
        try {
          const parsedIds = JSON.parse(row.session_ids_json) as unknown;
          if (Array.isArray(parsedIds)) {
            sessionIds = parsedIds.filter((v): v is string => typeof v === 'string');
          }
        } catch (error) {
          console.warn(
            `[state-store] malformed panes.session_ids_json for '${row.id}':`,
            error instanceof Error ? error.message : String(error),
          );
          sessionIds = [];
        }
        let settings: Pane['settings'];
        if (row.settings_json) {
          try {
            settings = JSON.parse(row.settings_json) as Pane['settings'];
          } catch (error) {
            console.warn(
              `[state-store] malformed panes.settings_json for '${row.id}':`,
              error instanceof Error ? error.message : String(error),
            );
            settings = undefined;
          }
        }
        panes.push({
          id: row.id,
          name: row.name,
          sessionIds,
          createdAt: row.created_at,
          ...(settings !== undefined ? { settings } : {}),
        });
      }

      return { workspaces: typedWorkspaces, meta, ...(panes.length > 0 ? { panes } : {}) };
    },

    async save(snapshot) {
      const { db } = await ensureDb();
      db.exec('BEGIN IMMEDIATE;');
      try {
        const wsIds = new Set(snapshot.workspaces.map((w) => w.id));
        const upsertWs = db.prepare(
          `INSERT INTO workspaces (id, name, created_at, panes_json) VALUES (?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             name = excluded.name,
             created_at = excluded.created_at,
             panes_json = excluded.panes_json`,
        );
        for (const ws of snapshot.workspaces) {
          const panesJson = Array.isArray(ws.panes) && ws.panes.length > 0 ? JSON.stringify(ws.panes) : null;
          upsertWs.run(ws.id, ws.name, ws.createdAt, panesJson);
        }

        // Deleting absent workspaces triggers ON DELETE CASCADE to session_meta / prompt_drafts / prompt_history.
        const existingWs = db.prepare('SELECT id FROM workspaces').all() as Array<{ id: string }>;
        const deleteWs = db.prepare('DELETE FROM workspaces WHERE id = ?');
        for (const row of existingWs) {
          if (!wsIds.has(row.id)) deleteWs.run(row.id);
        }

        const metaEntries = Object.entries(snapshot.meta);
        const sessionIds = new Set(metaEntries.map(([id]) => id));
        const existingSessions = db.prepare('SELECT session_id FROM session_meta').all() as Array<{
          session_id: string;
        }>;
        const deleteSession = db.prepare('DELETE FROM session_meta WHERE session_id = ?');
        for (const row of existingSessions) {
          if (!sessionIds.has(row.session_id)) deleteSession.run(row.session_id);
        }

        const upsertMeta = db.prepare(
          `INSERT INTO session_meta (
            session_id, workspace_id, seen, unread_turn, archived,
            custom_title, title_source, prompt_attachments_json
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(session_id) DO UPDATE SET
            workspace_id = excluded.workspace_id,
            seen = excluded.seen,
            unread_turn = excluded.unread_turn,
            archived = excluded.archived,
            custom_title = excluded.custom_title,
            title_source = excluded.title_source,
            prompt_attachments_json = excluded.prompt_attachments_json`,
        );
        for (const [sessionId, entry] of metaEntries) {
          if (!wsIds.has(entry.workspaceId)) continue;
          const attPayload =
            entry.promptAttachments !== undefined || entry.turnAttachments !== undefined
              ? JSON.stringify({
                  ...(entry.promptAttachments !== undefined
                    ? { promptAttachments: entry.promptAttachments }
                    : {}),
                  ...(entry.turnAttachments !== undefined ? { turnAttachments: entry.turnAttachments } : {}),
                })
              : null;
          upsertMeta.run(
            sessionId,
            entry.workspaceId,
            entry.seen ? 1 : 0,
            entry.unreadTurn ? 1 : 0,
            entry.archived ? 1 : 0,
            entry.customTitle ?? null,
            entry.titleSource ?? null,
            attPayload,
          );
        }

        if (snapshot.panes !== undefined) {
          const paneIds = new Set(snapshot.panes.map((p) => p.id));
          const upsertPane = db.prepare(
            `INSERT INTO panes (id, name, session_ids_json, settings_json, created_at) VALUES (?, ?, ?, ?, ?)
             ON CONFLICT(id) DO UPDATE SET
               name = excluded.name,
               session_ids_json = excluded.session_ids_json,
               settings_json = excluded.settings_json,
               created_at = excluded.created_at`,
          );
          for (const pane of snapshot.panes) {
            upsertPane.run(
              pane.id,
              pane.name,
              JSON.stringify(pane.sessionIds),
              pane.settings !== undefined ? JSON.stringify(pane.settings) : null,
              pane.createdAt,
            );
          }
          const existingPanes = db.prepare('SELECT id FROM panes').all() as Array<{ id: string }>;
          const deletePane = db.prepare('DELETE FROM panes WHERE id = ?');
          for (const row of existingPanes) {
            if (!paneIds.has(row.id)) deletePane.run(row.id);
          }
        }

        db.exec('COMMIT;');
      } catch (error) {
        db.exec('ROLLBACK;');
        throw error;
      }
    },

    getDraft(sessionId) {
      if (!webDb) return null;
      const row = webDb.db
        .prepare(
          'SELECT session_id, text, references_json, updated_at FROM prompt_drafts WHERE session_id = ?',
        )
        .get(sessionId) as
        | { session_id: string; text: string; references_json: string; updated_at: number }
        | undefined;
      if (!row) return null;
      let references: PromptReference[] = [];
      try {
        const parsed = JSON.parse(row.references_json) as unknown;
        if (Array.isArray(parsed)) references = parsed as PromptReference[];
      } catch (error) {
        console.warn(
          `[state-store] malformed prompt_drafts.references_json for '${row.session_id}':`,
          error instanceof Error ? error.message : String(error),
        );
        references = [];
      }
      return {
        sessionId: row.session_id,
        text: row.text,
        references,
        updatedAt: row.updated_at,
      };
    },

    saveDraft(sessionId, text, references) {
      if (!webDb) return null;
      if (text === '' && references.length === 0) {
        webDb.db.prepare('DELETE FROM prompt_drafts WHERE session_id = ?').run(sessionId);
        return null;
      }
      const updatedAt = Date.now();
      webDb.db
        .prepare(
          `INSERT INTO prompt_drafts (session_id, text, references_json, updated_at)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(session_id) DO UPDATE SET
             text = excluded.text,
             references_json = excluded.references_json,
             updated_at = excluded.updated_at`,
        )
        .run(sessionId, text, JSON.stringify(references), updatedAt);
      return {
        sessionId,
        text,
        references: [...references],
        updatedAt,
      };
    },

    clearDraft(sessionId) {
      if (!webDb) return;
      webDb.db.prepare('DELETE FROM prompt_drafts WHERE session_id = ?').run(sessionId);
    },

    recordPromptHistory(sessionId, workspaceId, text, createdAt = Date.now()) {
      if (!webDb) return;
      const trimmed = text.trim();
      if (trimmed === '') return;
      // Avoid duplicate consecutive entries on the same session.
      const latest = webDb.db
        .prepare('SELECT text FROM prompt_history WHERE session_id = ? ORDER BY id DESC LIMIT 1')
        .get(sessionId) as { text: string } | undefined;
      if (latest && latest.text === text) return;
      webDb.db
        .prepare(
          'INSERT INTO prompt_history (session_id, workspace_id, text, created_at) VALUES (?, ?, ?, ?)',
        )
        .run(sessionId, workspaceId, text, createdAt);
    },

    listPromptHistory(opts = {}) {
      if (!webDb) return [];
      const limit = Math.min(200, Math.max(1, opts.limit ?? 50));
      const conditions: string[] = [];
      const params: Array<string | number> = [];

      if (opts.sessionId) {
        conditions.push('session_id = ?');
        params.push(opts.sessionId);
      }
      if (opts.workspaceId) {
        conditions.push('workspace_id = ?');
        params.push(opts.workspaceId);
      }
      if (opts.q && opts.q.trim() !== '') {
        conditions.push('LOWER(text) LIKE ?');
        params.push(`%${opts.q.trim().toLowerCase()}%`);
      }

      const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
      const rows = webDb.db
        .prepare(
          `SELECT id, session_id, workspace_id, text, created_at
           FROM prompt_history ${where}
           ORDER BY created_at DESC, id DESC
           LIMIT ?`,
        )
        .all(...params, limit) as Array<{
        id: number;
        session_id: string | null;
        workspace_id: string;
        text: string;
        created_at: number;
      }>;

      return rows.map((row) => ({
        id: row.id,
        sessionId: row.session_id,
        workspaceId: row.workspace_id,
        text: row.text,
        createdAt: row.created_at,
      }));
    },

    async close() {
      if (webDb && !injectedDb) {
        await webDb.close();
        webDb = null;
      }
    },
  };
}
