/**
 * Pure coordination validators and normalization helpers.
 *
 * Single source for slug sanitization, cost-tier guards, enum decoding, and
 * caps-record validation so rows, broker params, catalog, and workspaces never
 * drift in accepted values or error codes.
 */
import {
  COORD_ERROR_CODES,
  COORD_RUN_STATES,
  COORD_SCOPES,
  COST_TIER_RANK,
  COST_TIERS,
  type CoordCaps,
  CoordError,
  type CoordErrorCode,
  type CoordRunState,
  type CoordScope,
  type CostTier,
  MESSAGE_KINDS,
  MESSAGE_STATUSES,
  type MessageKind,
  type MessageStatus,
  PARTICIPANT_STATES,
  type ParticipantState,
} from '../types.ts';

const COST_TIER_SET: ReadonlySet<string> = new Set(COST_TIERS);
const COORD_SCOPE_SET: ReadonlySet<string> = new Set(COORD_SCOPES);
const PARTICIPANT_STATE_SET: ReadonlySet<string> = new Set(PARTICIPANT_STATES);
const MESSAGE_KIND_SET: ReadonlySet<string> = new Set(MESSAGE_KINDS);
const MESSAGE_STATUS_SET: ReadonlySet<string> = new Set(MESSAGE_STATUSES);
const RUN_STATE_SET: ReadonlySet<string> = new Set(COORD_RUN_STATES);
const ERROR_CODE_SET: ReadonlySet<string> = new Set(COORD_ERROR_CODES);

export function isCostTier(value: unknown): value is CostTier {
  return typeof value === 'string' && COST_TIER_SET.has(value);
}

export function parseCostTier(value: unknown): CostTier | undefined {
  return isCostTier(value) ? value : undefined;
}

export function assertCostTier(value: unknown, label = 'costTier'): CostTier {
  if (isCostTier(value)) return value;
  throw new CoordError('INVALID_STATE', `invalid ${label} '${String(value)}'`);
}

export function parseCostTierValue(value: unknown, label = 'costTier'): CostTier | undefined {
  if (value === undefined) return undefined;
  return assertCostTier(value, label);
}

export function minCostTier(a: CostTier, b: CostTier): CostTier {
  return COST_TIER_RANK[a] <= COST_TIER_RANK[b] ? a : b;
}

export function maxCostTier(a: CostTier, b: CostTier): CostTier {
  return COST_TIER_RANK[a] >= COST_TIER_RANK[b] ? a : b;
}

function parseMember<T extends string>(set: ReadonlySet<string>, value: unknown): T | undefined {
  return typeof value === 'string' && set.has(value) ? (value as T) : undefined;
}

export function parseCoordScope(value: unknown): CoordScope | undefined {
  return parseMember<CoordScope>(COORD_SCOPE_SET, value);
}

export function parseParticipantState(value: unknown): ParticipantState | undefined {
  return parseMember<ParticipantState>(PARTICIPANT_STATE_SET, value);
}

export function parseMessageKind(value: unknown): MessageKind | undefined {
  return parseMember<MessageKind>(MESSAGE_KIND_SET, value);
}

export function parseMessageStatus(value: unknown): MessageStatus | undefined {
  return parseMember<MessageStatus>(MESSAGE_STATUS_SET, value);
}

export function parseRunState(value: unknown): CoordRunState | undefined {
  return parseMember<CoordRunState>(RUN_STATE_SET, value);
}

export function parseCoordErrorCode(value: unknown): CoordErrorCode | undefined {
  return parseMember<CoordErrorCode>(ERROR_CODE_SET, value);
}

export function parseCoordScopeList(values: readonly string[], label = 'scopes'): readonly CoordScope[] {
  const scopes: CoordScope[] = [];
  for (const value of values) {
    const scope = parseCoordScope(value);
    if (scope === undefined) {
      throw new CoordError('INVALID_STATE', `'${label}' contains unknown scope '${value}'`);
    }
    scopes.push(scope);
  }
  return scopes;
}

export function parseMessageKindList(values: readonly string[], label = 'kind'): readonly MessageKind[] {
  const kinds: MessageKind[] = [];
  for (const value of values) {
    const kind = parseMessageKind(value);
    if (kind === undefined) {
      throw new CoordError('INVALID_STATE', `'${label}' contains unknown message kind '${value}'`);
    }
    kinds.push(kind);
  }
  return kinds;
}

export function parseMessageStatusList(
  values: readonly string[],
  label = 'status',
): readonly MessageStatus[] {
  const statuses: MessageStatus[] = [];
  for (const value of values) {
    const status = parseMessageStatus(value);
    if (status === undefined) {
      throw new CoordError('INVALID_STATE', `'${label}' contains unknown message status '${value}'`);
    }
    statuses.push(status);
  }
  return statuses;
}

const CAP_NUMERIC_KEYS = [
  'maxDepth',
  'maxConcurrent',
  'maxParticipants',
  'maxTurnsPerParticipant',
  'maxMessagesPerRoot',
  'turnTimeoutMs',
  'maxTotalTurns',
  'maxRunDurationMs',
] as const;

function optionalFiniteCap(
  record: Record<string, unknown>,
  key: (typeof CAP_NUMERIC_KEYS)[number],
): number | undefined {
  const raw = record[key];
  if (raw === undefined) return undefined;
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    throw new CoordError('INVALID_STATE', `'caps.${key}' must be a finite number`);
  }
  return raw;
}

/** Validate a wire caps object into a typed partial without unchecked casts. */
export function parseCapsRecord(record: Record<string, unknown>): Partial<CoordCaps> {
  const maxDepth = optionalFiniteCap(record, 'maxDepth');
  const maxConcurrent = optionalFiniteCap(record, 'maxConcurrent');
  const maxParticipants = optionalFiniteCap(record, 'maxParticipants');
  const maxTurnsPerParticipant = optionalFiniteCap(record, 'maxTurnsPerParticipant');
  const maxMessagesPerRoot = optionalFiniteCap(record, 'maxMessagesPerRoot');
  const turnTimeoutMs = optionalFiniteCap(record, 'turnTimeoutMs');
  const maxTotalTurns = optionalFiniteCap(record, 'maxTotalTurns');
  const maxRunDurationMs = optionalFiniteCap(record, 'maxRunDurationMs');
  const rawTier = record['maxCostTier'];
  const maxCostTier = rawTier === undefined ? undefined : assertCostTier(rawTier, 'caps.maxCostTier');
  const rawAllow = record['allowUncatalogedModels'];
  if (rawAllow !== undefined && typeof rawAllow !== 'boolean') {
    throw new CoordError('INVALID_STATE', `'caps.allowUncatalogedModels' must be a boolean`);
  }
  return {
    ...(maxDepth !== undefined ? { maxDepth } : {}),
    ...(maxConcurrent !== undefined ? { maxConcurrent } : {}),
    ...(maxParticipants !== undefined ? { maxParticipants } : {}),
    ...(maxTurnsPerParticipant !== undefined ? { maxTurnsPerParticipant } : {}),
    ...(maxMessagesPerRoot !== undefined ? { maxMessagesPerRoot } : {}),
    ...(turnTimeoutMs !== undefined ? { turnTimeoutMs } : {}),
    ...(maxCostTier !== undefined ? { maxCostTier } : {}),
    ...(rawAllow !== undefined ? { allowUncatalogedModels: rawAllow } : {}),
    ...(maxTotalTurns !== undefined ? { maxTotalTurns } : {}),
    ...(maxRunDurationMs !== undefined ? { maxRunDurationMs } : {}),
  };
}

/**
 * One safe slug for participant names and workspace path/branch segments:
 * lowercase, collapse disallowed runs to `-`, collapse repeated dots, trim
 * boundary punctuation, and fall back when nothing remains.
 */
export function sanitizeSlug(raw: string, fallback = 'agent'): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/\.{2,}/g, '.')
    .replace(/^[-.]+|[-.]+$/g, '');
  return cleaned === '' ? fallback : cleaned;
}
