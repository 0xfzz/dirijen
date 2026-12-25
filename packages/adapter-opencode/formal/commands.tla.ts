/**
 * MODELED — mirrors the remaining `packages/adapter-opencode/src/opencode.ts`
 * behavior not covered by `spec.tla.ts` (auth/probe/models/stream rules):
 *   - `listOpencodeCommands` discovery-source construction and priority order
 *     (project `.opencode/commands` -> `.opencode/command` -> skills dirs, then
 *     user XDG config command/skill dirs and `~/.agents/skills`) with directory
 *     reads delegated to the injected `AdapterCtx.fs` command-fs port;
 *   - `opencodeSpec` static wiring (capabilities, launch flags/argv, ordered
 *     rules event list, attention, models/login/auth, native/integration
 *     method presence).
 * The module imports `node:path`/`@dirijen/exec` and sibling modules whose
 * transitive Node/Effect dependencies TLA-ts cannot load, so the layout/wiring
 * rules are replicated.
 *
 * State: `scenario` selects one representative command-source environment or
 * static-spec wiring branch.
 * Bounds: bounded literal scenario enum; source-directory arrays are length ≤8.
 * No constraints or symmetry reductions.
 * Exclusions: filesystem directory scanning/command markdown parsing
 * (`discoverCommandsFromSources` in `@dirijen/harness-kit`), process spawn,
 * auth/probe/models/stream mapping (covered by `spec.tla.ts`), and exact
 * host `os.homedir()` fallback (resolved by a sentinel where tested).
 *
 * @covers packages/adapter-opencode/src/opencode.ts
 */
type Scenario =
  | 'sources_with_cwd'
  | 'sources_no_cwd'
  | 'sources_xdg_override'
  | 'sources_userprofile_fallback'
  | 'sources_empty_cwd_ignored'
  | 'sources_empty_xdg_override'
  | 'discovery_first_seen_wins'
  | 'spec_wiring_identity_capabilities'
  | 'spec_wiring_launch'
  | 'spec_wiring_rules_order'
  | 'spec_wiring_attention_auth'
  | 'spec_wiring_integrations';

let scenario: Scenario = 'sources_with_cwd';

export const chooseScenario = (next: Scenario) => {
  scenario = next;
};

// --- mirrored helpers --------------------------------------------------------

const joinPath = (a: string, b: string): string => {
  if (!a) return b;
  if (!b) return a;
  return a.endsWith('/') ? `${a}${b}` : `${a}/${b}`;
};

const resolveHomeDirMirror = (env?: Record<string, string>): string => {
  const fromEnv = env?.['HOME']?.trim()
    ? env['HOME']
    : env?.['USERPROFILE']?.trim()
      ? env['USERPROFILE']
      : undefined;
  return fromEnv ?? '/host-home';
};

const opencodeUserDirMirror = (home: string, env?: Record<string, string>): string => {
  const xdgConfig = env?.['XDG_CONFIG_HOME'] ?? joinPath(home, '.config');
  return joinPath(xdgConfig, 'opencode');
};

interface CommandOpts {
  cwd?: string;
  env?: Record<string, string>;
}

interface CommandSource {
  dir: string;
  kind: 'markdown' | 'skills';
}

const listCommandSourcesMirror = (opts: CommandOpts): CommandSource[] => {
  const home = resolveHomeDirMirror(opts.env);
  const userDir = opencodeUserDirMirror(home, opts.env);
  const sources: CommandSource[] = [];
  if (opts.cwd) {
    sources.push({ dir: joinPath(joinPath(opts.cwd, '.opencode'), 'commands'), kind: 'markdown' });
    sources.push({ dir: joinPath(joinPath(opts.cwd, '.opencode'), 'command'), kind: 'markdown' });
    sources.push({ dir: joinPath(joinPath(opts.cwd, '.opencode'), 'skills'), kind: 'skills' });
    sources.push({ dir: joinPath(joinPath(opts.cwd, '.agents'), 'skills'), kind: 'skills' });
  }
  sources.push({ dir: joinPath(userDir, 'commands'), kind: 'markdown' });
  sources.push({ dir: joinPath(userDir, 'command'), kind: 'markdown' });
  sources.push({ dir: joinPath(userDir, 'skills'), kind: 'skills' });
  sources.push({ dir: joinPath(joinPath(home, '.agents'), 'skills'), kind: 'skills' });
  return sources;
};

const sourceAt = (sources: CommandSource[], index: number): CommandSource =>
  sources[index] ?? { dir: '', kind: 'markdown' };

const discoverMirror = (perSource: string[][]): string[] => {
  const out: string[] = [];
  for (const names of perSource) {
    for (const name of names) {
      if (!out.includes(name)) out.push(name);
    }
  }
  return out;
};

const OPENCODE_SPEC_MIRROR = {
  id: 'opencode',
  name: 'OpenCode',
  homepage: 'https://opencode.ai',
  tier: 'T1',
  capabilities: { streaming: true, resume: true, hasMcp: false, hasModes: false },
  launch: {
    argv: ['opencode', 'run', '--format', 'json'],
    resumeFlag: '--session',
    modelFlag: '--model',
    attachFlag: '-f',
    attachRepeat: true,
    forkFlag: '--fork',
    forkBare: true,
  },
  rulesEvents: [
    'session.started',
    'text.delta',
    'tool.result',
    'tool.result',
    'turn.completed',
    'usage',
    'error',
  ],
  attention: { structured: false, onNoAnswer: 'deny' },
  modelsArgs: ['models'],
  loginArgv: ['opencode', 'auth', 'login'],
  auth: {
    allowed: ['api-key', 'oauth-personal', 'cloud'],
    orchestratorConsumerOAuth: 'allowed',
    requiresUnmodifiedBinary: true,
  },
  hasNativeSessions: true,
  hasNativeHistory: true,
  hasMcpServers: true,
  hasListCommands: true,
  hasInspectIntegrations: true,
  hasInstallIntegration: true,
};

// --- invariants --------------------------------------------------------------

export const commandSourceRulesHold = () => {
  if (!scenario.startsWith('sources_')) return true;
  if (scenario === 'sources_with_cwd') {
    const sources = listCommandSourcesMirror({
      cwd: '/workspace',
      env: { HOME: '/home/user' },
    });
    return (
      sources.length === 8 &&
      sourceAt(sources, 0).dir === '/workspace/.opencode/commands' &&
      sourceAt(sources, 0).kind === 'markdown' &&
      sourceAt(sources, 1).dir === '/workspace/.opencode/command' &&
      sourceAt(sources, 1).kind === 'markdown' &&
      sourceAt(sources, 2).dir === '/workspace/.opencode/skills' &&
      sourceAt(sources, 2).kind === 'skills' &&
      sourceAt(sources, 3).dir === '/workspace/.agents/skills' &&
      sourceAt(sources, 3).kind === 'skills' &&
      sourceAt(sources, 4).dir === '/home/user/.config/opencode/commands' &&
      sourceAt(sources, 4).kind === 'markdown' &&
      sourceAt(sources, 5).dir === '/home/user/.config/opencode/command' &&
      sourceAt(sources, 5).kind === 'markdown' &&
      sourceAt(sources, 6).dir === '/home/user/.config/opencode/skills' &&
      sourceAt(sources, 6).kind === 'skills' &&
      sourceAt(sources, 7).dir === '/home/user/.agents/skills' &&
      sourceAt(sources, 7).kind === 'skills'
    );
  }
  if (scenario === 'sources_no_cwd') {
    const sources = listCommandSourcesMirror({ env: { HOME: '/home/user' } });
    return (
      sources.length === 4 &&
      sourceAt(sources, 0).dir === '/home/user/.config/opencode/commands' &&
      sourceAt(sources, 1).dir === '/home/user/.config/opencode/command' &&
      sourceAt(sources, 2).dir === '/home/user/.config/opencode/skills' &&
      sourceAt(sources, 2).kind === 'skills' &&
      sourceAt(sources, 3).dir === '/home/user/.agents/skills' &&
      sourceAt(sources, 3).kind === 'skills'
    );
  }
  if (scenario === 'sources_xdg_override') {
    const sources = listCommandSourcesMirror({
      env: { HOME: '/home/user', XDG_CONFIG_HOME: '/xdg' },
    });
    return (
      sources.length === 4 &&
      sourceAt(sources, 0).dir === '/xdg/opencode/commands' &&
      sourceAt(sources, 2).dir === '/xdg/opencode/skills' &&
      sourceAt(sources, 3).dir === '/home/user/.agents/skills'
    );
  }
  if (scenario === 'sources_userprofile_fallback') {
    const sources = listCommandSourcesMirror({ env: { USERPROFILE: '/home/up' } });
    return (
      sources.length === 4 &&
      sourceAt(sources, 0).dir === '/home/up/.config/opencode/commands' &&
      sourceAt(sources, 3).dir === '/home/up/.agents/skills'
    );
  }
  if (scenario === 'sources_empty_cwd_ignored') {
    const sources = listCommandSourcesMirror({ cwd: '', env: { HOME: '/home/user' } });
    return sources.length === 4 && sourceAt(sources, 0).dir === '/home/user/.config/opencode/commands';
  }
  const sources = listCommandSourcesMirror({
    env: { HOME: '/home/user', XDG_CONFIG_HOME: '' },
  });
  return (
    sources.length === 4 &&
    sourceAt(sources, 0).dir === 'opencode/commands' &&
    sourceAt(sources, 2).dir === 'opencode/skills' &&
    sourceAt(sources, 3).dir === '/home/user/.agents/skills'
  );
};

export const commandDiscoveryRulesHold = () => {
  if (scenario !== 'discovery_first_seen_wins') return true;
  const sources = listCommandSourcesMirror({
    cwd: '/workspace',
    env: { HOME: '/home/user' },
  });
  const discovered = discoverMirror([
    ['dup', 'project-command'],
    ['dup', 'project-second'],
    [],
    [],
    ['dup', 'user-command'],
    ['other'],
    [],
    [],
  ]);
  return (
    sources.length === 8 &&
    discovered.length === 5 &&
    discovered[0] === 'dup' &&
    discovered[1] === 'project-command' &&
    discovered[2] === 'project-second' &&
    discovered[3] === 'user-command' &&
    discovered[4] === 'other'
  );
};

export const opencodeSpecWiringRulesHold = () => {
  if (!scenario.startsWith('spec_wiring_')) return true;
  if (scenario === 'spec_wiring_identity_capabilities') {
    const spec = OPENCODE_SPEC_MIRROR;
    return (
      spec.id === 'opencode' &&
      spec.name === 'OpenCode' &&
      spec.homepage === 'https://opencode.ai' &&
      spec.tier === 'T1' &&
      spec.capabilities.streaming &&
      spec.capabilities.resume &&
      !spec.capabilities.hasMcp &&
      !spec.capabilities.hasModes
    );
  }
  if (scenario === 'spec_wiring_launch') {
    const launch = OPENCODE_SPEC_MIRROR.launch;
    return (
      launch.argv.length === 4 &&
      launch.argv[0] === 'opencode' &&
      launch.argv[1] === 'run' &&
      launch.argv[2] === '--format' &&
      launch.argv[3] === 'json' &&
      launch.resumeFlag === '--session' &&
      launch.modelFlag === '--model' &&
      launch.attachFlag === '-f' &&
      launch.attachRepeat &&
      launch.forkFlag === '--fork' &&
      launch.forkBare
    );
  }
  if (scenario === 'spec_wiring_rules_order') {
    return (
      OPENCODE_SPEC_MIRROR.rulesEvents.length === 7 &&
      OPENCODE_SPEC_MIRROR.rulesEvents[0] === 'session.started' &&
      OPENCODE_SPEC_MIRROR.rulesEvents[1] === 'text.delta' &&
      OPENCODE_SPEC_MIRROR.rulesEvents[2] === 'tool.result' &&
      OPENCODE_SPEC_MIRROR.rulesEvents[3] === 'tool.result' &&
      OPENCODE_SPEC_MIRROR.rulesEvents[4] === 'turn.completed' &&
      OPENCODE_SPEC_MIRROR.rulesEvents[5] === 'usage' &&
      OPENCODE_SPEC_MIRROR.rulesEvents[6] === 'error'
    );
  }
  if (scenario === 'spec_wiring_attention_auth') {
    const spec = OPENCODE_SPEC_MIRROR;
    return (
      !spec.attention.structured &&
      spec.attention.onNoAnswer === 'deny' &&
      spec.modelsArgs.length === 1 &&
      spec.modelsArgs[0] === 'models' &&
      spec.loginArgv.length === 3 &&
      spec.loginArgv[0] === 'opencode' &&
      spec.loginArgv[1] === 'auth' &&
      spec.loginArgv[2] === 'login' &&
      spec.auth.allowed.length === 3 &&
      spec.auth.allowed[0] === 'api-key' &&
      spec.auth.allowed[1] === 'oauth-personal' &&
      spec.auth.allowed[2] === 'cloud' &&
      spec.auth.orchestratorConsumerOAuth === 'allowed' &&
      spec.auth.requiresUnmodifiedBinary
    );
  }
  const spec = OPENCODE_SPEC_MIRROR;
  return (
    spec.hasNativeSessions &&
    spec.hasNativeHistory &&
    spec.hasMcpServers &&
    spec.hasListCommands &&
    spec.hasInspectIntegrations &&
    spec.hasInstallIntegration
  );
};
