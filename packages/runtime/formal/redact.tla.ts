/**
 * DIRECT — exercises `packages/runtime/src/redact.ts` (`redactSecrets`).
 *
 * State: `lastCase` selects one of 10 representative secret payloads; the
 * booleans `countMatches`/`outputMatches`/`idempotent` are computed by the
 * action that evaluates the production redactor (regular expressions mutate
 * internal match state, so TLA-ts requires the call in an action, not an
 * invariant).
 * Bounds: fixed literal payloads; no generated combinations.
 * Properties: each case redacts every secret marker, preserves surrounding
 * syntax/key names where documented, reports the exact replacement count, is
 * idempotent on its own output, and the registry-based default redactor matches
 * the `redactSecrets` helper exactly; a custom injected rule redacts its own
 * token shape without changing default behavior.
 * Exclusions: regex performance/catastrophic backtracking, locale-sensitive
 * email edge cases beyond the covered domains.
 */
import { createRedactor, DEFAULT_REDACTION_RULES, REDACTED, redactSecrets } from '../src/redact.ts';

type CaseId =
  | 'pem'
  | 'bearer'
  | 'jwt'
  | 'aws'
  | 'token_prefix'
  | 'url_credentials'
  | 'query_param'
  | 'assignments'
  | 'env_line'
  | 'email';

const CASES: Record<CaseId, string> = {
  pem: '-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----',
  bearer: 'Bearer abcdef123456',
  jwt: 'eyJabcdefgh.abcdefgh.abcdefgh',
  aws: 'AKIAABCDEFGHIJKLMNOP',
  token_prefix: 'sk-ant-abcdefghij',
  url_credentials: 'https://user:secret@example.com/path',
  query_param: 'https://example.com/?token=abc123&next=ok',
  assignments: 'password = hunter2; api_key: xyz',
  env_line: 'API_TOKEN=abc123\nSAFE=ok',
  email: 'person@example.com',
};

const EXPECTED_COUNT: Record<CaseId, 1 | 2> = {
  pem: 1,
  bearer: 1,
  jwt: 1,
  aws: 1,
  token_prefix: 1,
  url_credentials: 1,
  query_param: 1,
  assignments: 2,
  env_line: 1,
  email: 1,
};

const EXPECTED_OUTPUT: Record<CaseId, string> = {
  pem: REDACTED,
  bearer: `Bearer ${REDACTED}`,
  jwt: REDACTED,
  aws: REDACTED,
  token_prefix: REDACTED,
  url_credentials: `https://user:${REDACTED}@example.com/path`,
  query_param: `https://example.com/?token=${REDACTED}&next=ok`,
  assignments: `password = ${REDACTED} api_key: ${REDACTED}`,
  env_line: `API_TOKEN=${REDACTED}\nSAFE=ok`,
  email: `${REDACTED}`,
};

let lastCase: CaseId | 'none' = 'none';
let countMatches = true;
let outputMatches = true;
let idempotent = true;
let rulesParity = true;
let customRuleWorks = true;

export const checkCase = (id: CaseId) => {
  lastCase = id;
  const first = redactSecrets(CASES[id]);
  const viaRegistry = createRedactor().redact(CASES[id]);
  const second = redactSecrets(first.text);
  countMatches = first.count === EXPECTED_COUNT[id];
  outputMatches = first.text === EXPECTED_OUTPUT[id];
  idempotent = second.count === 0 && second.text === first.text;
  rulesParity = viaRegistry.text === first.text && viaRegistry.count === first.count;
};

export const checkCustomRedactionRule = () => {
  const custom = createRedactor([
    {
      id: 'synthetic-host-token',
      pattern: /hosttok_[A-Za-z0-9]{8,}/g,
      replace: () => REDACTED,
    },
  ]);
  const input = 'hosttok_ABCDEFGH123';
  const result = custom.redact(input);
  customRuleWorks =
    DEFAULT_REDACTION_RULES.length === 10 &&
    result.text === REDACTED &&
    result.count === 1 &&
    redactSecrets(input).count === 0;
};

export const redactionCountsMatch = () => lastCase === 'none' || countMatches;
export const redactionOutputsMatchSyntax = () => lastCase === 'none' || outputMatches;
export const redactionIsIdempotent = () => lastCase === 'none' || idempotent;
export const defaultRulesMatchRedactSecrets = () => rulesParity;
export const customRuleInjectionHolds = () => customRuleWorks;
