/**
 * MODELED — mirrors the remaining ACP-wrapper logic in
 * `packages/adapter-opencode/src/opencode-acp.ts` (beyond `session.tla.ts`
 * child frames/markers/form/hold-usage and `rules.tla.ts` statuses):
 *   - `modelConfigOption` selection and the `opencodeAcpSpec.models.session`
 *     list/id/name/current mapping;
 *   - `models.set` (`session/set_config_option`), `modes.set`
 *     (`session/set_mode`), and `fork` parameter builders;
 *   - `attention.permission` detail/command/path projections and
 *     `permissions.modes` canonical mapping;
 *   - static spec wiring (capabilities, argv, probe, compact, markers,
 *     task liveness default + ctx-bound override from `bindOpencodeAcpSpec`,
 *     subagents, elicitations, attention, models/auth/login,
 *     native/integration method presence).
 * The module imports `@dirijen/acp`/`@dirijen/exec`/`@dirijen/platform` and its
 * sibling modules, whose transitive Node/Effect dependencies TLA-ts cannot
 * load, so the pure rules and wiring constants are replicated.
 *
 * State: `scenario` selects one representative model-option/params/permission
 * or static-wiring branch.
 * Bounds: bounded literal scenario enum; fixture arrays are length ≤3.
 * No constraints or symmetry reductions.
 * Exclusions: ACP JSON-RPC transport, defineAcpAdapter execution, live session
 * lifecycle, actual process liveness probes (`isProcessAlive` now delegates to
 * `createCtx().process.isAlive`, and bound adapters call `ctx.process.isAlive`),
 * and marker/form/frame behavior covered by `session.tla.ts`.
 *
 * @covers packages/adapter-opencode/src/opencode-acp.ts
 */
type Scenario =
  | 'models_option_by_id'
  | 'models_option_by_category'
  | 'models_option_first_match_precedence'
  | 'models_option_skips_nonobjects'
  | 'models_result_nonobject_or_missing'
  | 'models_result_non_array_config_options'
  | 'models_no_model_option'
  | 'models_list_options_non_array'
  | 'models_list_options_valid'
  | 'models_metadata_mapping'
  | 'models_metadata_empty_or_wrong_type'
  | 'models_current_value'
  | 'models_set_params'
  | 'modes_set_params'
  | 'fork_params'
  | 'permission_fields_full'
  | 'permission_fields_nonstring_guards'
  | 'permission_fields_missing_locations'
  | 'permission_fields_first_location'
  | 'permission_modes_mapping'
  | 'wiring_core'
  | 'wiring_attention'
  | 'wiring_models_auth';

let scenario: Scenario = 'models_option_by_id';

export const chooseScenario = (next: Scenario) => {
  scenario = next;
};

// --- mirrored helpers --------------------------------------------------------

const str = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined;

const get = (root: unknown, ...path: Array<string | number>): unknown => {
  let cursor: unknown = root;
  for (const key of path) {
    if (cursor === null || cursor === undefined) return undefined;
    if (typeof key === 'number') {
      if (!Array.isArray(cursor)) return undefined;
      cursor = cursor[key];
    } else {
      if (typeof cursor !== 'object' || Array.isArray(cursor)) return undefined;
      cursor = (cursor as Record<string, unknown>)[key];
    }
  }
  return cursor;
};

const modelConfigOptionMirror = (result: unknown): unknown => {
  const options = get(result, 'configOptions');
  if (!Array.isArray(options)) return undefined;
  for (const opt of options) {
    if (get(opt, 'id') === 'model' || get(opt, 'category') === 'model') return opt;
  }
  return undefined;
};

const modelsSessionListMirror = (result: unknown): unknown[] | undefined => {
  const list = get(modelConfigOptionMirror(result), 'options');
  return Array.isArray(list) ? list : undefined;
};

const modelsSessionIdMirror = (element: unknown): string | undefined => str(get(element, 'value'));

const modelsSessionNameMirror = (element: unknown): string | undefined => str(get(element, 'name'));

const modelsSessionCurrentMirror = (result: unknown): string | undefined =>
  str(get(modelConfigOptionMirror(result), 'currentValue'));

const modelsSetParamsMirror = (
  session: string,
  model: string,
): { sessionId: string; configId: string; value: string } => ({
  sessionId: session,
  configId: 'model',
  value: model,
});

const modesSetParamsMirror = (session: string, mode: string): { sessionId: string; modeId: string } => ({
  sessionId: session,
  modeId: mode,
});

const forkParamsMirror = (session: string, cwd: string): { sessionId: string; cwd: string } => ({
  sessionId: session,
  cwd,
});

interface PermissionFields {
  detail: string | undefined;
  command: string | undefined;
  path: string | undefined;
}

const permissionFieldsMirror = (toolCall: unknown): PermissionFields => ({
  detail: str(get(toolCall, 'title')),
  command: str(get(toolCall, 'rawInput', 'command')),
  path: str(get(toolCall, 'locations', 0, 'path')),
});

const PERMISSION_MODES: Record<string, string> = {
  ask: 'build',
  'accept-edits': 'build',
  plan: 'plan',
  bypass: 'build',
};

const ACP_SPEC_MIRROR = {
  id: 'opencode',
  name: 'OpenCode',
  homepage: 'https://opencode.ai',
  tier: 'T0',
  capabilities: { streaming: true, resume: true, login: true, effort: true, config: true },
  argv: ['opencode', 'acp'],
  probe: { binary: 'opencode', versionArgs: ['--version'] },
  compact: { prompt: '/compact', holdPromptUsage: true, hasMarker: true },
  markers: ['retry', 'background'],
  taskLiveness: { hasPidFromUpdate: true, isAlive: 'isProcessAlive' },
  boundTaskLiveness: { hasPidFromUpdate: true, isAlive: 'ctx.process.isAlive' },
  clientMeta: { childKey: 'opencode/child-session-updates', childValue: true },
  subagents: { method: 'opencode/session/child_update', hasFrame: true },
  elicitations: { hasFormCapability: true, hasAsk: true },
  attention: {
    structured: true,
    kinds: ['permission', 'form'],
    persistence: 'none',
    policyBinding: false,
    onNoAnswer: 'deny',
    hasDetail: true,
    hasCommand: true,
    hasPath: true,
  },
  permissionsModes: PERMISSION_MODES,
  modeLaunchArgs: {
    bypassArgsLength: 0,
    bypassName: 'Bypass',
    bypassDetail: 'Auto-approve all tool permission requests.',
  },
  modesSet: { method: 'session/set_mode' },
  fork: { method: 'session/fork' },
  models: {
    listArgs: ['models'],
    session: { hasList: true, hasId: true, hasName: true, hasCurrent: true },
    setMethod: 'session/set_config_option',
  },
  auth: {
    allowed: ['api-key', 'oauth-personal', 'cloud'],
    orchestratorConsumerOAuth: 'allowed',
    requiresUnmodifiedBinary: true,
  },
  loginArgv: ['opencode', 'auth', 'login'],
  hasNativeSessions: true,
  hasNativeHistory: true,
  hasMcpServers: true,
  hasListCommands: true,
  hasInspectIntegrations: true,
  hasInstallIntegration: true,
};

const oneResult = (option: Record<string, unknown>): Record<string, unknown> => ({
  configOptions: [option],
});

// --- invariants --------------------------------------------------------------

export const acpModelOptionRulesHold = () => {
  if (!scenario.startsWith('models_')) return true;
  if (scenario === 'models_option_by_id') {
    const result = {
      configOptions: [
        { id: 'other', marker: 'skip' },
        {
          id: 'model',
          marker: 'picked',
          options: [{ value: 'm1' }],
          currentValue: 'm1',
        },
      ],
    };
    const selected = modelConfigOptionMirror(result);
    const list = modelsSessionListMirror(result);
    return (
      get(selected, 'marker') === 'picked' &&
      Array.isArray(list) &&
      list.length === 1 &&
      modelsSessionCurrentMirror(result) === 'm1'
    );
  }
  if (scenario === 'models_option_by_category') {
    const result = oneResult({
      id: 'custom',
      category: 'model',
      marker: 'category',
      options: [{ value: 'm2', name: 'M2' }],
    });
    return (
      get(modelConfigOptionMirror(result), 'marker') === 'category' &&
      modelsSessionCurrentMirror(result) === undefined
    );
  }
  if (scenario === 'models_option_first_match_precedence') {
    const result = {
      configOptions: [
        { id: 'x', category: 'model', marker: 'first' },
        { id: 'model', category: 'other', marker: 'second' },
      ],
    };
    return get(modelConfigOptionMirror(result), 'marker') === 'first';
  }
  if (scenario === 'models_option_skips_nonobjects') {
    const result = {
      configOptions: [null, 7, { id: 'model', marker: 'ok' }],
    };
    return get(modelConfigOptionMirror(result), 'marker') === 'ok';
  }
  if (scenario === 'models_result_nonobject_or_missing') {
    return (
      modelConfigOptionMirror(undefined) === undefined &&
      modelConfigOptionMirror(null) === undefined &&
      modelConfigOptionMirror('nope') === undefined &&
      modelConfigOptionMirror({}) === undefined &&
      modelsSessionListMirror(null) === undefined
    );
  }
  if (scenario === 'models_result_non_array_config_options') {
    return modelConfigOptionMirror({ configOptions: 'nope' }) === undefined;
  }
  if (scenario === 'models_no_model_option') {
    const result = { configOptions: [{ id: 'other' }, { category: 'thought' }] };
    return (
      modelConfigOptionMirror(result) === undefined &&
      modelsSessionListMirror(result) === undefined &&
      modelsSessionCurrentMirror(result) === undefined
    );
  }
  if (scenario === 'models_list_options_non_array') {
    const result = oneResult({
      id: 'model',
      options: 'nope',
      currentValue: 'm1',
    });
    return modelsSessionListMirror(result) === undefined && modelsSessionCurrentMirror(result) === 'm1';
  }
  if (scenario === 'models_list_options_valid') {
    const result = oneResult({
      id: 'model',
      options: [
        { value: 'm1', name: 'Model One' },
        { value: 'm2', name: '' },
      ],
    });
    const list = modelsSessionListMirror(result);
    const first = list?.[0];
    return (
      Array.isArray(list) &&
      list.length === 2 &&
      modelsSessionIdMirror(first) === 'm1' &&
      modelsSessionNameMirror(first) === 'Model One' &&
      modelsSessionIdMirror(list[1]) === 'm2' &&
      modelsSessionNameMirror(list[1]) === undefined
    );
  }
  if (scenario === 'models_metadata_mapping') {
    return (
      modelsSessionIdMirror({ value: 'm1', name: 'Model One' }) === 'm1' &&
      modelsSessionNameMirror({ value: 'm1', name: 'Model One' }) === 'Model One' &&
      modelsSessionIdMirror({ value: 'm1', name: 'Model One' }) !== undefined
    );
  }
  if (scenario === 'models_metadata_empty_or_wrong_type') {
    return (
      modelsSessionIdMirror({ value: '', name: 7 }) === undefined &&
      modelsSessionNameMirror({ value: '', name: 7 }) === undefined &&
      modelsSessionIdMirror(null) === undefined &&
      modelsSessionNameMirror('nope') === undefined
    );
  }
  if (scenario === 'models_current_value') {
    const set = oneResult({ id: 'model', currentValue: 'm1' });
    const empty = oneResult({ id: 'model', currentValue: '' });
    const wrong = oneResult({ id: 'model', currentValue: 7 });
    return (
      modelsSessionCurrentMirror(set) === 'm1' &&
      modelsSessionCurrentMirror(empty) === undefined &&
      modelsSessionCurrentMirror(wrong) === undefined
    );
  }
  if (scenario === 'models_set_params') {
    const params = modelsSetParamsMirror('ses_1', 'opencode/model-x');
    return (
      ACP_SPEC_MIRROR.models.setMethod === 'session/set_config_option' &&
      params.sessionId === 'ses_1' &&
      params.configId === 'model' &&
      params.value === 'opencode/model-x'
    );
  }
  return true;
};

export const acpParamsAndPermissionRulesHold = () => {
  if (scenario === 'modes_set_params') {
    const params = modesSetParamsMirror('ses_1', 'plan');
    return (
      ACP_SPEC_MIRROR.modesSet.method === 'session/set_mode' &&
      params.sessionId === 'ses_1' &&
      params.modeId === 'plan'
    );
  }
  if (scenario === 'fork_params') {
    const params = forkParamsMirror('ses_1', '/workspace');
    return (
      ACP_SPEC_MIRROR.fork.method === 'session/fork' &&
      params.sessionId === 'ses_1' &&
      params.cwd === '/workspace'
    );
  }
  if (scenario === 'permission_fields_full') {
    const fields = permissionFieldsMirror({
      title: 'Run shell command',
      rawInput: { command: 'ls -la' },
      locations: [{ path: '/workspace/a.ts' }],
    });
    return (
      fields.detail === 'Run shell command' &&
      fields.command === 'ls -la' &&
      fields.path === '/workspace/a.ts'
    );
  }
  if (scenario === 'permission_fields_nonstring_guards') {
    const fields = permissionFieldsMirror({
      title: 7,
      rawInput: { command: '' },
      locations: [{ path: null }],
    });
    return fields.detail === undefined && fields.command === undefined && fields.path === undefined;
  }
  if (scenario === 'permission_fields_missing_locations') {
    const noLocations = permissionFieldsMirror({
      title: 'Tool',
      rawInput: {
        command: 'echo',
      },
      locations: [],
    });
    const badLocations = permissionFieldsMirror({
      title: 'Tool',
      locations: 'nope',
    });
    return (
      noLocations.detail === 'Tool' &&
      noLocations.command === 'echo' &&
      noLocations.path === undefined &&
      badLocations.path === undefined &&
      badLocations.command === undefined
    );
  }
  if (scenario === 'permission_fields_first_location') {
    const fields = permissionFieldsMirror({
      locations: [{ path: '/workspace/first' }, { path: '/workspace/second' }],
    });
    return fields.path === '/workspace/first' && fields.detail === undefined;
  }
  if (scenario === 'permission_modes_mapping') {
    return (
      PERMISSION_MODES['ask'] === 'build' &&
      PERMISSION_MODES['accept-edits'] === 'build' &&
      PERMISSION_MODES['plan'] === 'plan' &&
      PERMISSION_MODES['bypass'] === 'build'
    );
  }
  return true;
};

export const acpSpecWiringRulesHold = () => {
  if (scenario !== 'wiring_core' && scenario !== 'wiring_attention' && scenario !== 'wiring_models_auth') {
    return true;
  }
  if (scenario === 'wiring_core') {
    const spec = ACP_SPEC_MIRROR;
    return (
      spec.id === 'opencode' &&
      spec.name === 'OpenCode' &&
      spec.homepage === 'https://opencode.ai' &&
      spec.tier === 'T0' &&
      spec.capabilities.streaming &&
      spec.capabilities.resume &&
      spec.capabilities.login &&
      spec.capabilities.effort &&
      spec.capabilities.config &&
      spec.argv.length === 2 &&
      spec.argv[0] === 'opencode' &&
      spec.argv[1] === 'acp' &&
      spec.probe.binary === 'opencode' &&
      spec.probe.versionArgs.length === 1 &&
      spec.probe.versionArgs[0] === '--version' &&
      spec.compact.prompt === '/compact' &&
      spec.compact.holdPromptUsage &&
      spec.compact.hasMarker &&
      spec.markers.length === 2 &&
      spec.markers[0] === 'retry' &&
      spec.markers[1] === 'background' &&
      spec.taskLiveness.hasPidFromUpdate &&
      spec.taskLiveness.isAlive === 'isProcessAlive' &&
      spec.boundTaskLiveness.hasPidFromUpdate &&
      spec.boundTaskLiveness.isAlive === 'ctx.process.isAlive' &&
      spec.clientMeta.childKey === 'opencode/child-session-updates' &&
      spec.clientMeta.childValue &&
      spec.subagents.method === 'opencode/session/child_update' &&
      spec.subagents.hasFrame &&
      spec.elicitations.hasFormCapability &&
      spec.elicitations.hasAsk
    );
  }
  if (scenario === 'wiring_attention') {
    const attention = ACP_SPEC_MIRROR.attention;
    return (
      attention.structured &&
      attention.kinds.length === 2 &&
      attention.kinds[0] === 'permission' &&
      attention.kinds[1] === 'form' &&
      attention.persistence === 'none' &&
      !attention.policyBinding &&
      attention.onNoAnswer === 'deny' &&
      attention.hasDetail &&
      attention.hasCommand &&
      attention.hasPath &&
      ACP_SPEC_MIRROR.permissionsModes['ask'] === 'build' &&
      ACP_SPEC_MIRROR.permissionsModes['accept-edits'] === 'build' &&
      ACP_SPEC_MIRROR.permissionsModes['plan'] === 'plan' &&
      ACP_SPEC_MIRROR.permissionsModes['bypass'] === 'build' &&
      ACP_SPEC_MIRROR.modeLaunchArgs.bypassArgsLength === 0 &&
      ACP_SPEC_MIRROR.modeLaunchArgs.bypassName === 'Bypass' &&
      ACP_SPEC_MIRROR.modeLaunchArgs.bypassDetail === 'Auto-approve all tool permission requests.'
    );
  }
  const spec = ACP_SPEC_MIRROR;
  return (
    spec.modesSet.method === 'session/set_mode' &&
    spec.fork.method === 'session/fork' &&
    spec.models.listArgs.length === 1 &&
    spec.models.listArgs[0] === 'models' &&
    spec.models.session.hasList &&
    spec.models.session.hasId &&
    spec.models.session.hasName &&
    spec.models.session.hasCurrent &&
    spec.models.setMethod === 'session/set_config_option' &&
    spec.auth.allowed.length === 3 &&
    spec.auth.allowed[0] === 'api-key' &&
    spec.auth.allowed[1] === 'oauth-personal' &&
    spec.auth.allowed[2] === 'cloud' &&
    spec.auth.orchestratorConsumerOAuth === 'allowed' &&
    spec.auth.requiresUnmodifiedBinary &&
    spec.loginArgv.length === 3 &&
    spec.loginArgv[0] === 'opencode' &&
    spec.loginArgv[1] === 'auth' &&
    spec.loginArgv[2] === 'login' &&
    spec.hasNativeSessions &&
    spec.hasNativeHistory &&
    spec.hasMcpServers &&
    spec.hasListCommands &&
    spec.hasInspectIntegrations &&
    spec.hasInstallIntegration
  );
};
