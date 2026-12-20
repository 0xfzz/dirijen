/**
 * Valibot-backed row decoders for the coordination SQLite tables.
 */
import * as v from 'valibot';
import type {
  Address,
  AgentCatalogEntry,
  CoordCaps,
  CoordEvent,
  CoordMessage,
  CoordRun,
  CoordRunState,
  CoordScope,
  CostTier,
  LeaseClaims,
  LeaseId,
  MessageId,
  MessageKind,
  MessageStatus,
  Participant,
  ParticipantId,
  ParticipantReport,
  ParticipantState,
  WorkspaceId,
  WorkspaceLease,
} from '../types.ts';
import { DEFAULT_COORD_CAPS } from '../types.ts';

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

type Row = Record<string, unknown>;

export const asRow = (value: unknown): Row => {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    return value as Row;
  }
  return {};
};

export const text = (value: unknown): string => (typeof value === 'string' ? value : '');
export const optionalText = (value: unknown): string | undefined =>
  typeof value === 'string' ? value : undefined;
export const nullableText = (value: unknown): string | null => (typeof value === 'string' ? value : null);
export const number = (value: unknown): number => (typeof value === 'number' ? value : Number(value ?? 0));
export const nullableNumber = (value: unknown): number | null =>
  value === null || value === undefined ? null : Number(value);

const JsonRecordSchema = v.record(v.string(), v.unknown());
const CoordScopeSchema = v.picklist([
  'spawn',
  'message',
  'inbox',
  'report',
  'cancel-self',
  'cancel-child',
  'workspace-diff',
  'workspace-integrate',
  'journal-read',
  'state-read',
  'state-write',
  'catalog-write',
] as const);
const CostTierSchema = v.picklist(['free', 'economy', 'standard', 'frontier'] as const);
const ReportArtifactSchema = v.object({
  label: v.pipe(v.string(), v.minLength(1)),
  path: v.pipe(v.string(), v.minLength(1)),
});
const ReportSchema = v.object({
  outcome: v.picklist(['succeeded', 'failed', 'blocked'] as const),
  summary: v.pipe(v.string(), v.minLength(1)),
});
const WorkspaceDataSchema = v.object({
  id: v.pipe(v.string(), v.minLength(1)),
  participantId: v.pipe(v.string(), v.minLength(1)),
  rootCwd: v.pipe(v.string(), v.minLength(1)),
  worktreePath: v.pipe(v.string(), v.minLength(1)),
  branch: v.pipe(v.string(), v.minLength(1)),
  baseCommit: v.pipe(v.string(), v.minLength(1)),
  seededSkillPath: v.optional(v.string()),
  createdAt: v.unknown(),
  integratedAt: v.unknown(),
});
const CapsSchema = v.object({
  maxDepth: v.optional(v.number(), DEFAULT_COORD_CAPS.maxDepth),
  maxConcurrent: v.optional(v.number(), DEFAULT_COORD_CAPS.maxConcurrent),
  maxParticipants: v.optional(v.number(), DEFAULT_COORD_CAPS.maxParticipants),
  maxTurnsPerParticipant: v.optional(v.number(), DEFAULT_COORD_CAPS.maxTurnsPerParticipant),
  maxMessagesPerRoot: v.optional(v.number(), DEFAULT_COORD_CAPS.maxMessagesPerRoot),
  turnTimeoutMs: v.optional(v.number(), DEFAULT_COORD_CAPS.turnTimeoutMs),
  maxCostTier: v.optional(CostTierSchema, DEFAULT_COORD_CAPS.maxCostTier),
  allowUncatalogedModels: v.optional(v.boolean(), DEFAULT_COORD_CAPS.allowUncatalogedModels),
  maxTotalTurns: v.optional(v.pipe(v.number(), v.finite())),
  maxRunDurationMs: v.optional(v.pipe(v.number(), v.finite())),
});
const WorkspaceRowSchema = v.object({
  id: v.string(),
  participant_id: v.string(),
  root_cwd: v.string(),
  worktree_path: v.string(),
  branch: v.string(),
  base_commit: v.string(),
  created_at: v.number(),
  seeded_skill_path: v.optional(v.nullable(v.string())),
  integrated_at: v.optional(v.nullable(v.number())),
});

export function parseJson(raw: unknown): unknown {
  if (typeof raw !== 'string') return undefined;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return undefined;
  }
}

export function parseRecord(raw: unknown): Record<string, unknown> {
  const parsed = v.safeParse(JsonRecordSchema, parseJson(raw));
  return parsed.success ? parsed.output : {};
}

export function parseStringArray(raw: unknown): readonly string[] | undefined {
  const parsed = v.safeParse(v.array(v.unknown()), parseJson(raw));
  return parsed.success
    ? parsed.output.filter((item): item is string => typeof item === 'string')
    : undefined;
}

export function parseCostTier(raw: unknown): CostTier | undefined {
  const parsed = v.safeParse(CostTierSchema, raw);
  return parsed.success ? parsed.output : undefined;
}

export function parseReport(raw: unknown): ParticipantReport | undefined {
  const record = parseRecord(raw);
  const base = v.safeParse(ReportSchema, record);
  if (!base.success) return undefined;
  const artifactsRaw = record['artifacts'];
  const artifacts = Array.isArray(artifactsRaw)
    ? artifactsRaw.flatMap((item) => {
        const parsed = v.safeParse(ReportArtifactSchema, item);
        return parsed.success ? [parsed.output] : [];
      })
    : undefined;
  return {
    outcome: base.output.outcome,
    summary: base.output.summary,
    ...(artifacts !== undefined && artifacts.length > 0 ? { artifacts } : {}),
  };
}

export function parseWorkspace(raw: unknown): WorkspaceLease | undefined {
  const parsed = v.safeParse(WorkspaceDataSchema, raw);
  if (!parsed.success) return undefined;
  const row = parsed.output;
  const seededSkillPath = row.seededSkillPath;
  return {
    id: row.id as WorkspaceId,
    participantId: row.participantId as ParticipantId,
    rootCwd: row.rootCwd,
    worktreePath: row.worktreePath,
    branch: row.branch,
    baseCommit: row.baseCommit,
    ...(seededSkillPath !== undefined && seededSkillPath !== '' ? { seededSkillPath } : {}),
    createdAt: number(row.createdAt),
    integratedAt: nullableNumber(row.integratedAt),
  };
}

export function parseParticipant(row: Row): Participant {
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

export function parseRunRow(row: Row): CoordRun {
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

export function parseMessage(row: Row): CoordMessage {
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

export function parseEvent(row: Row): CoordEvent {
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

export function parseCaps(raw: unknown): CoordCaps {
  const parsed = v.safeParse(CapsSchema, parseRecord(raw));
  const value = parsed.success ? parsed.output : DEFAULT_COORD_CAPS;
  return {
    maxDepth: value.maxDepth,
    maxConcurrent: value.maxConcurrent,
    maxParticipants: value.maxParticipants,
    maxTurnsPerParticipant: value.maxTurnsPerParticipant,
    maxMessagesPerRoot: value.maxMessagesPerRoot,
    turnTimeoutMs: value.turnTimeoutMs,
    maxCostTier: value.maxCostTier,
    allowUncatalogedModels: value.allowUncatalogedModels,
    ...(value.maxTotalTurns !== undefined ? { maxTotalTurns: value.maxTotalTurns } : {}),
    ...(value.maxRunDurationMs !== undefined ? { maxRunDurationMs: value.maxRunDurationMs } : {}),
  };
}

export function parseScopes(raw: unknown): readonly CoordScope[] {
  const record = parseRecord(raw);
  const parsed = v.safeParse(v.array(CoordScopeSchema), record['scopes']);
  return parsed.success ? parsed.output : [];
}

export function parseLease(row: Row): LeaseRecord {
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

export function parseWorkspaceRow(row: Row): WorkspaceLease {
  const parsed = v.safeParse(WorkspaceRowSchema, row);
  if (!parsed.success) {
    return {
      id: text(row['id']) as WorkspaceId,
      participantId: text(row['participant_id']) as ParticipantId,
      rootCwd: text(row['root_cwd']),
      worktreePath: text(row['worktree_path']),
      branch: text(row['branch']),
      baseCommit: text(row['base_commit']),
      createdAt: number(row['created_at']),
      integratedAt: nullableNumber(row['integrated_at']),
    };
  }
  const value = parsed.output;
  return {
    id: value.id as WorkspaceId,
    participantId: value.participant_id as ParticipantId,
    rootCwd: value.root_cwd,
    worktreePath: value.worktree_path,
    branch: value.branch,
    baseCommit: value.base_commit,
    ...(value.seeded_skill_path !== undefined &&
    value.seeded_skill_path !== null &&
    value.seeded_skill_path !== ''
      ? { seededSkillPath: value.seeded_skill_path }
      : {}),
    createdAt: value.created_at,
    integratedAt: value.integrated_at ?? null,
  };
}

export function parseCatalogRow(row: Row): AgentCatalogEntry {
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
