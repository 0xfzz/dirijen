/**
 * MODELED — mirrors `packages/adapter-opencode/src/index.ts`:
 *   - `opencodeAcpSpecFor` option folding (binary/extraArgs/standalone into
 *     argv, probe binary/auth, login argv, and conditional nativeSessions /
 *     nativeHistory binary wrappers);
 *   - `createAdapter` launch-env folding (`normalizeLaunchEnv`, trimmed
 *     `configDir`/`dataDir` -> XDG_* overrides, `withLaunchEnv` only when the
 *     fixed env map is non-empty), ctx creation/forwarding, and binding of the
 *     spec's task liveness to `ctx.process.isAlive` via `bindOpencodeAcpSpec`.
 * The module imports `@dirijen/acp`, `@dirijen/protocol`, and its sibling
 * modules, whose transitive Node/Effect dependencies TLA-ts cannot load, so
 * the pure option/env rules are replicated.
 *
 * State: `scenario` selects one representative options/env branch.
 * Bounds: bounded literal scenario enum; environment fixtures stay within small
 * literal maps/lists (arrays length ≤5).
 * No constraints or symmetry reductions.
 * Exclusions: `defineAcpAdapter` construction/initialization, `withLaunchEnv`
 * method-wrapping internals (covered by protocol formal
 * `pkgcore-protocol-contract.tla.ts`), process launch/env resolution, and
 * exact AdapterCtx behavior.
 *
 * @covers packages/adapter-opencode/src/index.ts
 */
type Scenario =
  | 'spec_default'
  | 'spec_custom_binary'
  | 'spec_empty_binary'
  | 'spec_extra_args'
  | 'spec_extra_args_with_binary'
  | 'spec_standalone_undefined_true'
  | 'spec_standalone_true'
  | 'spec_standalone_false'
  | 'spec_native_wrapper_custom_binary'
  | 'spec_native_wrapper_absent_default'
  | 'env_empty_skipped'
  | 'env_map_passthrough'
  | 'env_list_parse'
  | 'env_list_empty_skipped'
  | 'env_config_dir_trim'
  | 'env_config_dir_overrides_env'
  | 'env_blank_config_dir_preserves_env'
  | 'env_blank_config_dir_without_env_skipped'
  | 'env_data_dir_trim_override'
  | 'env_blank_data_dir_preserves_env'
  | 'env_both_dirs_and_other_env'
  | 'env_fixed_overrides_caller'
  | 'env_config_dir_only'
  | 'env_data_dir_only'
  | 'ctx_option_present'
  | 'default_export_equivalent';

let scenario: Scenario = 'spec_default';

export const chooseScenario = (next: Scenario) => {
  scenario = next;
};

// --- mirrored helpers --------------------------------------------------------

interface AdapterOptions {
  binary?: string;
  extraArgs?: string[];
  standalone?: boolean;
  configDir?: string;
  dataDir?: string;
  env?: Record<string, string> | readonly string[];
  ctx?: string;
}

const BASE_ARGV = ['opencode', 'acp'];
const BASE_LOGIN_ARGV = ['opencode', 'auth', 'login'];

const probeAuthMirror = (standalone: boolean): { args: string[]; timeoutMs: number } => ({
  args: standalone
    ? ['auth', 'list', '--format', 'json', '--standalone']
    : ['auth', 'list', '--format', 'json'],
  timeoutMs: standalone ? 15000 : 5000,
});

interface SpecOut {
  argv: string[];
  probeBinary: string;
  probeAuthArgs: string[];
  probeAuthTimeoutMs: number;
  loginArgv: string[];
  nativeMode: 'base' | 'wrapped';
  nativeBinary: string;
}

const specForMirror = (options: AdapterOptions): SpecOut => {
  const binary = options.binary ?? BASE_ARGV[0] ?? 'opencode';
  const extra = options.extraArgs ?? [];
  const standalone = options.standalone !== false;
  const auth = probeAuthMirror(standalone);
  return {
    argv: [binary, ...BASE_ARGV.slice(1), ...extra],
    probeBinary: binary,
    probeAuthArgs: auth.args,
    probeAuthTimeoutMs: auth.timeoutMs,
    loginArgv: [binary, ...BASE_LOGIN_ARGV.slice(1)],
    nativeMode: options.binary ? 'wrapped' : 'base',
    nativeBinary: binary,
  };
};

const nativeSessionsWrapMirror = (
  binary: string,
  opts: { cwd?: string },
): { cwd?: string; binary: string } => ({
  ...(opts.cwd === undefined ? {} : { cwd: opts.cwd }),
  binary,
});

const nativeHistoryWrapMirror = (
  binary: string,
  opts: { nativeId?: string; cursor?: string },
): { nativeId?: string; cursor?: string; binary: string } => ({
  ...(opts.nativeId === undefined ? {} : { nativeId: opts.nativeId }),
  ...(opts.cursor === undefined ? {} : { cursor: opts.cursor }),
  binary,
});

const normalizeLaunchEnvMirror = (
  env: Record<string, string> | readonly string[] | undefined,
): Record<string, string> => {
  if (env === undefined) return {};
  if (Array.isArray(env)) {
    const parsed: Record<string, string> = {};
    for (const entry of env as readonly string[]) {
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

const buildLaunchEnvMirror = (options: AdapterOptions): Record<string, string> => {
  const env: Record<string, string> = { ...normalizeLaunchEnvMirror(options.env) };
  if (options.configDir?.trim()) env['XDG_CONFIG_HOME'] = options.configDir.trim();
  if (options.dataDir?.trim()) env['XDG_DATA_HOME'] = options.dataDir.trim();
  return env;
};

const launchEnvPassedMirror = (options: AdapterOptions): Record<string, string> | undefined => {
  const env = buildLaunchEnvMirror(options);
  return Object.keys(env).length > 0 ? env : undefined;
};

const mergeCallerEnvMirror = (
  caller: Record<string, string>,
  fixed: Record<string, string>,
): Record<string, string> => ({ ...caller, ...fixed });

const createAdapterMirror = (
  options: AdapterOptions,
): {
  spec: SpecOut;
  ctxPassed: boolean;
  boundLiveness: 'ctx.process.isAlive';
  launchEnv: Record<string, string> | undefined;
} => ({
  spec: specForMirror(options),
  ctxPassed: options.ctx !== undefined,
  boundLiveness: 'ctx.process.isAlive',
  launchEnv: launchEnvPassedMirror(options),
});

// --- invariants --------------------------------------------------------------

export const factorySpecRulesHold = () => {
  if (!scenario.startsWith('spec_')) return true;
  if (scenario === 'spec_default') {
    const spec = specForMirror({});
    return (
      spec.argv.length === 2 &&
      spec.argv[0] === 'opencode' &&
      spec.argv[1] === 'acp' &&
      spec.probeBinary === 'opencode' &&
      spec.probeAuthArgs.length === 5 &&
      spec.probeAuthArgs[4] === '--standalone' &&
      spec.probeAuthTimeoutMs === 15000 &&
      spec.loginArgv.length === 3 &&
      spec.loginArgv[0] === 'opencode' &&
      spec.loginArgv[1] === 'auth' &&
      spec.loginArgv[2] === 'login' &&
      spec.nativeMode === 'base'
    );
  }
  if (scenario === 'spec_custom_binary') {
    const spec = specForMirror({ binary: 'custom-oc' });
    return (
      spec.argv.length === 2 &&
      spec.argv[0] === 'custom-oc' &&
      spec.argv[1] === 'acp' &&
      spec.probeBinary === 'custom-oc' &&
      spec.loginArgv[0] === 'custom-oc' &&
      spec.loginArgv[1] === 'auth' &&
      spec.loginArgv[2] === 'login' &&
      spec.nativeMode === 'wrapped' &&
      spec.nativeBinary === 'custom-oc'
    );
  }
  if (scenario === 'spec_empty_binary') {
    const spec = specForMirror({ binary: '' });
    return (
      spec.argv[0] === '' &&
      spec.argv[1] === 'acp' &&
      spec.probeBinary === '' &&
      spec.loginArgv[0] === '' &&
      spec.nativeMode === 'base'
    );
  }
  if (scenario === 'spec_extra_args') {
    const spec = specForMirror({ extraArgs: ['--foo', 'bar'] });
    return (
      spec.argv.length === 4 &&
      spec.argv[0] === 'opencode' &&
      spec.argv[1] === 'acp' &&
      spec.argv[2] === '--foo' &&
      spec.argv[3] === 'bar' &&
      spec.nativeMode === 'base'
    );
  }
  if (scenario === 'spec_extra_args_with_binary') {
    const spec = specForMirror({ binary: 'oc', extraArgs: ['--x'] });
    return (
      spec.argv.length === 3 &&
      spec.argv[0] === 'oc' &&
      spec.argv[1] === 'acp' &&
      spec.argv[2] === '--x' &&
      spec.nativeMode === 'wrapped'
    );
  }
  if (scenario === 'spec_standalone_undefined_true') {
    const spec = specForMirror({});
    return spec.probeAuthTimeoutMs === 15000 && spec.probeAuthArgs[4] === '--standalone';
  }
  if (scenario === 'spec_standalone_true') {
    const spec = specForMirror({ standalone: true });
    return spec.probeAuthTimeoutMs === 15000 && spec.probeAuthArgs[4] === '--standalone';
  }
  if (scenario === 'spec_standalone_false') {
    const spec = specForMirror({ standalone: false });
    return spec.probeAuthTimeoutMs === 5000 && spec.probeAuthArgs.length === 4;
  }
  if (scenario === 'spec_native_wrapper_custom_binary') {
    const spec = specForMirror({ binary: 'custom-oc' });
    const sessions = nativeSessionsWrapMirror(spec.nativeBinary, { cwd: '/workspace' });
    const history = nativeHistoryWrapMirror(spec.nativeBinary, {
      nativeId: 'ses_1',
      cursor: '1',
    });
    return (
      spec.nativeMode === 'wrapped' &&
      sessions.cwd === '/workspace' &&
      sessions.binary === 'custom-oc' &&
      history.nativeId === 'ses_1' &&
      history.cursor === '1' &&
      history.binary === 'custom-oc'
    );
  }
  const spec = specForMirror({});
  return spec.nativeMode === 'base';
};

export const factoryEnvRulesHold = () => {
  if (!scenario.startsWith('env_')) return true;
  if (scenario === 'env_empty_skipped') {
    const options: AdapterOptions = {};
    return (
      Object.keys(buildLaunchEnvMirror(options)).length === 0 && launchEnvPassedMirror(options) === undefined
    );
  }
  if (scenario === 'env_map_passthrough') {
    const options: AdapterOptions = { env: { A: '1', B: '2' } };
    const env = buildLaunchEnvMirror(options);
    const passed = launchEnvPassedMirror(options);
    return Object.keys(env).length === 2 && env['A'] === '1' && env['B'] === '2' && passed?.['A'] === '1';
  }
  if (scenario === 'env_list_parse') {
    const options: AdapterOptions = {
      env: ['A=1', 'B=2=3', 'bad', '=nope', ' K = v '],
    };
    const env = buildLaunchEnvMirror(options);
    const keys = Object.keys(env);
    return (
      keys.length === 3 &&
      env['A'] === '1' &&
      env['B'] === '2=3' &&
      env['K'] === ' v ' &&
      env[''] === undefined
    );
  }
  if (scenario === 'env_list_empty_skipped') {
    const empty: AdapterOptions = { env: [] };
    const bad: AdapterOptions = { env: ['bad', '=nope'] };
    return launchEnvPassedMirror(empty) === undefined && launchEnvPassedMirror(bad) === undefined;
  }
  if (scenario === 'env_config_dir_trim') {
    const options: AdapterOptions = { configDir: '  /cfg  ' };
    const env = buildLaunchEnvMirror(options);
    return (
      env['XDG_CONFIG_HOME'] === '/cfg' && env['XDG_DATA_HOME'] === undefined && Object.keys(env).length === 1
    );
  }
  if (scenario === 'env_config_dir_overrides_env') {
    const options: AdapterOptions = {
      env: { XDG_CONFIG_HOME: '/old', A: '1' },
      configDir: '/new',
    };
    const env = buildLaunchEnvMirror(options);
    return env['XDG_CONFIG_HOME'] === '/new' && env['A'] === '1';
  }
  if (scenario === 'env_blank_config_dir_preserves_env') {
    const options: AdapterOptions = {
      env: { XDG_CONFIG_HOME: '/old' },
      configDir: '   ',
    };
    const env = buildLaunchEnvMirror(options);
    return env['XDG_CONFIG_HOME'] === '/old' && Object.keys(env).length === 1;
  }
  if (scenario === 'env_blank_config_dir_without_env_skipped') {
    const options: AdapterOptions = { configDir: '   ' };
    return launchEnvPassedMirror(options) === undefined;
  }
  if (scenario === 'env_data_dir_trim_override') {
    const options: AdapterOptions = {
      env: { XDG_DATA_HOME: '/old' },
      dataDir: ' /new ',
    };
    const env = buildLaunchEnvMirror(options);
    return env['XDG_DATA_HOME'] === '/new' && env['XDG_CONFIG_HOME'] === undefined;
  }
  if (scenario === 'env_blank_data_dir_preserves_env') {
    const options: AdapterOptions = {
      env: { XDG_DATA_HOME: '/old' },
      dataDir: '  ',
    };
    const env = buildLaunchEnvMirror(options);
    return env['XDG_DATA_HOME'] === '/old' && Object.keys(env).length === 1;
  }
  if (scenario === 'env_both_dirs_and_other_env') {
    const options: AdapterOptions = {
      env: { A: '1' },
      configDir: '/cfg',
      dataDir: '/data',
    };
    const env = buildLaunchEnvMirror(options);
    return (
      Object.keys(env).length === 3 &&
      env['A'] === '1' &&
      env['XDG_CONFIG_HOME'] === '/cfg' &&
      env['XDG_DATA_HOME'] === '/data'
    );
  }
  if (scenario === 'env_fixed_overrides_caller') {
    const fixed = buildLaunchEnvMirror({
      configDir: '/cfg',
      env: { A: '1' },
    });
    const merged = mergeCallerEnvMirror({ XDG_CONFIG_HOME: '/caller', PATH: '/bin' }, fixed);
    return merged['XDG_CONFIG_HOME'] === '/cfg' && merged['PATH'] === '/bin' && merged['A'] === '1';
  }
  if (scenario === 'env_config_dir_only') {
    const options: AdapterOptions = { configDir: '/cfg' };
    const passed = launchEnvPassedMirror(options);
    return passed !== undefined && passed['XDG_CONFIG_HOME'] === '/cfg';
  }
  const options: AdapterOptions = { dataDir: '/data' };
  const passed = launchEnvPassedMirror(options);
  return passed !== undefined && passed['XDG_DATA_HOME'] === '/data';
};

export const factoryAdapterWiringHold = () => {
  if (scenario !== 'ctx_option_present' && scenario !== 'default_export_equivalent') {
    return true;
  }
  if (scenario === 'ctx_option_present') {
    const built = createAdapterMirror({ ctx: 'shared-ctx' });
    return (
      built.ctxPassed &&
      built.boundLiveness === 'ctx.process.isAlive' &&
      built.launchEnv === undefined &&
      built.spec.argv[0] === 'opencode' &&
      built.spec.argv[1] === 'acp'
    );
  }
  const built = createAdapterMirror({});
  return (
    !built.ctxPassed &&
    built.boundLiveness === 'ctx.process.isAlive' &&
    built.launchEnv === undefined &&
    built.spec.argv.length === 2 &&
    built.spec.argv[0] === 'opencode' &&
    built.spec.argv[1] === 'acp' &&
    built.spec.probeBinary === 'opencode' &&
    built.spec.loginArgv[0] === 'opencode' &&
    built.spec.nativeMode === 'base'
  );
};
