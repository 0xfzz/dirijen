/**
 * Valibot-backed row decoders for the coordination SQLite tables.
 *
 * Every table has one schema; the exported decoders are thin projections onto
 * the public coordination types. Malformed/legacy values fall back to the same
 * defaults as the former hand-written `text`/`number` helpers.
 */
import { isRecord } from '@dirijen/protocol';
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
  CoordStateEntry,
  CostTier,
  DeliveryState,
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
import { COORD_SCOPES, COST_TIERS, CoordError, DEFAULT_COORD_CAPS } from '../types.ts';
import { parseCostTier } from '../validation/index.ts';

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

const RowSchema = v.record(v.string(), v.unknown());

/** Normalize a SQLite result row; non-objects become an empty row. */
export const asRow = (value: unknown): Row => {
  const parsed = v.safeParse(RowSchema, value);
  return parsed.success ? parsed.output : {};
};

const cleanText = (value: unknown): string => (typeof value === 'string' ? value : '');
const cleanOptionalText = (value: unknown): string | undefined =>
  typeof value === 'string' ? value : undefined;
const cleanNullableText = (value: unknown): string | null => (typeof value === 'string' ? value : null);
const cleanNumber = (value: unknown): number => (typeof value === 'number' ? value : Number(value ?? 0));
const cleanNullableNumber = (value: unknown): number | null =>
  value === null || value === undefined ? null : Number(value);

const JsonRecordSchema = v.record(v.string(), v.unknown());
const CoordScopeSchema = v.picklist(COORD_SCOPES);
const CostTierSchema = v.picklist(COST_TIERS);
const ReportArtifactSchema = v.object({
  label: v.pipe(v.string(), v.minLength(1)),
  path: v.pipe(v.string(), v.minLength(1)),
});
const ReportSchema = v.object({
  outcome: v.picklist(['succeeded', 'failed', 'blocked'] as const),
  summary: v.pipe(v.string(), v.minLength(1)),
});
const ProvisionedSchema = v.array(
  v.object({ path: v.pipe(v.string(), v.minLength(1)), digest: v.optional(v.string()) }),
);

/** Lease fields added by environment provisioning; malformed values are dropped. */
function provisioningFields(
  port: unknown,
  provisioned: unknown,
): Pick<WorkspaceLease, 'port' | 'provisioned'> {
  const paths = v.safeParse(ProvisionedSchema, provisioned);
  return {
    ...(typeof port === 'number' && Number.isInteger(port) && port > 0 ? { port } : {}),
    ...(paths.success
      ? {
          provisioned: paths.output.map(({ path, digest }) => ({
            path,
            ...(digest !== undefined ? { digest } : {}),
          })),
        }
      : {}),
  };
}

const WorkspaceDataSchema = v.object({
  id: v.pipe(v.string(), v.minLength(1)),
  participantId: v.pipe(v.string(), v.minLength(1)),
  rootCwd: v.pipe(v.string(), v.minLength(1)),
  worktreePath: v.pipe(v.string(), v.minLength(1)),
  branch: v.pipe(v.string(), v.minLength(1)),
  baseCommit: v.pipe(v.string(), v.minLength(1)),
  seededSkillPath: v.optional(v.string()),
  port: v.optional(v.unknown()),
  provisioned: v.optional(v.unknown()),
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

/** Field schema that coerces any present value and supplies a fallback for a missing key. */
function field<T>(transform: (value: unknown) => T, fallback: T) {
  return v.optional(v.pipe(v.unknown(), v.transform(transform)), fallback);
}

const TextField = field((value) => cleanText(value), '');
const OptionalTextField = field((value) => cleanOptionalText(value), undefined as string | undefined);
const NullableTextField = field((value) => cleanNullableText(value), null as string | null);
const NumberField = field((value) => cleanNumber(value), 0);
const NullableNumberField = field((value) => cleanNullableNumber(value), null as number | null);
const JsonRecordField = field((value) => parseRecord(value), {} as Record<string, unknown>);
const JsonStringArrayField = field(
  (value) => parseStringArray(value),
  undefined as readonly string[] | undefined,
);
const CostTierField = field((value) => parseCostTier(value), undefined as CostTier | undefined);
const metaJsonField = () =>
  field(
    (raw) => (typeof raw === 'string' && raw !== '' ? parseRecord(raw) : undefined),
    undefined as Record<string, unknown> | undefined,
  );

export function parseJson(raw: unknown): unknown {
  if (typeof raw !== 'string') return undefined;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return undefined;
  }
}

const QueuedBriefSchema = v.object({
  brief: v.string(),
  timeoutMs: v.pipe(v.number(), v.finite()),
});

/** Decode `coord_participants.queued_brief_json`; malformed/missing payloads are ignored. */
export function parseQueuedBrief(raw: unknown): QueuedBriefPayload | null {
  const parsed = v.safeParse(QueuedBriefSchema, parseJson(raw));
  return parsed.success ? parsed.output : null;
}

const QueuedBriefRowSchema = v.object({ queued_brief_json: field((value) => value, null) });

/** Decode `getQueuedBrief` rows without unchecked row casts. */
export function parseQueuedBriefRow(row: unknown): QueuedBriefPayload | null {
  const r = v.parse(QueuedBriefRowSchema, asRow(row));
  return typeof r.queued_brief_json === 'string' && r.queued_brief_json !== ''
    ? parseQueuedBrief(r.queued_brief_json)
    : null;
}

const StateRowSchema = v.object({
  root_id: TextField,
  key: TextField,
  value_json: field((value) => value, ''),
  version: NumberField,
  updated_by: TextField,
  updated_at: NumberField,
});

function parseStateValueJson(raw: unknown, key: string): unknown {
  if (typeof raw !== 'string') {
    throw new CoordError('INVALID_STATE', `malformed persisted state JSON for key '${key}'`);
  }
  try {
    return JSON.parse(raw) as unknown;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new CoordError('INVALID_STATE', `malformed persisted state JSON for key '${key}': ${detail}`);
  }
}

/** Decode one `coord_state` row; corrupt persisted JSON surfaces a typed `CoordError`. */
export function parseStateRow(row: unknown): CoordStateEntry {
  const r = v.parse(StateRowSchema, asRow(row));
  return {
    rootId: r.root_id as ParticipantId,
    key: r.key,
    value: parseStateValueJson(r.value_json, r.key),
    version: r.version,
    updatedBy: r.updated_by,
    updatedAt: r.updated_at,
  };
}

const StateVersionRowSchema = v.object({ version: NumberField });
const CountRowSchema = v.object({ cnt: NumberField });
const TurnTotalRowSchema = v.object({ total: NumberField });
const EventBoundsSchema = v.object({ head: NumberField, minSeq: NumberField });
const HeadSeqRowSchema = v.object({ head: NumberField });

/** Decode a state-row existence/version probe (`SELECT version ...`). */
export function parseStateVersionRow(row: unknown): number {
  return v.parse(StateVersionRowSchema, asRow(row)).version;
}

/** Decode `SELECT COUNT(*) AS cnt ...` rows. */
export function parseCountRow(row: unknown): number {
  return v.parse(CountRowSchema, asRow(row)).cnt;
}

/** Decode `SELECT SUM(...) AS total ...` rows. */
export function parseTurnTotalRow(row: unknown): number {
  return v.parse(TurnTotalRowSchema, asRow(row)).total;
}

/** Decode `SELECT MAX(seq) AS head, MIN(seq) AS minSeq ...` rows. */
export function parseEventBounds(row: unknown): { readonly headSeq: number; readonly minSeq: number } {
  const r = v.parse(EventBoundsSchema, asRow(row));
  return { headSeq: r.head, minSeq: r.minSeq };
}

/** Decode `SELECT MAX(seq) AS head ...` rows. */
export function parseHeadSeqRow(row: unknown): number {
  return v.parse(HeadSeqRowSchema, asRow(row)).head;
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

export { parseCostTier } from '../validation/index.ts';

function parseReportValue(value: unknown): ParticipantReport | undefined {
  if (!isRecord(value)) return undefined;
  const base = v.safeParse(ReportSchema, value);
  if (!base.success) return undefined;
  const artifactsRaw = value['artifacts'];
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

/** Parse a stored `report` JSON string; malformed values are ignored. */
export function parseReport(raw: unknown): ParticipantReport | undefined {
  return parseReportValue(parseRecord(raw));
}

function parseCapsValue(value: unknown): CoordCaps {
  const parsed = v.safeParse(CapsSchema, isRecord(value) ? value : {});
  const caps = parsed.success ? parsed.output : DEFAULT_COORD_CAPS;
  return {
    maxDepth: caps.maxDepth,
    maxConcurrent: caps.maxConcurrent,
    maxParticipants: caps.maxParticipants,
    maxTurnsPerParticipant: caps.maxTurnsPerParticipant,
    maxMessagesPerRoot: caps.maxMessagesPerRoot,
    turnTimeoutMs: caps.turnTimeoutMs,
    maxCostTier: caps.maxCostTier,
    allowUncatalogedModels: caps.allowUncatalogedModels,
    ...(caps.maxTotalTurns !== undefined ? { maxTotalTurns: caps.maxTotalTurns } : {}),
    ...(caps.maxRunDurationMs !== undefined ? { maxRunDurationMs: caps.maxRunDurationMs } : {}),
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
    ...provisioningFields(row.port, row.provisioned),
    createdAt: cleanNumber(row.createdAt),
    integratedAt: cleanNullableNumber(row.integratedAt),
  };
}

const ParticipantDataSchema = v.object({
  name: OptionalTextField,
  profileId: OptionalTextField,
  model: NullableTextField,
  effort: OptionalTextField,
  costTier: CostTierField,
  turnCount: field((value) => (typeof value === 'number' ? value : 0), 0),
  autoSettle: field(
    (value) => (value === 'on_turn_end' || value === 'explicit_only' ? value : undefined),
    undefined as 'on_turn_end' | 'explicit_only' | undefined,
  ),
  wakeParentOnEvent: field(
    (value) => (typeof value === 'boolean' ? value : undefined),
    undefined as boolean | undefined,
  ),
  caps: field((value) => parseCapsValue(value), undefined as CoordCaps | undefined),
  workspace: field((value) => parseWorkspace(value), undefined as WorkspaceLease | undefined),
  report: field((value) => parseReportValue(value), undefined as ParticipantReport | undefined),
  reportSource: field(
    (value) => (value === 'explicit_cli' || value === 'implicit_turn_end' ? value : undefined),
    undefined as 'explicit_cli' | 'implicit_turn_end' | undefined,
  ),
  error: OptionalTextField,
  meta: field(
    (value) => (isRecord(value) ? value : undefined),
    undefined as Record<string, unknown> | undefined,
  ),
  dependsOn: field(
    (value) =>
      Array.isArray(value)
        ? (value.filter((item): item is string => typeof item === 'string') as ParticipantId[])
        : undefined,
    undefined as readonly ParticipantId[] | undefined,
  ),
  onDepFailure: field(
    (value) => (value === 'fail' || value === 'cancel' || value === 'run_anyway' ? value : undefined),
    undefined as 'fail' | 'cancel' | 'run_anyway' | undefined,
  ),
  inspectParticipantIds: field(
    (value) =>
      Array.isArray(value)
        ? (value.filter((item): item is string => typeof item === 'string') as ParticipantId[])
        : undefined,
    undefined as readonly ParticipantId[] | undefined,
  ),
});

const ParticipantRowSchema = v.object({
  id: TextField,
  address: TextField,
  root_id: TextField,
  parent_id: NullableTextField,
  depth: NumberField,
  role: TextField,
  name: OptionalTextField,
  session_id: NullableTextField,
  profile_id: OptionalTextField,
  adapter_id: NullableTextField,
  model: NullableTextField,
  cost_tier: OptionalTextField,
  cwd: TextField,
  state: TextField,
  data_json: JsonRecordField,
  created_at: NumberField,
  updated_at: NumberField,
});

export function parseParticipant(row: unknown): Participant {
  const r = v.parse(ParticipantRowSchema, asRow(row));
  const data = v.parse(ParticipantDataSchema, r.data_json);
  const name = r.name ?? data.name;
  const profileId = r.profile_id ?? data.profileId;
  const model = r.model ?? data.model;
  const costTier = parseCostTier(r.cost_tier) ?? data.costTier;
  const report = data.report;
  const caps = data.caps;
  const workspace = data.workspace;
  const meta = data.meta;
  const dependsOnRaw = data.dependsOn;
  const inspectParticipantIdsRaw = data.inspectParticipantIds;

  return {
    id: r.id as ParticipantId,
    address: r.address as Address,
    rootId: r.root_id as ParticipantId,
    parentId: r.parent_id as ParticipantId | null,
    depth: r.depth,
    role: r.role,
    ...(name !== undefined && name !== '' ? { name } : {}),
    sessionId: r.session_id,
    ...(profileId !== undefined && profileId !== '' ? { profileId } : {}),
    adapterId: r.adapter_id,
    model,
    ...(data.effort !== undefined ? { effort: data.effort } : {}),
    ...(costTier !== undefined ? { costTier } : {}),
    cwd: r.cwd,
    state: r.state as ParticipantState,
    turnCount: data.turnCount,
    ...(caps !== undefined ? { caps } : {}),
    ...(data.autoSettle !== undefined ? { autoSettle: data.autoSettle } : {}),
    ...(data.wakeParentOnEvent !== undefined ? { wakeParentOnEvent: data.wakeParentOnEvent } : {}),
    ...(workspace !== undefined ? { workspace } : {}),
    ...(report !== undefined ? { report } : {}),
    ...(data.reportSource !== undefined ? { reportSource: data.reportSource } : {}),
    ...(data.error !== undefined ? { error: data.error } : {}),
    ...(dependsOnRaw !== undefined && dependsOnRaw.length > 0 ? { dependsOn: dependsOnRaw } : {}),
    ...(data.onDepFailure !== undefined ? { onDepFailure: data.onDepFailure } : {}),
    ...(inspectParticipantIdsRaw !== undefined && inspectParticipantIdsRaw.length > 0
      ? { inspectParticipantIds: inspectParticipantIdsRaw }
      : {}),
    ...(meta !== undefined ? { meta } : {}),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

const RunRowSchema = v.object({
  id: TextField,
  origin_session_id: NullableTextField,
  cwd: TextField,
  kind: OptionalTextField,
  title: OptionalTextField,
  state: TextField,
  meta_json: metaJsonField(),
  deadline_at: NullableNumberField,
  created_at: NumberField,
  updated_at: NumberField,
  creator_session_id: OptionalTextField,
});

export function parseRunRow(row: unknown): CoordRun {
  const r = v.parse(RunRowSchema, asRow(row));
  const state: CoordRunState =
    r.state === 'completed' || r.state === 'failed' || r.state === 'cancelled' ? r.state : 'active';
  return {
    id: r.id as ParticipantId,
    originSessionId: r.origin_session_id,
    ...(r.creator_session_id !== undefined && r.creator_session_id !== ''
      ? { creatorSessionId: r.creator_session_id }
      : {}),
    cwd: r.cwd,
    ...(r.kind !== undefined && r.kind !== '' ? { kind: r.kind } : {}),
    ...(r.title !== undefined && r.title !== '' ? { title: r.title } : {}),
    state,
    ...(r.meta_json !== undefined ? { meta: r.meta_json } : {}),
    deadlineAt: r.deadline_at,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

const MessageRowSchema = v.object({
  id: TextField,
  seq: NumberField,
  root_id: OptionalTextField,
  from_address: TextField,
  to_address: TextField,
  thread_id: OptionalTextField,
  reply_to_id: OptionalTextField,
  kind: TextField,
  status: TextField,
  body: TextField,
  options_json: JsonStringArrayField,
  answer: OptionalTextField,
  meta_json: metaJsonField(),
  created_at: NumberField,
  resolved_at: NullableNumberField,
  delivery_state: OptionalTextField,
  delivery_attempts: field((value) => cleanNullableNumber(value) ?? 0, 0),
  next_attempt_at: NullableNumberField,
  delivered_at: NullableNumberField,
});

const DELIVERY_STATES: readonly string[] = ['pending', 'sending', 'delivered', 'undeliverable'];

export function parseMessage(row: unknown): CoordMessage {
  const r = v.parse(MessageRowSchema, asRow(row));
  return {
    id: r.id as MessageId,
    seq: r.seq,
    ...(r.root_id !== undefined && r.root_id !== '' ? { rootId: r.root_id as ParticipantId } : {}),
    from: r.from_address as Address,
    to: r.to_address as Address,
    ...(r.thread_id !== undefined ? { threadId: r.thread_id } : {}),
    ...(r.reply_to_id !== undefined ? { replyToId: r.reply_to_id as MessageId } : {}),
    kind: r.kind as MessageKind,
    status: r.status as MessageStatus,
    body: r.body,
    ...(r.options_json !== undefined && r.options_json.length > 0 ? { options: r.options_json } : {}),
    ...(r.answer !== undefined ? { answer: r.answer } : {}),
    ...(r.meta_json !== undefined ? { meta: r.meta_json } : {}),
    createdAt: r.created_at,
    resolvedAt: r.resolved_at,
    ...(r.delivery_state !== undefined && DELIVERY_STATES.includes(r.delivery_state)
      ? {
          deliveryState: r.delivery_state as DeliveryState,
          deliveryAttempts: r.delivery_attempts,
          nextAttemptAt: r.next_attempt_at,
          deliveredAt: r.delivered_at,
        }
      : {}),
  };
}

const EventRowSchema = v.object({
  seq: NumberField,
  type: TextField,
  root_id: OptionalTextField,
  subject_id: OptionalTextField,
  data_json: JsonRecordField,
  ts: NumberField,
});

export function parseEvent(row: unknown): CoordEvent {
  const r = v.parse(EventRowSchema, asRow(row));
  return {
    seq: r.seq,
    type: r.type,
    ...(r.root_id !== undefined && r.root_id !== '' ? { rootId: r.root_id as ParticipantId } : {}),
    ...(r.subject_id !== undefined ? { subjectId: r.subject_id } : {}),
    data: r.data_json,
    ts: r.ts,
  };
}

/** Parse stored caps JSON; invalid/partial objects fill from defaults. */
export function parseCaps(raw: unknown): CoordCaps {
  return parseCapsValue(isRecord(raw) ? raw : parseRecord(raw));
}

export function parseScopes(raw: unknown): readonly CoordScope[] {
  const record = isRecord(raw) ? raw : parseRecord(raw);
  const parsed = v.safeParse(v.array(CoordScopeSchema), record['scopes']);
  return parsed.success ? parsed.output : [];
}

const LeaseRowSchema = v.object({
  id: TextField,
  subject_id: TextField,
  kind: TextField,
  root_id: TextField,
  parent_id: NullableTextField,
  depth: NumberField,
  token_sha256: TextField,
  scopes_json: JsonRecordField,
  caps_json: JsonRecordField,
  issued_at: NumberField,
  expires_at: NullableNumberField,
  revoked_at: NullableNumberField,
});

export function parseLease(row: unknown): LeaseRecord {
  const r = v.parse(LeaseRowSchema, asRow(row));
  return {
    id: r.id as LeaseId,
    subjectId: r.subject_id as ParticipantId,
    kind: r.kind === 'coordinator' ? 'coordinator' : 'participant',
    rootId: r.root_id as ParticipantId,
    parentId: r.parent_id as ParticipantId | null,
    depth: r.depth,
    tokenSha256: r.token_sha256,
    scopes: parseScopes(r.scopes_json),
    caps: parseCapsValue(r.caps_json),
    issuedAt: r.issued_at,
    expiresAt: r.expires_at,
    revokedAt: r.revoked_at,
  };
}

const WorkspaceRowSchema = v.object({
  id: TextField,
  participant_id: TextField,
  root_cwd: TextField,
  worktree_path: TextField,
  branch: TextField,
  base_commit: TextField,
  created_at: NumberField,
  seeded_skill_path: OptionalTextField,
  port: v.optional(v.unknown()),
  provisioned_json: v.optional(v.unknown()),
  integrated_at: NullableNumberField,
});

export function parseWorkspaceRow(row: unknown): WorkspaceLease {
  const value = v.parse(WorkspaceRowSchema, asRow(row));
  return {
    id: value.id as WorkspaceId,
    participantId: value.participant_id as ParticipantId,
    rootCwd: value.root_cwd,
    worktreePath: value.worktree_path,
    branch: value.branch,
    baseCommit: value.base_commit,
    ...(value.seeded_skill_path !== undefined && value.seeded_skill_path !== ''
      ? { seededSkillPath: value.seeded_skill_path }
      : {}),
    ...provisioningFields(value.port, parseJson(value.provisioned_json)),
    createdAt: value.created_at,
    integratedAt: value.integrated_at,
  };
}

const CatalogRowSchema = v.object({
  id: TextField,
  title: TextField,
  adapter_id: TextField,
  model: NullableTextField,
  effort: OptionalTextField,
  permission_mode: OptionalTextField,
  cost_tier: CostTierField,
  capabilities_json: JsonStringArrayField,
  good_for: TextField,
  avoid_for: OptionalTextField,
  priority: NumberField,
  enabled: NumberField,
  updated_at: NumberField,
});

export function parseCatalogRow(row: unknown): AgentCatalogEntry {
  const r = v.parse(CatalogRowSchema, asRow(row));
  return {
    id: r.id,
    title: r.title,
    adapterId: r.adapter_id,
    model: r.model,
    ...(r.effort !== undefined && r.effort !== '' ? { effort: r.effort } : {}),
    ...(r.permission_mode !== undefined && r.permission_mode !== ''
      ? { permissionMode: r.permission_mode }
      : {}),
    costTier: r.cost_tier ?? 'standard',
    capabilities: r.capabilities_json ?? [],
    goodFor: r.good_for,
    ...(r.avoid_for !== undefined && r.avoid_for !== '' ? { avoidFor: r.avoid_for } : {}),
    priority: r.priority,
    enabled: r.enabled !== 0,
    source: 'db',
    updatedAt: r.updated_at,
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
