/**
 * DIRECT — exercises the pure validation/normalization helpers in
 * `packages/coordination/src/validation/index.ts` (`sanitizeSlug`, `COST_TIERS`,
 * `isCostTier`/`parseCostTier`/`assertCostTier`, `minCostTier`/`maxCostTier`,
 * enum parsers, scope/message lists, and `parseCapsRecord`).
 *
 * State: `lastCase` selects one validation scenario; `caseHolds` records the
 * evaluated production result in the action.
 * Bounds: fixed literal inputs across 10 scenarios; no generated combinations.
 * Properties: the single slug sanitizer lowercases, collapses dots, trims
 * boundary punctuation, and applies fallbacks; cost-tier parsing accepts
 * exactly `free|economy|standard|frontier`; min/max rank helpers agree with
 * `COST_TIER_RANK`; enum/scope/message/caps parsers accept valid values and
 * reject malformed values with `CoordError('INVALID_STATE')`.
 * Exclusions: row persistence, catalog file parsing, workspace path/git
 * operations, broker method handlers.
 * @covers packages/coordination/src/validation/index.ts
 */
import { COST_TIERS, CoordError, type CoordScope, type CostTier } from '../src/types.ts';
import {
  assertCostTier,
  isCostTier,
  maxCostTier,
  minCostTier,
  parseCapsRecord,
  parseCoordErrorCode,
  parseCoordScopeList,
  parseCostTier,
  parseMessageKind,
  parseMessageKindList,
  parseMessageStatus,
  parseMessageStatusList,
  parseParticipantState,
  parseRunState,
  sanitizeSlug,
} from '../src/validation/index.ts';

type CaseId =
  | 'slug_rules'
  | 'slug_fallbacks'
  | 'cost_tier_exact'
  | 'cost_tier_helpers'
  | 'min_max_rank'
  | 'enum_parsers'
  | 'scope_list'
  | 'message_lists'
  | 'caps_valid'
  | 'caps_invalid';

let lastCase: CaseId | 'none' = 'none';
let caseHolds = true;

const throwsInvalid = (fn: () => unknown): boolean => {
  try {
    fn();
    return false;
  } catch (error) {
    return error instanceof CoordError && error.code === 'INVALID_STATE';
  }
};

const evaluate = (id: CaseId): boolean => {
  if (id === 'slug_rules') {
    return (
      sanitizeSlug('  Agent One  ') === 'agent-one' &&
      sanitizeSlug('..Hidden') === 'hidden' &&
      sanitizeSlug('a...b') === 'a.b' &&
      sanitizeSlug('A.b_c-d') === 'a.b_c-d' &&
      sanitizeSlug('Ümaid') === 'maid' &&
      sanitizeSlug('worker-2') === 'worker-2'
    );
  }
  if (id === 'slug_fallbacks') {
    return (
      sanitizeSlug('---') === 'agent' &&
      sanitizeSlug('') === 'agent' &&
      sanitizeSlug('   ') === 'agent' &&
      sanitizeSlug('..') === 'agent' &&
      sanitizeSlug('', 'worker') === 'worker'
    );
  }
  if (id === 'cost_tier_exact') {
    if (COST_TIERS.length !== 4) return false;
    for (const tier of COST_TIERS) {
      if (!isCostTier(tier) || parseCostTier(tier) !== tier || assertCostTier(tier) !== tier) return false;
    }
    return (
      !isCostTier('bogus') &&
      !isCostTier('Free') &&
      parseCostTier('Free') === undefined &&
      parseCostTier(2) === undefined &&
      throwsInvalid(() => assertCostTier('bogus'))
    );
  }
  if (id === 'cost_tier_helpers') {
    return (
      minCostTier('free', 'frontier') === 'free' &&
      minCostTier('standard', 'economy') === 'economy' &&
      maxCostTier('free', 'frontier') === 'frontier' &&
      maxCostTier('standard', 'economy') === 'standard'
    );
  }
  if (id === 'min_max_rank') {
    const orders: readonly CostTier[] = ['free', 'economy', 'standard', 'frontier'];
    for (let i = 0; i < orders.length; i += 1) {
      for (let j = 0; j < orders.length; j += 1) {
        const a = orders[i] as CostTier;
        const b = orders[j] as CostTier;
        if (i <= j && (minCostTier(a, b) !== a || maxCostTier(a, b) !== b)) return false;
        if (i > j && (minCostTier(a, b) !== b || maxCostTier(a, b) !== a)) return false;
      }
    }
    return true;
  }
  if (id === 'enum_parsers') {
    return (
      parseParticipantState('running') === 'running' &&
      parseParticipantState('bogus') === undefined &&
      parseRunState('cancelled') === 'cancelled' &&
      parseRunState('bogus') === undefined &&
      parseMessageKind('escalation') === 'escalation' &&
      parseMessageKind('bogus') === undefined &&
      parseMessageStatus('answered') === 'answered' &&
      parseMessageStatus('bogus') === undefined &&
      parseCoordErrorCode('VERSION_CONFLICT') === 'VERSION_CONFLICT' &&
      parseCoordErrorCode('NOPE') === undefined
    );
  }
  if (id === 'scope_list') {
    const valid = parseCoordScopeList(['spawn', 'message']);
    return (
      valid.length === 2 &&
      valid[0] === 'spawn' &&
      valid[1] === 'message' &&
      throwsInvalid(() => parseCoordScopeList(['spawn', 'bogus']))
    );
  }
  if (id === 'message_lists') {
    const kinds = parseMessageKindList(['instruction', 'question']);
    const statuses = parseMessageStatusList(['pending', 'delivered']);
    return (
      kinds.length === 2 &&
      kinds[0] === 'instruction' &&
      statuses.length === 2 &&
      statuses[1] === 'delivered' &&
      throwsInvalid(() => parseMessageKindList(['bogus'])) &&
      throwsInvalid(() => parseMessageStatusList(['bogus']))
    );
  }
  if (id === 'caps_valid') {
    const caps = parseCapsRecord({
      maxDepth: 3,
      maxCostTier: 'economy',
      allowUncatalogedModels: false,
      maxTotalTurns: 10,
    });
    return (
      caps.maxDepth === 3 &&
      caps.maxCostTier === 'economy' &&
      caps.allowUncatalogedModels === false &&
      caps.maxTotalTurns === 10 &&
      caps.maxConcurrent === undefined
    );
  }
  return (
    throwsInvalid(() => parseCapsRecord({ maxCostTier: 'bogus' })) &&
    throwsInvalid(() => parseCapsRecord({ maxDepth: '2' })) &&
    throwsInvalid(() => parseCapsRecord({ maxRunDurationMs: Number.NaN })) &&
    throwsInvalid(() => parseCapsRecord({ allowUncatalogedModels: 'yes' }))
  );
};

export const checkValidationCase = (id: CaseId) => {
  lastCase = id;
  caseHolds = evaluate(id);
};

export const validationCasesHold = () => lastCase === 'none' || caseHolds;

export const scopedTypesAreReused = () => {
  const scope: CoordScope = parseCoordScopeList(['message'])[0] as CoordScope;
  return scope === 'message';
};
