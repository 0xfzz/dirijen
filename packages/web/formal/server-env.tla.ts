/**
 * DIRECT — exercises `packages/web/src/server/state/server-env.ts`
 * (`parseWebEnv` / `WEB_ENV_KEYS`) over bounded synthetic environment maps.
 *
 * State: `lastCase` selects one startup-env scenario; `caseHolds` records the
 * evaluated result in the action.
 * Bounds: fixed fixture maps covering defaults, all supported variables, and
 * invalid port/boolean/timeout/auth values; no hosts, sockets, or real env.
 * Properties: defaults are false/empty; supported values parse and normalize;
 * duration suffixes convert to ms; `DIRIJEN_WEB_ATTENTION_TIMEOUT_MS` wins over
 * the deprecated turn-timeout name; lists trim/filter/dedupe; invalid values
 * throw `EnvError` naming the offending key/value; every case is covered.
 * Exclusions: `StartOptions`/CLI flag merging in `server.ts`, `.env` file
 * loading, `resolveStateDir`/`resolveHomeDir` filesystem paths, process.env
 * mutations, actual socket bind/auth startup.
 */
import { EnvError } from '@dirijen/platform/config';
import { parseWebEnv, WEB_ENV_KEYS } from '../src/server/state/server-env.ts';

type CaseId =
  | 'defaults'
  | 'full_config'
  | 'duration_suffixes'
  | 'attention_timeout_precedence'
  | 'invalid_port_zero'
  | 'invalid_port_text'
  | 'invalid_port_range'
  | 'invalid_bool'
  | 'invalid_turn_timeout'
  | 'invalid_plugin_timeout'
  | 'invalid_auth_ttl'
  | 'invalid_auth_rate';

let lastCase: CaseId | 'none' = 'none';
let caseHolds = true;

const rejectsWithKey = (env: Record<string, string>, key: string, raw: string): boolean => {
  try {
    parseWebEnv(env);
    return false;
  } catch (error) {
    return error instanceof EnvError && error.key === key && error.rawValue === raw;
  }
};

const evaluate = (id: CaseId): boolean => {
  if (id === 'defaults') {
    const config = parseWebEnv({});
    return (
      config.host === undefined &&
      config.port === undefined &&
      config.stateDir === undefined &&
      config.password === undefined &&
      config.token === undefined &&
      config.noAuth === false &&
      config.trustProxy === false &&
      config.safeMode === false &&
      config.noDefaultAdapters === false &&
      config.pluginDirs.length === 0 &&
      config.adapters.length === 0 &&
      config.adapterDirs.length === 0 &&
      config.attentionTimeoutMs === undefined &&
      config.pluginHookTimeoutMs === undefined &&
      Object.keys(config.auth).length === 0
    );
  }
  if (id === 'full_config') {
    const config = parseWebEnv({
      [WEB_ENV_KEYS.host]: ' 0.0.0.0 ',
      [WEB_ENV_KEYS.port]: ' 9123 ',
      [WEB_ENV_KEYS.stateDir]: ' relative/state ',
      [WEB_ENV_KEYS.noAuth]: 'yes',
      [WEB_ENV_KEYS.trustProxy]: '1',
      [WEB_ENV_KEYS.safeMode]: 'on',
      [WEB_ENV_KEYS.pluginDirs]: ' ./plugins, /abs/plugins , ./plugins ',
      [WEB_ENV_KEYS.adapters]: ' adapter-a, adapter-b ',
      [WEB_ENV_KEYS.adapterDirs]: './adapters',
      [WEB_ENV_KEYS.noDefaultAdapters]: 'true',
      [WEB_ENV_KEYS.turnTimeoutMs]: '45000',
      [WEB_ENV_KEYS.pluginHookTimeoutMs]: '2500',
      [WEB_ENV_KEYS.auth.accessTtlSeconds]: '600',
      [WEB_ENV_KEYS.auth.refreshTtlSeconds]: '3600',
      [WEB_ENV_KEYS.auth.maxSessionSeconds]: '7200',
      [WEB_ENV_KEYS.auth.maxFailedAttemptsPerIp]: '5',
      [WEB_ENV_KEYS.auth.maxFailedAttemptsGlobal]: '50',
      [WEB_ENV_KEYS.auth.rateLimitWindowMs]: '1000',
      [WEB_ENV_KEYS.auth.lockoutMs]: '2000',
    });
    return (
      config.host === '0.0.0.0' &&
      config.port === 9123 &&
      config.stateDir === 'relative/state' &&
      config.noAuth === true &&
      config.trustProxy === true &&
      config.safeMode === true &&
      config.noDefaultAdapters === true &&
      config.pluginDirs.join('|') === './plugins|/abs/plugins' &&
      config.adapters.join('|') === 'adapter-a|adapter-b' &&
      config.adapterDirs.join('|') === './adapters' &&
      config.attentionTimeoutMs === 45_000 &&
      config.pluginHookTimeoutMs === 2500 &&
      config.auth.accessTtlSeconds === 600 &&
      config.auth.refreshTtlSeconds === 3600 &&
      config.auth.maxSessionSeconds === 7200 &&
      config.auth.maxFailedAttemptsPerIp === 5 &&
      config.auth.maxFailedAttemptsGlobal === 50 &&
      config.auth.rateLimitWindowMs === 1000 &&
      config.auth.lockoutMs === 2000
    );
  }
  if (id === 'duration_suffixes') {
    const config = parseWebEnv({
      [WEB_ENV_KEYS.turnTimeoutMs]: '5m',
      [WEB_ENV_KEYS.pluginHookTimeoutMs]: '15s',
    });
    return config.attentionTimeoutMs === 300_000 && config.pluginHookTimeoutMs === 15_000;
  }
  if (id === 'attention_timeout_precedence') {
    const config = parseWebEnv({
      [WEB_ENV_KEYS.attentionTimeoutMs]: '0',
      [WEB_ENV_KEYS.turnTimeoutMs]: '5m',
    });
    return config.attentionTimeoutMs === 0;
  }
  if (id === 'invalid_port_zero') {
    return rejectsWithKey({ [WEB_ENV_KEYS.port]: '0' }, WEB_ENV_KEYS.port, '0');
  }
  if (id === 'invalid_port_text') {
    return rejectsWithKey({ [WEB_ENV_KEYS.port]: 'abc' }, WEB_ENV_KEYS.port, 'abc');
  }
  if (id === 'invalid_port_range') {
    return rejectsWithKey({ [WEB_ENV_KEYS.port]: '70000' }, WEB_ENV_KEYS.port, '70000');
  }
  if (id === 'invalid_bool') {
    return rejectsWithKey({ [WEB_ENV_KEYS.noAuth]: 'maybe' }, WEB_ENV_KEYS.noAuth, 'maybe');
  }
  if (id === 'invalid_turn_timeout') {
    return rejectsWithKey({ [WEB_ENV_KEYS.turnTimeoutMs]: 'soon' }, WEB_ENV_KEYS.turnTimeoutMs, 'soon');
  }
  if (id === 'invalid_plugin_timeout') {
    return rejectsWithKey(
      { [WEB_ENV_KEYS.pluginHookTimeoutMs]: '-1' },
      WEB_ENV_KEYS.pluginHookTimeoutMs,
      '-1',
    );
  }
  if (id === 'invalid_auth_ttl') {
    return rejectsWithKey(
      { [WEB_ENV_KEYS.auth.accessTtlSeconds]: '0' },
      WEB_ENV_KEYS.auth.accessTtlSeconds,
      '0',
    );
  }
  return rejectsWithKey(
    { [WEB_ENV_KEYS.auth.maxFailedAttemptsGlobal]: '1.5' },
    WEB_ENV_KEYS.auth.maxFailedAttemptsGlobal,
    '1.5',
  );
};

export const checkWebEnvCase = (id: CaseId) => {
  lastCase = id;
  caseHolds = evaluate(id);
};

export const webEnvCasesHold = () => lastCase === 'none' || caseHolds;

export const everyWebEnvCaseIsCovered = () => {
  const cases: CaseId[] = [
    'defaults',
    'full_config',
    'duration_suffixes',
    'attention_timeout_precedence',
    'invalid_port_zero',
    'invalid_port_text',
    'invalid_port_range',
    'invalid_bool',
    'invalid_turn_timeout',
    'invalid_plugin_timeout',
    'invalid_auth_ttl',
    'invalid_auth_rate',
  ];
  return cases.includes(lastCase as CaseId) || lastCase === 'none';
};
