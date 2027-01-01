/**
 * SQLite-backed persistence adapter for `@dirijen/web` workspaces, strict
 * non-orphan session metadata, per-session composer drafts, and prompt history.
 *
 * Uses `@dirijen/protocol`'s portable `SqlDriver` (`bun:sqlite`, WAL + foreign keys) with
 * one-time automatic migration from legacy `workspaces.json` / `ui-sessions.json`
 * files when first opened on an existing state directory.
 *
 * Persisted JSON and SQLite rows are untrusted input: every row is decoded
 * through the schemas in `./schemas.ts` before it becomes a typed record.
 */

import { join } from 'node:path';
import { readJsonFile } from '@dirijen/platform';
import type { RecallConfig } from '@dirijen/protocol';
import { errorMessage, isRecord } from '@dirijen/protocol';
import type { OpenUiConfig, Pane, PromptHistoryEntry, PromptReference, SessionDraft } from '@dirijen/web-sdk';
import * as v from 'valibot';
import {
  decodeOpenUiConfigRow,
  decodeStoredOpenUiConfigJson,
  normalizeOpenUiConfig,
  OPENUI_CONFIG_SETTING_KEY,
} from './openui-config.ts';
import {
  decodeRecallConfigRow,
  decodeStoredRecallConfigJson,
  normalizeRecallConfig,
  RECALL_CONFIG_SETTING_KEY,
} from './recall-config.ts';
import {
  decodeAuthSnapshot,
  decodePane,
  decodePaneSettings,
  decodePromptReferences,
  decodeStoredAttachments,
  decodeStoredSessionMeta,
  paneRowSchema,
  type StoredPane,
  type StoredSessionMeta,
  type StoredWorkspace,
  sessionMetaRowSchema,
  workspaceRowSchema,
} from './schemas.ts';
import { openWebDatabase, type WebDatabase } from './sqlite-db.ts';

export interface StateSnapshot {
  readonly workspaces: readonly StoredWorkspace[];
  readonly meta: Readonly<Record<string, StoredSessionMeta>>;
  readonly panes?: readonly Pane[];
}

export interface StateStore {
  load(): Promise<{
    readonly workspaces: StoredWorkspace[];
    readonly meta: Record<string, StoredSessionMeta>;
    readonly panes?: Pane[];
  }>;
  save(snapshot: StateSnapshot): Promise<void>;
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
  loadRecallConfig?(): Promise<RecallConfig | null>;
  saveRecallConfig?(config: RecallConfig): Promise<void>;
  loadOpenUiConfig?(): Promise<OpenUiConfig | null>;
  saveOpenUiConfig?(config: OpenUiConfig): Promise<void>;
  close?(): Promise<void>;
}

const promptHistoryRowSchema = v.looseObject({
  id: v.number(),
  session_id: v.nullable(v.string()),
  workspace_id: v.string(),
  text: v.string(),
  created_at: v.number(),
});

async function readLegacyJsonValue(filePath: string): Promise<unknown> {
  try {
    return await readJsonFile(filePath);
  } catch {
    return undefined;
  }
}

export function createSqliteStateStore(
  stateDir?: string,
  injectedDb?: WebDatabase,
  clock?: () => number,
): StateStore {
  const now = clock ?? Date.now;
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
        const rawLegacyWs = await readLegacyJsonValue(join(stateDir, 'workspaces.json'));
        const legacyWs = Array.isArray(rawLegacyWs) ? rawLegacyWs : [];
        if (rawLegacyWs !== undefined && !Array.isArray(rawLegacyWs)) {
          console.warn('[state-store] malformed legacy workspaces.json: expected an array');
        }
        const rawLegacyMeta = await readLegacyJsonValue(join(stateDir, 'ui-sessions.json'));
        const legacyMetaEntries: Array<[string, StoredSessionMeta]> = [];
        if (isRecord(rawLegacyMeta)) {
          for (const [sessionId, rawEntry] of Object.entries(rawLegacyMeta)) {
            if (!isRecord(rawEntry)) {
              console.warn(`[state-store] malformed legacy ui-sessions.json entry for '${sessionId}'`);
              continue;
            }
            const candidate =
              rawEntry['workspaceId'] === undefined ? { ...rawEntry, workspaceId: '' } : rawEntry;
            const decoded = decodeStoredSessionMeta(candidate);
            if (decoded === undefined) {
              console.warn(`[state-store] malformed legacy ui-sessions.json entry for '${sessionId}'`);
              continue;
            }
            legacyMetaEntries.push([sessionId, decoded]);
          }
        } else if (rawLegacyMeta !== undefined) {
          console.warn('[state-store] malformed legacy ui-sessions.json: expected an object');
        }
        if (legacyWs.length > 0 || legacyMetaEntries.length > 0) {
          db.exec('BEGIN IMMEDIATE;');
          try {
            const insertWs = db.prepare(
              'INSERT OR IGNORE INTO workspaces (id, name, created_at) VALUES (?, ?, ?)',
            );
            const knownIds = new Set<string>();
            for (const rawWs of legacyWs) {
              if (!isRecord(rawWs)) {
                console.warn('[state-store] skipping malformed legacy workspace entry');
                continue;
              }
              const id = typeof rawWs['id'] === 'string' ? rawWs['id'].trim() : '';
              if (id === '') {
                console.warn('[state-store] skipping malformed legacy workspace entry');
                continue;
              }
              const name =
                typeof rawWs['name'] === 'string' && rawWs['name'].trim() !== '' ? rawWs['name'].trim() : id;
              const createdAt =
                typeof rawWs['createdAt'] === 'number' && Number.isFinite(rawWs['createdAt'])
                  ? rawWs['createdAt']
                  : now();
              insertWs.run(id, name, createdAt);
              knownIds.add(id);
            }

            let fallbackId: string | null = null;
            const ensureFallbackWorkspace = (): string => {
              if (fallbackId) return fallbackId;
              fallbackId = knownIds.has('ws_imported') ? `ws_imported_${now()}` : 'ws_imported';
              insertWs.run(fallbackId, 'Imported', now());
              knownIds.add(fallbackId);
              return fallbackId;
            };

            const insertMeta = db.prepare(
              `INSERT OR REPLACE INTO session_meta (
                session_id, workspace_id, seen, unread_turn, archived,
                custom_title, title_source, auth_snapshot_json, prompt_attachments_json
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            );
            for (const [sessionId, entry] of legacyMetaEntries) {
              const rawWsId = entry.workspaceId.trim();
              const wsId = rawWsId !== '' && knownIds.has(rawWsId) ? rawWsId : ensureFallbackWorkspace();
              const authPayload =
                entry.authSnapshot !== undefined ? JSON.stringify(entry.authSnapshot) : null;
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
                authPayload,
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

      const rawWsRows = db
        .prepare('SELECT id, name, created_at, panes_json FROM workspaces ORDER BY created_at ASC, rowid ASC')
        .all();
      const workspaces: StoredWorkspace[] = [];
      for (const rawRow of rawWsRows) {
        const parsedRow = v.safeParse(workspaceRowSchema, rawRow);
        if (!parsedRow.success) {
          console.warn('[state-store] skipping malformed workspaces row');
          continue;
        }
        const row = parsedRow.output;
        let panes: Pane[] | undefined;
        if (row.panes_json !== null && row.panes_json !== '') {
          try {
            const raw: unknown = JSON.parse(row.panes_json);
            if (Array.isArray(raw)) {
              const decoded: Pane[] = [];
              for (const item of raw) {
                const pane = decodePane(item);
                if (pane === undefined) {
                  console.warn(
                    `[state-store] skipping malformed workspaces.panes_json entry for '${row.id}'`,
                  );
                } else {
                  decoded.push(pane);
                }
              }
              if (decoded.length > 0) panes = decoded;
            } else {
              console.warn(`[state-store] malformed workspaces.panes_json for '${row.id}': expected array`);
            }
          } catch (error) {
            console.warn(
              `[state-store] malformed workspaces.panes_json for '${row.id}':`,
              errorMessage(error),
            );
          }
        }
        workspaces.push({
          id: row.id,
          name: row.name,
          createdAt: row.created_at,
          ...(panes !== undefined ? { panes } : {}),
        });
      }

      const rawMetaRows = db.prepare('SELECT * FROM session_meta').all();
      const meta: Record<string, StoredSessionMeta> = {};
      for (const rawRow of rawMetaRows) {
        const parsedRow = v.safeParse(sessionMetaRowSchema, rawRow);
        if (!parsedRow.success) {
          console.warn('[state-store] skipping malformed session_meta row');
          continue;
        }
        const row = parsedRow.output;
        let attachments: Pick<StoredSessionMeta, 'promptAttachments' | 'turnAttachments'> = {};
        if (row.prompt_attachments_json !== null) {
          try {
            const raw: unknown = JSON.parse(row.prompt_attachments_json);
            const decoded = decodeStoredAttachments(raw);
            if (decoded === undefined) {
              console.warn(
                `[state-store] malformed session_meta.prompt_attachments_json for '${row.session_id}'`,
              );
            } else {
              attachments = decoded;
            }
          } catch (error) {
            console.warn(
              `[state-store] malformed session_meta.prompt_attachments_json for '${row.session_id}':`,
              errorMessage(error),
            );
          }
        }
        let authSnapshot: StoredSessionMeta['authSnapshot'];
        if (row.auth_snapshot_json !== null && row.auth_snapshot_json !== '') {
          try {
            const raw: unknown = JSON.parse(row.auth_snapshot_json);
            authSnapshot = decodeAuthSnapshot(raw);
            if (authSnapshot === undefined) {
              console.warn(`[state-store] malformed session_meta.auth_snapshot_json for '${row.session_id}'`);
            }
          } catch (error) {
            console.warn(
              `[state-store] malformed session_meta.auth_snapshot_json for '${row.session_id}':`,
              errorMessage(error),
            );
          }
        }
        meta[row.session_id] = {
          workspaceId: row.workspace_id,
          seen: row.seen === 1,
          unreadTurn: row.unread_turn === 1,
          ...(row.archived === 1 ? { archived: true } : {}),
          ...(row.custom_title !== null ? { customTitle: row.custom_title } : {}),
          ...(row.title_source === 'user' || row.title_source === 'harness'
            ? { titleSource: row.title_source }
            : {}),
          ...(authSnapshot !== undefined ? { authSnapshot } : {}),
          ...attachments,
        };
      }

      const rawPaneRows = db
        .prepare(
          'SELECT id, name, session_ids_json, settings_json, created_at FROM panes ORDER BY created_at ASC, rowid ASC',
        )
        .all();
      const panes: StoredPane[] = [];
      for (const rawRow of rawPaneRows) {
        const parsedRow = v.safeParse(paneRowSchema, rawRow);
        if (!parsedRow.success) {
          console.warn('[state-store] skipping malformed panes row');
          continue;
        }
        const row = parsedRow.output;
        let sessionIds: string[] = [];
        try {
          const parsedIds: unknown = JSON.parse(row.session_ids_json);
          if (Array.isArray(parsedIds)) {
            sessionIds = parsedIds.filter((v): v is string => typeof v === 'string');
          } else {
            console.warn(`[state-store] malformed panes.session_ids_json for '${row.id}': expected array`);
          }
        } catch (error) {
          console.warn(
            `[state-store] malformed panes.session_ids_json for '${row.id}':`,
            errorMessage(error),
          );
        }
        let settings: Pane['settings'];
        if (row.settings_json !== null && row.settings_json !== '') {
          try {
            const parsedSettings: unknown = JSON.parse(row.settings_json);
            settings = decodePaneSettings(parsedSettings);
            if (settings === undefined) {
              console.warn(`[state-store] malformed panes.settings_json for '${row.id}'`);
            }
          } catch (error) {
            console.warn(`[state-store] malformed panes.settings_json for '${row.id}':`, errorMessage(error));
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

      return { workspaces, meta, ...(panes.length > 0 ? { panes } : {}) };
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
        const existingWs = db.prepare('SELECT id FROM workspaces').all();
        const deleteWs = db.prepare('DELETE FROM workspaces WHERE id = ?');
        for (const rawRow of existingWs) {
          const parsedRow = v.safeParse(v.looseObject({ id: v.string() }), rawRow);
          if (!parsedRow.success || wsIds.has(parsedRow.output.id)) continue;
          deleteWs.run(parsedRow.output.id);
        }

        const metaEntries = Object.entries(snapshot.meta);
        const sessionIds = new Set(metaEntries.map(([id]) => id));
        const existingSessions = db.prepare('SELECT session_id FROM session_meta').all();
        const deleteSession = db.prepare('DELETE FROM session_meta WHERE session_id = ?');
        for (const rawRow of existingSessions) {
          const parsedRow = v.safeParse(v.looseObject({ session_id: v.string() }), rawRow);
          if (!parsedRow.success || sessionIds.has(parsedRow.output.session_id)) continue;
          deleteSession.run(parsedRow.output.session_id);
        }

        const upsertMeta = db.prepare(
          `INSERT INTO session_meta (
            session_id, workspace_id, seen, unread_turn, archived,
            custom_title, title_source, auth_snapshot_json, prompt_attachments_json
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(session_id) DO UPDATE SET
            workspace_id = excluded.workspace_id,
            seen = excluded.seen,
            unread_turn = excluded.unread_turn,
            archived = excluded.archived,
            custom_title = excluded.custom_title,
            title_source = excluded.title_source,
            auth_snapshot_json = excluded.auth_snapshot_json,
            prompt_attachments_json = excluded.prompt_attachments_json`,
        );
        for (const [sessionId, entry] of metaEntries) {
          if (!wsIds.has(entry.workspaceId)) continue;
          const authPayload = entry.authSnapshot !== undefined ? JSON.stringify(entry.authSnapshot) : null;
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
            authPayload,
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
          const existingPanes = db.prepare('SELECT id FROM panes').all();
          const deletePane = db.prepare('DELETE FROM panes WHERE id = ?');
          for (const rawRow of existingPanes) {
            const parsedRow = v.safeParse(v.looseObject({ id: v.string() }), rawRow);
            if (!parsedRow.success || paneIds.has(parsedRow.output.id)) continue;
            deletePane.run(parsedRow.output.id);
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
      const rawRow = webDb.db
        .prepare(
          'SELECT session_id, text, references_json, updated_at FROM prompt_drafts WHERE session_id = ?',
        )
        .get(sessionId);
      const parsedRow = v.safeParse(
        v.looseObject({
          session_id: v.string(),
          text: v.string(),
          references_json: v.string(),
          updated_at: v.number(),
        }),
        rawRow,
      );
      if (!parsedRow.success) return null;
      const row = parsedRow.output;
      let references: PromptReference[] = [];
      try {
        references = decodePromptReferences(JSON.parse(row.references_json));
      } catch (error) {
        console.warn(
          `[state-store] malformed prompt_drafts.references_json for '${row.session_id}':`,
          errorMessage(error),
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
      const updatedAt = now();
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

    recordPromptHistory(sessionId, workspaceId, text, createdAt = now()) {
      if (!webDb) return;
      const trimmed = text.trim();
      if (trimmed === '') return;
      // Avoid duplicate consecutive entries on the same session.
      const latest = webDb.db
        .prepare('SELECT text FROM prompt_history WHERE session_id = ? ORDER BY id DESC LIMIT 1')
        .get(sessionId);
      const parsedLatest = v.safeParse(v.looseObject({ text: v.string() }), latest);
      if (parsedLatest.success && parsedLatest.output.text === text) return;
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
        const escaped = opts.q
          .trim()
          .toLowerCase()
          .replace(/[\\%_]/g, (character) => `\\${character}`);
        conditions.push("LOWER(text) LIKE ? ESCAPE '\\'");
        params.push(`%${escaped}%`);
      }

      const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
      const rawRows = webDb.db
        .prepare(
          `SELECT id, session_id, workspace_id, text, created_at
           FROM prompt_history ${where}
           ORDER BY created_at DESC, id DESC
           LIMIT ?`,
        )
        .all(...params, limit);
      const out: PromptHistoryEntry[] = [];
      for (const rawRow of rawRows) {
        const parsedRow = v.safeParse(promptHistoryRowSchema, rawRow);
        if (!parsedRow.success) continue;
        const row = parsedRow.output;
        out.push({
          id: row.id,
          sessionId: row.session_id,
          workspaceId: row.workspace_id,
          text: row.text,
          createdAt: row.created_at,
        });
      }
      return out;
    },

    async loadRecallConfig() {
      const { db } = await ensureDb();
      const rawRow = db
        .prepare('SELECT value_json FROM web_settings WHERE key = ?')
        .get(RECALL_CONFIG_SETTING_KEY);
      if (rawRow === undefined) return null;
      const decodedRow = decodeRecallConfigRow(rawRow);
      if (!decodedRow.ok) {
        console.warn(`[state-store] skipping malformed web_settings row: ${decodedRow.error}`);
        return null;
      }
      const decoded = decodeStoredRecallConfigJson(decodedRow.value);
      if (!decoded.ok) {
        console.warn(`[state-store] malformed recall_config JSON: ${decoded.error}`);
        return null;
      }
      return decoded.value;
    },

    async saveRecallConfig(config) {
      const { db } = await ensureDb();
      const normalized = normalizeRecallConfig(config);
      db.prepare(
        `INSERT INTO web_settings (key, value_json, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET
           value_json = excluded.value_json,
           updated_at = excluded.updated_at`,
      ).run(RECALL_CONFIG_SETTING_KEY, JSON.stringify(normalized), now());
    },

    async loadOpenUiConfig() {
      const { db } = await ensureDb();
      const rawRow = db
        .prepare('SELECT value_json FROM web_settings WHERE key = ?')
        .get(OPENUI_CONFIG_SETTING_KEY);
      if (rawRow === undefined) return null;
      const decodedRow = decodeOpenUiConfigRow(rawRow);
      if (!decodedRow.ok) {
        console.warn(`[state-store] skipping malformed web_settings row: ${decodedRow.error}`);
        return null;
      }
      const decoded = decodeStoredOpenUiConfigJson(decodedRow.value);
      if (!decoded.ok) {
        console.warn(`[state-store] malformed openui_config JSON: ${decoded.error}`);
        return null;
      }
      return decoded.value;
    },

    async saveOpenUiConfig(config) {
      const { db } = await ensureDb();
      const normalized = normalizeOpenUiConfig(config);
      db.prepare(
        `INSERT INTO web_settings (key, value_json, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET
           value_json = excluded.value_json,
           updated_at = excluded.updated_at`,
      ).run(OPENUI_CONFIG_SETTING_KEY, JSON.stringify(normalized), now());
    },

    async close() {
      if (webDb && !injectedDb) {
        await webDb.close();
        webDb = null;
      }
    },
  };
}
