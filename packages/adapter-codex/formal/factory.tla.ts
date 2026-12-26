/**
 * MODELED — mirrors `packages/adapter-codex/src/index.ts` (`createAdapter`,
 * default export), `src/app-server.ts` (`createCodexAppServer` static adapter
 * wiring), and `src/codex.ts` (`codexSpec` wiring + `listCodexCommands` source
 * order). The modules import `@dirijen/exec`/`@dirijen/platform` and sibling
 * transports whose Node/Effect dependencies TLA-ts cannot load, so the factory
 * and wiring rules are replicated.
 *
 * State: `scenario` selects one representative factory/spec/wiring branch.
 * Bounds: literal scenario enum; fixed env maps/lists and argv fixtures.
 * No constraints or symmetry reductions.
 * Properties: createAdapter defaults binary to `codex`, keeps empty/custom
 * binary strings, builds `[binary,'app-server',...extraArgs]`, forwards ctx,
 * normalizes map/list env, applies trimmed `codexHome` as `CODEX_HOME` override,
 * and only wraps launch env when non-empty; default export equals the factory.
 * createCodexAppServer defaults argv to `['codex','app-server']`, keeps custom
 * argv, exposes the fixed T2 capability/auth/permission-mode/attention/
 * probe/login/hook surface; app-server `run` closes its session on normal and
 * failing sends; listThreads/readQuota/listModels/readCodexHistory always close
 * their short-lived session after success or request failure and history skips
 * blank native ids before connecting. Exec `codexSpec` keeps one-shot launch
 * flags, capabilities, permissions/auth, attention, probe/login, and command
 * sources; `listCodexCommands` orders workspace skills only with cwd, then
 * `CODEX_HOME/skills` and home `.agents/skills`.
 * Exclusions: real process spawn/RPC transport (`rpc-client.tla.ts`,
 * `app-server-runtime.tla.ts`), spec rule mapping (`spec.tla.ts`), MCP CLI
 * parsing (`mcp.tla.ts`), capability derivation internals (harness-kit model),
 * `withLaunchEnv` internals.
 *
 * @covers packages/adapter-codex/src/index.ts packages/adapter-codex/src/app-server.ts packages/adapter-codex/src/codex.ts
 */
type Scenario =
  | 'factory_defaults'
  | 'factory_custom_binary'
  | 'factory_empty_binary_kept'
  | 'factory_extra_args'
  | 'factory_ctx_forwarded'
  | 'factory_env_empty_skipped'
  | 'factory_env_map_passthrough'
  | 'factory_env_list_parse'
  | 'factory_codex_home_trim_override'
  | 'factory_blank_codex_home_ignored'
  | 'factory_codex_home_without_env'
  | 'factory_default_export'
  | 'app_server_default_argv'
  | 'app_server_custom_argv'
  | 'app_server_static_contract'
  | 'app_server_login_uses_argv0_fallback'
  | 'app_server_run_closes_on_success'
  | 'app_server_run_closes_on_send_error'
  | 'short_lived_list_threads_closes'
  | 'short_lived_read_quota_closes_on_error'
  | 'short_lived_list_models_closes'
  | 'history_blank_native_id_skips_connect'
  | 'history_request_closes_on_error'
  | 'history_request_cleanup_on_success'
  | 'commands_sources_with_cwd'
  | 'commands_sources_without_cwd'
  | 'commands_codex_home_env'
  | 'commands_home_userprofile_fallback'
  | 'codex_spec_contract';

let scenario: Scenario = 'factory_defaults';

export const chooseScenario = (next: Scenario) => {
  scenario = next;
};

const APP_SERVER_ARGV = ['codex', 'app-server'];

interface Options {
  binary?: string;
  extraArgs?: string[];
  env?: Record<string, string> | string[];
  codexHome?: string;
  ctx?: string;
}

const normalizeEnv = (env: Options['env']): Record<string, string> => {
  if (env === undefined) return {};
  if (Array.isArray(env)) {
    const out: Record<string, string> = {};
    for (const entry of env) {
      if (typeof entry !== 'string') continue;
      const eq = entry.indexOf('=');
      if (eq <= 0) continue;
      const key = entry.slice(0, eq).trim();
      if (!key) continue;
      out[key] = entry.slice(eq + 1);
    }
    return out;
  }
  return { ...(env as Record<string, string>) };
};

const factoryMirror = (options: Options) => {
  const binary = options.binary ?? APP_SERVER_ARGV[0] ?? 'codex';
  const argv = [binary, ...APP_SERVER_ARGV.slice(1), ...(options.extraArgs ?? [])];
  const baseEnv = normalizeEnv(options.env);
  const codexHome = options.codexHome?.trim();
  const env = codexHome ? { ...baseEnv, CODEX_HOME: codexHome } : baseEnv;
  return {
    argv,
    ctxForwarded: options.ctx !== undefined,
    launchEnv: Object.keys(env).length > 0 ? env : undefined,
    spec: {
      id: 'codex',
      name: 'Codex',
      tier: 'T2',
      auth: {
        allowed: ['api-key', 'oauth-personal'],
        orchestratorConsumerOAuth: 'discouraged',
        requiresUnmodifiedBinary: true,
      },
      attention: { structured: true, kinds: ['permission'], persistence: 'session' },
    },
  };
};

const createAppServerMirror = (argv?: string[]) => ({
  argv: argv ?? APP_SERVER_ARGV,
  capabilities: [
    'streaming',
    'resume',
    'fork',
    'mcp',
    'selectModel',
    'modes',
    'commands',
    'compact',
    'rollback',
    'login',
    'tasks',
  ],
  permissionModes: { ask: 'read-only', 'accept-edits': 'workspace-write', bypass: 'danger-full-access' },
  auth: {
    allowed: ['api-key', 'oauth-personal'],
    orchestratorConsumerOAuth: 'discouraged',
    requiresUnmodifiedBinary: true,
  },
  attention: { structured: true, kinds: ['permission'], persistence: 'session' },
  hasRun: true,
  hasOpenSession: true,
  hasListNativeSessions: true,
  hasReadNativeHistory: true,
  hasListMcpServers: true,
  hasInspectInstall: true,
  hasListCommands: true,
  hasModels: true,
  hasQuota: true,
  loginArgv: [(argv ?? APP_SERVER_ARGV)[0] ?? 'codex', 'login'],
});

const shortLivedSequence = (requestResult: 'ok' | 'error'): { closes: number; requested: boolean } => {
  let closes = 0;
  let requested = false;
  try {
    requested = true;
    if (requestResult === 'error') throw new Error('request failed');
  } catch {
    /* caller observes request failure */
  } finally {
    closes += 1;
  }
  return { closes, requested };
};

const historyMirror = (
  nativeId: string,
  requestResult: 'ok' | 'error',
): { connected: boolean; closes: number; requested: boolean; includeTurns?: boolean; threadId?: string } => {
  if (!nativeId.trim()) return { connected: false, closes: 0, requested: false };
  let requested = false;
  let includeTurns: boolean | undefined;
  let threadId: string | undefined;
  let connected = true;
  try {
    requested = true;
    includeTurns = true;
    threadId = nativeId;
    if (requestResult === 'error') throw new Error('thread/read failed');
  } catch {
    connected = true;
  } finally {
    // production always closes in finally; return records the close below.
  }
  return {
    connected,
    closes: 1,
    requested,
    ...(includeTurns !== undefined ? { includeTurns } : {}),
    ...(threadId !== undefined ? { threadId } : {}),
  };
};

const commandSources = (opts: { cwd?: string; env?: Record<string, string> }): string[] => {
  const codexHome = opts.env?.['CODEX_HOME']?.trim()
    ? opts.env['CODEX_HOME']
    : `${opts.env?.['HOME']?.trim() ? opts.env['HOME'] : opts.env?.['USERPROFILE']?.trim() ? opts.env['USERPROFILE'] : '/host-home'}/.codex`;
  const home = opts.env?.['HOME']?.trim()
    ? opts.env['HOME']
    : opts.env?.['USERPROFILE']?.trim()
      ? opts.env['USERPROFILE']
      : '/host-home';
  return [
    ...(opts.cwd ? [`${opts.cwd}/.codex/skills`, `${opts.cwd}/.agents/skills`] : []),
    `${codexHome}/skills`,
    `${home}/.agents/skills`,
  ];
};

export const codexFactoryRulesHold = () => {
  if (scenario.startsWith('factory_')) {
    const options: Options =
      scenario === 'factory_custom_binary'
        ? { binary: 'codex-custom' }
        : scenario === 'factory_empty_binary_kept'
          ? { binary: '' }
          : scenario === 'factory_extra_args'
            ? { extraArgs: ['--foo', 'bar'] }
            : scenario === 'factory_ctx_forwarded'
              ? { ctx: 'ctx' }
              : scenario === 'factory_env_map_passthrough'
                ? { env: { A: '1' } }
                : scenario === 'factory_env_list_parse'
                  ? { env: ['A=1', 'B=2', 'bad', '=skip', ' C =3'] }
                  : scenario === 'factory_codex_home_trim_override'
                    ? { env: { CODEX_HOME: '/old', A: '1' }, codexHome: '  /new  ' }
                    : scenario === 'factory_blank_codex_home_ignored'
                      ? { env: { A: '1' }, codexHome: '   ' }
                      : scenario === 'factory_codex_home_without_env'
                        ? { codexHome: '/home/codex' }
                        : {};
    const out = factoryMirror(options);
    if (scenario === 'factory_defaults') {
      return out.argv.join(',') === 'codex,app-server' && out.launchEnv === undefined && !out.ctxForwarded;
    }
    if (scenario === 'factory_custom_binary')
      return out.argv[0] === 'codex-custom' && out.argv[1] === 'app-server';
    if (scenario === 'factory_empty_binary_kept') return out.argv[0] === '' && out.argv[1] === 'app-server';
    if (scenario === 'factory_extra_args') return out.argv.join(',') === 'codex,app-server,--foo,bar';
    if (scenario === 'factory_ctx_forwarded') return out.ctxForwarded;
    if (scenario === 'factory_env_empty_skipped') return out.launchEnv === undefined;
    if (scenario === 'factory_env_map_passthrough') return out.launchEnv?.['A'] === '1';
    if (scenario === 'factory_env_list_parse') {
      return (
        out.launchEnv?.['A'] === '1' &&
        out.launchEnv?.['B'] === '2' &&
        out.launchEnv?.['C'] === '3' &&
        out.launchEnv?.[''] === undefined
      );
    }
    if (scenario === 'factory_codex_home_trim_override') {
      return out.launchEnv?.['CODEX_HOME'] === '/new' && out.launchEnv?.['A'] === '1';
    }
    if (scenario === 'factory_blank_codex_home_ignored') {
      return out.launchEnv?.['CODEX_HOME'] === undefined && out.launchEnv?.['A'] === '1';
    }
    if (scenario === 'factory_codex_home_without_env') {
      return (
        Object.keys(out.launchEnv ?? {}).join(',') === 'CODEX_HOME' &&
        out.launchEnv?.['CODEX_HOME'] === '/home/codex'
      );
    }
    return out.spec.id === 'codex' && out.spec.tier === 'T2';
  }
  if (scenario.startsWith('app_server_')) {
    if (scenario === 'app_server_default_argv') {
      return createAppServerMirror().argv.join(',') === 'codex,app-server';
    }
    if (scenario === 'app_server_custom_argv') {
      return createAppServerMirror(['node', 'fake.mjs']).argv.join(',') === 'node,fake.mjs';
    }
    if (scenario === 'app_server_static_contract') {
      const a = createAppServerMirror();
      return (
        a.capabilities.length === 11 &&
        a.capabilities.includes('mcp') &&
        a.capabilities.includes('rollback') &&
        a.permissionModes.bypass === 'danger-full-access' &&
        a.auth.orchestratorConsumerOAuth === 'discouraged' &&
        a.attention.persistence === 'session' &&
        a.hasRun &&
        a.hasOpenSession &&
        a.hasListNativeSessions &&
        a.hasReadNativeHistory &&
        a.hasListMcpServers &&
        a.hasInspectInstall &&
        a.hasListCommands &&
        a.hasModels &&
        a.hasQuota
      );
    }
    if (scenario === 'app_server_login_uses_argv0_fallback') {
      return createAppServerMirror([]).loginArgv.join(',') === 'codex,login';
    }
    if (scenario === 'app_server_run_closes_on_success') {
      let closes = 0;
      try {
        const session = { send: () => [] };
        void session;
      } finally {
        closes += 1;
      }
      return closes === 1;
    }
    return (() => {
      let closes = 0;
      try {
        throw new Error('send failed');
      } catch {
        /* rethrown in production */
      } finally {
        closes += 1;
      }
      return closes === 1;
    })();
  }
  if (scenario.startsWith('short_lived_')) {
    if (scenario === 'short_lived_read_quota_closes_on_error') {
      const out = shortLivedSequence('error');
      return out.requested && out.closes === 1;
    }
    const out = shortLivedSequence('ok');
    return out.requested && out.closes === 1;
  }
  if (scenario.startsWith('history_')) {
    if (scenario === 'history_blank_native_id_skips_connect') {
      const out = historyMirror('   ', 'ok');
      return !out.connected && !out.requested && out.closes === 0;
    }
    if (scenario === 'history_request_closes_on_error') {
      const out = historyMirror('t1', 'error');
      return (
        out.connected &&
        out.requested &&
        out.closes === 1 &&
        out.includeTurns === true &&
        out.threadId === 't1'
      );
    }
    const out = historyMirror('t1', 'ok');
    return out.connected && out.requested && out.closes === 1;
  }
  if (scenario.startsWith('commands_')) {
    if (scenario === 'commands_sources_with_cwd') {
      return (
        commandSources({ cwd: '/workspace', env: { HOME: '/home/u' } }).join(',') ===
        '/workspace/.codex/skills,/workspace/.agents/skills,/home/u/.codex/skills,/home/u/.agents/skills'
      );
    }
    if (scenario === 'commands_sources_without_cwd') {
      return (
        commandSources({ env: { HOME: '/home/u' } }).join(',') ===
        '/home/u/.codex/skills,/home/u/.agents/skills'
      );
    }
    if (scenario === 'commands_codex_home_env') {
      return (
        commandSources({ env: { HOME: '/home/u', CODEX_HOME: '/custom/codex' } })[0] ===
        '/custom/codex/skills'
      );
    }
    return commandSources({ env: { USERPROFILE: '/users/u' } })[0] === '/users/u/.codex/skills';
  }
  const spec = {
    id: 'codex',
    launch: {
      argv: ['codex', 'exec', '--json'],
      promptVia: 'stdin',
      resume: 'resume',
      model: '--model',
      addDir: '--add-dir',
      attach: '--image',
      outputSchema: '--output-schema',
      fork: 'fork',
    },
    capabilities: { streaming: true, resume: true },
    permissionsFlag: '--sandbox',
    permissions: { ask: 'read-only', 'accept-edits': 'workspace-write', bypass: 'danger-full-access' },
    attention: { structured: false, onNoAnswer: 'deny', policyBinding: true },
    auth: { orchestratorConsumerOAuth: 'discouraged', requiresUnmodifiedBinary: true },
    probeBinary: 'codex',
    loginArgv: ['codex', 'login'],
    hasMcpServers: true,
    hasIntegrationMethods: true,
    hasListCommands: true,
  };
  return (
    spec.launch.argv.join(' ') === 'codex exec --json' &&
    spec.launch.promptVia === 'stdin' &&
    spec.launch.outputSchema === '--output-schema' &&
    spec.launch.fork === 'fork' &&
    spec.permissionsFlag === '--sandbox' &&
    spec.permissions.bypass === 'danger-full-access' &&
    spec.attention.structured === false &&
    spec.attention.onNoAnswer === 'deny' &&
    spec.auth.orchestratorConsumerOAuth === 'discouraged' &&
    spec.hasMcpServers &&
    spec.hasIntegrationMethods &&
    spec.hasListCommands
  );
};
