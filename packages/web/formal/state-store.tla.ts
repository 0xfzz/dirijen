/**
 * MODELED — mirrors the SQLite state-store rules in
 * `packages/web/src/server/state/store.ts` (`createSqliteStateStore`: `load`
 * legacy shape, `save` snapshot transaction, `saveDraft`/`getDraft`/
 * `clearDraft`, `recordPromptHistory`, `listPromptHistory`) and the FK actions
 * in `packages/web/src/server/state/sqlite-db.ts` (`WEB_SCHEMA`:
 * workspaces -> session_meta -> prompt_drafts ON DELETE CASCADE,
 * prompt_history.session_id ON DELETE SET NULL,
 * prompt_history.workspace_id ON DELETE CASCADE).
 * Direct import is blocked: `state/store.ts` imports `@dirijen/platform`
 * (barrel pulls `node:readline`) and SQLite bindings, so statements and
 * transaction boundaries are abstracted into atomic set/cascade transitions.
 *
 * State: `workspaces`, `meta` (incl. `authSnapshot`), `drafts`, `history`,
 * `panes`, `nextHistoryId`, `lastOp`, `lastSaveScenario`, `steps`.
 * Bounds: workspace ids `w1|w2`, session ids `s1|s2`, pane ids `p1|p2`; max 2
 * rows per table except history (max 3, ids assigned 1..3); snapshot scenarios 6
 * (incl. `auth_snapshot`); auth snapshot mode `oauth|token`, account `a|b`,
 * provider `p|q`; draft/history action presets finite; at most 3 state-changing
 * store actions.
 * No constraints or symmetry reductions.
 * Assumption: SQLite `BEGIN IMMEDIATE`/`COMMIT`/`ROLLBACK` is atomic (no
 * interleaving inside one statement/transaction); a failing write rolls back
 * without changing committed tables. Seed data is well-formed (orphan/cascade
 * behavior is checked as an invariant, not seeded). `workspaces.panes_json`
 * per-workspace copy and real `JSON.stringify` payloads are excluded.
 * Exclusions: real SQL text/prepared statement cache, WAL/PRAGMA/migrations,
 * legacy JSON import (separate `state-import.tla.ts`), row schema decoding
 * (separate `state-schemas.tla.ts`), `getDraft` malformed references_json
 * warning path, `createdAt = Date.now()` fallback values.
 */
import { TLA } from 'tla-ts';

type WorkspaceId = 'w1' | 'w2';
type SessionId = 's1' | 's2';
type PaneId = 'p1' | 'p2';
type TitleSource = 'none' | 'user' | 'harness';
type AuthSnapshot = {
  mode: 'oauth' | 'token';
  account: 'a' | 'b';
  provider: 'p' | 'q';
};

interface WorkspaceRow {
  id: WorkspaceId;
  name: string;
  createdAt: number;
}

interface MetaRow {
  sessionId: SessionId;
  workspaceId: WorkspaceId;
  seen: boolean;
  unread: boolean;
  archived: boolean;
  customTitle: string;
  titleSource: TitleSource;
  authSnapshot: AuthSnapshot | null;
}

interface DraftRow {
  sessionId: SessionId;
  text: string;
  references: number;
}

interface HistoryRow {
  id: number;
  sessionId: SessionId | null;
  workspaceId: WorkspaceId;
  text: string;
  createdAt: number;
}

interface PaneRow {
  id: PaneId;
  name: string;
  sessionIds: SessionId[];
  createdAt: number;
}

type SeedPreset = 'seed_full' | 'seed_w1' | 'seed_no_history';
type SnapshotScenario =
  'empty' | 'w1_only' | 'w1_empty_panes' | 'both_meta' | 'orphan_meta' | 'auth_snapshot';
type SaveOutcome = 'commit' | 'rollback';
type DraftPreset = 's1_a_ref' | 's1_empty' | 's1_b_text' | 's2_b_ref' | 's2_empty' | 's2_c_text';
type HistoryPreset = 's1_w1_a' | 's1_w1_b' | 's1_w1_blank' | 's2_w2_b' | 's1_w2_a' | 's2_w1_a';
type StoreOp =
  | 'none'
  | 'seeded'
  | 'save_commit'
  | 'save_rolled_back'
  | 'draft_saved'
  | 'draft_deleted'
  | 'draft_fk_error'
  | 'draft_cleared'
  | 'history_inserted'
  | 'history_duplicate_skipped'
  | 'history_blank'
  | 'history_fk_error'
  | 'history_bound';

let workspaces: WorkspaceRow[] = [];
let meta: MetaRow[] = [];
let drafts: DraftRow[] = [];
let history: HistoryRow[] = [];
let panes: PaneRow[] = [];
let nextHistoryId = 1;
let lastOp: StoreOp = 'none';
let lastSaveScenario: SnapshotScenario | 'none' = 'none';
let steps = 0;

const workspaceRow = (id: WorkspaceId, name: string, createdAt: number): WorkspaceRow => ({
  id,
  name,
  createdAt,
});

const authSnapshotOf = (): AuthSnapshot => ({ mode: 'oauth', account: 'a', provider: 'p' });

const metaRow = (
  sessionId: SessionId,
  workspaceId: WorkspaceId,
  seen: boolean,
  unread: boolean,
  archived: boolean,
  customTitle: string,
  titleSource: TitleSource,
  authSnapshot: AuthSnapshot | null,
): MetaRow => ({
  sessionId,
  workspaceId,
  seen,
  unread,
  archived,
  customTitle,
  titleSource,
  authSnapshot,
});

const draftRow = (sessionId: SessionId, text: string, references: number): DraftRow => ({
  sessionId,
  text,
  references,
});

const historyRow = (
  id: number,
  sessionId: SessionId | null,
  workspaceId: WorkspaceId,
  text: string,
  createdAt: number,
): HistoryRow => ({ id, sessionId, workspaceId, text, createdAt });

const paneRow = (id: PaneId, name: string, sessionIds: SessionId[], createdAt: number): PaneRow => ({
  id,
  name,
  sessionIds,
  createdAt,
});

const includesWorkspace = (id: WorkspaceId): boolean => {
  for (const row of workspaces) if (row.id === id) return true;
  return false;
};

const includesMeta = (id: SessionId): boolean => {
  for (const row of meta) if (row.sessionId === id) return true;
  return false;
};

const includesPane = (id: PaneId): boolean => {
  for (const row of panes) if (row.id === id) return true;
  return false;
};

const hasAnyRows = (): boolean =>
  workspaces.length > 0 || meta.length > 0 || drafts.length > 0 || history.length > 0 || panes.length > 0;

export const seed = (preset: SeedPreset) => {
  if (hasAnyRows()) return;
  if (steps >= 3) return;
  steps += 1;
  if (preset === 'seed_full') {
    workspaces = [workspaceRow('w1', 'W1', 1), workspaceRow('w2', 'W2', 2)];
    meta = [
      metaRow('s1', 'w1', true, false, false, 'title1', 'user', authSnapshotOf()),
      metaRow('s2', 'w2', false, true, true, '', 'none', null),
    ];
    drafts = [draftRow('s1', 'draft1', 1), draftRow('s2', 'draft2', 0)];
    history = [historyRow(1, 's1', 'w1', 'a', 1), historyRow(2, 's2', 'w2', 'b', 2)];
    panes = [paneRow('p1', 'Pane1', ['s1', 's2'], 1)];
    nextHistoryId = 3;
  } else if (preset === 'seed_w1') {
    workspaces = [workspaceRow('w1', 'W1', 1)];
    meta = [metaRow('s1', 'w1', false, false, false, '', 'none', authSnapshotOf())];
    drafts = [draftRow('s1', 'draft1', 0)];
    history = [historyRow(1, 's1', 'w1', 'a', 1)];
    panes = [paneRow('p1', 'Pane1', ['s1'], 1)];
    nextHistoryId = 2;
  } else {
    workspaces = [workspaceRow('w1', 'W1', 1)];
    meta = [metaRow('s1', 'w1', false, false, false, '', 'none', null)];
    drafts = [];
    history = [];
    panes = [];
    nextHistoryId = 1;
  }
  lastOp = 'seeded';
};

const snapshotWorkspaces = (scenario: SnapshotScenario): WorkspaceRow[] => {
  if (scenario === 'empty') return [];
  if (scenario === 'both_meta') return [workspaceRow('w1', 'W1', 1), workspaceRow('w2', 'W2', 2)];
  return [workspaceRow('w1', 'W1', 1)];
};

const snapshotMeta = (scenario: SnapshotScenario): MetaRow[] => {
  if (scenario === 'empty') return [];
  if (scenario === 'both_meta') {
    return [
      metaRow('s1', 'w1', true, false, false, 'title1', 'user', null),
      metaRow('s2', 'w2', false, true, true, 'title2', 'harness', null),
    ];
  }
  if (scenario === 'orphan_meta') {
    return [
      metaRow('s1', 'w2', true, false, false, 'orphan', 'user', null),
      metaRow('s2', 'w1', false, false, false, 'ok', 'none', null),
    ];
  }
  if (scenario === 'auth_snapshot') {
    return [metaRow('s1', 'w1', true, false, false, 'title1', 'user', authSnapshotOf())];
  }
  return [metaRow('s1', 'w1', true, false, false, 'title1', 'user', null)];
};

const snapshotPanes = (scenario: SnapshotScenario): PaneRow[] | undefined => {
  if (scenario === 'empty') return [];
  if (scenario === 'w1_empty_panes') return [];
  if (scenario === 'both_meta') return [paneRow('p1', 'Pane1', ['s1', 's2'], 1)];
  return undefined;
};

const removeDraftsForSessions = (removed: SessionId[]): void => {
  drafts = drafts.filter((row) => !removed.includes(row.sessionId));
};

const nullHistoryForSessions = (removed: SessionId[]): void => {
  history = history.map((row) =>
    row.sessionId !== null && removed.includes(row.sessionId) ? { ...row, sessionId: null } : row,
  );
};

const cascadeDeleteWorkspace = (id: WorkspaceId): void => {
  const removedMeta = meta.filter((row) => row.workspaceId === id).map((row) => row.sessionId);
  workspaces = workspaces.filter((row) => row.id !== id);
  meta = meta.filter((row) => row.workspaceId !== id);
  removeDraftsForSessions(removedMeta);
  history = history.filter((row) => row.workspaceId !== id);
  nullHistoryForSessions(removedMeta);
};

const cascadeDeleteMetaSessions = (removed: SessionId[]): void => {
  meta = meta.filter((row) => !removed.includes(row.sessionId));
  removeDraftsForSessions(removed);
  nullHistoryForSessions(removed);
};

const applySnapshot = (scenario: SnapshotScenario): void => {
  const snapWs = snapshotWorkspaces(scenario);
  const snapMeta = snapshotMeta(scenario);
  const wsIds = snapWs.map((row) => row.id);
  const sessionIds = snapMeta.map((row) => row.sessionId);

  for (const row of snapWs) {
    const existingIndex = workspaces.findIndex((entry) => entry.id === row.id);
    if (existingIndex >= 0) {
      workspaces = workspaces.map((entry) => (entry.id === row.id ? row : entry));
    } else {
      workspaces = [...workspaces, row];
    }
  }

  const existingWsIds = workspaces.map((row) => row.id);
  for (const id of existingWsIds) {
    if (!wsIds.includes(id)) cascadeDeleteWorkspace(id);
  }

  const existingSessions = meta.map((row) => row.sessionId);
  const removedSessions = existingSessions.filter((id) => !sessionIds.includes(id));
  cascadeDeleteMetaSessions(removedSessions);

  for (const row of snapMeta) {
    if (!wsIds.includes(row.workspaceId)) continue;
    if (includesMeta(row.sessionId)) {
      meta = meta.map((entry) => (entry.sessionId === row.sessionId ? row : entry));
    } else {
      meta = [...meta, row];
    }
  }

  const snapPaneRows = snapshotPanes(scenario);
  if (snapPaneRows !== undefined) {
    const paneIds = snapPaneRows.map((row) => row.id);
    for (const row of snapPaneRows) {
      if (includesPane(row.id)) {
        panes = panes.map((entry) => (entry.id === row.id ? row : entry));
      } else {
        panes = [...panes, row];
      }
    }
    panes = panes.filter((entry) => paneIds.includes(entry.id));
  }
};

export const saveSnapshot = (scenario: SnapshotScenario, outcome: SaveOutcome) => {
  if (steps >= 3) return;
  steps += 1;
  lastSaveScenario = scenario;
  if (outcome === 'rollback') {
    lastOp = 'save_rolled_back';
    return;
  }
  applySnapshot(scenario);
  lastOp = 'save_commit';
};

const draftPreset = (preset: DraftPreset): { sessionId: SessionId; text: string; references: number } => {
  if (preset === 's1_a_ref') return { sessionId: 's1', text: 'a', references: 1 };
  if (preset === 's1_empty') return { sessionId: 's1', text: '', references: 0 };
  if (preset === 's1_b_text') return { sessionId: 's1', text: 'b', references: 0 };
  if (preset === 's2_b_ref') return { sessionId: 's2', text: 'b', references: 1 };
  if (preset === 's2_empty') return { sessionId: 's2', text: '', references: 0 };
  return { sessionId: 's2', text: 'c', references: 0 };
};

export const saveDraft = (preset: DraftPreset) => {
  if (steps >= 3) return;
  steps += 1;
  const next = draftPreset(preset);
  if (next.text === '' && next.references === 0) {
    drafts = drafts.filter((row) => row.sessionId !== next.sessionId);
    lastOp = 'draft_deleted';
    return;
  }
  if (!includesMeta(next.sessionId)) {
    lastOp = 'draft_fk_error';
    return;
  }
  drafts = [
    ...drafts.filter((row) => row.sessionId !== next.sessionId),
    draftRow(next.sessionId, next.text, next.references),
  ];
  lastOp = 'draft_saved';
};

export const clearDraft = (sessionId: SessionId) => {
  if (steps >= 3) return;
  steps += 1;
  drafts = drafts.filter((row) => row.sessionId !== sessionId);
  lastOp = 'draft_cleared';
};

const historyPreset = (
  preset: HistoryPreset,
): { sessionId: SessionId; workspaceId: WorkspaceId; text: string } => {
  if (preset === 's1_w1_a') return { sessionId: 's1', workspaceId: 'w1', text: 'a' };
  if (preset === 's1_w1_b') return { sessionId: 's1', workspaceId: 'w1', text: 'b' };
  if (preset === 's1_w1_blank') return { sessionId: 's1', workspaceId: 'w1', text: '   ' };
  if (preset === 's2_w2_b') return { sessionId: 's2', workspaceId: 'w2', text: 'b' };
  if (preset === 's1_w2_a') return { sessionId: 's1', workspaceId: 'w2', text: 'a' };
  return { sessionId: 's2', workspaceId: 'w1', text: 'a' };
};

const latestHistoryForSession = (sessionId: SessionId): HistoryRow | undefined => {
  let latest: HistoryRow | undefined;
  for (const row of history) {
    if (row.sessionId === sessionId && (latest === undefined || row.id > latest.id)) latest = row;
  }
  return latest;
};

export const recordPromptHistory = (preset: HistoryPreset) => {
  if (steps >= 3) return;
  steps += 1;
  const next = historyPreset(preset);
  if (next.text.trim() === '') {
    lastOp = 'history_blank';
    return;
  }
  if (!includesWorkspace(next.workspaceId) || !includesMeta(next.sessionId)) {
    lastOp = 'history_fk_error';
    return;
  }
  const latest = latestHistoryForSession(next.sessionId);
  if (latest !== undefined && latest.text === next.text) {
    lastOp = 'history_duplicate_skipped';
    return;
  }
  if (nextHistoryId > 3) {
    lastOp = 'history_bound';
    return;
  }
  history = [
    ...history,
    historyRow(nextHistoryId, next.sessionId, next.workspaceId, next.text, nextHistoryId),
  ];
  nextHistoryId += 1;
  lastOp = 'history_inserted';
};

const clampLimit = (limit: number): number => Math.min(200, Math.max(1, limit));

const lowerText = (value: string): string => {
  if (value === 'A') return 'a';
  if (value === 'B') return 'b';
  if (value === 'C') return 'c';
  return value;
};

const matchesHistoryQuery = (
  row: HistoryRow,
  sessionFilter: SessionId | null,
  workspaceFilter: WorkspaceId | null,
  q: string | null,
): boolean => {
  if (sessionFilter !== null && row.sessionId !== sessionFilter) return false;
  if (workspaceFilter !== null && row.workspaceId !== workspaceFilter) return false;
  // Production escapes LIKE wildcards (`%`, `_`, `\`) with ESCAPE so q is a
  // literal case-insensitive substring match.
  if (q !== null && q.trim() !== '') {
    const needle = lowerText(q.trim());
    if (!lowerText(row.text).includes(needle)) return false;
  }
  return true;
};

const listHistoryModel = (
  sessionFilter: SessionId | null,
  workspaceFilter: WorkspaceId | null,
  q: string | null,
  limit: number,
): HistoryRow[] => {
  const matched: HistoryRow[] = [];
  for (const row of history) {
    if (matchesHistoryQuery(row, sessionFilter, workspaceFilter, q)) matched.push(row);
  }
  const sorted = [...matched].sort((a, b) => b.createdAt - a.createdAt || b.id - a.id);
  return sorted.slice(0, clampLimit(limit));
};

const sameWorkspaceRows = (a: WorkspaceRow[], b: WorkspaceRow[]): boolean => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const left = a[i];
    const right = b[i];
    if (
      left === undefined ||
      right === undefined ||
      left.id !== right.id ||
      left.name !== right.name ||
      left.createdAt !== right.createdAt
    ) {
      return false;
    }
  }
  return true;
};

const sameAuthSnapshot = (a: AuthSnapshot | null, b: AuthSnapshot | null): boolean => {
  if (a === null || b === null) return a === null && b === null;
  return a.mode === b.mode && a.account === b.account && a.provider === b.provider;
};

const sameMetaRows = (a: MetaRow[], b: MetaRow[]): boolean => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const left = a[i];
    const right = b[i];
    if (
      left === undefined ||
      right === undefined ||
      left.sessionId !== right.sessionId ||
      left.workspaceId !== right.workspaceId ||
      left.seen !== right.seen ||
      left.unread !== right.unread ||
      left.archived !== right.archived ||
      left.customTitle !== right.customTitle ||
      left.titleSource !== right.titleSource ||
      !sameAuthSnapshot(left.authSnapshot, right.authSnapshot)
    ) {
      return false;
    }
  }
  return true;
};

const sameDraftRows = (a: DraftRow[], b: DraftRow[]): boolean => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const left = a[i];
    const right = b[i];
    if (
      left === undefined ||
      right === undefined ||
      left.sessionId !== right.sessionId ||
      left.text !== right.text ||
      left.references !== right.references
    ) {
      return false;
    }
  }
  return true;
};

const sameHistoryRows = (a: HistoryRow[], b: HistoryRow[]): boolean => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const left = a[i];
    const right = b[i];
    if (
      left === undefined ||
      right === undefined ||
      left.id !== right.id ||
      left.sessionId !== right.sessionId ||
      left.workspaceId !== right.workspaceId ||
      left.text !== right.text ||
      left.createdAt !== right.createdAt
    ) {
      return false;
    }
  }
  return true;
};

const samePaneRows = (a: PaneRow[], b: PaneRow[]): boolean => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const left = a[i];
    const right = b[i];
    if (
      left === undefined ||
      right === undefined ||
      left.id !== right.id ||
      left.name !== right.name ||
      left.createdAt !== right.createdAt ||
      left.sessionIds.length !== right.sessionIds.length
    ) {
      return false;
    }
    for (let j = 0; j < left.sessionIds.length; j += 1) {
      if (left.sessionIds[j] !== right.sessionIds[j]) return false;
    }
  }
  return true;
};

export const rejectedWritesLeaveTablesUnchanged = TLA.always(
  (before: {
    workspaces: WorkspaceRow[];
    meta: MetaRow[];
    drafts: DraftRow[];
    history: HistoryRow[];
    panes: PaneRow[];
    nextHistoryId: number;
  }) => {
    if (
      lastOp !== 'save_rolled_back' &&
      lastOp !== 'draft_fk_error' &&
      lastOp !== 'history_fk_error' &&
      lastOp !== 'history_blank' &&
      lastOp !== 'history_duplicate_skipped' &&
      lastOp !== 'history_bound'
    ) {
      return true;
    }
    return (
      sameWorkspaceRows(before.workspaces, workspaces) &&
      sameMetaRows(before.meta, meta) &&
      sameDraftRows(before.drafts, drafts) &&
      sameHistoryRows(before.history, history) &&
      samePaneRows(before.panes, panes) &&
      before.nextHistoryId === nextHistoryId
    );
  },
);

export const noOrphanMetaWorkspace = () => {
  for (const row of meta) {
    if (!includesWorkspace(row.workspaceId)) return false;
  }
  return true;
};

export const noOrphanDrafts = () => {
  for (const row of drafts) {
    if (!includesMeta(row.sessionId)) return false;
  }
  return true;
};

export const noOrphanHistoryNavigation = () => {
  for (const row of history) {
    if (!includesWorkspace(row.workspaceId)) return false;
    if (row.sessionId !== null && !includesMeta(row.sessionId)) return false;
  }
  return true;
};

export const tablePrimaryKeysStayUnique = () => {
  const wsIds: WorkspaceId[] = [];
  for (const row of workspaces) {
    if (wsIds.includes(row.id)) return false;
    wsIds.push(row.id);
  }
  const metaIds: SessionId[] = [];
  for (const row of meta) {
    if (metaIds.includes(row.sessionId)) return false;
    metaIds.push(row.sessionId);
  }
  const draftIds: SessionId[] = [];
  for (const row of drafts) {
    if (draftIds.includes(row.sessionId)) return false;
    draftIds.push(row.sessionId);
  }
  const paneIds: PaneId[] = [];
  for (const row of panes) {
    if (paneIds.includes(row.id)) return false;
    paneIds.push(row.id);
  }
  const historyIds: number[] = [];
  for (const row of history) {
    if (historyIds.includes(row.id)) return false;
    if (row.id >= nextHistoryId) return false;
    historyIds.push(row.id);
  }
  return true;
};

export const noEmptyDrafts = () => {
  for (const row of drafts) {
    if (row.text === '' && row.references === 0) return false;
  }
  return true;
};

export const historyHasNoConsecutiveDuplicate = () => {
  const sessions: SessionId[] = ['s1', 's2'];
  for (const session of sessions) {
    let previousText: string | null = null;
    for (const row of history) {
      if (row.sessionId !== session) continue;
      if (previousText !== null && previousText === row.text) return false;
      previousText = row.text;
    }
  }
  return true;
};

export const authSnapshotPersistsOnCommit = () => {
  if (lastOp !== 'save_commit' || lastSaveScenario !== 'auth_snapshot') return true;
  for (const row of meta) {
    if (row.sessionId !== 's1') continue;
    return (
      row.authSnapshot !== null &&
      row.authSnapshot.mode === 'oauth' &&
      row.authSnapshot.account === 'a' &&
      row.authSnapshot.provider === 'p'
    );
  }
  return false;
};

export const snapshotCommitMatchesScenario = () => {
  if (lastOp !== 'save_commit' || lastSaveScenario === 'none') return true;
  const snapWs = snapshotWorkspaces(lastSaveScenario);
  const snapMeta = snapshotMeta(lastSaveScenario);
  const wsIds = snapWs.map((row) => row.id);
  if (workspaces.length !== snapWs.length) return false;
  for (const row of workspaces) {
    if (!wsIds.includes(row.id)) return false;
  }
  for (const entry of snapMeta) {
    if (!wsIds.includes(entry.workspaceId)) continue;
    let matched = false;
    for (const row of meta) {
      if (row.sessionId === entry.sessionId) {
        if (
          row.workspaceId !== entry.workspaceId ||
          row.seen !== entry.seen ||
          row.unread !== entry.unread ||
          row.archived !== entry.archived ||
          row.customTitle !== entry.customTitle ||
          row.titleSource !== entry.titleSource ||
          !sameAuthSnapshot(row.authSnapshot, entry.authSnapshot)
        ) {
          return false;
        }
        matched = true;
      }
    }
    if (!matched) return false;
  }
  const snapPaneRows = snapshotPanes(lastSaveScenario);
  if (snapPaneRows !== undefined) {
    if (panes.length !== snapPaneRows.length) return false;
    const paneIds = snapPaneRows.map((row) => row.id);
    for (const row of panes) {
      if (!paneIds.includes(row.id)) return false;
    }
  }
  return true;
};

export const listPromptHistoryRules = () => {
  const queries: Array<{
    session: SessionId | null;
    workspace: WorkspaceId | null;
    q: string | null;
    limit: number;
  }> = [
    { session: null, workspace: null, q: null, limit: 0 },
    { session: null, workspace: null, q: null, limit: 500 },
    { session: 's1', workspace: null, q: null, limit: 10 },
    { session: null, workspace: 'w1', q: null, limit: 10 },
    { session: null, workspace: null, q: 'A', limit: 10 },
    { session: null, workspace: null, q: ' ', limit: 10 },
    { session: null, workspace: null, q: '%', limit: 10 },
    { session: null, workspace: null, q: '_', limit: 10 },
    { session: 's2', workspace: 'w2', q: 'b', limit: 1 },
  ];
  for (const query of queries) {
    const result = listHistoryModel(query.session, query.workspace, query.q, query.limit);
    let matching = 0;
    for (const row of history) {
      if (matchesHistoryQuery(row, query.session, query.workspace, query.q)) matching += 1;
    }
    const expectedCount = Math.min(clampLimit(query.limit), matching);
    if (result.length !== expectedCount) return false;
    for (const row of result) {
      if (!matchesHistoryQuery(row, query.session, query.workspace, query.q)) return false;
    }
    for (let i = 1; i < result.length; i += 1) {
      const prev = result[i - 1];
      const next = result[i];
      if (prev === undefined || next === undefined) return false;
      if (next.createdAt > prev.createdAt) return false;
      if (next.createdAt === prev.createdAt && next.id > prev.id) return false;
    }
  }
  return true;
};
