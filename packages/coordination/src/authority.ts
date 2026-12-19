/**
 * P5 — Authority & Lease.
 *
 * Coordinator secrets and scoped participant leases live as SHA-256 hashes in
 * `coord_leases`; only the holder sees the bearer token. Capability checks,
 * monotonic attenuation, multi-hop descendant verification, and depth/cap/cost
 * ceilings are centralised here so broker handlers stay thin.
 */

import { createHash, randomBytes } from 'node:crypto';
import { newLeaseId } from './ids.ts';
import { type CoordStore, type LeaseRecord, leaseClaimsFromRecord } from './store.ts';
import {
  ALL_COORD_SCOPES,
  type AuthorityAction,
  type AuthorityPort,
  CAP_CEILINGS,
  COST_TIER_RANK,
  type CoordCaps,
  CoordError,
  type CoordScope,
  type CostTier,
  DEFAULT_COORD_CAPS,
  type IssueLeaseInput,
  type LeaseClaims,
  PARTICIPANT_DEFAULT_CAPS,
  PARTICIPANT_DEFAULT_SCOPES,
  type ParticipantId,
} from './types.ts';

export interface AuthorityOptions {
  readonly store: CoordStore;
  readonly now?: () => number;
}

const NUMERIC_CAP_KEYS = [
  'maxDepth',
  'maxConcurrent',
  'maxParticipants',
  'maxTurnsPerParticipant',
  'maxMessagesPerRoot',
  'turnTimeoutMs',
] as const;

export function minCostTier(a: CostTier, b: CostTier): CostTier {
  return COST_TIER_RANK[a] <= COST_TIER_RANK[b] ? a : b;
}

function resolveOptionalPositiveCap(name: string, val: number | undefined): number | undefined {
  if (val === undefined) return undefined;
  if (!Number.isFinite(val) || val <= 0 || !Number.isInteger(val)) {
    throw new CoordError('CAP_EXCEEDED', `${name} must be a positive integer`);
  }
  return val;
}

function resolveCaps(
  kind: 'coordinator' | 'participant',
  partial: Partial<CoordCaps> | undefined,
): CoordCaps {
  const base = kind === 'coordinator' ? DEFAULT_COORD_CAPS : PARTICIPANT_DEFAULT_CAPS;
  const maxTotalTurns = resolveOptionalPositiveCap('maxTotalTurns', partial?.maxTotalTurns);
  const maxRunDurationMs = resolveOptionalPositiveCap('maxRunDurationMs', partial?.maxRunDurationMs);
  const caps: CoordCaps = {
    maxDepth: partial?.maxDepth ?? base.maxDepth,
    maxConcurrent: partial?.maxConcurrent ?? base.maxConcurrent,
    maxParticipants: partial?.maxParticipants ?? base.maxParticipants,
    maxTurnsPerParticipant: partial?.maxTurnsPerParticipant ?? base.maxTurnsPerParticipant,
    maxMessagesPerRoot: partial?.maxMessagesPerRoot ?? base.maxMessagesPerRoot,
    turnTimeoutMs: partial?.turnTimeoutMs ?? base.turnTimeoutMs,
    maxCostTier: partial?.maxCostTier ?? base.maxCostTier,
    allowUncatalogedModels: partial?.allowUncatalogedModels ?? base.allowUncatalogedModels,
    ...(maxTotalTurns !== undefined ? { maxTotalTurns } : {}),
    ...(maxRunDurationMs !== undefined ? { maxRunDurationMs } : {}),
  };
  for (const key of NUMERIC_CAP_KEYS) {
    const value = caps[key];
    if (!Number.isFinite(value) || value < 0 || !Number.isInteger(value)) {
      throw new CoordError('CAP_EXCEEDED', `${key} must be a non-negative integer`);
    }
    if (value > CAP_CEILINGS[key]) {
      throw new CoordError('CAP_EXCEEDED', `${key} ${value} exceeds ceiling ${CAP_CEILINGS[key]}`);
    }
  }
  return caps;
}

function resolveScopes(
  kind: 'coordinator' | 'participant',
  scopes: readonly CoordScope[] | undefined,
): readonly CoordScope[] {
  if (scopes === undefined) return kind === 'coordinator' ? ALL_COORD_SCOPES : PARTICIPANT_DEFAULT_SCOPES;
  const allowed = new Set<string>(ALL_COORD_SCOPES);
  for (const scope of scopes) {
    if (!allowed.has(scope)) throw new CoordError('UNAUTHORISED', `unknown scope '${String(scope)}'`);
  }
  return [...new Set(scopes)];
}

/** Monotonic scope attenuation: child scopes are intersected with parent scopes and never include `catalog-write`. */
export function attenuateChildScopes(
  parentScopes: readonly CoordScope[],
  requested: readonly CoordScope[] | undefined,
): readonly CoordScope[] {
  const base = requested ?? PARTICIPANT_DEFAULT_SCOPES;
  const parentSet = new Set<CoordScope>(parentScopes);
  return [...new Set(base)].filter((scope) => scope !== 'catalog-write' && parentSet.has(scope));
}

/** Monotonic cap attenuation: numeric caps and maxCostTier cannot exceed the parent's caps or global ceilings. */
export function attenuateChildCaps(
  parentCaps: CoordCaps,
  requested: Partial<CoordCaps> | undefined,
): CoordCaps {
  for (const key of NUMERIC_CAP_KEYS) {
    const raw = requested?.[key];
    if (raw !== undefined && (!Number.isFinite(raw) || raw < 0 || !Number.isInteger(raw))) {
      throw new CoordError('CAP_EXCEEDED', `${key} must be a non-negative integer`);
    }
  }
  const defaultChildCost = minCostTier(parentCaps.maxCostTier, PARTICIPANT_DEFAULT_CAPS.maxCostTier);
  const requestedCost = requested?.maxCostTier ?? defaultChildCost;
  const maxCostTier = minCostTier(requestedCost, parentCaps.maxCostTier);
  const maxTotalTurns = minOptionalPositiveCap(
    'maxTotalTurns',
    parentCaps.maxTotalTurns,
    requested?.maxTotalTurns,
  );
  const maxRunDurationMs = minOptionalPositiveCap(
    'maxRunDurationMs',
    parentCaps.maxRunDurationMs,
    requested?.maxRunDurationMs,
  );
  return {
    maxDepth: Math.min(
      requested?.maxDepth ?? parentCaps.maxDepth,
      parentCaps.maxDepth,
      CAP_CEILINGS.maxDepth,
    ),
    maxConcurrent: Math.min(
      requested?.maxConcurrent ?? parentCaps.maxConcurrent,
      parentCaps.maxConcurrent,
      CAP_CEILINGS.maxConcurrent,
    ),
    maxParticipants: Math.min(
      requested?.maxParticipants ?? parentCaps.maxParticipants,
      parentCaps.maxParticipants,
      CAP_CEILINGS.maxParticipants,
    ),
    maxTurnsPerParticipant: Math.min(
      requested?.maxTurnsPerParticipant ?? parentCaps.maxTurnsPerParticipant,
      parentCaps.maxTurnsPerParticipant,
      CAP_CEILINGS.maxTurnsPerParticipant,
    ),
    maxMessagesPerRoot: Math.min(
      requested?.maxMessagesPerRoot ?? parentCaps.maxMessagesPerRoot,
      parentCaps.maxMessagesPerRoot,
      CAP_CEILINGS.maxMessagesPerRoot,
    ),
    turnTimeoutMs: Math.min(
      requested?.turnTimeoutMs ?? parentCaps.turnTimeoutMs,
      parentCaps.turnTimeoutMs,
      CAP_CEILINGS.turnTimeoutMs,
    ),
    maxCostTier,
    allowUncatalogedModels: parentCaps.allowUncatalogedModels && requested?.allowUncatalogedModels === true,
    ...(maxTotalTurns !== undefined ? { maxTotalTurns } : {}),
    ...(maxRunDurationMs !== undefined ? { maxRunDurationMs } : {}),
  };
}

function minOptionalPositiveCap(
  name: string,
  parentVal: number | undefined,
  reqVal: number | undefined,
): number | undefined {
  const checkedReq = resolveOptionalPositiveCap(name, reqVal);
  if (parentVal !== undefined && checkedReq !== undefined) return Math.min(parentVal, checkedReq);
  return parentVal ?? checkedReq;
}

/** Walk `parentId` links (bounded by `maxHops`) to verify multi-hop ownership. */
export function isDescendant(
  store: Pick<CoordStore, 'getParticipant'>,
  ancestorId: ParticipantId,
  targetId: ParticipantId,
  maxHops = CAP_CEILINGS.maxDepth + 2,
): boolean {
  let currentId: ParticipantId | null = targetId;
  for (let hop = 0; hop <= maxHops && currentId !== null; hop += 1) {
    if (currentId === ancestorId) return true;
    const participant = store.getParticipant(currentId);
    if (participant === null) return false;
    currentId = participant.parentId;
  }
  return false;
}

const DANGEROUS_EXTRA_ENV_KEYS = new Set([
  'PATH',
  'LD_PRELOAD',
  'LD_LIBRARY_PATH',
  'DYLD_INSERT_LIBRARIES',
  'DYLD_LIBRARY_PATH',
  'NODE_OPTIONS',
  'BUN_OPTIONS',
  'BASH_ENV',
  'ENV',
  'IFS',
]);

/** Strip `DIRIJEN_WEB_*` secrets and overwrite `DIRIJEN_AGENT_*` with child-scoped values. */
export function sanitizeChildEnv(
  baseEnv: Record<string, string | undefined>,
  agentEnv: Record<string, string>,
  extraEnv?: Record<string, string>,
): Record<string, string> {
  const clean: Record<string, string> = {};
  for (const [key, value] of Object.entries(baseEnv)) {
    if (value === undefined) continue;
    if (key.startsWith('DIRIJEN_WEB_')) continue;
    if (key.startsWith('DIRIJEN_AGENT_')) continue;
    clean[key] = value;
  }
  if (extraEnv !== undefined) {
    for (const [key, value] of Object.entries(extraEnv)) {
      if (key.startsWith('DIRIJEN_WEB_') || key.startsWith('DIRIJEN_AGENT_')) continue;
      if (DANGEROUS_EXTRA_ENV_KEYS.has(key.toUpperCase())) continue;
      clean[key] = value;
    }
  }
  for (const [key, value] of Object.entries(agentEnv)) {
    clean[key] = value;
  }
  return clean;
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function createAuthority(opts: AuthorityOptions): AuthorityPort {
  const { store } = opts;
  const now = opts.now ?? (() => Date.now());

  const issue: AuthorityPort['issue'] = async (input: IssueLeaseInput) => {
    const kind = input.kind;
    const depth = input.depth ?? 0;
    if (!Number.isInteger(depth) || depth < 0) {
      throw new CoordError('CAP_EXCEEDED', 'depth must be a non-negative integer');
    }
    const caps = resolveCaps(kind, input.caps);
    if (depth > caps.maxDepth) {
      throw new CoordError('MAX_DEPTH_EXCEEDED', `depth ${depth} exceeds maxDepth ${caps.maxDepth}`);
    }
    const scopes = resolveScopes(kind, input.scopes);
    const token = `${kind === 'coordinator' ? 'drj_coord_' : 'drj_agent_'}${randomBytes(24).toString('base64url')}`;
    const leaseId = newLeaseId();
    const issuedAt = now();
    const rootId = input.rootId ?? input.subjectId;
    const parentId = input.parentId ?? null;
    const expiresAt = input.expiresAt ?? null;
    const lease: LeaseRecord = {
      id: leaseId,
      subjectId: input.subjectId,
      kind,
      rootId,
      parentId,
      depth,
      tokenSha256: sha256Hex(token),
      scopes,
      caps,
      issuedAt,
      expiresAt,
      revokedAt: null,
    };
    store.putLease(lease);
    return {
      token,
      claims: {
        leaseId,
        subjectId: input.subjectId,
        kind,
        rootId,
        parentId,
        depth,
        scopes,
        caps,
        ...(expiresAt !== null ? { expiresAt } : {}),
      },
    };
  };

  const verify: AuthorityPort['verify'] = async (token: string) => {
    if (typeof token !== 'string' || token === '') return null;
    if (!token.startsWith('drj_coord_') && !token.startsWith('drj_agent_')) return null;
    const lease = store.getLeaseByTokenHash(sha256Hex(token));
    if (lease === null) return null;
    if (lease.revokedAt !== null) return null;
    if (lease.expiresAt !== null && lease.expiresAt <= now()) return null;
    return leaseClaimsFromRecord(lease);
  };

  const authorize = (claims: LeaseClaims, action: AuthorityAction): void => {
    if (claims.expiresAt !== undefined && claims.expiresAt <= now()) {
      throw new CoordError('UNAUTHORISED', 'lease has expired');
    }
    if (!claims.scopes.includes(action.scope)) {
      throw new CoordError('UNAUTHORISED', `lease lacks scope '${action.scope}'`);
    }
    if (action.scope === 'spawn' && claims.depth >= claims.caps.maxDepth) {
      throw new CoordError(
        'MAX_DEPTH_EXCEEDED',
        `depth ${claims.depth} cannot spawn beyond maxDepth ${claims.caps.maxDepth}`,
      );
    }
    if (claims.kind !== 'coordinator' && action.target !== undefined) {
      const targetId = action.target.participantId;
      const directParentId = action.target.parentId;
      if (action.scope === 'cancel-self') {
        if (targetId !== undefined && targetId !== claims.subjectId) {
          throw new CoordError('UNAUTHORISED', 'cancel-self may only target caller itself');
        }
        return;
      }
      const ownsDirect = directParentId === claims.subjectId || targetId === claims.subjectId;
      const ownsMultiHop = targetId !== undefined && isDescendant(store, claims.subjectId, targetId);
      if (!ownsDirect && !ownsMultiHop) {
        throw new CoordError('UNAUTHORISED', 'lease cannot act on another participant');
      }
    }
  };

  const revoke: AuthorityPort['revoke'] = async (subjectId: ParticipantId) => {
    store.revokeLeasesBySubject(subjectId, now());
  };

  return { issue, verify, authorize, revoke };
}

export function hashToken(token: string): string {
  return sha256Hex(token);
}
