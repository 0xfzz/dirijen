/**
 * MODELED — mirrors Pi adapter construction and launch wiring in
 * `packages/adapter-pi/src/pi.ts` (`createPiAdapter`), `src/index.ts`
 * (`createAdapter`), and the shared constants in `src/descriptor.ts`: argv
 * default/custom/extra-args composition, login-provider trimming and login
 * capability/argv,
 * capability/auth/attention/permission-mode/probe defaults, `listCommands`
 * source ordering and built-in compact command, and launch env normalization
 * with trimmed agent/session dir overrides. The modules import
 * `@dirijen/platform`/`@dirijen/harness-kit` and Node built-ins that TLA-ts
 * cannot load, so the wiring is replicated over fixture options. Protocol
 * `normalizeLaunchEnv`/`withLaunchEnv` themselves are covered by
 * `protocol/formal/pkgcore-protocol-contract.tla.ts`; this model asserts the
 * wrapper's composition of them.
 *
 * State: `scenario` selects one representative adapter/launch/command fixture.
 * Bounds: literal scenario enum; env lists contain at most six entries and
 * extraArgs at most two.
 * No constraints or symmetry reductions.
 * Properties: default argv is `['pi','--mode','rpc']` (or custom binary/
 * extraArgs appended), login provider is trimmed and empty/whitespace omits
 * login hook and `capabilities.login`; login argv uses baseArgv[0] with `'pi'`
 * only for undefined; probe binary uses the same first argv fallback; id/name/
 * homepage/tier/capabilities/auth/attention/permission modes/compact command
 * match the declared contract; `listCommands` orders project skills/prompts
 * (only with truthy cwd), agent skills, home agents skills, agent prompts with
 * skill prefix and markdown kinds; `createAdapter` folds normalized env
 * (map or `KEY=VALUE` list with malformed entries skipped, key trimmed, first
 * `=` split) then trimmed agentDir/sessionDir overrides, passing `undefined`
 * to withLaunchEnv when the resulting env is empty; loginProvider whitespace is
 * passed through and dropped by createPiAdapter.
 * Exclusions: real ctx creation/probe/run execution (`run.tla.ts`),
 * `loginWith` interactive/headless spawning, `probePi` detection
 * (`probe.tla.ts`), `discoverCommandsFromSources` scanning/merging
 * (`harness-kit/formal/pkgcore-harness-kit-rules.tla.ts`), integration methods
 * (`mcp.tla.ts`), defineAdapter validation/contract stamping (protocol model),
 * filesystem/path normalization beyond simple POSIX join, Windows argv/paths.
 *
 * @covers packages/adapter-pi/src/pi.ts packages/adapter-pi/src/index.ts packages/adapter-pi/src/descriptor.ts
 */
type Scenario =
  | 'config_defaults'
  | 'config_custom_argv'
  | 'config_empty_argv'
  | 'config_login_provider_trimmed'
  | 'config_login_provider_empty_argv'
  | 'config_login_provider_whitespace'
  | 'config_login_provider_empty'
  | 'config_ctx_provided'
  | 'launch_default'
  | 'launch_custom_binary'
  | 'launch_extra_args'
  | 'launch_binary_and_extra'
  | 'launch_env_map'
  | 'launch_env_list_parse'
  | 'launch_env_map_empty'
  | 'launch_env_list_empty'
  | 'launch_agent_dir_trim_override'
  | 'launch_session_dir_trim'
  | 'launch_both_dirs_with_env'
  | 'launch_blank_agent_dir_preserves_env'
  | 'launch_blank_dirs_only'
  | 'launch_login_provider_trimmed'
  | 'launch_login_provider_whitespace'
  | 'launch_login_provider_empty'
  | 'launch_login_provider_custom_binary'
  | 'launch_ctx_provided'
  | 'commands_with_cwd'
  | 'commands_no_cwd'
  | 'commands_agent_override'
  | 'commands_blank_agent_override'
  | 'commands_userprofile_home'
  | 'commands_builtin_payload';

let scenario: Scenario = 'config_defaults';

export const chooseAdapterScenario = (next: Scenario) => {
  scenario = next;
};

type EnvMap = Record<string, string | undefined>;

const PI_RPC_ARGV_MIRROR = ['pi', '--mode', 'rpc'];

const normalizeLoginProviderMirror = (raw: string | undefined): string | undefined => {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  return trimmed === '' ? undefined : trimmed;
};

const joinMirror = (...parts: string[]): string => {
  let absolute = false;
  const segments: string[] = [];
  for (let p = 0; p < parts.length; p += 1) {
    const part = parts[p];
    if (part === undefined) continue;
    if (p === 0 && part.startsWith('/')) absolute = true;
    for (const piece of part.split('/')) {
      if (piece !== '') segments.push(piece);
    }
  }
  const joined = segments.join('/');
  if (absolute) return `/${joined}`;
  return joined === '' ? '' : joined;
};

const resolveHomeDirMirror = (env: EnvMap | undefined, homeDir?: string): string => {
  const home = env?.['HOME'];
  if (home !== undefined && home.trim() !== '') return home;
  const profile = env?.['USERPROFILE'];
  if (profile !== undefined && profile.trim() !== '') return profile;
  if (homeDir !== undefined && homeDir.trim() !== '') return homeDir;
  return '/host-home';
};

const piAgentDirMirror = (env: EnvMap | undefined, homeDir?: string): string => {
  const source = env ?? {};
  const override = source['PI_CODING_AGENT_DIR']?.trim();
  if (override) return override;
  return joinMirror(resolveHomeDirMirror(env, homeDir), '.pi', 'agent');
};

const permissionModesMirror = (): Array<Record<string, unknown>> => [{ id: 'ask' }, { id: 'bypass' }];

interface PiAdapterFixture {
  argv?: string[];
  loginProvider?: string;
  ctxProvided?: boolean;
}

interface AdapterSummaryMirror {
  baseArgv: string[];
  loginProvider: string | undefined;
  loginArgv: string[] | undefined;
  loginHook: boolean;
  ctxProvided: boolean;
  probeBinary: string;
  id: string;
  name: string;
  homepage: string;
  tier: string;
  capabilities: Record<string, unknown>;
  auth: Record<string, unknown>;
  attention: Record<string, unknown>;
  permissionModes: Array<Record<string, unknown>>;
}

const createPiAdapterMirror = (fx: PiAdapterFixture): AdapterSummaryMirror => {
  const baseArgv = fx.argv !== undefined ? fx.argv : PI_RPC_ARGV_MIRROR;
  const loginProvider = normalizeLoginProviderMirror(fx.loginProvider);
  const first = baseArgv[0];
  const probeBinary = first === undefined ? 'pi' : first;
  const loginArgv = loginProvider !== undefined ? [probeBinary, 'auth', 'login', loginProvider] : undefined;
  const capabilities: Record<string, unknown> = {
    streaming: true,
    resume: true,
    fork: true,
    mcp: false,
    images: true,
    selectModel: true,
    commands: true,
    modes: true,
    cancel: true,
    structuredOutput: false,
    effort: true,
    compact: true,
    config: true,
    shell: true,
    ...(loginProvider !== undefined ? { login: true } : {}),
  };
  return {
    baseArgv,
    loginProvider,
    loginArgv,
    loginHook: loginArgv !== undefined,
    ctxProvided: fx.ctxProvided === true,
    probeBinary,
    id: 'pi',
    name: 'Pi',
    homepage: 'https://github.com/earendil-works/pi',
    tier: 'T2',
    capabilities,
    auth: {
      allowed: ['api-key', 'oauth-personal'],
      orchestratorConsumerOAuth: 'discouraged',
      requiresUnmodifiedBinary: false,
    },
    attention: {
      structured: true,
      kinds: ['permission', 'question'],
      persistence: 'none',
    },
    permissionModes: permissionModesMirror(),
  };
};

interface LaunchFixture {
  binary?: string;
  extraArgs?: string[];
  env?: Record<string, string> | string[];
  agentDir?: string;
  sessionDir?: string;
  loginProvider?: string;
  ctxProvided?: boolean;
}

interface LaunchSummaryMirror {
  argv: string[];
  env: Record<string, string> | undefined;
  adapter: AdapterSummaryMirror;
}

const normalizeLaunchEnvMirror = (
  env: Record<string, string> | string[] | undefined,
): Record<string, string> => {
  if (env === undefined) return {};
  if (Array.isArray(env)) {
    const parsed: Record<string, string> = {};
    for (const entry of env as string[]) {
      if (typeof entry !== 'string') continue;
      const index = entry.indexOf('=');
      if (index <= 0) continue;
      const key = entry.slice(0, index).trim();
      if (key === '') continue;
      parsed[key] = entry.slice(index + 1);
    }
    return parsed;
  }
  return { ...(env as Record<string, string>) };
};

const createAdapterMirror = (fx: LaunchFixture): LaunchSummaryMirror => {
  const defaultBinary = PI_RPC_ARGV_MIRROR[0] ?? 'pi';
  const binary = fx.binary !== undefined ? fx.binary : defaultBinary;
  const extraArgs = fx.extraArgs ?? [];
  const argv = [binary, ...PI_RPC_ARGV_MIRROR.slice(1), ...extraArgs];
  const adapter = createPiAdapterMirror({
    argv,
    ...(fx.loginProvider !== undefined ? { loginProvider: fx.loginProvider } : {}),
    ...(fx.ctxProvided !== undefined ? { ctxProvided: fx.ctxProvided } : {}),
  });
  const baseEnv = normalizeLaunchEnvMirror(fx.env);
  const env: Record<string, string> = { ...baseEnv };
  const agentDir = fx.agentDir?.trim();
  if (agentDir) env['PI_CODING_AGENT_DIR'] = agentDir;
  const sessionDir = fx.sessionDir?.trim();
  if (sessionDir) env['PI_CODING_AGENT_SESSION_DIR'] = sessionDir;
  return {
    argv,
    env: Object.keys(env).length > 0 ? env : undefined,
    adapter,
  };
};

interface CommandsFixture {
  cwd?: string;
  env?: EnvMap;
}

const listCommandsMirror = (
  fx: CommandsFixture,
): { sources: Array<Record<string, unknown>>; builtIn: Array<Record<string, unknown>> } => {
  const agentDir = piAgentDirMirror(fx.env, undefined);
  const home = resolveHomeDirMirror(fx.env, undefined);
  const sources: Array<Record<string, unknown>> = [];
  if (fx.cwd) {
    sources.push({ dir: joinMirror(fx.cwd, '.pi', 'skills'), kind: 'skills', prefix: 'skill:' });
    sources.push({ dir: joinMirror(fx.cwd, '.agents', 'skills'), kind: 'skills', prefix: 'skill:' });
    sources.push({ dir: joinMirror(fx.cwd, '.pi', 'prompts'), kind: 'markdown' });
  }
  sources.push({ dir: joinMirror(agentDir, 'skills'), kind: 'skills', prefix: 'skill:' });
  sources.push({ dir: joinMirror(home, '.agents', 'skills'), kind: 'skills', prefix: 'skill:' });
  sources.push({ dir: joinMirror(agentDir, 'prompts'), kind: 'markdown' });
  const builtIn = [
    {
      name: 'compact',
      description: 'Compact conversation context to reduce token usage',
      input: { hint: 'optional custom instructions' },
    },
  ];
  return { sources, builtIn };
};

const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

const COMPACT_BUILTIN = [
  {
    name: 'compact',
    description: 'Compact conversation context to reduce token usage',
    input: { hint: 'optional custom instructions' },
  },
];

const defaultCapabilities = (): Record<string, unknown> => ({
  streaming: true,
  resume: true,
  fork: true,
  mcp: false,
  images: true,
  selectModel: true,
  commands: true,
  modes: true,
  cancel: true,
  structuredOutput: false,
  effort: true,
  compact: true,
  config: true,
  shell: true,
});

export const adapterRulesHold = () => {
  if (scenario === 'config_defaults') {
    const out = createPiAdapterMirror({});
    return (
      sameJson(out.baseArgv, ['pi', '--mode', 'rpc']) &&
      out.loginProvider === undefined &&
      out.loginArgv === undefined &&
      !out.loginHook &&
      !out.ctxProvided &&
      out.probeBinary === 'pi' &&
      out.id === 'pi' &&
      out.name === 'Pi' &&
      out.homepage === 'https://github.com/earendil-works/pi' &&
      out.tier === 'T2' &&
      sameJson(out.capabilities, defaultCapabilities()) &&
      sameJson(out.auth, {
        allowed: ['api-key', 'oauth-personal'],
        orchestratorConsumerOAuth: 'discouraged',
        requiresUnmodifiedBinary: false,
      }) &&
      sameJson(out.attention, {
        structured: true,
        kinds: ['permission', 'question'],
        persistence: 'none',
      }) &&
      sameJson(out.permissionModes, [{ id: 'ask' }, { id: 'bypass' }])
    );
  }
  if (scenario === 'config_custom_argv') {
    const out = createPiAdapterMirror({ argv: ['fake-pi', '--x'] });
    return sameJson(out.baseArgv, ['fake-pi', '--x']) && out.probeBinary === 'fake-pi' && !out.loginHook;
  }
  if (scenario === 'config_empty_argv') {
    const out = createPiAdapterMirror({ argv: [] });
    return out.baseArgv.length === 0 && out.probeBinary === 'pi';
  }
  if (scenario === 'config_login_provider_trimmed') {
    const out = createPiAdapterMirror({ loginProvider: '  provider-x  ' });
    return (
      out.loginProvider === 'provider-x' &&
      sameJson(out.loginArgv, ['pi', 'auth', 'login', 'provider-x']) &&
      out.loginHook &&
      out.capabilities['login'] === true
    );
  }
  if (scenario === 'config_login_provider_empty_argv') {
    const out = createPiAdapterMirror({ argv: [], loginProvider: 'p' });
    return (
      sameJson(out.loginArgv, ['pi', 'auth', 'login', 'p']) &&
      out.probeBinary === 'pi' &&
      out.capabilities['login'] === true
    );
  }
  if (scenario === 'config_login_provider_whitespace') {
    const out = createPiAdapterMirror({ loginProvider: '   ' });
    return (
      out.loginProvider === undefined &&
      out.loginArgv === undefined &&
      !out.loginHook &&
      !Object.hasOwn(out.capabilities, 'login')
    );
  }
  if (scenario === 'config_login_provider_empty') {
    const out = createPiAdapterMirror({ loginProvider: '' });
    return out.loginProvider === undefined && !out.loginHook;
  }
  if (scenario === 'config_ctx_provided') {
    return createPiAdapterMirror({ ctxProvided: true }).ctxProvided === true;
  }
  if (scenario === 'launch_default') {
    const out = createAdapterMirror({});
    return (
      sameJson(out.argv, ['pi', '--mode', 'rpc']) &&
      out.env === undefined &&
      sameJson(out.adapter.baseArgv, ['pi', '--mode', 'rpc']) &&
      !out.adapter.loginHook &&
      !out.adapter.ctxProvided
    );
  }
  if (scenario === 'launch_custom_binary') {
    const out = createAdapterMirror({ binary: 'pi-dev' });
    return (
      sameJson(out.argv, ['pi-dev', '--mode', 'rpc']) &&
      sameJson(out.adapter.baseArgv, ['pi-dev', '--mode', 'rpc']) &&
      out.adapter.probeBinary === 'pi-dev'
    );
  }
  if (scenario === 'launch_extra_args') {
    const out = createAdapterMirror({ extraArgs: ['--foo', 'bar'] });
    return sameJson(out.argv, ['pi', '--mode', 'rpc', '--foo', 'bar']);
  }
  if (scenario === 'launch_binary_and_extra') {
    const out = createAdapterMirror({ binary: '/opt/pi', extraArgs: ['--a'] });
    return sameJson(out.argv, ['/opt/pi', '--mode', 'rpc', '--a']);
  }
  if (scenario === 'launch_env_map') {
    const out = createAdapterMirror({ env: { A: '1', B: '2' } });
    return sameJson(out.env, { A: '1', B: '2' });
  }
  if (scenario === 'launch_env_list_parse') {
    const out = createAdapterMirror({
      env: ['A=1', 'B=2=3', 'bad', '=nope', ' C =4', 'D='],
    });
    return sameJson(out.env, { A: '1', B: '2=3', C: '4', D: '' });
  }
  if (scenario === 'launch_env_map_empty') {
    return createAdapterMirror({ env: {} }).env === undefined;
  }
  if (scenario === 'launch_env_list_empty') {
    return createAdapterMirror({ env: [] }).env === undefined;
  }
  if (scenario === 'launch_agent_dir_trim_override') {
    const out = createAdapterMirror({
      env: { PI_CODING_AGENT_DIR: '/old', A: '1' },
      agentDir: '  /new-agent  ',
    });
    return sameJson(out.env, { PI_CODING_AGENT_DIR: '/new-agent', A: '1' });
  }
  if (scenario === 'launch_session_dir_trim') {
    const out = createAdapterMirror({ sessionDir: ' /sess ' });
    return sameJson(out.env, { PI_CODING_AGENT_SESSION_DIR: '/sess' });
  }
  if (scenario === 'launch_both_dirs_with_env') {
    const out = createAdapterMirror({
      env: { A: '1' },
      agentDir: '/a',
      sessionDir: '/s',
    });
    return sameJson(out.env, {
      A: '1',
      PI_CODING_AGENT_DIR: '/a',
      PI_CODING_AGENT_SESSION_DIR: '/s',
    });
  }
  if (scenario === 'launch_blank_agent_dir_preserves_env') {
    const out = createAdapterMirror({
      env: { PI_CODING_AGENT_DIR: '/keep' },
      agentDir: '   ',
    });
    return sameJson(out.env, { PI_CODING_AGENT_DIR: '/keep' });
  }
  if (scenario === 'launch_blank_dirs_only') {
    const out = createAdapterMirror({ agentDir: '  ', sessionDir: '' });
    return out.env === undefined;
  }
  if (scenario === 'launch_login_provider_trimmed') {
    const out = createAdapterMirror({ loginProvider: '  prov  ' });
    return (
      out.adapter.loginProvider === 'prov' &&
      sameJson(out.adapter.loginArgv, ['pi', 'auth', 'login', 'prov']) &&
      out.adapter.loginHook &&
      out.adapter.capabilities['login'] === true
    );
  }
  if (scenario === 'launch_login_provider_whitespace') {
    const out = createAdapterMirror({ loginProvider: '   ' });
    return (
      out.adapter.loginProvider === undefined &&
      !out.adapter.loginHook &&
      !Object.hasOwn(out.adapter.capabilities, 'login')
    );
  }
  if (scenario === 'launch_login_provider_empty') {
    const out = createAdapterMirror({ loginProvider: '' });
    return out.adapter.loginProvider === undefined && !out.adapter.loginHook;
  }
  if (scenario === 'launch_login_provider_custom_binary') {
    const out = createAdapterMirror({
      binary: '/usr/local/bin/pi',
      loginProvider: 'openai',
    });
    return sameJson(out.adapter.loginArgv, ['/usr/local/bin/pi', 'auth', 'login', 'openai']);
  }
  if (scenario === 'launch_ctx_provided') {
    return createAdapterMirror({ ctxProvided: true }).adapter.ctxProvided === true;
  }
  if (scenario === 'commands_with_cwd') {
    const out = listCommandsMirror({
      cwd: '/workspace/proj',
      env: { HOME: '/home/u' },
    });
    return (
      sameJson(out.sources, [
        { dir: '/workspace/proj/.pi/skills', kind: 'skills', prefix: 'skill:' },
        { dir: '/workspace/proj/.agents/skills', kind: 'skills', prefix: 'skill:' },
        { dir: '/workspace/proj/.pi/prompts', kind: 'markdown' },
        { dir: '/home/u/.pi/agent/skills', kind: 'skills', prefix: 'skill:' },
        { dir: '/home/u/.agents/skills', kind: 'skills', prefix: 'skill:' },
        { dir: '/home/u/.pi/agent/prompts', kind: 'markdown' },
      ]) && sameJson(out.builtIn, COMPACT_BUILTIN)
    );
  }
  if (scenario === 'commands_no_cwd') {
    const out = listCommandsMirror({ env: { HOME: '/home/u' } });
    return (
      sameJson(out.sources, [
        { dir: '/home/u/.pi/agent/skills', kind: 'skills', prefix: 'skill:' },
        { dir: '/home/u/.agents/skills', kind: 'skills', prefix: 'skill:' },
        { dir: '/home/u/.pi/agent/prompts', kind: 'markdown' },
      ]) && sameJson(out.builtIn, COMPACT_BUILTIN)
    );
  }
  if (scenario === 'commands_agent_override') {
    const out = listCommandsMirror({
      cwd: '/workspace/proj',
      env: { HOME: '/home/u', PI_CODING_AGENT_DIR: ' /agent ' },
    });
    return sameJson(out.sources, [
      { dir: '/workspace/proj/.pi/skills', kind: 'skills', prefix: 'skill:' },
      { dir: '/workspace/proj/.agents/skills', kind: 'skills', prefix: 'skill:' },
      { dir: '/workspace/proj/.pi/prompts', kind: 'markdown' },
      { dir: '/agent/skills', kind: 'skills', prefix: 'skill:' },
      { dir: '/home/u/.agents/skills', kind: 'skills', prefix: 'skill:' },
      { dir: '/agent/prompts', kind: 'markdown' },
    ]);
  }
  if (scenario === 'commands_blank_agent_override') {
    const out = listCommandsMirror({
      env: { HOME: '/home/u', PI_CODING_AGENT_DIR: '   ' },
    });
    return sameJson(out.sources, [
      { dir: '/home/u/.pi/agent/skills', kind: 'skills', prefix: 'skill:' },
      { dir: '/home/u/.agents/skills', kind: 'skills', prefix: 'skill:' },
      { dir: '/home/u/.pi/agent/prompts', kind: 'markdown' },
    ]);
  }
  if (scenario === 'commands_userprofile_home') {
    const out = listCommandsMirror({ env: { USERPROFILE: '/win/u' } });
    return sameJson(out.sources, [
      { dir: '/win/u/.pi/agent/skills', kind: 'skills', prefix: 'skill:' },
      { dir: '/win/u/.agents/skills', kind: 'skills', prefix: 'skill:' },
      { dir: '/win/u/.pi/agent/prompts', kind: 'markdown' },
    ]);
  }
  if (scenario === 'commands_builtin_payload') {
    const out = listCommandsMirror({ env: { HOME: '/home/u' } });
    return (
      out.builtIn.length === 1 &&
      out.builtIn[0]?.['name'] === 'compact' &&
      out.builtIn[0]?.['description'] === 'Compact conversation context to reduce token usage' &&
      sameJson(out.builtIn[0]?.['input'], { hint: 'optional custom instructions' })
    );
  }
  return false;
};
