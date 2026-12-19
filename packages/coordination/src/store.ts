/**
 * SQLite persistence for coordination primitives (`coord_*` tables).
 *
 * Sits on the `@dirijen/platform` `SqlDriver` port in WAL mode and owns only
 * its own prefixed tables in `<stateDir>/dirijen.db`, alongside `core_*`.
 */

import { chmodSync, existsSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { createDefaultSqlDriver, openSqlDatabase, type SqlDatabase, type SqlDriver } from '@dirijen/platform';
import type {
  Address,
  AgentCatalogEntry,
  CoordCaps,
  CoordEvent,
  CoordMessage,
  CoordRun,
  CoordRunState,
  CoordScope,
  CoordStateEntry,
  CostTier,
  EventReadResult,
  LeaseClaims,
  LeaseId,
  MessageId,
  MessageKind,
  MessageStatus,
  Participant,
  ParticipantId,
  ParticipantReport,
  ParticipantState,
  ReadEventsInput,
  WorkspaceId,
  WorkspaceLease,
} from './types.ts';
import { COST_TIER_RANK, DEFAULT_COORD_CAPS } from './types.ts';

export interface LeaseRecord {
  readonly id: LeaseId;
  readonly subjectId: ParticipantId;
  readonly kind: LeaseClaims['kind'];
  readonly rootId: ParticipantId;
  readonly parentId: ParticipantId | null;
  readonly depth: number;
  readonly tokenSha256: string;
  readonly scopes: readonly CoordScope[];
  readonly caps: CoordCaps;
  readonly issuedAt: number;
  readonly expiresAt: number | null;
  readonly revokedAt: number | null;
}

export interface QueuedBriefPayload {
  readonly brief: string;
  readonly timeoutMs: number;
}

export interface CoordStore {
  putRun(run: CoordRun): void;
  getRun(id: ParticipantId): CoordRun | null;
  getRunByOriginSessionId(originSessionId: string): CoordRun | null;
  listRuns(filter?: {
    readonly cwd?: string;
    readonly kind?: string;
    readonly state?: CoordRunState;
    readonly limit?: number;
  }): CoordRun[];

  putParticipant(participant: Participant, idempotencyKey?: string): void;
  getParticipantByIdempotencyKey(rootId: ParticipantId, idempotencyKey: string): Participant | null;
  sumTurnsByRoot(rootId: ParticipantId): number;
  setQueuedBrief(participantId: ParticipantId, payload: QueuedBriefPayload | null): void;
  getQueuedBrief(participantId: ParticipantId): QueuedBriefPayload | null;
  getParticipant(id: ParticipantId): Participant | null;
  getParticipantByAddress(address: Address): Participant | null;
  getParticipantBySessionId(sessionId: string): Participant | null;
  getParticipantByName(rootId: ParticipantId, name: string): Participant | null;
  listParticipants(filter?: {
    readonly rootId?: ParticipantId;
    readonly parentId?: ParticipantId | null;
    readonly role?: string;
    readonly state?: ParticipantState;
  }): Participant[];
  countParticipantsByRoot(rootId: ParticipantId): number;
  findCoordinator(): Participant | null;
  findCoordinatorByCwd(cwd: string): Participant | null;

  insertMessage(message: Omit<CoordMessage, 'seq'>, idempotencyKey?: string): CoordMessage;
  getMessageByIdempotencyKey(rootId: ParticipantId, idempotencyKey: string): CoordMessage | null;
  getMessage(id: MessageId): CoordMessage | null;
  listMessages(filter?: {
    readonly afterSeq?: number;
    readonly rootId?: ParticipantId;
    readonly to?: Address;
    readonly from?: Address;
    readonly status?: readonly MessageStatus[];
    readonly kind?: readonly MessageKind[];
    readonly threadId?: string;
    readonly replyToId?: MessageId;
    readonly limit?: number;
  }): CoordMessage[];
  countMessagesByRoot(rootId: ParticipantId): number;
  markMessagesDelivered(ids: readonly MessageId[], recipient: Address): number;
  answerQuestion(messageId: MessageId, answer: string, resolvedAt: number): boolean;
  expireQuestion(messageId: MessageId, resolvedAt: number): boolean;

  appendEvent(input: {
    readonly type: string;
    readonly rootId?: ParticipantId;
    readonly subjectId?: string;
    readonly data: Record<string, unknown>;
    readonly ts: number;
  }): CoordEvent;
  readEvents(input?: ReadEventsInput): EventReadResult;
  headSeq(): number;

  putLease(lease: LeaseRecord): void;
  getLeaseByTokenHash(tokenSha256: string): LeaseRecord | null;
  getLatestLeaseBySubject(subjectId: ParticipantId): LeaseRecord | null;
  revokeLeasesBySubject(subjectId: ParticipantId, revokedAt: number): void;

  putWorkspace(lease: WorkspaceLease): void;
  getWorkspaceByParticipant(participantId: ParticipantId): WorkspaceLease | null;
  markWorkspaceIntegrated(id: WorkspaceId, integratedAt: number): void;

  putCatalogEntry(entry: Omit<AgentCatalogEntry, 'source'>): void;
  getCatalogEntry(id: string): AgentCatalogEntry | null;
  listCatalogEntries(): AgentCatalogEntry[];
  deleteCatalogEntry(id: string): boolean;

  getStateEntry(rootId: ParticipantId, key: string): CoordStateEntry | null;
  putStateEntry(input: {
    readonly rootId: ParticipantId;
    readonly key: string;
    readonly valueJson: string;
    readonly value: unknown;
    readonly expectedVersion?: number;
    readonly updatedBy: string;
    readonly updatedAt: number;
  }): { readonly entry: CoordStateEntry; readonly status: 'ok' | 'conflict' };
  listStateEntries(
    rootId: ParticipantId,
    opts?: { readonly prefix?: string; readonly limit?: number },
  ): CoordStateEntry[];
  countStateEntriesByRoot(rootId: ParticipantId): number;
  deleteStateEntry(
    rootId: ParticipantId,
    key: string,
    expectedVersion?: number,
  ): 'deleted' | 'missing' | 'conflict';

  transaction<T>(fn: () => T): T;
  close(): void;
}

export interface CoordStoreOptions {
  readonly path?: string;
  readonly db?: SqlDatabase;
  readonly driver?: SqlDriver;
  readonly readonly?: boolean;
  readonly retainEvents?: number;
}

const MAX_COORD_EVENTS = 10_000;
const EVENT_PRUNE_INTERVAL = 1000;

type Row = Record<string, unknown>;

const asRow = (value: unknown): Row => {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    return value as Row;
  }
  return {};
};

const text = (value: unknown): string => (typeof value === 'string' ? value : '');
const optionalText = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined);
const nullableText = (value: unknown): string | null => (typeof value === 'string' ? value : null);
const number = (value: unknown): number => (typeof value === 'number' ? value : Number(value ?? 0));
const nullableNumber = (value: unknown): number | null =>
  value === null || value === undefined ? null : Number(value);

function parseRecord(raw: unknown): Record<string, unknown> {
  if (typeof raw !== 'string') return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Ignore malformed optional JSON; callers treat it as an empty payload.
  }
  return {};
}

function parseStringArray(raw: unknown): readonly string[] | undefined {
  if (typeof raw !== 'string') return undefined;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed.filter((item): item is string => typeof item === 'string');
  } catch {
    // fall through
  }
  return undefined;
}

function parseCostTier(raw: unknown): CostTier | undefined {
  return raw === 'free' || raw === 'economy' || raw === 'standard' || raw === 'frontier' ? raw : undefined;
}

function parseReport(raw: unknown): ParticipantReport | undefined {
  const record = parseRecord(raw);
  const outcome = text(record['outcome']);
  if (outcome !== 'succeeded' && outcome !== 'failed' && outcome !== 'blocked') return undefined;
  const summary = text(record['summary']);
  if (summary === '') return undefined;
  const artifactsRaw = record['artifacts'];
  const artifacts = Array.isArray(artifactsRaw)
    ? artifactsRaw
        .map((item) => {
          const entry = asRow(item);
          const label = text(entry['label']);
          const path = text(entry['path']);
          return label !== '' && path !== '' ? { label, path } : null;
        })
        .filter((item): item is { label: string; path: string } => item !== null)
    : undefined;
  return {
    outcome,
    summary,
    ...(artifacts !== undefined && artifacts.length > 0 ? { artifacts } : {}),
  };
}

function parseWorkspace(raw: unknown): WorkspaceLease | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined;
  const row = asRow(raw);
  const id = optionalText(row['id']);
  const participantId = optionalText(row['participantId']);
  const rootCwd = optionalText(row['rootCwd']);
  const worktreePath = optionalText(row['worktreePath']);
  const branch = optionalText(row['branch']);
  const baseCommit = optionalText(row['baseCommit']);
  const seededSkillPath = optionalText(row['seededSkillPath']);
  if (!id || !participantId || !rootCwd || !worktreePath || !branch || !baseCommit) return undefined;
  return {
    id: id as WorkspaceId,
    participantId: participantId as ParticipantId,
    rootCwd,
    worktreePath,
    branch,
    baseCommit,
    ...(seededSkillPath !== undefined && seededSkillPath !== '' ? { seededSkillPath } : {}),
    createdAt: number(row['createdAt']),
    integratedAt: nullableNumber(row['integratedAt']),
  };
}

function parseParticipant(row: Row): Participant {
  const data = parseRecord(row['data_json']);
  const reportRecord = data['report'];
  const report =
    typeof reportRecord === 'object' && reportRecord !== null && !Array.isArray(reportRecord)
      ? parseReport(JSON.stringify(reportRecord))
      : undefined;
  const reportSource = text(data['reportSource']);
  const error = optionalText(data['error']);
  const role = text(row['role']);
  const name = optionalText(row['name']) ?? optionalText(data['name']);
  const profileId = optionalText(row['profile_id']) ?? optionalText(data['profileId']);
  const adapterId = nullableText(row['adapter_id']);
  const model = nullableText(row['model']) ?? nullableText(data['model']);
  const effort = optionalText(data['effort']);
  const costTier = parseCostTier(row['cost_tier']) ?? parseCostTier(data['costTier']);
  const turnCount = typeof data['turnCount'] === 'number' ? data['turnCount'] : 0;
  const autoSettle =
    data['autoSettle'] === 'on_turn_end' || data['autoSettle'] === 'explicit_only'
      ? data['autoSettle']
      : undefined;
  const wakeParentOnEvent =
    typeof data['wakeParentOnEvent'] === 'boolean' ? data['wakeParentOnEvent'] : undefined;
  const caps =
    typeof data['caps'] === 'object' && data['caps'] !== null && !Array.isArray(data['caps'])
      ? parseCaps(JSON.stringify(data['caps']))
      : undefined;
  const workspace = parseWorkspace(data['workspace']);

  const meta =
    typeof data['meta'] === 'object' && data['meta'] !== null && !Array.isArray(data['meta'])
      ? (data['meta'] as Record<string, unknown>)
      : undefined;
  const dependsOnRaw = Array.isArray(data['dependsOn'])
    ? (data['dependsOn'].filter((item): item is string => typeof item === 'string') as ParticipantId[])
    : undefined;
  const onDepFailure =
    data['onDepFailure'] === 'fail' ||
    data['onDepFailure'] === 'cancel' ||
    data['onDepFailure'] === 'run_anyway'
      ? data['onDepFailure']
      : undefined;
  const inspectParticipantIdsRaw = Array.isArray(data['inspectParticipantIds'])
    ? (data['inspectParticipantIds'].filter(
        (item): item is string => typeof item === 'string',
      ) as ParticipantId[])
    : undefined;

  return {
    id: text(row['id']) as ParticipantId,
    address: text(row['address']) as Address,
    rootId: text(row['root_id']) as ParticipantId,
    parentId: nullableText(row['parent_id']) as ParticipantId | null,
    depth: number(row['depth']),
    role,
    ...(name !== undefined && name !== '' ? { name } : {}),
    sessionId: nullableText(row['session_id']),
    ...(profileId !== undefined && profileId !== '' ? { profileId } : {}),
    adapterId,
    model,
    ...(effort !== undefined ? { effort } : {}),
    ...(costTier !== undefined ? { costTier } : {}),
    cwd: text(row['cwd']),
    state: text(row['state']) as ParticipantState,
    turnCount,
    ...(caps !== undefined ? { caps } : {}),
    ...(autoSettle !== undefined ? { autoSettle } : {}),
    ...(wakeParentOnEvent !== undefined ? { wakeParentOnEvent } : {}),
    ...(workspace !== undefined ? { workspace } : {}),
    ...(report !== undefined ? { report } : {}),
    ...(reportSource === 'explicit_cli' || reportSource === 'implicit_turn_end' ? { reportSource } : {}),
    ...(error !== undefined ? { error } : {}),
    ...(dependsOnRaw !== undefined && dependsOnRaw.length > 0 ? { dependsOn: dependsOnRaw } : {}),
    ...(onDepFailure !== undefined ? { onDepFailure } : {}),
    ...(inspectParticipantIdsRaw !== undefined && inspectParticipantIdsRaw.length > 0
      ? { inspectParticipantIds: inspectParticipantIdsRaw }
      : {}),
    ...(meta !== undefined ? { meta } : {}),
    createdAt: number(row['created_at']),
    updatedAt: number(row['updated_at']),
  };
}

function parseRunRow(row: Row): CoordRun {
  const originSessionId = nullableText(row['origin_session_id']);
  const kind = optionalText(row['kind']);
  const title = optionalText(row['title']);
  const metaRaw = row['meta_json'];
  const meta = typeof metaRaw === 'string' && metaRaw !== '' ? parseRecord(metaRaw) : undefined;
  const rawState = text(row['state']);
  const state: CoordRunState =
    rawState === 'completed' || rawState === 'failed' || rawState === 'cancelled' ? rawState : 'active';
  return {
    id: text(row['id']) as ParticipantId,
    originSessionId,
    cwd: text(row['cwd']),
    ...(kind !== undefined && kind !== '' ? { kind } : {}),
    ...(title !== undefined && title !== '' ? { title } : {}),
    state,
    ...(meta !== undefined ? { meta } : {}),
    deadlineAt: nullableNumber(row['deadline_at']),
    createdAt: number(row['created_at']),
    updatedAt: number(row['updated_at']),
  };
}

function parseMessage(row: Row): CoordMessage {
  const rootId = optionalText(row['root_id']);
  const options = parseStringArray(row['options_json']);
  const threadId = optionalText(row['thread_id']);
  const replyToId = optionalText(row['reply_to_id']);
  const answer = optionalText(row['answer']);
  const metaRaw = row['meta_json'];
  const meta = typeof metaRaw === 'string' && metaRaw !== '' ? parseRecord(metaRaw) : undefined;
  return {
    id: text(row['id']) as MessageId,
    seq: number(row['seq']),
    ...(rootId !== undefined && rootId !== '' ? { rootId: rootId as ParticipantId } : {}),
    from: text(row['from_address']) as Address,
    to: text(row['to_address']) as Address,
    ...(threadId !== undefined ? { threadId } : {}),
    ...(replyToId !== undefined ? { replyToId: replyToId as MessageId } : {}),
    kind: text(row['kind']) as MessageKind,
    status: text(row['status']) as MessageStatus,
    body: text(row['body']),
    ...(options !== undefined && options.length > 0 ? { options } : {}),
    ...(answer !== undefined ? { answer } : {}),
    ...(meta !== undefined ? { meta } : {}),
    createdAt: number(row['created_at']),
    resolvedAt: nullableNumber(row['resolved_at']),
  };
}

function parseEvent(row: Row): CoordEvent {
  const rootId = optionalText(row['root_id']);
  const subject = optionalText(row['subject_id']);
  return {
    seq: number(row['seq']),
    type: text(row['type']),
    ...(rootId !== undefined && rootId !== '' ? { rootId: rootId as ParticipantId } : {}),
    ...(subject !== undefined ? { subjectId: subject } : {}),
    data: parseRecord(row['data_json']),
    ts: number(row['ts']),
  };
}

function parseCaps(raw: unknown): CoordCaps {
  const record = parseRecord(raw);
  const maxCostTier = parseCostTier(record['maxCostTier']) ?? DEFAULT_COORD_CAPS.maxCostTier;
  const allowUncatalogedModels =
    typeof record['allowUncatalogedModels'] === 'boolean'
      ? record['allowUncatalogedModels']
      : DEFAULT_COORD_CAPS.allowUncatalogedModels;
  const maxTotalTurns =
    typeof record['maxTotalTurns'] === 'number' && Number.isFinite(record['maxTotalTurns'])
      ? record['maxTotalTurns']
      : undefined;
  const maxRunDurationMs =
    typeof record['maxRunDurationMs'] === 'number' && Number.isFinite(record['maxRunDurationMs'])
      ? record['maxRunDurationMs']
      : undefined;
  return {
    maxDepth: typeof record['maxDepth'] === 'number' ? record['maxDepth'] : DEFAULT_COORD_CAPS.maxDepth,
    maxConcurrent:
      typeof record['maxConcurrent'] === 'number'
        ? record['maxConcurrent']
        : DEFAULT_COORD_CAPS.maxConcurrent,
    maxParticipants:
      typeof record['maxParticipants'] === 'number'
        ? record['maxParticipants']
        : DEFAULT_COORD_CAPS.maxParticipants,
    maxTurnsPerParticipant:
      typeof record['maxTurnsPerParticipant'] === 'number'
        ? record['maxTurnsPerParticipant']
        : DEFAULT_COORD_CAPS.maxTurnsPerParticipant,
    maxMessagesPerRoot:
      typeof record['maxMessagesPerRoot'] === 'number'
        ? record['maxMessagesPerRoot']
        : DEFAULT_COORD_CAPS.maxMessagesPerRoot,
    turnTimeoutMs:
      typeof record['turnTimeoutMs'] === 'number'
        ? record['turnTimeoutMs']
        : DEFAULT_COORD_CAPS.turnTimeoutMs,
    maxCostTier,
    allowUncatalogedModels,
    ...(maxTotalTurns !== undefined ? { maxTotalTurns } : {}),
    ...(maxRunDurationMs !== undefined ? { maxRunDurationMs } : {}),
  };
}

function parseScopes(raw: unknown): readonly CoordScope[] {
  const record = parseRecord(raw);
  const value = record['scopes'];
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is CoordScope => typeof item === 'string') as CoordScope[];
}

function parseLease(row: Row): LeaseRecord {
  return {
    id: text(row['id']) as LeaseId,
    subjectId: text(row['subject_id']) as ParticipantId,
    kind: text(row['kind']) === 'coordinator' ? 'coordinator' : 'participant',
    rootId: text(row['root_id']) as ParticipantId,
    parentId: nullableText(row['parent_id']) as ParticipantId | null,
    depth: number(row['depth']),
    tokenSha256: text(row['token_sha256']),
    scopes: parseScopes(row['scopes_json']),
    caps: parseCaps(row['caps_json']),
    issuedAt: number(row['issued_at']),
    expiresAt: nullableNumber(row['expires_at']),
    revokedAt: nullableNumber(row['revoked_at']),
  };
}

function parseWorkspaceRow(row: Row): WorkspaceLease {
  const seededSkillPath = optionalText(row['seeded_skill_path']);
  return {
    id: text(row['id']) as WorkspaceId,
    participantId: text(row['participant_id']) as ParticipantId,
    rootCwd: text(row['root_cwd']),
    worktreePath: text(row['worktree_path']),
    branch: text(row['branch']),
    baseCommit: text(row['base_commit']),
    ...(seededSkillPath !== undefined && seededSkillPath !== '' ? { seededSkillPath } : {}),
    createdAt: number(row['created_at']),
    integratedAt: nullableNumber(row['integrated_at']),
  };
}

function parseCatalogRow(row: Row): AgentCatalogEntry {
  const capabilities = parseStringArray(row['capabilities_json']) ?? [];
  const avoidFor = optionalText(row['avoid_for']);
  const effort = optionalText(row['effort']);
  const permissionMode = optionalText(row['permission_mode']);
  const costTier = parseCostTier(row['cost_tier']) ?? 'standard';
  return {
    id: text(row['id']),
    title: text(row['title']),
    adapterId: text(row['adapter_id']),
    model: nullableText(row['model']),
    ...(effort !== undefined && effort !== '' ? { effort } : {}),
    ...(permissionMode !== undefined && permissionMode !== '' ? { permissionMode } : {}),
    costTier,
    capabilities,
    goodFor: text(row['good_for']),
    ...(avoidFor !== undefined && avoidFor !== '' ? { avoidFor } : {}),
    priority: number(row['priority']),
    enabled: number(row['enabled']) !== 0,
    source: 'db',
    updatedAt: number(row['updated_at']),
  };
}

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS coord_runs (
  id TEXT PRIMARY KEY,
  origin_session_id TEXT,
  cwd TEXT NOT NULL,
  kind TEXT,
  title TEXT,
  state TEXT NOT NULL,
  meta_json TEXT,
  deadline_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_coord_runs_cwd ON coord_runs(cwd, created_at DESC);

CREATE TABLE IF NOT EXISTS coord_participants (
  id TEXT PRIMARY KEY,
  address TEXT NOT NULL UNIQUE,
  root_id TEXT NOT NULL,
  parent_id TEXT,
  session_id TEXT,
  role TEXT NOT NULL,
  name TEXT,
  profile_id TEXT,
  adapter_id TEXT,
  model TEXT,
  cost_tier TEXT,
  cwd TEXT NOT NULL,
  depth INTEGER NOT NULL,
  state TEXT NOT NULL,
  data_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_coord_participants_root ON coord_participants(root_id, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_coord_participants_parent ON coord_participants(parent_id);
CREATE INDEX IF NOT EXISTS idx_coord_participants_session ON coord_participants(session_id);

CREATE TABLE IF NOT EXISTS coord_messages (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  root_id TEXT,
  from_address TEXT NOT NULL,
  to_address TEXT NOT NULL,
  thread_id TEXT,
  reply_to_id TEXT,
  kind TEXT NOT NULL,
  status TEXT NOT NULL,
  body TEXT NOT NULL,
  options_json TEXT,
  answer TEXT,
  meta_json TEXT,
  created_at INTEGER NOT NULL,
  resolved_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_coord_messages_to ON coord_messages(to_address, status, seq ASC);
CREATE INDEX IF NOT EXISTS idx_coord_messages_thread ON coord_messages(thread_id, seq ASC);

CREATE TABLE IF NOT EXISTS coord_events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  type TEXT NOT NULL,
  root_id TEXT,
  subject_id TEXT,
  data_json TEXT NOT NULL,
  ts INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_coord_events_type_seq ON coord_events(type, seq ASC);
CREATE INDEX IF NOT EXISTS idx_coord_events_subject_seq ON coord_events(subject_id, seq ASC);

CREATE TABLE IF NOT EXISTS coord_leases (
  id TEXT PRIMARY KEY,
  subject_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  root_id TEXT NOT NULL,
  parent_id TEXT,
  depth INTEGER NOT NULL,
  token_sha256 TEXT NOT NULL UNIQUE,
  scopes_json TEXT NOT NULL,
  caps_json TEXT NOT NULL,
  issued_at INTEGER NOT NULL,
  expires_at INTEGER,
  revoked_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_coord_leases_subject ON coord_leases(subject_id);

CREATE TABLE IF NOT EXISTS coord_workspaces (
  id TEXT PRIMARY KEY,
  participant_id TEXT NOT NULL,
  root_cwd TEXT NOT NULL,
  worktree_path TEXT NOT NULL,
  branch TEXT NOT NULL,
  base_commit TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  integrated_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_coord_workspaces_participant ON coord_workspaces(participant_id);

CREATE TABLE IF NOT EXISTS coord_catalog (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  adapter_id TEXT NOT NULL,
  model TEXT,
  cost_tier TEXT NOT NULL,
  capabilities_json TEXT NOT NULL,
  good_for TEXT NOT NULL,
  avoid_for TEXT,
  effort TEXT,
  permission_mode TEXT,
  priority INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_coord_catalog_cost ON coord_catalog(enabled, cost_tier, priority DESC);
CREATE INDEX IF NOT EXISTS idx_coord_catalog_adapter_model ON coord_catalog(adapter_id, model);

CREATE TABLE IF NOT EXISTS coord_state (
  root_id TEXT NOT NULL,
  key TEXT NOT NULL,
  value_json TEXT NOT NULL,
  version INTEGER NOT NULL,
  updated_by TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (root_id, key)
);
CREATE INDEX IF NOT EXISTS idx_coord_state_root ON coord_state(root_id, updated_at DESC);
`;

function ensureColumn(db: SqlDatabase, table: string, column: string, definition: string): void {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Row[];
  if (cols.some((c) => text(c['name']) === column)) return;
  db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
}

function runMigrations(db: SqlDatabase): void {
  db.exec(SCHEMA_SQL);
  ensureColumn(db, 'coord_participants', 'name', 'TEXT');
  ensureColumn(db, 'coord_participants', 'profile_id', 'TEXT');
  ensureColumn(db, 'coord_participants', 'model', 'TEXT');
  ensureColumn(db, 'coord_participants', 'cost_tier', 'TEXT');
  ensureColumn(db, 'coord_participants', 'queued_brief_json', 'TEXT');
  ensureColumn(db, 'coord_participants', 'idempotency_key', 'TEXT');
  db.exec(
    `UPDATE coord_participants
     SET session_id = NULL
     WHERE session_id IS NOT NULL
       AND rowid NOT IN (
         SELECT MAX(rowid) FROM coord_participants WHERE session_id IS NOT NULL GROUP BY session_id
       )`,
  );
  db.exec(
    'CREATE UNIQUE INDEX IF NOT EXISTS idx_coord_participants_root_name ON coord_participants(root_id, name) WHERE name IS NOT NULL',
  );
  db.exec(
    'CREATE UNIQUE INDEX IF NOT EXISTS idx_coord_participants_session_unique ON coord_participants(session_id) WHERE session_id IS NOT NULL',
  );
  db.exec(
    'CREATE UNIQUE INDEX IF NOT EXISTS idx_coord_participants_idempotency ON coord_participants(root_id, idempotency_key) WHERE idempotency_key IS NOT NULL',
  );
  ensureColumn(db, 'coord_messages', 'root_id', 'TEXT');
  ensureColumn(db, 'coord_messages', 'meta_json', 'TEXT');
  ensureColumn(db, 'coord_messages', 'idempotency_key', 'TEXT');
  db.exec('CREATE INDEX IF NOT EXISTS idx_coord_messages_root ON coord_messages(root_id, seq ASC)');
  db.exec(
    'CREATE UNIQUE INDEX IF NOT EXISTS idx_coord_messages_idempotency ON coord_messages(root_id, idempotency_key) WHERE idempotency_key IS NOT NULL',
  );
  ensureColumn(db, 'coord_events', 'root_id', 'TEXT');
  db.exec('CREATE INDEX IF NOT EXISTS idx_coord_events_root_seq ON coord_events(root_id, seq ASC)');
  ensureColumn(db, 'coord_workspaces', 'seeded_skill_path', 'TEXT');
}

function chmodDbBestEffort(path: string): void {
  for (const suffix of ['', '-wal', '-shm']) {
    const file = `${path}${suffix}`;
    if (existsSync(file)) {
      try {
        chmodSync(file, 0o600);
      } catch {
        // Best effort on platforms where chmod is a no-op.
      }
    }
  }
}

export function openCoordStore(opts: CoordStoreOptions): CoordStore {
  const ownsDb = opts.db === undefined;
  if (ownsDb) {
    if (!opts.path) throw new Error('openCoordStore requires either path or db');
    if (!opts.readonly) mkdirSync(dirname(opts.path), { recursive: true });
  }
  const db: SqlDatabase =
    opts.db ??
    openSqlDatabase(
      opts.path ?? ':memory:',
      opts.readonly ? { readonly: true } : undefined,
      opts.driver ?? createDefaultSqlDriver(),
    );
  const retainEvents = Math.max(1, Math.floor(opts.retainEvents ?? MAX_COORD_EVENTS));
  let eventWrites = 0;
  let walChmodDone = false;
  let txDepth = 0;
  let closed = false;

  if (!opts.readonly) {
    try {
      db.exec('PRAGMA journal_mode = WAL;');
    } catch {
      // Some in-memory or custom drivers ignore journal_mode.
    }
    try {
      db.exec('PRAGMA busy_timeout = 5000;');
    } catch {
      // Ignore if driver does not support busy_timeout.
    }
    runMigrations(db);
    if (ownsDb && opts.path && opts.path !== ':memory:') {
      chmodDbBestEffort(opts.path);
    }
  }

  const ensureSidecarPerms = (): void => {
    if (walChmodDone || !ownsDb || !opts.path || opts.path === ':memory:' || opts.readonly) return;
    if (existsSync(`${opts.path}-wal`) || existsSync(`${opts.path}-shm`)) {
      chmodDbBestEffort(opts.path);
      walChmodDone = true;
    }
  };

  const transaction = <T>(fn: () => T): T => {
    if (opts.readonly) return fn();
    if (txDepth > 0) {
      const sp = `coord_sp_${txDepth}`;
      txDepth += 1;
      db.exec(`SAVEPOINT ${sp};`);
      try {
        const result = fn();
        db.exec(`RELEASE SAVEPOINT ${sp};`);
        return result;
      } catch (error) {
        try {
          db.exec(`ROLLBACK TO SAVEPOINT ${sp};`);
          db.exec(`RELEASE SAVEPOINT ${sp};`);
        } catch {
          // Best effort savepoint rollback.
        }
        throw error;
      } finally {
        txDepth -= 1;
      }
    }
    txDepth += 1;
    db.exec('BEGIN IMMEDIATE;');
    try {
      const result = fn();
      db.exec('COMMIT;');
      ensureSidecarPerms();
      return result;
    } catch (error) {
      try {
        db.exec('ROLLBACK;');
      } catch {
        // Best effort rollback; the original error is more useful.
      }
      throw error;
    } finally {
      txDepth -= 1;
    }
  };

  const readSnapshot = <T>(fn: () => T): T => {
    if (txDepth > 0) return fn();
    txDepth += 1;
    let began = false;
    try {
      try {
        db.exec('BEGIN;');
        began = true;
      } catch {
        // Readonly or nested connections that refuse BEGIN run unwrapped once.
        return fn();
      }
      try {
        const result = fn();
        db.exec('COMMIT;');
        return result;
      } catch (error) {
        if (began) {
          try {
            db.exec('ROLLBACK;');
          } catch {
            // Ignore rollback failure on read snapshot.
          }
        }
        throw error;
      }
    } finally {
      txDepth -= 1;
    }
  };

  return {
    putRun(run) {
      if (opts.readonly) return;
      db.prepare(
        `INSERT INTO coord_runs
          (id, origin_session_id, cwd, kind, title, state, meta_json, deadline_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
          origin_session_id = excluded.origin_session_id,
          cwd = excluded.cwd,
          kind = excluded.kind,
          title = excluded.title,
          state = excluded.state,
          meta_json = excluded.meta_json,
          deadline_at = excluded.deadline_at,
          updated_at = excluded.updated_at`,
      ).run(
        run.id,
        run.originSessionId,
        run.cwd,
        run.kind ?? null,
        run.title ?? null,
        run.state,
        run.meta !== undefined ? JSON.stringify(run.meta) : null,
        run.deadlineAt,
        run.createdAt,
        run.updatedAt,
      );
      ensureSidecarPerms();
    },

    getRun(id) {
      const row = db.prepare('SELECT * FROM coord_runs WHERE id = ?').get(id);
      return row === undefined ? null : parseRunRow(asRow(row));
    },

    getRunByOriginSessionId(originSessionId) {
      const row = db
        .prepare('SELECT * FROM coord_runs WHERE origin_session_id = ? ORDER BY created_at DESC LIMIT 1')
        .get(originSessionId);
      return row === undefined ? null : parseRunRow(asRow(row));
    },

    listRuns(filter = {}) {
      const clauses: string[] = [];
      const params: unknown[] = [];
      if (filter.cwd !== undefined) {
        clauses.push('cwd = ?');
        params.push(filter.cwd);
      }
      if (filter.kind !== undefined) {
        clauses.push('kind = ?');
        params.push(filter.kind);
      }
      if (filter.state !== undefined) {
        clauses.push('state = ?');
        params.push(filter.state);
      }
      const where = clauses.length > 0 ? ` WHERE ${clauses.join(' AND ')}` : '';
      const limit = filter.limit !== undefined ? ` LIMIT ${Math.max(1, Math.floor(filter.limit))}` : '';
      const rows = db
        .prepare(`SELECT * FROM coord_runs${where} ORDER BY created_at DESC, id DESC${limit}`)
        .all(...params) as unknown[];
      return rows.map((row) => parseRunRow(asRow(row)));
    },

    putParticipant(participant, idempotencyKey) {
      if (opts.readonly) return;
      db.prepare(
        `INSERT INTO coord_participants
          (id, address, root_id, parent_id, session_id, role, name, profile_id, adapter_id, model, cost_tier, cwd, depth, state, data_json, idempotency_key, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
          address = excluded.address,
          root_id = excluded.root_id,
          parent_id = excluded.parent_id,
          session_id = excluded.session_id,
          role = excluded.role,
          name = excluded.name,
          profile_id = excluded.profile_id,
          adapter_id = excluded.adapter_id,
          model = excluded.model,
          cost_tier = excluded.cost_tier,
          cwd = excluded.cwd,
          depth = excluded.depth,
          state = excluded.state,
          data_json = excluded.data_json,
          idempotency_key = COALESCE(coord_participants.idempotency_key, excluded.idempotency_key),
          updated_at = excluded.updated_at`,
      ).run(
        participant.id,
        participant.address,
        participant.rootId,
        participant.parentId,
        participant.sessionId,
        participant.role,
        participant.name ?? null,
        participant.profileId ?? null,
        participant.adapterId,
        participant.model ?? null,
        participant.costTier ?? null,
        participant.cwd,
        participant.depth,
        participant.state,
        JSON.stringify({
          turnCount: participant.turnCount ?? 0,
          ...(participant.caps !== undefined ? { caps: participant.caps } : {}),
          ...(participant.effort !== undefined ? { effort: participant.effort } : {}),
          ...(participant.autoSettle !== undefined ? { autoSettle: participant.autoSettle } : {}),
          ...(participant.wakeParentOnEvent !== undefined
            ? { wakeParentOnEvent: participant.wakeParentOnEvent }
            : {}),
          ...(participant.workspace !== undefined ? { workspace: participant.workspace } : {}),
          ...(participant.report !== undefined ? { report: participant.report } : {}),
          ...(participant.reportSource !== undefined ? { reportSource: participant.reportSource } : {}),
          ...(participant.error !== undefined ? { error: participant.error } : {}),
          ...(participant.dependsOn !== undefined ? { dependsOn: participant.dependsOn } : {}),
          ...(participant.onDepFailure !== undefined ? { onDepFailure: participant.onDepFailure } : {}),
          ...(participant.inspectParticipantIds !== undefined
            ? { inspectParticipantIds: participant.inspectParticipantIds }
            : {}),
          ...(participant.meta !== undefined ? { meta: participant.meta } : {}),
        }),
        idempotencyKey ?? null,
        participant.createdAt,
        participant.updatedAt,
      );
      if (participant.state !== 'queued') {
        db.prepare(
          'UPDATE coord_participants SET queued_brief_json = NULL WHERE id = ? AND queued_brief_json IS NOT NULL',
        ).run(participant.id);
      }
      ensureSidecarPerms();
    },

    getParticipantByIdempotencyKey(rootId, idempotencyKey) {
      const row = db
        .prepare('SELECT * FROM coord_participants WHERE root_id = ? AND idempotency_key = ? LIMIT 1')
        .get(rootId, idempotencyKey);
      return row === undefined ? null : parseParticipant(asRow(row));
    },

    sumTurnsByRoot(rootId) {
      const row = asRow(
        db
          .prepare(
            "SELECT COALESCE(SUM(json_extract(data_json, '$.turnCount')), 0) AS total FROM coord_participants WHERE root_id = ?",
          )
          .get(rootId),
      );
      return number(row['total']);
    },

    setQueuedBrief(participantId, payload) {
      if (opts.readonly) return;
      db.prepare('UPDATE coord_participants SET queued_brief_json = ? WHERE id = ?').run(
        payload === null ? null : JSON.stringify(payload),
        participantId,
      );
    },

    getQueuedBrief(participantId) {
      const row = db
        .prepare('SELECT queued_brief_json FROM coord_participants WHERE id = ?')
        .get(participantId);
      if (row === undefined) return null;
      const raw = asRow(row)['queued_brief_json'];
      if (typeof raw !== 'string' || raw === '') return null;
      const parsed = parseRecord(raw);
      const brief = parsed['brief'];
      const timeoutMs = parsed['timeoutMs'];
      if (typeof brief !== 'string' || typeof timeoutMs !== 'number' || !Number.isFinite(timeoutMs)) {
        return null;
      }
      return { brief, timeoutMs };
    },

    getParticipant(id) {
      const row = db.prepare('SELECT * FROM coord_participants WHERE id = ?').get(id);
      return row === undefined ? null : parseParticipant(asRow(row));
    },

    getParticipantByAddress(address) {
      const row = db.prepare('SELECT * FROM coord_participants WHERE address = ?').get(address);
      return row === undefined ? null : parseParticipant(asRow(row));
    },

    getParticipantBySessionId(sessionId) {
      const row = db
        .prepare('SELECT * FROM coord_participants WHERE session_id = ? ORDER BY created_at DESC LIMIT 1')
        .get(sessionId);
      return row === undefined ? null : parseParticipant(asRow(row));
    },

    getParticipantByName(rootId, name) {
      const row = db
        .prepare('SELECT * FROM coord_participants WHERE root_id = ? AND name = ? LIMIT 1')
        .get(rootId, name);
      return row === undefined ? null : parseParticipant(asRow(row));
    },

    listParticipants(filter = {}) {
      const clauses: string[] = [];
      const params: unknown[] = [];
      if (filter.rootId !== undefined) {
        clauses.push('root_id = ?');
        params.push(filter.rootId);
      }
      if (filter.parentId !== undefined) {
        if (filter.parentId === null) {
          clauses.push('parent_id IS NULL');
        } else {
          clauses.push('parent_id = ?');
          params.push(filter.parentId);
        }
      }
      if (filter.role !== undefined) {
        clauses.push('role = ?');
        params.push(filter.role);
      }
      if (filter.state !== undefined) {
        clauses.push('state = ?');
        params.push(filter.state);
      }
      const where = clauses.length > 0 ? ` WHERE ${clauses.join(' AND ')}` : '';
      const rows = db
        .prepare(`SELECT * FROM coord_participants${where} ORDER BY created_at ASC, id ASC`)
        .all(...params) as unknown[];
      return rows.map((row) => parseParticipant(asRow(row)));
    },

    countParticipantsByRoot(rootId) {
      const row = asRow(
        db.prepare('SELECT COUNT(*) AS cnt FROM coord_participants WHERE root_id = ?').get(rootId),
      );
      return number(row['cnt']);
    },

    findCoordinator() {
      const row = db
        .prepare(
          `SELECT * FROM coord_participants
           WHERE role = 'coordinator' AND parent_id IS NULL AND session_id IS NULL
           ORDER BY created_at ASC LIMIT 1`,
        )
        .get();
      return row === undefined ? null : parseParticipant(asRow(row));
    },

    findCoordinatorByCwd(cwd) {
      const row = db
        .prepare(
          `SELECT * FROM coord_participants
           WHERE role = 'coordinator' AND parent_id IS NULL AND session_id IS NULL AND cwd = ?
           ORDER BY created_at ASC LIMIT 1`,
        )
        .get(cwd);
      return row === undefined ? null : parseParticipant(asRow(row));
    },

    insertMessage(message, idempotencyKey) {
      if (opts.readonly) {
        return { ...message, seq: 0 };
      }
      const result = db
        .prepare(
          `INSERT INTO coord_messages
            (id, root_id, from_address, to_address, thread_id, reply_to_id, kind, status, body, options_json, answer, meta_json, idempotency_key, created_at, resolved_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          message.id,
          message.rootId ?? null,
          message.from,
          message.to,
          message.threadId ?? null,
          message.replyToId ?? null,
          message.kind,
          message.status,
          message.body,
          message.options !== undefined ? JSON.stringify(message.options) : null,
          message.answer ?? null,
          message.meta !== undefined ? JSON.stringify(message.meta) : null,
          idempotencyKey ?? null,
          message.createdAt,
          message.resolvedAt,
        );
      return { ...message, seq: Number(result.lastInsertRowid) };
    },

    getMessageByIdempotencyKey(rootId, idempotencyKey) {
      const row = db
        .prepare('SELECT * FROM coord_messages WHERE root_id = ? AND idempotency_key = ? LIMIT 1')
        .get(rootId, idempotencyKey);
      return row === undefined ? null : parseMessage(asRow(row));
    },

    getMessage(id) {
      const row = db.prepare('SELECT * FROM coord_messages WHERE id = ?').get(id);
      return row === undefined ? null : parseMessage(asRow(row));
    },

    listMessages(filter = {}) {
      const clauses: string[] = [];
      const params: unknown[] = [];
      if (filter.afterSeq !== undefined) {
        clauses.push('seq > ?');
        params.push(filter.afterSeq);
      }
      if (filter.rootId !== undefined) {
        clauses.push('root_id = ?');
        params.push(filter.rootId);
      }
      if (filter.to !== undefined) {
        clauses.push('to_address = ?');
        params.push(filter.to);
      }
      if (filter.from !== undefined) {
        clauses.push('from_address = ?');
        params.push(filter.from);
      }
      if (filter.status !== undefined && filter.status.length > 0) {
        clauses.push(`status IN (${filter.status.map(() => '?').join(', ')})`);
        params.push(...filter.status);
      }
      if (filter.kind !== undefined && filter.kind.length > 0) {
        clauses.push(`kind IN (${filter.kind.map(() => '?').join(', ')})`);
        params.push(...filter.kind);
      }
      if (filter.threadId !== undefined) {
        clauses.push('thread_id = ?');
        params.push(filter.threadId);
      }
      if (filter.replyToId !== undefined) {
        clauses.push('reply_to_id = ?');
        params.push(filter.replyToId);
      }
      const where = clauses.length > 0 ? ` WHERE ${clauses.join(' AND ')}` : '';
      const limit = filter.limit !== undefined ? ` LIMIT ${Math.max(1, Math.floor(filter.limit))}` : '';
      const rows = db
        .prepare(`SELECT * FROM coord_messages${where} ORDER BY seq ASC${limit}`)
        .all(...params) as unknown[];
      return rows.map((row) => parseMessage(asRow(row)));
    },

    countMessagesByRoot(rootId) {
      const row = asRow(
        db.prepare('SELECT COUNT(*) AS cnt FROM coord_messages WHERE root_id = ?').get(rootId),
      );
      return number(row['cnt']);
    },

    markMessagesDelivered(ids, recipient) {
      if (opts.readonly || ids.length === 0) return 0;
      const placeholders = ids.map(() => '?').join(', ');
      const result = db
        .prepare(
          `UPDATE coord_messages
           SET status = 'delivered'
           WHERE id IN (${placeholders})
             AND to_address = ?
             AND status = 'pending'
             AND kind NOT IN ('question', 'escalation')`,
        )
        .run(...ids, recipient);
      return Number(result.changes);
    },

    answerQuestion(messageId, answer, resolvedAt) {
      if (opts.readonly) return false;
      const result = db
        .prepare(
          `UPDATE coord_messages
           SET status = 'answered', answer = ?, resolved_at = ?
           WHERE id = ? AND kind IN ('question', 'escalation') AND status IN ('pending', 'delivered')`,
        )
        .run(answer, resolvedAt, messageId);
      return Number(result.changes) > 0;
    },

    expireQuestion(messageId, resolvedAt) {
      if (opts.readonly) return false;
      const result = db
        .prepare(
          `UPDATE coord_messages
           SET status = 'expired', resolved_at = ?
           WHERE id = ? AND kind IN ('question', 'escalation') AND status IN ('pending', 'delivered')`,
        )
        .run(resolvedAt, messageId);
      return Number(result.changes) > 0;
    },

    appendEvent(input) {
      if (opts.readonly) {
        return {
          seq: 0,
          type: input.type,
          ...(input.rootId !== undefined ? { rootId: input.rootId } : {}),
          ...(input.subjectId !== undefined ? { subjectId: input.subjectId } : {}),
          data: input.data,
          ts: input.ts,
        };
      }
      const result = db
        .prepare('INSERT INTO coord_events (type, root_id, subject_id, data_json, ts) VALUES (?, ?, ?, ?, ?)')
        .run(input.type, input.rootId ?? null, input.subjectId ?? null, JSON.stringify(input.data), input.ts);
      const seq = Number(result.lastInsertRowid);
      eventWrites += 1;
      if (eventWrites >= EVENT_PRUNE_INTERVAL || (seq > retainEvents && seq % EVENT_PRUNE_INTERVAL === 0)) {
        eventWrites = 0;
        db.prepare(
          `DELETE FROM coord_events WHERE seq IN (
             SELECT seq FROM coord_events ORDER BY seq DESC LIMIT -1 OFFSET ?
           )`,
        ).run(retainEvents);
      }
      ensureSidecarPerms();
      return {
        seq,
        type: input.type,
        ...(input.rootId !== undefined ? { rootId: input.rootId } : {}),
        ...(input.subjectId !== undefined ? { subjectId: input.subjectId } : {}),
        data: input.data,
        ts: input.ts,
      };
    },

    readEvents(input = {}) {
      return readSnapshot(() => {
        const afterSeq = Math.max(0, Math.floor(input.afterSeq ?? 0));
        const clauses = ['seq > ?'];
        const params: unknown[] = [afterSeq];
        if (input.beforeSeq !== undefined) {
          clauses.push('seq < ?');
          params.push(Math.max(1, Math.floor(input.beforeSeq)));
        }
        if (input.rootId !== undefined) {
          clauses.push('root_id = ?');
          params.push(input.rootId);
        }
        if (input.types !== undefined && input.types.length > 0) {
          clauses.push(`type IN (${input.types.map(() => '?').join(', ')})`);
          params.push(...input.types);
        }
        if (input.subjectId !== undefined) {
          clauses.push('subject_id = ?');
          params.push(input.subjectId);
        }
        const limitValue = input.limit !== undefined ? Math.max(1, Math.floor(input.limit)) : undefined;
        const readFromTail =
          (input.beforeSeq !== undefined || input.tail === true) && limitValue !== undefined;
        const where = clauses.join(' AND ');
        const rows = readFromTail
          ? (db
              .prepare(
                `SELECT * FROM (SELECT * FROM coord_events WHERE ${where} ORDER BY seq DESC LIMIT ${limitValue}) ORDER BY seq ASC`,
              )
              .all(...params) as unknown[])
          : (db
              .prepare(
                `SELECT * FROM coord_events WHERE ${where} ORDER BY seq ASC${limitValue !== undefined ? ` LIMIT ${limitValue}` : ''}`,
              )
              .all(...params) as unknown[]);
        const boundsRow = asRow(
          db
            .prepare(
              'SELECT COALESCE(MAX(seq), 0) AS head, COALESCE(MIN(seq), 0) AS minSeq FROM coord_events',
            )
            .get(),
        );
        const headSeq = number(boundsRow['head']);
        const minSeq = number(boundsRow['minSeq']);
        const firstSeq = rows[0] !== undefined ? number(asRow(rows[0])['seq']) : undefined;
        const hasOlderInFilter =
          readFromTail &&
          limitValue !== undefined &&
          rows.length === limitValue &&
          firstSeq !== undefined &&
          db
            .prepare(`SELECT 1 FROM coord_events WHERE ${where} AND seq < ? LIMIT 1`)
            .get(...params, firstSeq) !== undefined;
        const historyPrunedBeforeWindow =
          minSeq > 1 &&
          (readFromTail
            ? firstSeq !== undefined
              ? firstSeq <= minSeq
              : afterSeq < minSeq - 1
            : afterSeq < minSeq - 1);
        const truncated = hasOlderInFilter || historyPrunedBeforeWindow;
        return {
          headSeq,
          events: rows.map((row) => parseEvent(asRow(row))),
          truncated,
        };
      });
    },

    headSeq() {
      const row = asRow(db.prepare('SELECT COALESCE(MAX(seq), 0) AS head FROM coord_events').get());
      return number(row['head']);
    },

    putLease(lease) {
      if (opts.readonly) return;
      db.prepare(
        `INSERT INTO coord_leases
          (id, subject_id, kind, root_id, parent_id, depth, token_sha256, scopes_json, caps_json, issued_at, expires_at, revoked_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        lease.id,
        lease.subjectId,
        lease.kind,
        lease.rootId,
        lease.parentId,
        lease.depth,
        lease.tokenSha256,
        JSON.stringify({ scopes: lease.scopes }),
        JSON.stringify(lease.caps),
        lease.issuedAt,
        lease.expiresAt,
        lease.revokedAt,
      );
    },

    getLeaseByTokenHash(tokenSha256) {
      const row = db.prepare('SELECT * FROM coord_leases WHERE token_sha256 = ?').get(tokenSha256);
      return row === undefined ? null : parseLease(asRow(row));
    },

    getLatestLeaseBySubject(subjectId) {
      const row = db
        .prepare(
          'SELECT * FROM coord_leases WHERE subject_id = ? AND revoked_at IS NULL ORDER BY issued_at DESC LIMIT 1',
        )
        .get(subjectId);
      return row === undefined ? null : parseLease(asRow(row));
    },

    revokeLeasesBySubject(subjectId, revokedAt) {
      if (opts.readonly) return;
      db.prepare('UPDATE coord_leases SET revoked_at = ? WHERE subject_id = ? AND revoked_at IS NULL').run(
        revokedAt,
        subjectId,
      );
    },

    putWorkspace(lease) {
      if (opts.readonly) return;
      db.prepare(
        `INSERT INTO coord_workspaces
          (id, participant_id, root_cwd, worktree_path, branch, base_commit, seeded_skill_path, created_at, integrated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
          integrated_at = excluded.integrated_at`,
      ).run(
        lease.id,
        lease.participantId,
        lease.rootCwd,
        lease.worktreePath,
        lease.branch,
        lease.baseCommit,
        lease.seededSkillPath ?? null,
        lease.createdAt,
        lease.integratedAt,
      );
    },

    getWorkspaceByParticipant(participantId) {
      const row = db
        .prepare('SELECT * FROM coord_workspaces WHERE participant_id = ? ORDER BY created_at DESC LIMIT 1')
        .get(participantId);
      return row === undefined ? null : parseWorkspaceRow(asRow(row));
    },

    markWorkspaceIntegrated(id, integratedAt) {
      if (opts.readonly) return;
      db.prepare('UPDATE coord_workspaces SET integrated_at = ? WHERE id = ?').run(integratedAt, id);
    },

    putCatalogEntry(entry) {
      if (opts.readonly) return;
      db.prepare(
        `INSERT INTO coord_catalog
          (id, title, adapter_id, model, cost_tier, capabilities_json, good_for, avoid_for, effort, permission_mode, priority, enabled, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
          title = excluded.title,
          adapter_id = excluded.adapter_id,
          model = excluded.model,
          cost_tier = excluded.cost_tier,
          capabilities_json = excluded.capabilities_json,
          good_for = excluded.good_for,
          avoid_for = excluded.avoid_for,
          effort = excluded.effort,
          permission_mode = excluded.permission_mode,
          priority = excluded.priority,
          enabled = excluded.enabled,
          updated_at = excluded.updated_at`,
      ).run(
        entry.id,
        entry.title,
        entry.adapterId,
        entry.model,
        entry.costTier,
        JSON.stringify(entry.capabilities),
        entry.goodFor,
        entry.avoidFor ?? null,
        entry.effort ?? null,
        entry.permissionMode ?? null,
        entry.priority,
        entry.enabled ? 1 : 0,
        entry.updatedAt,
      );
    },

    getCatalogEntry(id) {
      const row = db.prepare('SELECT * FROM coord_catalog WHERE id = ?').get(id);
      return row === undefined ? null : parseCatalogRow(asRow(row));
    },

    listCatalogEntries() {
      const rows = db.prepare('SELECT * FROM coord_catalog').all() as unknown[];
      return rows
        .map((row) => parseCatalogRow(asRow(row)))
        .sort((a, b) => {
          const costDiff = COST_TIER_RANK[a.costTier] - COST_TIER_RANK[b.costTier];
          if (costDiff !== 0) return costDiff;
          if (b.priority !== a.priority) return b.priority - a.priority;
          return a.id.localeCompare(b.id);
        });
    },

    deleteCatalogEntry(id) {
      if (opts.readonly) return false;
      const result = db.prepare('DELETE FROM coord_catalog WHERE id = ?').run(id);
      return Number(result.changes) > 0;
    },

    getStateEntry(rootId, key) {
      const row = db
        .prepare('SELECT * FROM coord_state WHERE root_id = ? AND key = ? LIMIT 1')
        .get(rootId, key);
      if (row === undefined) return null;
      const r = asRow(row);
      return {
        rootId: text(r['root_id']) as ParticipantId,
        key: text(r['key']),
        value: JSON.parse(text(r['value_json'])) as unknown,
        version: number(r['version']),
        updatedBy: text(r['updated_by']),
        updatedAt: number(r['updated_at']),
      };
    },

    putStateEntry(input) {
      return transaction(() => {
        const existing = db
          .prepare(
            'SELECT version, updated_by, updated_at, value_json FROM coord_state WHERE root_id = ? AND key = ? LIMIT 1',
          )
          .get(input.rootId, input.key);
        const existingVersion = existing !== undefined ? number(asRow(existing)['version']) : 0;

        if (input.expectedVersion !== undefined) {
          if (input.expectedVersion === 0 && existing !== undefined) {
            const cur = asRow(existing);
            return {
              status: 'conflict' as const,
              entry: {
                rootId: input.rootId,
                key: input.key,
                value: JSON.parse(text(cur['value_json'])) as unknown,
                version: existingVersion,
                updatedBy: text(cur['updated_by']),
                updatedAt: number(cur['updated_at']),
              },
            };
          }
          if (input.expectedVersion > 0 && existingVersion !== input.expectedVersion) {
            const cur = existing !== undefined ? asRow(existing) : undefined;
            return {
              status: 'conflict' as const,
              entry: {
                rootId: input.rootId,
                key: input.key,
                value: cur !== undefined ? (JSON.parse(text(cur['value_json'])) as unknown) : null,
                version: existingVersion,
                updatedBy: cur !== undefined ? text(cur['updated_by']) : '',
                updatedAt: cur !== undefined ? number(cur['updated_at']) : 0,
              },
            };
          }
        }

        const nextVersion = existingVersion + 1;
        if (!opts.readonly) {
          db.prepare(
            `INSERT INTO coord_state (root_id, key, value_json, version, updated_by, updated_at)
             VALUES (?, ?, ?, ?, ?, ?)
             ON CONFLICT(root_id, key) DO UPDATE SET
              value_json = excluded.value_json,
              version = excluded.version,
              updated_by = excluded.updated_by,
              updated_at = excluded.updated_at`,
          ).run(input.rootId, input.key, input.valueJson, nextVersion, input.updatedBy, input.updatedAt);
          ensureSidecarPerms();
        }
        return {
          status: 'ok' as const,
          entry: {
            rootId: input.rootId,
            key: input.key,
            value: input.value,
            version: nextVersion,
            updatedBy: input.updatedBy,
            updatedAt: input.updatedAt,
          },
        };
      });
    },

    listStateEntries(rootId, listOpts = {}) {
      const clauses = ['root_id = ?'];
      const params: unknown[] = [rootId];
      if (listOpts.prefix !== undefined && listOpts.prefix !== '') {
        clauses.push('key LIKE ? ESCAPE ?');
        const escaped = listOpts.prefix.replace(/[\\%_]/g, (m) => `\\${m}`);
        params.push(`${escaped}%`, '\\');
      }
      const limit = listOpts.limit !== undefined ? ` LIMIT ${Math.max(1, Math.floor(listOpts.limit))}` : '';
      const rows = db
        .prepare(`SELECT * FROM coord_state WHERE ${clauses.join(' AND ')} ORDER BY key ASC${limit}`)
        .all(...params) as unknown[];
      return rows.map((row) => {
        const r = asRow(row);
        return {
          rootId: text(r['root_id']) as ParticipantId,
          key: text(r['key']),
          value: JSON.parse(text(r['value_json'])) as unknown,
          version: number(r['version']),
          updatedBy: text(r['updated_by']),
          updatedAt: number(r['updated_at']),
        };
      });
    },

    countStateEntriesByRoot(rootId) {
      const row = asRow(db.prepare('SELECT COUNT(*) AS cnt FROM coord_state WHERE root_id = ?').get(rootId));
      return number(row['cnt']);
    },

    deleteStateEntry(rootId, key, expectedVersion) {
      return transaction(() => {
        const existing = db
          .prepare('SELECT version FROM coord_state WHERE root_id = ? AND key = ? LIMIT 1')
          .get(rootId, key);
        if (existing === undefined) {
          return expectedVersion !== undefined && expectedVersion > 0 ? 'conflict' : 'missing';
        }
        const version = number(asRow(existing)['version']);
        if (expectedVersion !== undefined && version !== expectedVersion) {
          return 'conflict';
        }
        if (!opts.readonly) {
          db.prepare('DELETE FROM coord_state WHERE root_id = ? AND key = ?').run(rootId, key);
        }
        return 'deleted';
      });
    },

    transaction,

    close() {
      if (closed) return;
      closed = true;
      if (ownsDb) db.close();
    },
  };
}

/** Convert a stored lease record into the public claims shape. */
export function leaseClaimsFromRecord(lease: LeaseRecord): LeaseClaims {
  return {
    leaseId: lease.id,
    subjectId: lease.subjectId,
    kind: lease.kind,
    rootId: lease.rootId,
    parentId: lease.parentId,
    depth: lease.depth,
    scopes: lease.scopes,
    caps: lease.caps,
    ...(lease.expiresAt !== null ? { expiresAt: lease.expiresAt } : {}),
  };
}

export { parseRecord };
