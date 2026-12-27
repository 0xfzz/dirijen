/**
 * MODELED — mirrors the pure attenuation/sanitization rules in
 * `packages/coordination/src/authority.ts` (`attenuateChildScopes`,
 * `attenuateChildCaps`, `minCostTier`, `sanitizeChildEnv`) plus the caps/scope
 * tables in `packages/coordination/src/types.ts`. Direct import is blocked:
 * `authority.ts` imports `node:crypto` (and `ids.ts`), which TLA-ts cannot
 * load, so the rules are replicated here with the same bodies and exercised
 * against the directly imported type tables. `isDescendant` is exercised
 * directly in `authority-descendant.tla.ts`.
 *
 * State: parent/child scopes and caps, environment map.
 * Bounds: 6 scope presets; 5 cap presets; fixed env key set; unlimited
 * attenuation cycles (state space stays finite over the preset closures).
 * No constraints or symmetry reductions.
 * Exclusions: token issuance/verification, SQL leases, expiry clock, hooks,
 * real `maxTotalTurns`/`maxRunDurationMs` enforcement (attenuation rules are
 * checked directly over a finite value matrix below).
 */
import {
  ALL_COORD_SCOPES,
  CAP_CEILINGS,
  COORDINATOR_DEFAULT_SCOPES,
  COST_TIER_RANK,
  type CoordCaps,
  type CoordScope,
  type CostTier,
  DEFAULT_COORD_CAPS,
  PARTICIPANT_DEFAULT_CAPS,
  PARTICIPANT_DEFAULT_SCOPES,
} from '../src/types.ts';

type ScopePreset = 'none' | 'all' | 'spawn' | 'catalog' | 'default' | 'read';
type CapsPreset = 'default' | 'cheap' | 'expensive' | 'shallow' | 'wide';
type ExtraEnvPreset = 'none' | 'safe' | 'dangerous' | 'case_trick' | 'leak';

let parentScopes: CoordScope[] = [...ALL_COORD_SCOPES];
let childScopes: CoordScope[] = [...PARTICIPANT_DEFAULT_SCOPES];
let parentCaps: CoordCaps = DEFAULT_COORD_CAPS;
let childCaps: CoordCaps = PARTICIPANT_DEFAULT_CAPS;
let env: Record<string, string> = {
  DIRIJEN_WEB_TOKEN: 'secret',
  DIRIJEN_AGENT_TOKEN: 'parent-token',
  SAFE: 'keep',
  PATH: '/bin',
};
let spawned = false;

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

const minCostTierModeled = (a: CostTier, b: CostTier): CostTier =>
  COST_TIER_RANK[a] <= COST_TIER_RANK[b] ? a : b;

const attenuateChildScopesModeled = (
  parent: readonly CoordScope[],
  requested: readonly CoordScope[] | undefined,
): readonly CoordScope[] => {
  const base = requested ?? PARTICIPANT_DEFAULT_SCOPES;
  const parentSet = new Set<CoordScope>(parent);
  return [...new Set(base)].filter((scope) => scope !== 'catalog-write' && parentSet.has(scope));
};

const resolveOptionalPositiveCap = (val: number | undefined): number | undefined => {
  if (val === undefined) return undefined;
  if (!Number.isFinite(val) || val <= 0 || !Number.isInteger(val)) {
    throw new Error('CAP_EXCEEDED');
  }
  return val;
};

const minOptionalPositiveCap = (
  parentVal: number | undefined,
  reqVal: number | undefined,
): number | undefined => {
  const checkedReq = resolveOptionalPositiveCap(reqVal);
  if (parentVal !== undefined && checkedReq !== undefined) return Math.min(parentVal, checkedReq);
  return parentVal ?? checkedReq;
};

const attenuateChildCapsModeled = (
  parent: CoordCaps,
  requested: Partial<CoordCaps> | undefined,
): CoordCaps => {
  const numericKeys = [
    'maxDepth',
    'maxConcurrent',
    'maxParticipants',
    'maxTurnsPerParticipant',
    'maxMessagesPerRoot',
    'turnTimeoutMs',
  ] as const;
  for (const key of numericKeys) {
    const raw = requested?.[key];
    if (raw !== undefined && (!Number.isFinite(raw) || raw < 0 || !Number.isInteger(raw))) {
      throw new Error('CAP_EXCEEDED');
    }
  }
  const defaultChildCost = minCostTierModeled(parent.maxCostTier, PARTICIPANT_DEFAULT_CAPS.maxCostTier);
  const requestedCost = requested?.maxCostTier ?? defaultChildCost;
  const maxCostTier = minCostTierModeled(requestedCost, parent.maxCostTier);
  const maxTotalTurns = minOptionalPositiveCap(parent.maxTotalTurns, requested?.maxTotalTurns);
  const maxRunDurationMs = minOptionalPositiveCap(parent.maxRunDurationMs, requested?.maxRunDurationMs);
  return {
    maxDepth: Math.min(requested?.maxDepth ?? parent.maxDepth, parent.maxDepth, CAP_CEILINGS.maxDepth),
    maxConcurrent: Math.min(
      requested?.maxConcurrent ?? parent.maxConcurrent,
      parent.maxConcurrent,
      CAP_CEILINGS.maxConcurrent,
    ),
    maxParticipants: Math.min(
      requested?.maxParticipants ?? parent.maxParticipants,
      parent.maxParticipants,
      CAP_CEILINGS.maxParticipants,
    ),
    maxTurnsPerParticipant: Math.min(
      requested?.maxTurnsPerParticipant ?? parent.maxTurnsPerParticipant,
      parent.maxTurnsPerParticipant,
      CAP_CEILINGS.maxTurnsPerParticipant,
    ),
    maxMessagesPerRoot: Math.min(
      requested?.maxMessagesPerRoot ?? parent.maxMessagesPerRoot,
      parent.maxMessagesPerRoot,
      CAP_CEILINGS.maxMessagesPerRoot,
    ),
    turnTimeoutMs: Math.min(
      requested?.turnTimeoutMs ?? parent.turnTimeoutMs,
      parent.turnTimeoutMs,
      CAP_CEILINGS.turnTimeoutMs,
    ),
    maxCostTier,
    allowUncatalogedModels: parent.allowUncatalogedModels && requested?.allowUncatalogedModels === true,
    ...(maxTotalTurns !== undefined ? { maxTotalTurns } : {}),
    ...(maxRunDurationMs !== undefined ? { maxRunDurationMs } : {}),
  };
};

const sanitizeChildEnvModeled = (
  baseEnv: Record<string, string | undefined>,
  agentEnv: Record<string, string>,
  extraEnv?: Record<string, string>,
): Record<string, string> => {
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
};

const requestedScopes = (preset: ScopePreset): CoordScope[] | undefined => {
  if (preset === 'none') return [];
  if (preset === 'all') return [...ALL_COORD_SCOPES];
  if (preset === 'spawn') return ['spawn', 'catalog-write'];
  if (preset === 'catalog') return ['catalog-write', 'state-write'];
  if (preset === 'read') return ['state-read', 'journal-read'];
  return undefined;
};

const requestedCaps = (preset: CapsPreset): Partial<CoordCaps> | undefined => {
  if (preset === 'cheap') {
    return {
      maxCostTier: 'economy',
      maxDepth: 1,
      maxConcurrent: 1,
      maxParticipants: 1,
      allowUncatalogedModels: true,
    };
  }
  if (preset === 'expensive') {
    return {
      maxCostTier: 'frontier',
      maxDepth: 4,
      maxConcurrent: 16,
      maxParticipants: 100,
      maxTurnsPerParticipant: 64,
      maxMessagesPerRoot: 2000,
      turnTimeoutMs: 3_600_000,
      allowUncatalogedModels: true,
    };
  }
  if (preset === 'shallow') return { maxDepth: 0, maxConcurrent: 2, turnTimeoutMs: 100 };
  if (preset === 'wide')
    return { maxDepth: 3, maxConcurrent: 8, maxParticipants: 50, maxCostTier: 'standard' };
  return undefined;
};

const extraEnv = (preset: ExtraEnvPreset): Record<string, string> | undefined => {
  if (preset === 'safe') return { EXTRA_SAFE: 'yes' };
  if (preset === 'dangerous') {
    return { PATH: '/evil', LD_PRELOAD: 'x', NODE_OPTIONS: '--require x', BASH_ENV: 'x', IFS: 'x' };
  }
  if (preset === 'case_trick') return { ld_preload: 'x', node_options: 'x', bun_options: 'x' };
  if (preset === 'leak') return { DIRIJEN_WEB_TOKEN: 'leak', DIRIJEN_AGENT_TOKEN: 'leak' };
  return undefined;
};

const scopeSubset = (inner: readonly CoordScope[], outer: readonly CoordScope[]) => {
  for (const scope of inner) {
    if (!outer.includes(scope)) return false;
  }
  return true;
};

export const attenuate = (scopePreset: ScopePreset, capsPreset: CapsPreset) => {
  childScopes = [...attenuateChildScopesModeled(parentScopes, requestedScopes(scopePreset))];
  childCaps = attenuateChildCapsModeled(parentCaps, requestedCaps(capsPreset));
};

export const promoteChild = () => {
  parentScopes = [...childScopes];
  parentCaps = childCaps;
};

export const spawnEnv = (preset: ExtraEnvPreset) => {
  env = sanitizeChildEnvModeled(
    env,
    { DIRIJEN_AGENT_TOKEN: 'child-token', CHILD_ID: 'child' },
    extraEnv(preset),
  );
  spawned = true;
};

export const scopesNeverEscapeParent = () => scopeSubset(childScopes, parentScopes);

export const catalogWriteNeverAttenuates = () => !childScopes.includes('catalog-write');

export const coordinatorIsCatalogConsumerOnly = () =>
  !COORDINATOR_DEFAULT_SCOPES.includes('catalog-write') &&
  COORDINATOR_DEFAULT_SCOPES.every((scope) => ALL_COORD_SCOPES.includes(scope)) &&
  DEFAULT_COORD_CAPS.allowUncatalogedModels === false;

const optionalCapWithinParent = (parent: number | undefined, child: number | undefined): boolean => {
  if (parent === undefined) return child === undefined || (Number.isInteger(child) && child > 0);
  return child !== undefined && Number.isInteger(child) && child > 0 && child <= parent;
};

export const capsNeverEscapeParent = () =>
  optionalCapWithinParent(parentCaps.maxTotalTurns, childCaps.maxTotalTurns) &&
  optionalCapWithinParent(parentCaps.maxRunDurationMs, childCaps.maxRunDurationMs) &&
  childCaps.maxDepth <= parentCaps.maxDepth &&
  childCaps.maxConcurrent <= parentCaps.maxConcurrent &&
  childCaps.maxParticipants <= parentCaps.maxParticipants &&
  childCaps.maxTurnsPerParticipant <= parentCaps.maxTurnsPerParticipant &&
  childCaps.maxMessagesPerRoot <= parentCaps.maxMessagesPerRoot &&
  childCaps.turnTimeoutMs <= parentCaps.turnTimeoutMs &&
  COST_TIER_RANK[childCaps.maxCostTier] <= COST_TIER_RANK[parentCaps.maxCostTier] &&
  (!childCaps.allowUncatalogedModels || parentCaps.allowUncatalogedModels) &&
  childCaps.maxDepth <= CAP_CEILINGS.maxDepth &&
  childCaps.maxConcurrent <= CAP_CEILINGS.maxConcurrent &&
  childCaps.maxParticipants <= CAP_CEILINGS.maxParticipants &&
  childCaps.maxTurnsPerParticipant <= CAP_CEILINGS.maxTurnsPerParticipant &&
  childCaps.maxMessagesPerRoot <= CAP_CEILINGS.maxMessagesPerRoot &&
  childCaps.turnTimeoutMs <= CAP_CEILINGS.turnTimeoutMs;

export const optionalCapsAttenuateAndNeverEscape = () => {
  const turnValues: readonly (number | undefined)[] = [undefined, 1, 4, 12];
  const durationValues: readonly (number | undefined)[] = [undefined, 500, 1000, 5000];
  const expected = (parent: number | undefined, requested: number | undefined): number | undefined => {
    if (parent === undefined) return requested;
    if (requested === undefined) return parent;
    return Math.min(parent, requested);
  };
  for (const parentTurns of turnValues) {
    for (const requestedTurns of turnValues) {
      for (const parentDuration of durationValues) {
        for (const requestedDuration of durationValues) {
          const parent: CoordCaps = {
            ...DEFAULT_COORD_CAPS,
            ...(parentTurns !== undefined ? { maxTotalTurns: parentTurns } : {}),
            ...(parentDuration !== undefined ? { maxRunDurationMs: parentDuration } : {}),
          };
          const child = attenuateChildCapsModeled(parent, {
            ...(requestedTurns !== undefined ? { maxTotalTurns: requestedTurns } : {}),
            ...(requestedDuration !== undefined ? { maxRunDurationMs: requestedDuration } : {}),
          });
          if (child.maxTotalTurns !== expected(parentTurns, requestedTurns)) return false;
          if (child.maxRunDurationMs !== expected(parentDuration, requestedDuration)) return false;
          if (!optionalCapWithinParent(parentTurns, child.maxTotalTurns)) return false;
          if (!optionalCapWithinParent(parentDuration, child.maxRunDurationMs)) return false;
        }
      }
    }
  }
  return true;
};

export const minCostTierNeverExceedsBoth = () => {
  const tiers: readonly CostTier[] = ['free', 'economy', 'standard', 'frontier'];
  for (const a of tiers) {
    for (const b of tiers) {
      const chosen = minCostTierModeled(a, b);
      if (COST_TIER_RANK[chosen] > COST_TIER_RANK[a] || COST_TIER_RANK[chosen] > COST_TIER_RANK[b])
        return false;
    }
  }
  return true;
};

export const envNeverLeaksWebOrDangerousKeys = () => {
  if (!spawned) return true;
  if (env['DIRIJEN_WEB_TOKEN'] !== undefined) return false;
  if (env['DIRIJEN_AGENT_TOKEN'] !== 'child-token') return false;
  if (env['CHILD_ID'] !== 'child') return false;
  if (env['PATH'] !== '/bin') return false;
  if (env['SAFE'] !== 'keep') return false;
  if (env['LD_PRELOAD'] !== undefined) return false;
  if (env['ld_preload'] !== undefined) return false;
  if (env['NODE_OPTIONS'] !== undefined) return false;
  if (env['node_options'] !== undefined) return false;
  if (env['BUN_OPTIONS'] !== undefined) return false;
  if (env['bun_options'] !== undefined) return false;
  if (env['BASH_ENV'] !== undefined) return false;
  if (env['IFS'] !== undefined) return false;
  return true;
};
