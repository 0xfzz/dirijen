/**
 * MODELED — mirrors the one-time legacy JSON import in
 * `packages/web/src/server/state/store.ts` (`createSqliteStateStore.load`:
 * `wsCount === 0 && metaCount === 0 && stateDir` guard, legacy
 * `workspaces.json`/`ui-sessions.json` parsing, `knownIds`,
 * `ensureFallbackWorkspace`, `INSERT OR IGNORE` workspaces,
 * `INSERT OR REPLACE` session_meta, BEGIN/COMMIT/ROLLBACK) and the FK schema in
 * `packages/web/src/server/state/sqlite-db.ts`.
 * Direct import is blocked: `state/store.ts` imports `@dirijen/platform`
 * (`node:readline` via its barrel) and SQLite/file bindings, so decoded legacy
 * fixtures and table effects are modeled while schema decoding itself is
 * checked by `state-schemas.tla.ts`.
 *
 * State: `workspaces`, `meta`, `attempted`, `lastOp`, `lastScenario`.
 * Bounds: legacy workspace ids `w1|w2|ws_imported|ws_imported_1`, session ids
 * `s1|s2|s3`; at most one seed + one import attempt per state graph; modeled
 * `Date.now()` = 1. 11 import scenarios covering valid, malformed, fallback,
 * trim/name fallback, duplicate, and existing-data skip.
 * No constraints or symmetry reductions.
 * Assumptions: legacy fixtures are the decoded shape the model feeds the
 * import loop; a real `decodeStoredSessionMeta` failure is represented by
 * `decoded = false`; there can be no pre-existing rows except the modeled
 * `seed_existing` (the guard requires workspaces/meta counts 0).
 * Exclusions: actual `readJsonFile`/JSON.parse exceptions and console warnings,
 * `isRecord` details of raw JSON beyond the validity flag, `Date.now()`
 * uniqueness beyond the fixed value 1.
 */
type WsId = 'w1' | 'w2' | 'ws_imported' | 'ws_imported_1';
type SessionId = 's1' | 's2' | 's3';
type TitleSource = 'none' | 'user' | 'harness';

interface WorkspaceRow {
  id: WsId;
  name: string;
  createdAt: number;
}

interface MetaRow {
  sessionId: SessionId;
  workspaceId: WsId;
  seen: boolean;
  unread: boolean;
  archived: boolean;
  customTitle: string;
  titleSource: TitleSource;
  attachments: boolean;
}

interface RawWorkspace {
  isRecord: boolean;
  idRaw: string;
  nameRaw: string;
  createdAtFinite: boolean;
  createdAt: number;
}

interface RawMetaEntry {
  decoded: boolean;
  sessionId: SessionId;
  workspaceIdRaw: string;
  seen: boolean;
  unread: boolean;
  archived: boolean;
  customTitle: string;
  titleSource: TitleSource;
  attachments: boolean;
}

type ImportScenario =
  | 'no_legacy'
  | 'ws_only_valid'
  | 'ws_and_meta_known'
  | 'orphan_meta_fallback'
  | 'two_orphans_share_fallback'
  | 'ws_imported_taken'
  | 'ws_trim_and_name_fallback'
  | 'malformed_skips_valid'
  | 'malformed_only_workspaces'
  | 'malformed_only_meta'
  | 'duplicate_workspace_first_wins'
  | 'duplicate_meta_last_wins';
type ImportOutcome = 'commit' | 'rollback';
type ImportOp =
  | 'none'
  | 'seeded_existing'
  | 'import_committed'
  | 'import_rolled_back'
  | 'import_no_entries'
  | 'import_skipped_nonempty';

const NOW = 1;

let workspaces: WorkspaceRow[] = [];
let meta: MetaRow[] = [];
let attempted = false;
let lastOp: ImportOp = 'none';
let lastScenario: ImportScenario | 'none' = 'none';

const wsRow = (id: WsId, name: string, createdAt: number): WorkspaceRow => ({ id, name, createdAt });
const metaRow = (
  sessionId: SessionId,
  workspaceId: WsId,
  seen: boolean,
  unread: boolean,
  archived: boolean,
  customTitle: string,
  titleSource: TitleSource,
  attachments: boolean,
): MetaRow => ({ sessionId, workspaceId, seen, unread, archived, customTitle, titleSource, attachments });

const rawWs = (
  isRecord: boolean,
  idRaw: string,
  nameRaw: string,
  createdAtFinite: boolean,
  createdAt: number,
): RawWorkspace => ({ isRecord, idRaw, nameRaw, createdAtFinite, createdAt });

const rawMeta = (
  decoded: boolean,
  sessionId: SessionId,
  workspaceIdRaw: string,
  seen: boolean,
  unread: boolean,
  archived: boolean,
  customTitle: string,
  titleSource: TitleSource,
  attachments: boolean,
): RawMetaEntry => ({
  decoded,
  sessionId,
  workspaceIdRaw,
  seen,
  unread,
  archived,
  customTitle,
  titleSource,
  attachments,
});

const rawWorkspacesFor = (scenario: ImportScenario): RawWorkspace[] => {
  if (scenario === 'ws_only_valid') return [rawWs(true, 'w1', ' N ', true, 2)];
  if (scenario === 'ws_and_meta_known') return [rawWs(true, 'w1', 'W1', true, 1)];
  if (scenario === 'ws_imported_taken') return [rawWs(true, 'ws_imported', 'Existing', true, 1)];
  if (scenario === 'ws_trim_and_name_fallback') return [rawWs(true, ' w1 ', '   ', false, 0)];
  if (scenario === 'malformed_skips_valid') {
    return [
      rawWs(false, 'w1', 'Bad', true, 1),
      rawWs(true, '  ', 'Blank', true, 1),
      rawWs(true, 'w2', ' W2 ', true, 2),
    ];
  }
  if (scenario === 'malformed_only_workspaces') return [rawWs(false, 'w1', 'Bad', true, 1)];
  if (scenario === 'duplicate_workspace_first_wins') {
    return [rawWs(true, 'w1', 'First', true, 1), rawWs(true, 'w1', 'Second', true, 2)];
  }
  if (scenario === 'duplicate_meta_last_wins') return [rawWs(true, 'w1', 'W1', true, 1)];
  return [];
};

const rawMetaFor = (scenario: ImportScenario): RawMetaEntry[] => {
  if (scenario === 'ws_and_meta_known') {
    return [rawMeta(true, 's1', 'w1', true, false, false, 't1', 'user', true)];
  }
  if (scenario === 'orphan_meta_fallback') {
    return [rawMeta(true, 's1', 'w1', false, false, false, '', 'none', false)];
  }
  if (scenario === 'two_orphans_share_fallback') {
    return [
      rawMeta(true, 's1', 'w1', false, false, false, '', 'none', false),
      rawMeta(true, 's2', 'w2', true, false, false, 't2', 'harness', true),
    ];
  }
  if (scenario === 'ws_imported_taken') {
    return [rawMeta(true, 's1', 'w1', false, false, false, '', 'none', false)];
  }
  if (scenario === 'ws_trim_and_name_fallback') {
    return [rawMeta(true, 's1', ' w1 ', true, false, false, '', 'none', false)];
  }
  if (scenario === 'malformed_skips_valid') {
    return [
      rawMeta(false, 's1', 'w1', false, false, false, '', 'none', false),
      rawMeta(true, 's2', 'w2', true, true, false, '', 'none', true),
    ];
  }
  if (scenario === 'malformed_only_meta') {
    return [rawMeta(false, 's1', 'w1', false, false, false, '', 'none', false)];
  }
  if (scenario === 'duplicate_workspace_first_wins') {
    return [rawMeta(true, 's1', 'w1', false, false, false, '', 'none', false)];
  }
  if (scenario === 'duplicate_meta_last_wins') {
    return [
      rawMeta(true, 's1', 'w1', false, false, false, 'first', 'none', false),
      rawMeta(true, 's1', 'w1', true, false, false, 'second', 'user', true),
    ];
  }
  return [];
};

const hasAnyRows = (): boolean => workspaces.length > 0 || meta.length > 0;

const includesWorkspace = (id: WsId): boolean => {
  for (const row of workspaces) if (row.id === id) return true;
  return false;
};

export const seedExisting = () => {
  if (attempted || hasAnyRows()) return;
  workspaces = [wsRow('w1', 'Existing', 1)];
  meta = [metaRow('s1', 'w1', false, false, false, '', 'none', false)];
  lastOp = 'seeded_existing';
};

export const importLegacy = (scenario: ImportScenario, outcome: ImportOutcome) => {
  if (attempted) return;
  attempted = true;
  lastScenario = scenario;
  if (hasAnyRows()) {
    lastOp = 'import_skipped_nonempty';
    return;
  }
  const rawWsEntries = rawWorkspacesFor(scenario);
  const decodedMeta = rawMetaFor(scenario).filter((entry) => entry.decoded);
  if (rawWsEntries.length === 0 && decodedMeta.length === 0) {
    lastOp = 'import_no_entries';
    return;
  }
  if (outcome === 'rollback') {
    lastOp = 'import_rolled_back';
    return;
  }

  const knownIds: string[] = [];
  for (const raw of rawWsEntries) {
    if (!raw.isRecord) continue;
    const id = raw.idRaw.trim();
    if (id === '') continue;
    const name = raw.nameRaw.trim() !== '' ? raw.nameRaw.trim() : id;
    const createdAt = raw.createdAtFinite ? raw.createdAt : NOW;
    if (!includesWorkspace(id as WsId)) {
      workspaces = [...workspaces, wsRow(id as WsId, name, createdAt)];
    }
    if (!knownIds.includes(id)) knownIds.push(id);
  }

  let fallbackId: WsId | null = null;
  const ensureFallbackWorkspace = (): WsId => {
    if (fallbackId !== null) return fallbackId;
    fallbackId = knownIds.includes('ws_imported') ? 'ws_imported_1' : 'ws_imported';
    if (!includesWorkspace(fallbackId)) {
      workspaces = [...workspaces, wsRow(fallbackId, 'Imported', NOW)];
    }
    knownIds.push(fallbackId);
    return fallbackId;
  };

  for (const entry of decodedMeta) {
    const rawWsId = entry.workspaceIdRaw.trim();
    const workspaceId =
      rawWsId !== '' && knownIds.includes(rawWsId) ? (rawWsId as WsId) : ensureFallbackWorkspace();
    meta = [
      ...meta.filter((row) => row.sessionId !== entry.sessionId),
      metaRow(
        entry.sessionId,
        workspaceId,
        entry.seen,
        entry.unread,
        entry.archived,
        entry.customTitle,
        entry.titleSource,
        entry.attachments,
      ),
    ];
  }
  lastOp = 'import_committed';
};

export const noOrphanMetaAndWorkspacesStayValid = () => {
  const wsIds: string[] = [];
  for (const row of workspaces) {
    if (wsIds.includes(row.id)) return false;
    if (row.name.trim() === '') return false;
    wsIds.push(row.id);
  }
  const sessionIds: SessionId[] = [];
  for (const row of meta) {
    if (sessionIds.includes(row.sessionId)) return false;
    if (!wsIds.includes(row.workspaceId)) return false;
    sessionIds.push(row.sessionId);
  }
  return true;
};

export const importOutcomeRequiresAttempt = () => {
  if (
    lastOp === 'import_committed' ||
    lastOp === 'import_rolled_back' ||
    lastOp === 'import_no_entries' ||
    lastOp === 'import_skipped_nonempty'
  ) {
    return attempted;
  }
  return !attempted;
};

export const scenarioExpectations = () => {
  if (lastOp === 'import_no_entries' || lastOp === 'import_rolled_back') {
    return workspaces.length === 0 && meta.length === 0;
  }
  if (lastOp === 'import_skipped_nonempty' || lastOp === 'seeded_existing') {
    if (workspaces.length !== 1) return false;
    const ws = workspaces[0];
    if (ws === undefined || ws.id !== 'w1') return false;
    if (meta.length !== 1) return false;
    const row = meta[0];
    return row !== undefined && row.sessionId === 's1' && row.workspaceId === 'w1';
  }
  if (lastOp !== 'import_committed') return true;
  if (lastScenario === 'no_legacy' || lastScenario === 'malformed_only_meta') return false;
  if (lastScenario === 'malformed_only_workspaces') {
    return workspaces.length === 0 && meta.length === 0;
  }
  if (lastScenario === 'ws_only_valid') {
    if (meta.length !== 0 || workspaces.length !== 1) return false;
    const ws = workspaces[0];
    return ws !== undefined && ws.id === 'w1' && ws.name === 'N' && ws.createdAt === 2;
  }
  if (lastScenario === 'ws_and_meta_known') {
    if (workspaces.length !== 1 || meta.length !== 1) return false;
    const ws = workspaces[0];
    const row = meta[0];
    return (
      ws !== undefined &&
      ws.id === 'w1' &&
      ws.name === 'W1' &&
      ws.createdAt === 1 &&
      row !== undefined &&
      row.sessionId === 's1' &&
      row.workspaceId === 'w1' &&
      row.seen === true &&
      row.attachments === true
    );
  }
  if (lastScenario === 'orphan_meta_fallback') {
    if (workspaces.length !== 1 || meta.length !== 1) return false;
    const ws = workspaces[0];
    const row = meta[0];
    return (
      ws !== undefined &&
      ws.id === 'ws_imported' &&
      ws.name === 'Imported' &&
      ws.createdAt === NOW &&
      row !== undefined &&
      row.sessionId === 's1' &&
      row.workspaceId === 'ws_imported'
    );
  }
  if (lastScenario === 'two_orphans_share_fallback') {
    if (workspaces.length !== 1 || meta.length !== 2) return false;
    const ws = workspaces[0];
    if (ws === undefined || ws.id !== 'ws_imported') return false;
    for (const row of meta) {
      if (row.workspaceId !== 'ws_imported') return false;
    }
    return true;
  }
  if (lastScenario === 'ws_imported_taken') {
    if (workspaces.length !== 2 || meta.length !== 1) return false;
    const first = workspaces[0];
    const second = workspaces[1];
    const row = meta[0];
    return (
      first !== undefined &&
      first.id === 'ws_imported' &&
      second !== undefined &&
      second.id === 'ws_imported_1' &&
      second.name === 'Imported' &&
      row !== undefined &&
      row.sessionId === 's1' &&
      row.workspaceId === 'ws_imported_1'
    );
  }
  if (lastScenario === 'ws_trim_and_name_fallback') {
    if (workspaces.length !== 1 || meta.length !== 1) return false;
    const ws = workspaces[0];
    const row = meta[0];
    return (
      ws !== undefined &&
      ws.id === 'w1' &&
      ws.name === 'w1' &&
      ws.createdAt === NOW &&
      row !== undefined &&
      row.workspaceId === 'w1'
    );
  }
  if (lastScenario === 'malformed_skips_valid') {
    if (workspaces.length !== 1 || meta.length !== 1) return false;
    const ws = workspaces[0];
    const row = meta[0];
    return (
      ws !== undefined &&
      ws.id === 'w2' &&
      ws.name === 'W2' &&
      ws.createdAt === 2 &&
      row !== undefined &&
      row.sessionId === 's2' &&
      row.workspaceId === 'w2' &&
      row.unread === true &&
      row.attachments === true
    );
  }
  if (lastScenario === 'duplicate_workspace_first_wins') {
    if (workspaces.length !== 1 || meta.length !== 1) return false;
    const ws = workspaces[0];
    return ws !== undefined && ws.id === 'w1' && ws.name === 'First' && ws.createdAt === 1;
  }
  if (lastScenario === 'duplicate_meta_last_wins') {
    if (workspaces.length !== 1 || meta.length !== 1) return false;
    const row = meta[0];
    return (
      row !== undefined &&
      row.sessionId === 's1' &&
      row.customTitle === 'second' &&
      row.seen === true &&
      row.titleSource === 'user' &&
      row.attachments === true
    );
  }
  return true;
};
