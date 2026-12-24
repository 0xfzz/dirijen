/**
 * DIRECT — exercises broker request parameter parsing and address/root checks
 * in `packages/coordination/src/broker/params.ts` (`paramString`,
 * `paramBoolean`, `paramNumber`, `paramStringArray`, `paramRecord`,
 * `parseCostTierParam`, `parseAddress`, `coercedInboxTo`, `resolvedRootId`).
 * The module only imports the pure `address.ts` helpers and `CoordError` from
 * `types.ts`, so TLA-ts loads and executes the production functions directly.
 *
 * State: `lastCase` selects one of 19 validation scenarios; `caseHolds`
 * records the evaluated result of the production call in the action (address
 * validation and error-code checks require action evaluation).
 * Bounds: fixed literal inputs/claims; no generated combinations.
 * Properties: valid values preserve coercion/default rules; wrong types,
 * empty required strings, non-finite numbers, malformed addresses, and
 * cross-root participant inbox reads throw the expected `CoordError` code;
 * coordinator root overrides only apply to coordinator claims.
 * Exclusions: `resolveRecipient` store lookup, `observeReturnedEvents`,
 * `assertSameRoot` lookups, method-specific handlers, exact error messages.
 * @covers packages/coordination/src/broker/params.ts packages/coordination/src/address.ts
 */
import {
  coercedInboxTo,
  paramBoolean,
  paramNumber,
  paramRecord,
  paramString,
  paramStringArray,
  parseAddress,
  parseCostTierParam,
  resolvedRootId,
} from '../src/broker/params.ts';
import { CoordError, type LeaseClaims } from '../src/types.ts';

type ErrorCode = 'INVALID_STATE' | 'UNAUTHORISED';

const claimsCoordinator = {
  leaseId: 'l1',
  kind: 'coordinator',
  subjectId: 'p1',
  rootId: 'r1',
  parentId: null,
  depth: 0,
  scopes: [],
  caps: {
    maxDepth: 2,
    maxConcurrent: 4,
    maxParticipants: 24,
    maxTurnsPerParticipant: 12,
    maxMessagesPerRoot: 200,
    turnTimeoutMs: 600_000,
    maxCostTier: 'frontier',
    allowUncatalogedModels: true,
  },
} as unknown as LeaseClaims;

const claimsParticipant = {
  ...claimsCoordinator,
  leaseId: 'l2',
  kind: 'participant',
  subjectId: 'p2',
  parentId: 'p1',
  depth: 1,
} as unknown as LeaseClaims;

type CaseId =
  | 'string_fallback'
  | 'string_required_missing'
  | 'string_wrong_type'
  | 'string_required_empty'
  | 'boolean_strings'
  | 'boolean_invalid'
  | 'number_string'
  | 'number_invalid'
  | 'number_required_missing'
  | 'array_csv'
  | 'array_values'
  | 'array_invalid'
  | 'record_valid'
  | 'record_invalid'
  | 'cost_tier'
  | 'address_valid'
  | 'address_invalid'
  | 'inbox_cross_root'
  | 'root_coordinator_override';

let lastCase: CaseId | 'none' = 'none';
let caseHolds = true;

const throwsCode = (fn: () => unknown, code: ErrorCode): boolean => {
  try {
    fn();
    return false;
  } catch (error) {
    return error instanceof CoordError && error.code === code;
  }
};

const evaluate = (id: CaseId): boolean => {
  if (id === 'string_fallback') {
    return paramString({}, 'x', { fallback: 'fallback' }) === 'fallback';
  }
  if (id === 'string_required_missing') {
    return throwsCode(() => paramString({}, 'x', { required: true }), 'INVALID_STATE');
  }
  if (id === 'string_wrong_type') {
    return throwsCode(() => paramString({ x: 1 }, 'x'), 'INVALID_STATE');
  }
  if (id === 'string_required_empty') {
    return throwsCode(() => paramString({ x: ' ' }, 'x', { required: true }), 'INVALID_STATE');
  }
  if (id === 'boolean_strings') {
    return (
      paramBoolean({ a: 'true', b: 'false', c: true }, 'a') === true &&
      paramBoolean({ a: 'true', b: 'false', c: true }, 'b') === false &&
      paramBoolean({ a: 'true', b: 'false', c: true }, 'c') === true &&
      paramBoolean({}, 'd') === undefined
    );
  }
  if (id === 'boolean_invalid') {
    return throwsCode(() => paramBoolean({ x: 'yes' }, 'x'), 'INVALID_STATE');
  }
  if (id === 'number_string') {
    return paramNumber({ x: '2' }, 'x') === 2 && paramNumber({ x: 3 }, 'x') === 3;
  }
  if (id === 'number_invalid') {
    return throwsCode(() => paramNumber({ x: 'NaN' }, 'x'), 'INVALID_STATE');
  }
  if (id === 'number_required_missing') {
    return throwsCode(() => paramNumber({}, 'x', { required: true }), 'INVALID_STATE');
  }
  if (id === 'array_csv') {
    return paramStringArray({ x: 'a, b,' }, 'x')?.join('|') === 'a|b';
  }
  if (id === 'array_values') {
    return paramStringArray({ x: ['a'] }, 'x')?.join('|') === 'a' && paramStringArray({}, 'x') === undefined;
  }
  if (id === 'array_invalid') {
    return (
      throwsCode(() => paramStringArray({ x: [1] }, 'x'), 'INVALID_STATE') &&
      throwsCode(() => paramStringArray({ x: 1 }, 'x'), 'INVALID_STATE')
    );
  }
  if (id === 'record_valid') {
    const value = paramRecord({ x: { a: 1 } }, 'x');
    return value !== undefined && value['a'] === 1 && paramRecord({}, 'x') === undefined;
  }
  if (id === 'record_invalid') {
    return (
      throwsCode(() => paramRecord({ x: [] }, 'x'), 'INVALID_STATE') &&
      throwsCode(() => paramRecord({ x: null }, 'x'), 'INVALID_STATE')
    );
  }
  if (id === 'cost_tier') {
    return (
      parseCostTierParam({ x: 'standard' }, 'x') === 'standard' &&
      throwsCode(() => parseCostTierParam({ x: 'cheap' }, 'x'), 'INVALID_STATE')
    );
  }
  if (id === 'address_valid') {
    return (
      parseAddress('agent:p1', 'to') === 'agent:p1' &&
      parseAddress(' channel:board ', 'to').startsWith('channel:')
    );
  }
  if (id === 'address_invalid') {
    return (
      throwsCode(() => parseAddress('name', 'to'), 'INVALID_STATE') &&
      throwsCode(() => parseAddress('channel:', 'to'), 'INVALID_STATE')
    );
  }
  if (id === 'inbox_cross_root') {
    return (
      throwsCode(() => coercedInboxTo({ to: 'agent:p1' }, claimsParticipant), 'UNAUTHORISED') &&
      coercedInboxTo({}, claimsParticipant) === 'agent:p2'
    );
  }
  return (
    resolvedRootId({ rootId: 'r2' }, claimsCoordinator) === 'r2' &&
    resolvedRootId({ rootId: 'r2' }, claimsParticipant) === 'r1'
  );
};

export const checkBrokerParamCase = (id: CaseId) => {
  lastCase = id;
  caseHolds = evaluate(id);
};

export const brokerParamCasesHold = () => lastCase === 'none' || caseHolds;
