/**
 * MODELED — mirrors Pi binary/version/auth detection in
 * `packages/adapter-pi/src/pi-probe.ts` (`readPiVersion`, `detectPiAuth`,
 * `probePi`), using constants from `src/descriptor.ts` (timeout, version regex,
 * auth filename, provider-key cap, env key order) and canonical protocol
 * `parseJson`. The module imports `@dirijen/harness-kit` / `@dirijen/platform`
 * (Node/Effect-backed `createCoreCliRunner`, fs exists/read), so the rules are
 * replicated here over fixture command outcomes, env maps, and a virtual
 * auth.json. Auth-label sanitization mirrors `sanitizeAuthLabel` for the
 * provider label Pi derives from `auth.json` keys; `piAgentDir` mirrors
 * `pi-sessions.ts` (`PI_CODING_AGENT_DIR` trimmed override, else
 * `$HOME/.pi/agent`).
 *
 * State: `scenario` selects one representative version/auth/probe fixture.
 * Bounds: literal scenario enum; env maps carry at most a few API-key entries.
 * No constraints or symmetry reductions.
 * Properties: version runs the binary with `--version`, forwards env only when
 * defined, always uses a 5s timeout, returns the first `x.y.z` match, and maps
 * regex misses/throws to `unknown`; auth prefers a nonempty JSON object auth
 * file (mode oauth-personal, provider from first three keys sanitized with
 * token-like labels rejected and whitespace collapsed) over env keys; missing/
 * unreadable/non-object/empty auth files fall through; env keys scan the fixed
 * provider order, ignore blank values, and report `env:<NAME>`; an explicit
 * env argument (even `{}`) replaces `ctx.env()`; no auth returns the exact
 * unauthenticated reason; probePi returns installed=false with the quoted
 * binary name and skips version/auth when `which` is missing, otherwise returns
 * binary/version/auth with env forwarded to both helpers.
 * Exclusions: process spawning/timeout mechanics (`createCoreCliRunner`),
 * real fs existence/read/homedir, ANSI control-character stripping in
 * sanitizeAuthLabel (excluded; fixtures use plain labels), host process.env
 * fallback when no env/ctx env is provided, non-string env entries,
 * JSON.parse error text.
 *
 * @covers packages/adapter-pi/src/pi-probe.ts packages/adapter-pi/src/descriptor.ts
 */
type Scenario =
  | 'version_plain'
  | 'version_prefixed'
  | 'version_prerelease'
  | 'version_first_of_multiple'
  | 'version_malformed'
  | 'version_empty'
  | 'version_throws'
  | 'version_env_forwarded'
  | 'auth_file_valid_uses_agent_override'
  | 'auth_file_multiple_keys_first3'
  | 'auth_file_token_key_omits_provider'
  | 'auth_file_whitespace_label'
  | 'auth_file_truncates_label'
  | 'auth_file_beats_env'
  | 'auth_file_empty_falls_to_env'
  | 'auth_file_array_falls_to_env'
  | 'auth_file_invalid_json_falls_to_env'
  | 'auth_file_read_error_falls_to_env'
  | 'auth_file_missing_falls_to_env'
  | 'auth_env_order_anthropic_first'
  | 'auth_env_blank_falls_later'
  | 'auth_env_every_var'
  | 'auth_env_ignored_unknown_key'
  | 'auth_no_credentials'
  | 'auth_env_arg_empty_overrides_ctx_env'
  | 'auth_env_arg_present_overrides_ctx_env'
  | 'auth_path_home_fallback'
  | 'auth_path_home_dir_fallback'
  | 'auth_path_blank_agent_override_falls_home'
  | 'probe_not_installed'
  | 'probe_installed_api_key'
  | 'probe_installed_unknown_version_auth_file'
  | 'probe_installed_unauthenticated';

let scenario: Scenario = 'version_plain';

export const chooseProbeScenario = (next: Scenario) => {
  scenario = next;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const API_KEY_ENV_VARS = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_OAUTH_TOKEN',
  'OPENAI_API_KEY',
  'GEMINI_API_KEY',
  'OPENROUTER_API_KEY',
  'GROQ_API_KEY',
  'DEEPSEEK_API_KEY',
  'MISTRAL_API_KEY',
  'XAI_API_KEY',
  'AWS_ACCESS_KEY_ID',
  'AWS_BEARER_TOKEN_BEDROCK',
];

type EnvMap = Record<string, string | undefined>;

const resolveHomeDirMirror = (env: EnvMap | undefined, homeDir?: string): string => {
  const home = env?.['HOME'];
  if (home !== undefined && home.trim() !== '') return home;
  const profile = env?.['USERPROFILE'];
  if (profile !== undefined && profile.trim() !== '') return profile;
  if (homeDir !== undefined && homeDir.trim() !== '') return homeDir;
  return '/host-home';
};

const joinMirror = (base: string, ...parts: string[]): string => {
  const trimmed = base.endsWith('/') && base !== '/' ? base.slice(0, -1) : base;
  return [trimmed, ...parts].join('/');
};

const piAgentDirMirror = (env: EnvMap | undefined, homeDir?: string): string => {
  const source = env ?? {};
  const override = source['PI_CODING_AGENT_DIR']?.trim();
  if (override) return override;
  return joinMirror(resolveHomeDirMirror(env, homeDir), '.pi', 'agent');
};

const sanitizeAuthLabelMirror = (raw: string | undefined): string | undefined => {
  if (!raw) return undefined;
  const stripped = raw.replace(/\s+/g, ' ').trim();
  if (!stripped) return undefined;
  const tokenLike = /^(?:sk-|rk-|pk-|ak-|AIza|ghp_|gho_|github_pat_|xox[baprs]-|ya29\.|Bearer\s+)/i.test(
    stripped,
  );
  if (tokenLike) return undefined;
  if (stripped.length >= 40 && !/[\s@.]/.test(stripped)) return undefined;
  return stripped.length > 80 ? `${stripped.slice(0, 77)}...` : stripped;
};

interface VersionOutcome {
  kind: 'stdout' | 'throw';
  stdout: string;
}

interface VersionResult {
  version: string;
  binary: string;
  args: string[];
  timeoutMs: number;
  optsHasEnv: boolean;
}

const readPiVersionMirror = (
  binary: string,
  env: EnvMap | undefined,
  outcome: VersionOutcome,
): VersionResult => {
  const optsHasEnv = env !== undefined;
  if (outcome.kind === 'throw') {
    return { version: 'unknown', binary, args: ['--version'], timeoutMs: 5000, optsHasEnv };
  }
  const match = /(\d+\.\d+\.\d+)/.exec(outcome.stdout);
  const version = match?.[1] ?? match?.[0] ?? 'unknown';
  return { version, binary, args: ['--version'], timeoutMs: 5000, optsHasEnv };
};

interface AuthFixture {
  ctxEnv: EnvMap;
  ctxHomeDir: string;
  env?: EnvMap;
  authExists?: boolean;
  authContent?: string;
  authReadError?: boolean;
}

interface AuthResult {
  state: 'authenticated' | 'unauthenticated';
  mode?: string;
  provider?: string;
  reason?: string;
}

interface AuthDetection {
  result: AuthResult;
  authPath: string;
  authExistsChecked: boolean;
  authReadAttempted: boolean;
}

const detectPiAuthMirror = (fx: AuthFixture): AuthDetection => {
  const source = fx.env !== undefined ? fx.env : fx.ctxEnv;
  const compact: Record<string, string> = {};
  for (const [k, v] of Object.entries(source)) {
    if (v !== undefined) compact[k] = v;
  }
  const authPath = `${piAgentDirMirror(compact, fx.ctxHomeDir)}/auth.json`;
  if (fx.authExists === true) {
    if (!fx.authReadError) {
      try {
        const parsed = JSON.parse(fx.authContent ?? '') as unknown;
        if (isRecord(parsed) && Object.keys(parsed).length > 0) {
          const provider = sanitizeAuthLabelMirror(Object.keys(parsed).slice(0, 3).join(', '));
          return {
            result: {
              state: 'authenticated',
              mode: 'oauth-personal',
              ...(provider ? { provider } : {}),
            },
            authPath,
            authExistsChecked: true,
            authReadAttempted: true,
          };
        }
      } catch {
        /* fall back to env check */
      }
    }
  }
  for (const name of API_KEY_ENV_VARS) {
    const val = source[name];
    if (val && val.trim() !== '') {
      return {
        result: { state: 'authenticated', mode: 'api-key', provider: `env:${name}` },
        authPath,
        authExistsChecked: fx.authExists === true,
        authReadAttempted: fx.authExists === true && !fx.authReadError,
      };
    }
  }
  return {
    result: {
      state: 'unauthenticated',
      reason: 'no Pi credentials in auth.json or provider env vars',
    },
    authPath,
    authExistsChecked: fx.authExists === true,
    authReadAttempted: fx.authExists === true && !fx.authReadError,
  };
};

interface ProbeFixture extends AuthFixture {
  whichResult?: string;
  version: VersionOutcome;
}

interface ProbeResultMirror {
  installed: boolean;
  reason?: string;
  binary?: string;
  version?: string;
  auth?: AuthResult;
  versionTrace?: VersionResult;
  authTrace?: AuthDetection;
}

const probePiMirror = (fx: ProbeFixture, binaryName: string, env: EnvMap | undefined): ProbeResultMirror => {
  const binary = fx.whichResult;
  if (!binary) {
    return { installed: false, reason: `'${binaryName}' is not on PATH` };
  }
  const version = readPiVersionMirror(binary, env, fx.version);
  const auth = detectPiAuthMirror({
    ctxEnv: fx.ctxEnv,
    ctxHomeDir: fx.ctxHomeDir,
    ...(env !== undefined ? { env } : {}),
    ...(fx.authExists !== undefined ? { authExists: fx.authExists } : {}),
    ...(fx.authContent !== undefined ? { authContent: fx.authContent } : {}),
    ...(fx.authReadError !== undefined ? { authReadError: fx.authReadError } : {}),
  });
  return {
    installed: true,
    binary,
    version: version.version,
    auth: auth.result,
    versionTrace: version,
    authTrace: auth,
  };
};

const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const hasKey = (obj: Record<string, unknown>, key: string): boolean => Object.hasOwn(obj, key);

const versionFixture = (stdout: string, kind: 'stdout' | 'throw' = 'stdout'): VersionOutcome => ({
  kind,
  stdout,
});

export const probeRulesHold = () => {
  if (scenario === 'version_plain') {
    const r = readPiVersionMirror('/bin/pi', undefined, versionFixture('1.2.3'));
    return (
      r.version === '1.2.3' &&
      r.binary === '/bin/pi' &&
      sameJson(r.args, ['--version']) &&
      r.timeoutMs === 5000 &&
      !r.optsHasEnv
    );
  }
  if (scenario === 'version_prefixed') {
    return readPiVersionMirror('/bin/pi', undefined, versionFixture('pi 2.10.4')).version === '2.10.4';
  }
  if (scenario === 'version_prerelease') {
    return readPiVersionMirror('/bin/pi', undefined, versionFixture('3.0.0-beta.1')).version === '3.0.0';
  }
  if (scenario === 'version_first_of_multiple') {
    return readPiVersionMirror('/bin/pi', undefined, versionFixture('1.2.3 then 4.5.6')).version === '1.2.3';
  }
  if (scenario === 'version_malformed') {
    return readPiVersionMirror('/bin/pi', undefined, versionFixture('1.2')).version === 'unknown';
  }
  if (scenario === 'version_empty') {
    return readPiVersionMirror('/bin/pi', undefined, versionFixture('')).version === 'unknown';
  }
  if (scenario === 'version_throws') {
    return readPiVersionMirror('/bin/pi', undefined, versionFixture('', 'throw')).version === 'unknown';
  }
  if (scenario === 'version_env_forwarded') {
    const r = readPiVersionMirror('/bin/pi', { A: '1' }, versionFixture('1.0.0'));
    return r.optsHasEnv && r.version === '1.0.0';
  }
  if (scenario === 'auth_file_valid_uses_agent_override') {
    const d = detectPiAuthMirror({
      ctxEnv: { PI_CODING_AGENT_DIR: ' /agent ', HOME: '/home/u' },
      ctxHomeDir: '/ctx/home',
      authExists: true,
      authContent: '{"anthropic":{}}',
    });
    return (
      d.authPath === '/agent/auth.json' &&
      d.result.state === 'authenticated' &&
      d.result.mode === 'oauth-personal' &&
      d.result.provider === 'anthropic'
    );
  }
  if (scenario === 'auth_file_multiple_keys_first3') {
    const d = detectPiAuthMirror({
      ctxEnv: { HOME: '/home/u' },
      ctxHomeDir: '/ctx/home',
      authExists: true,
      authContent: '{"openai":1,"anthropic":2,"google":3,"extra":4}',
    });
    return (
      d.result.state === 'authenticated' &&
      d.result.mode === 'oauth-personal' &&
      d.result.provider === 'openai, anthropic, google'
    );
  }
  if (scenario === 'auth_file_token_key_omits_provider') {
    const d = detectPiAuthMirror({
      ctxEnv: { HOME: '/home/u' },
      ctxHomeDir: '/ctx/home',
      authExists: true,
      authContent: '{"sk-secret123":{}}',
    });
    return (
      d.result.state === 'authenticated' &&
      d.result.mode === 'oauth-personal' &&
      !hasKey(d.result as unknown as Record<string, unknown>, 'provider')
    );
  }
  if (scenario === 'auth_file_whitespace_label') {
    const d = detectPiAuthMirror({
      ctxEnv: { HOME: '/home/u' },
      ctxHomeDir: '/ctx/home',
      authExists: true,
      authContent: '{"  my\\n provider  ":{}}',
    });
    return d.result.provider === 'my provider';
  }
  if (scenario === 'auth_file_truncates_label') {
    const label = `${'x'.repeat(50)} ${'y'.repeat(49)}`;
    const d = detectPiAuthMirror({
      ctxEnv: { HOME: '/home/u' },
      ctxHomeDir: '/ctx/home',
      authExists: true,
      authContent: JSON.stringify({ [label]: {} }),
    });
    return (
      d.result.provider !== undefined &&
      d.result.provider.length === 80 &&
      d.result.provider.endsWith('...') &&
      d.result.provider === `${label.slice(0, 77)}...`
    );
  }
  if (scenario === 'auth_file_beats_env') {
    const d = detectPiAuthMirror({
      ctxEnv: { HOME: '/home/u', OPENAI_API_KEY: 'env-key' },
      ctxHomeDir: '/ctx/home',
      authExists: true,
      authContent: '{"anthropic":{}}',
    });
    return d.result.mode === 'oauth-personal' && d.result.provider === 'anthropic';
  }
  if (scenario === 'auth_file_empty_falls_to_env') {
    const d = detectPiAuthMirror({
      ctxEnv: { HOME: '/home/u', OPENAI_API_KEY: 'env-key' },
      ctxHomeDir: '/ctx/home',
      authExists: true,
      authContent: '{}',
    });
    return d.result.mode === 'api-key' && d.result.provider === 'env:OPENAI_API_KEY';
  }
  if (scenario === 'auth_file_array_falls_to_env') {
    const d = detectPiAuthMirror({
      ctxEnv: { HOME: '/home/u', OPENAI_API_KEY: 'env-key' },
      ctxHomeDir: '/ctx/home',
      authExists: true,
      authContent: '["anthropic"]',
    });
    return d.result.mode === 'api-key' && d.result.provider === 'env:OPENAI_API_KEY';
  }
  if (scenario === 'auth_file_invalid_json_falls_to_env') {
    const d = detectPiAuthMirror({
      ctxEnv: { HOME: '/home/u', OPENAI_API_KEY: 'env-key' },
      ctxHomeDir: '/ctx/home',
      authExists: true,
      authContent: '{bad',
    });
    return d.result.mode === 'api-key' && d.result.provider === 'env:OPENAI_API_KEY';
  }
  if (scenario === 'auth_file_read_error_falls_to_env') {
    const d = detectPiAuthMirror({
      ctxEnv: { HOME: '/home/u', OPENAI_API_KEY: 'env-key' },
      ctxHomeDir: '/ctx/home',
      authExists: true,
      authReadError: true,
      authContent: '{"anthropic":{}}',
    });
    return d.result.mode === 'api-key' && d.result.provider === 'env:OPENAI_API_KEY';
  }
  if (scenario === 'auth_file_missing_falls_to_env') {
    const d = detectPiAuthMirror({
      ctxEnv: { HOME: '/home/u', OPENAI_API_KEY: 'env-key' },
      ctxHomeDir: '/ctx/home',
      authExists: false,
    });
    return d.result.mode === 'api-key' && d.result.provider === 'env:OPENAI_API_KEY';
  }
  if (scenario === 'auth_env_order_anthropic_first') {
    const d = detectPiAuthMirror({
      ctxEnv: { OPENAI_API_KEY: 'o', ANTHROPIC_API_KEY: 'a' },
      ctxHomeDir: '/ctx/home',
    });
    return d.result.mode === 'api-key' && d.result.provider === 'env:ANTHROPIC_API_KEY';
  }
  if (scenario === 'auth_env_blank_falls_later') {
    const d = detectPiAuthMirror({
      ctxEnv: { ANTHROPIC_API_KEY: '   ', OPENAI_API_KEY: 'x' },
      ctxHomeDir: '/ctx/home',
    });
    return d.result.mode === 'api-key' && d.result.provider === 'env:OPENAI_API_KEY';
  }
  if (scenario === 'auth_env_every_var') {
    for (const name of API_KEY_ENV_VARS) {
      const d = detectPiAuthMirror({ ctxEnv: { [name]: 'x' }, ctxHomeDir: '/ctx/home' });
      if (d.result.mode !== 'api-key' || d.result.provider !== `env:${name}`) return false;
    }
    const ignored = detectPiAuthMirror({
      ctxEnv: { FOO_API_KEY: 'x' },
      ctxHomeDir: '/ctx/home',
    });
    return ignored.result.state === 'unauthenticated';
  }
  if (scenario === 'auth_env_ignored_unknown_key') {
    const d = detectPiAuthMirror({ ctxEnv: { FOO_API_KEY: 'x' }, ctxHomeDir: '/ctx/home' });
    return d.result.state === 'unauthenticated';
  }
  if (scenario === 'auth_no_credentials') {
    const d = detectPiAuthMirror({ ctxEnv: {}, ctxHomeDir: '/ctx/home' });
    return (
      d.result.state === 'unauthenticated' &&
      d.result.reason === 'no Pi credentials in auth.json or provider env vars' &&
      !hasKey(d.result as unknown as Record<string, unknown>, 'mode')
    );
  }
  if (scenario === 'auth_env_arg_empty_overrides_ctx_env') {
    const d = detectPiAuthMirror({
      ctxEnv: { OPENAI_API_KEY: 'ctx-key' },
      ctxHomeDir: '/ctx/home',
      env: {},
    });
    return d.result.state === 'unauthenticated';
  }
  if (scenario === 'auth_env_arg_present_overrides_ctx_env') {
    const d = detectPiAuthMirror({
      ctxEnv: { OPENAI_API_KEY: 'ctx-key' },
      ctxHomeDir: '/ctx/home',
      env: { ANTHROPIC_API_KEY: 'arg-key' },
    });
    return d.result.mode === 'api-key' && d.result.provider === 'env:ANTHROPIC_API_KEY';
  }
  if (scenario === 'auth_path_home_fallback') {
    const d = detectPiAuthMirror({
      ctxEnv: { HOME: '/home/u' },
      ctxHomeDir: '/ctx/home',
    });
    return d.authPath === '/home/u/.pi/agent/auth.json';
  }
  if (scenario === 'auth_path_home_dir_fallback') {
    const d = detectPiAuthMirror({ ctxEnv: {}, ctxHomeDir: '/ctx/home' });
    return d.authPath === '/ctx/home/.pi/agent/auth.json';
  }
  if (scenario === 'auth_path_blank_agent_override_falls_home') {
    const d = detectPiAuthMirror({
      ctxEnv: { PI_CODING_AGENT_DIR: '   ', HOME: '/home/u' },
      ctxHomeDir: '/ctx/home',
    });
    return d.authPath === '/home/u/.pi/agent/auth.json';
  }
  if (scenario === 'probe_not_installed') {
    const r = probePiMirror(
      {
        ctxEnv: { HOME: '/home/u' },
        ctxHomeDir: '/ctx/home',
        version: versionFixture('1.2.3'),
      },
      'custom-pi',
      undefined,
    );
    return (
      !r.installed &&
      r.reason === "'custom-pi' is not on PATH" &&
      r.versionTrace === undefined &&
      r.authTrace === undefined
    );
  }
  if (scenario === 'probe_installed_api_key') {
    const env = { OPENAI_API_KEY: 'x' };
    const r = probePiMirror(
      {
        ctxEnv: { HOME: '/home/u' },
        ctxHomeDir: '/ctx/home',
        whichResult: '/usr/bin/pi',
        version: versionFixture('1.2.3'),
      },
      'pi',
      env,
    );
    return (
      r.installed &&
      r.binary === '/usr/bin/pi' &&
      r.version === '1.2.3' &&
      r.auth?.mode === 'api-key' &&
      r.auth.provider === 'env:OPENAI_API_KEY' &&
      r.versionTrace?.optsHasEnv === true &&
      r.versionTrace.timeoutMs === 5000 &&
      r.authTrace?.result.provider === 'env:OPENAI_API_KEY'
    );
  }
  if (scenario === 'probe_installed_unknown_version_auth_file') {
    const r = probePiMirror(
      {
        ctxEnv: { HOME: '/home/u' },
        ctxHomeDir: '/ctx/home',
        whichResult: '/usr/bin/pi',
        version: versionFixture('', 'throw'),
        authExists: true,
        authContent: '{"anthropic":{}}',
      },
      'pi',
      undefined,
    );
    return (
      r.installed &&
      r.version === 'unknown' &&
      r.auth?.mode === 'oauth-personal' &&
      r.auth.provider === 'anthropic' &&
      r.versionTrace?.optsHasEnv === false &&
      r.authTrace?.authPath === '/home/u/.pi/agent/auth.json'
    );
  }
  if (scenario === 'probe_installed_unauthenticated') {
    const r = probePiMirror(
      {
        ctxEnv: { HOME: '/home/u' },
        ctxHomeDir: '/ctx/home',
        whichResult: '/usr/bin/pi',
        version: versionFixture('pi 4.5.6'),
      },
      'pi',
      undefined,
    );
    return (
      r.installed &&
      r.version === '4.5.6' &&
      r.auth?.state === 'unauthenticated' &&
      r.auth.reason === 'no Pi credentials in auth.json or provider env vars'
    );
  }
  return false;
};
