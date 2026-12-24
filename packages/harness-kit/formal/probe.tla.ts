/**
 * MODELED — mirrors the auth-check precedence, unknown and fallback rules in
 * `packages/harness-kit/src/common/probe.ts` (`evaluateAuthSpec`, `authState`,
 * `resolveProbeFilePath` fallback inputs abstracted). Direct import is blocked
 * because `@dirijen/platform` (`src/ctx/fs.ts`) statically imports
 * `node:readline`, which TLA-ts cannot load (the module also imports `effect`
 * and host I/O helpers), so the evaluator is reproduced here with the same
 * kind dispatch, `anyOf` loop, `none` handling and mode/reason fallbacks.
 *
 * State: `caseId` selects one representative probe auth spec/outcome;
 * `result`, `mode`, `provider`, `reason`, `checks` hold the modeled outcome.
 * Bounds: 29 representative cases over env/file/command/none/anyOf; at most 2
 * anyOf checks; env names A/B/C.
 * No constraints or symmetry reductions.
 * Exclusions: filesystem reads (`ctx.fs.exists`, `readJsonFrom`), process
 * spawning and command stdout/stderr capture, `mergeRuntimeEnv`, home/config
 * path resolution, `sanitizeAuthLabel` (labels modeled as fixed outcomes),
 * nested `anyOf` recursion, version probing (`readStdout`, regex), `modelsWith`
 * and `loginWith`.
 */
type AuthResult = 'unknown' | 'authenticated' | 'unauthenticated';
type ModeModel = 'unset' | 'api-key' | 'oauth-personal' | 'cloud' | 'none';
type ProviderModel = 'unset' | 'env:A' | 'env:B' | 'env:C' | 'acme';
type ReasonModel =
  | 'none'
  | 'env_missing'
  | 'no_auth_env'
  | 'no_file'
  | 'empty_file'
  | 'invalid_file'
  | 'command_rejected';
type ChecksRun = 0 | 1 | 2 | 3;
type EnvValue = 'unset' | 'blank' | 'set';
type FileJson = 'valid' | 'empty' | 'invalid';
type CommandOutcome = 'ok' | 'reject' | 'unknown' | 'null' | 'throw';

interface Outcome {
  result: AuthResult;
  mode: ModeModel;
  provider: ProviderModel;
  reason: ReasonModel;
  checks: ChecksRun;
}

type ProbeCase =
  | 'no_auth'
  | 'auth_none'
  | 'env_first_present'
  | 'env_second_present'
  | 'env_custom_mode'
  | 'env_missing'
  | 'env_no_names'
  | 'env_name_fallback'
  | 'file_missing'
  | 'file_empty_json'
  | 'file_invalid_json'
  | 'file_valid_allowed_fallback'
  | 'file_valid_allowed_first'
  | 'file_valid_spec_mode'
  | 'file_empty_not_required'
  | 'command_no_binary'
  | 'command_parse_null'
  | 'command_throws'
  | 'command_parsed_unknown'
  | 'command_ok'
  | 'command_reject'
  | 'anyof_auth_second'
  | 'anyof_auth_first_short_circuit'
  | 'anyof_first_unauth_wins'
  | 'anyof_none_then_unauth'
  | 'anyof_only_none'
  | 'anyof_unknown_then_unauth'
  | 'anyof_all_unknown'
  | 'anyof_none_then_auth';

let caseId: ProbeCase | 'unset' = 'unset';
let result: AuthResult = 'unknown';
let mode: ModeModel = 'unset';
let provider: ProviderModel = 'unset';
let reason: ReasonModel = 'none';
let checks: ChecksRun = 0;

const makeOutcome = (
  nextResult: AuthResult,
  nextMode: ModeModel,
  nextProvider: ProviderModel,
  nextReason: ReasonModel,
  nextChecks: ChecksRun,
): Outcome => ({
  result: nextResult,
  mode: nextMode,
  provider: nextProvider,
  reason: nextReason,
  checks: nextChecks,
});

const unknownOutcome = (): Outcome => makeOutcome('unknown', 'unset', 'unset', 'none', 0);

const evalNone = (): Outcome => unknownOutcome();

const envSlot = (name: 'A' | 'B' | 'C', envA: EnvValue, envB: EnvValue, envC: EnvValue): EnvValue => {
  if (name === 'A') return envA;
  if (name === 'B') return envB;
  return envC;
};

const envProvider = (name: 'A' | 'B' | 'C'): ProviderModel => {
  if (name === 'A') return 'env:A';
  if (name === 'B') return 'env:B';
  return 'env:C';
};

/** `evaluateAuthSpec` env branch: first non-empty trimmed variable wins. */
const evalEnv = (
  names: readonly ('A' | 'B' | 'C')[],
  envA: EnvValue,
  envB: EnvValue,
  envC: EnvValue,
  specMode: ModeModel,
): Outcome => {
  for (let i = 0; i < names.length; i += 1) {
    const name = names[i];
    if (name === undefined) continue;
    if (envSlot(name, envA, envB, envC) === 'set') {
      const chosenMode: ModeModel = specMode === 'unset' ? 'api-key' : specMode;
      return makeOutcome('authenticated', chosenMode, envProvider(name), 'none', 0);
    }
  }
  const missingReason: ReasonModel = names.length > 0 ? 'env_missing' : 'no_auth_env';
  return makeOutcome('unauthenticated', 'unset', 'unset', missingReason, 0);
};

/** `evaluateAuthSpec` file branch: missing / empty / invalid JSON / default mode. */
const evalFile = (
  exists: boolean,
  json: FileJson,
  nonEmptyJson: boolean,
  specMode: ModeModel,
  allowedFirst: ModeModel,
): Outcome => {
  if (!exists) return makeOutcome('unauthenticated', 'unset', 'unset', 'no_file', 0);
  if (nonEmptyJson) {
    if (json === 'empty') return makeOutcome('unauthenticated', 'unset', 'unset', 'empty_file', 0);
    if (json === 'invalid') {
      return makeOutcome('unauthenticated', 'unset', 'unset', 'invalid_file', 0);
    }
  }
  const fallbackMode: ModeModel = allowedFirst === 'unset' ? 'api-key' : allowedFirst;
  const chosenMode: ModeModel = specMode === 'unset' ? fallbackMode : specMode;
  return makeOutcome('authenticated', chosenMode, 'unset', 'none', 0);
};

/** `evaluateAuthSpec` command branch: no binary / null parse / throw -> unknown. */
const evalCommand = (
  binary: boolean,
  outcome: CommandOutcome,
  parsedMode: ModeModel,
  parsedProvider: ProviderModel,
  parsedReason: ReasonModel,
): Outcome => {
  if (!binary) return unknownOutcome();
  if (outcome === 'null' || outcome === 'throw' || outcome === 'unknown') return unknownOutcome();
  if (outcome === 'reject') {
    const rejectReason: ReasonModel = parsedReason === 'none' ? 'command_rejected' : parsedReason;
    return makeOutcome('unauthenticated', 'unset', 'unset', rejectReason, 0);
  }
  const chosenMode: ModeModel = parsedMode === 'unset' ? 'api-key' : parsedMode;
  return makeOutcome('authenticated', chosenMode, parsedProvider, 'none', 0);
};

/** `evaluateAuthSpec` `anyOf` loop: first authenticated wins, else first unauthenticated. */
const evalAnyOf = (outcomes: readonly Outcome[]): Outcome => {
  let firstUnauthenticated: Outcome | null = null;
  let evaluated = 0;
  for (let i = 0; i < outcomes.length; i += 1) {
    const outcome = outcomes[i];
    if (outcome === undefined) continue;
    evaluated += 1;
    const count: ChecksRun = evaluated === 1 ? 1 : evaluated === 2 ? 2 : 3;
    if (outcome.result === 'authenticated') {
      return makeOutcome(outcome.result, outcome.mode, outcome.provider, outcome.reason, count);
    }
    if (outcome.result === 'unauthenticated' && firstUnauthenticated === null) {
      firstUnauthenticated = outcome;
    }
  }
  const total: ChecksRun = evaluated === 1 ? 1 : evaluated === 2 ? 2 : evaluated === 3 ? 3 : 0;
  if (firstUnauthenticated !== null) {
    return makeOutcome(
      firstUnauthenticated.result,
      firstUnauthenticated.mode,
      firstUnauthenticated.provider,
      firstUnauthenticated.reason,
      total,
    );
  }
  return makeOutcome('unknown', 'unset', 'unset', 'none', total);
};

const envPresent = (): Outcome => evalEnv(['A'], 'set', 'unset', 'unset', 'unset');
const envMissing = (): Outcome => evalEnv(['A'], 'unset', 'unset', 'unset', 'unset');
const fileMissing = (): Outcome => evalFile(false, 'valid', true, 'unset', 'unset');

const evaluateCase = (id: ProbeCase): Outcome => {
  if (id === 'no_auth' || id === 'auth_none') return evalNone();
  if (id === 'env_first_present') return evalEnv(['A', 'B'], 'set', 'set', 'unset', 'unset');
  if (id === 'env_second_present') return evalEnv(['A', 'B'], 'blank', 'set', 'unset', 'unset');
  if (id === 'env_custom_mode') {
    return evalEnv(['A'], 'set', 'unset', 'unset', 'oauth-personal');
  }
  if (id === 'env_missing') return evalEnv(['A', 'B'], 'unset', 'unset', 'unset', 'unset');
  if (id === 'env_no_names') return evalEnv([], 'set', 'set', 'set', 'unset');
  if (id === 'env_name_fallback') return evalEnv(['C'], 'unset', 'unset', 'set', 'unset');
  if (id === 'file_missing') return evalFile(false, 'valid', true, 'unset', 'unset');
  if (id === 'file_empty_json') {
    return evalFile(true, 'empty', true, 'unset', 'oauth-personal');
  }
  if (id === 'file_invalid_json') {
    return evalFile(true, 'invalid', true, 'unset', 'oauth-personal');
  }
  if (id === 'file_valid_allowed_fallback') {
    return evalFile(true, 'valid', true, 'unset', 'unset');
  }
  if (id === 'file_valid_allowed_first') {
    return evalFile(true, 'valid', true, 'unset', 'oauth-personal');
  }
  if (id === 'file_valid_spec_mode') {
    return evalFile(true, 'valid', true, 'cloud', 'oauth-personal');
  }
  if (id === 'file_empty_not_required') {
    return evalFile(true, 'invalid', false, 'unset', 'unset');
  }
  if (id === 'command_no_binary') {
    return evalCommand(false, 'ok', 'oauth-personal', 'acme', 'none');
  }
  if (id === 'command_parse_null') {
    return evalCommand(true, 'null', 'unset', 'unset', 'none');
  }
  if (id === 'command_throws') return evalCommand(true, 'throw', 'unset', 'unset', 'none');
  if (id === 'command_parsed_unknown') {
    return evalCommand(true, 'unknown', 'unset', 'unset', 'none');
  }
  if (id === 'command_ok') {
    return evalCommand(true, 'ok', 'oauth-personal', 'acme', 'none');
  }
  if (id === 'command_reject') {
    return evalCommand(true, 'reject', 'unset', 'unset', 'command_rejected');
  }
  if (id === 'anyof_auth_second') return evalAnyOf([envMissing(), envPresent()]);
  if (id === 'anyof_auth_first_short_circuit') {
    return evalAnyOf([envPresent(), evalCommand(true, 'reject', 'unset', 'unset', 'command_rejected')]);
  }
  if (id === 'anyof_first_unauth_wins') return evalAnyOf([envMissing(), fileMissing()]);
  if (id === 'anyof_none_then_unauth') return evalAnyOf([evalNone(), envMissing()]);
  if (id === 'anyof_only_none') return evalAnyOf([evalNone()]);
  if (id === 'anyof_unknown_then_unauth') {
    return evalAnyOf([evalCommand(true, 'null', 'unset', 'unset', 'none'), fileMissing()]);
  }
  if (id === 'anyof_all_unknown') {
    return evalAnyOf([evalNone(), evalCommand(true, 'throw', 'unset', 'unset', 'none')]);
  }
  return evalAnyOf([evalNone(), envPresent()]);
};

export const evaluate = (next: ProbeCase) => {
  const outcome = evaluateCase(next);
  caseId = next;
  result = outcome.result;
  mode = outcome.mode;
  provider = outcome.provider;
  reason = outcome.reason;
  checks = outcome.checks;
};

const envCases = (id: ProbeCase | 'unset'): boolean =>
  id === 'env_first_present' ||
  id === 'env_second_present' ||
  id === 'env_custom_mode' ||
  id === 'env_missing' ||
  id === 'env_no_names' ||
  id === 'env_name_fallback';

const fileCases = (id: ProbeCase | 'unset'): boolean =>
  id === 'file_missing' ||
  id === 'file_empty_json' ||
  id === 'file_invalid_json' ||
  id === 'file_valid_allowed_fallback' ||
  id === 'file_valid_allowed_first' ||
  id === 'file_valid_spec_mode' ||
  id === 'file_empty_not_required';

const commandCases = (id: ProbeCase | 'unset'): boolean =>
  id === 'command_no_binary' ||
  id === 'command_parse_null' ||
  id === 'command_throws' ||
  id === 'command_parsed_unknown' ||
  id === 'command_ok' ||
  id === 'command_reject';

const anyOfCases = (id: ProbeCase | 'unset'): boolean =>
  id === 'anyof_auth_second' ||
  id === 'anyof_auth_first_short_circuit' ||
  id === 'anyof_first_unauth_wins' ||
  id === 'anyof_none_then_unauth' ||
  id === 'anyof_only_none' ||
  id === 'anyof_unknown_then_unauth' ||
  id === 'anyof_all_unknown' ||
  id === 'anyof_none_then_auth';

const isAuth = (): boolean => result === 'authenticated';
const isUnauth = (): boolean => result === 'unauthenticated';
const isUnknown = (): boolean => result === 'unknown';

export const authenticatedHasMode = () => !isAuth() || mode !== 'unset';

export const nonAuthenticatedHasNoMode = () => isAuth() || mode === 'unset';

export const unauthenticatedCarriesReason = () => !isUnauth() || reason !== 'none';

export const unknownOrAuthenticatedHasNoReason = () => isUnauth() || reason === 'none';

export const providerOnlyWhenAuthenticated = () => provider === 'unset' || isAuth();

export const checksRunBounded = () => checks >= 0 && checks <= 3;

export const singleUnknownCasesStayUnknown = () => {
  if (
    caseId === 'no_auth' ||
    caseId === 'auth_none' ||
    caseId === 'command_no_binary' ||
    caseId === 'command_parse_null' ||
    caseId === 'command_throws' ||
    caseId === 'command_parsed_unknown'
  ) {
    return isUnknown() && mode === 'unset' && provider === 'unset' && reason === 'none' && checks === 0;
  }
  return true;
};

export const envCasesFollowSourceRules = () => {
  if (!envCases(caseId)) return true;
  if (caseId === 'env_first_present') {
    return isAuth() && mode === 'api-key' && provider === 'env:A';
  }
  if (caseId === 'env_second_present') {
    return isAuth() && mode === 'api-key' && provider === 'env:B';
  }
  if (caseId === 'env_custom_mode') {
    return isAuth() && mode === 'oauth-personal' && provider === 'env:A';
  }
  if (caseId === 'env_missing') {
    return isUnauth() && reason === 'env_missing';
  }
  if (caseId === 'env_no_names') {
    return isUnauth() && reason === 'no_auth_env';
  }
  return isAuth() && provider === 'env:C' && mode === 'api-key';
};

export const fileCasesFollowSourceRules = () => {
  if (!fileCases(caseId)) return true;
  if (caseId === 'file_missing') return isUnauth() && reason === 'no_file';
  if (caseId === 'file_empty_json') return isUnauth() && reason === 'empty_file';
  if (caseId === 'file_invalid_json') return isUnauth() && reason === 'invalid_file';
  if (caseId === 'file_valid_allowed_fallback') return isAuth() && mode === 'api-key';
  if (caseId === 'file_valid_allowed_first') return isAuth() && mode === 'oauth-personal';
  if (caseId === 'file_valid_spec_mode') return isAuth() && mode === 'cloud';
  return isAuth() && mode === 'api-key';
};

export const commandCasesFollowSourceRules = () => {
  if (!commandCases(caseId)) return true;
  if (caseId === 'command_ok') {
    return isAuth() && mode === 'oauth-personal' && provider === 'acme';
  }
  if (caseId === 'command_reject') {
    return isUnauth() && reason === 'command_rejected';
  }
  return isUnknown() && mode === 'unset' && provider === 'unset';
};

export const anyOfAuthenticatedCases = () => {
  if (caseId === 'anyof_auth_second') {
    return isAuth() && provider === 'env:A' && checks === 2;
  }
  if (caseId === 'anyof_auth_first_short_circuit') {
    return isAuth() && provider === 'env:A' && checks === 1;
  }
  if (caseId === 'anyof_none_then_auth') {
    return isAuth() && provider === 'env:A' && checks === 2;
  }
  return true;
};

export const anyOfFallbackCases = () => {
  if (caseId === 'anyof_first_unauth_wins') {
    return isUnauth() && reason === 'env_missing' && checks === 2;
  }
  if (caseId === 'anyof_none_then_unauth') {
    return isUnauth() && reason === 'env_missing' && checks === 2;
  }
  if (caseId === 'anyof_unknown_then_unauth') {
    return isUnauth() && reason === 'no_file' && checks === 2;
  }
  if (caseId === 'anyof_only_none') {
    return isUnknown() && reason === 'none' && checks === 1;
  }
  if (caseId === 'anyof_all_unknown') {
    return isUnknown() && reason === 'none' && checks === 2;
  }
  return true;
};

export const checksRunOnlyForAnyOf = () => anyOfCases(caseId) || checks === 0;

export const authNoneNeverOffersAuthOrFallbackReason = () => {
  if (caseId === 'no_auth' || caseId === 'auth_none') return isUnknown() && reason === 'none';
  if (caseId === 'anyof_only_none') return isUnknown() && reason === 'none' && checks === 1;
  if (caseId === 'anyof_none_then_unauth') {
    return isUnauth() && reason === 'env_missing' && checks === 2;
  }
  if (caseId === 'anyof_none_then_auth') {
    return isAuth() && provider === 'env:A' && checks === 2;
  }
  if (caseId === 'anyof_all_unknown') return isUnknown() && reason === 'none' && checks === 2;
  return true;
};
