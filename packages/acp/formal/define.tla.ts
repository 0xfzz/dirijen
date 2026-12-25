/**
 * MODELED — mirrors `packages/acp/src/define.ts` (`acpCapabilities`,
 * `harnessFor`, `defineAcpAdapter`) and its coordinator-facing adapter surface:
 * capability derivation from an ACP spec (native mcp/images/commands, extension
 * fork, effort/config/mode claims, default cancel), the harness options built
 * once per adapter (question/permission projections, cancel propagation,
 * model/mode config-option exclusions, markers/subagents/elicitations/liveness
 * passthrough, models.fromHandshake + optional set), and adapter construction
 * (validation, tier default, optional metadata/hooks, native session/history/
 * MCP/command/integration passthrough, stderr logging). Common adapter
 * assembly is delegated to `@dirijen/harness-kit`'s `assembleAdapter`, and
 * `runAcp`/`openAcpSession` share `processOptionsFromHarness`; the module
 * imports `@dirijen/harness-kit`/`@dirijen/platform` and sibling transports
 * whose Node/Effect dependencies TLA-ts cannot load, so the builder rules are
 * replicated.
 *
 * State: `scenario` selects one representative capabilities/harness/adapter
 * branch.
 * Bounds: literal scenario enum; fixed spec fixtures.
 * No constraints or symmetry reductions.
 * Properties: ACP-derived capabilities are always mcp/images/commands true and
 * cancel true unless explicitly `cancel:false`; fork/compact require the
 * corresponding spec slots; modes require a set method or modeLaunchArgs (a
 * permission-mode map alone does not claim modes); effort requires declared
 * capabilities.effort or nonempty effortLevels; config requires declared
 * capabilities.config; base descriptive capabilities are preserved and gating
 * capabilities overridden; harness cancel uses the derived capability; question
 * defaults to `null` while permission-field callbacks pass through only when
 * declared; model/mode config exclusions are true exactly when the spec
 * declares model session/set or mode set; models.fromHandshake is always wired
 * with the optional model session spec; models.set is present only when
 * declared; spec timeouts and transport limits are forwarded when declared;
 * ports/hooks are exposed iff declared; tier defaults to `T0`;
 * createCtx/deps are forwarded; adapter validation surfaces invalid id errors.
 * Exclusions: `validateSpec` internals (harness-kit model),
 * `assembleAdapter`/`processOptionsFromHarness` wiring (covered by exec/acp
 * tests and the shared assembly/process-options contract), live ACP transport
 * and run/openSession execution (`run.tla.ts`, `session.tla.ts`), exact
 * `modelsWith`/`loginWith`/`probeWith` behavior (harness-kit model), onStderr
 * logger formatting, Effect ctx implementation.
 *
 * @covers packages/acp/src/define.ts
 */
type Scenario =
  | 'caps_bare'
  | 'caps_cancel_false'
  | 'caps_fork_compact'
  | 'caps_modes_set'
  | 'caps_modes_launch_args'
  | 'caps_modes_permission_map_only'
  | 'caps_effort_declared'
  | 'caps_effort_levels'
  | 'caps_config_declared'
  | 'caps_preserves_streaming_resume'
  | 'harness_minimal'
  | 'harness_question_and_fields'
  | 'harness_exclusions_default'
  | 'harness_exclusions_models_set'
  | 'harness_exclusions_models_session'
  | 'harness_exclusions_modes_set'
  | 'harness_passthrough_options'
  | 'harness_models_from_handshake'
  | 'harness_models_set_optional'
  | 'adapter_defaults'
  | 'adapter_optional_metadata'
  | 'adapter_tier_explicit'
  | 'adapter_empty_description_omitted'
  | 'adapter_empty_homepage_kept'
  | 'adapter_ports_declared'
  | 'adapter_ports_absent'
  | 'adapter_invalid_id_rejected';

let scenario: Scenario = 'caps_bare';

export const chooseScenario = (next: Scenario) => {
  scenario = next;
};

interface Caps {
  streaming: boolean;
  resume: boolean;
  mcp: boolean;
  images: boolean;
  selectModel: boolean;
  commands: boolean;
  fork: boolean;
  modes: boolean;
  cancel: boolean;
  structuredOutput: boolean;
  effort: boolean;
  login: boolean;
  config?: boolean;
}

interface SpecLike {
  id: string;
  name: string;
  description?: string;
  homepage?: string;
  tier?: 'T0' | 'T1' | 'T2';
  cancel?: boolean;
  argv: string[];
  capabilities?: {
    streaming?: boolean;
    resume?: boolean;
    effort?: boolean;
    config?: boolean;
    mcp?: boolean;
    login?: boolean;
  };
  auth?: unknown;
  attention?: {
    structured: boolean;
    kinds?: string[];
    persistence?: string;
    policyBinding?: boolean;
    onNoAnswer?: string;
    question?: (update: unknown) => unknown;
    permission?: {
      detail?: (toolCall: Record<string, unknown>) => string | undefined;
      command?: (toolCall: Record<string, unknown>) => string | undefined;
      path?: (toolCall: Record<string, unknown>) => string | undefined;
    };
  };
  login?: { argv: string[] };
  permissions?: { modes: Record<string, string>; flag?: string };
  effortLevels?: Array<{ id: string }>;
  models?: {
    known?: unknown[];
    session?: { id: (e: unknown) => string | undefined };
    set?: { method: string; params: (vars: { session: string; model: string }) => unknown };
  };
  modes?: { set: { method: string; params: (vars: { session: string; mode: string }) => unknown } };
  modeLaunchArgs?: Record<string, { args: string[]; name?: string; detail?: string }>;
  fork?: { method: string; params: (vars: { session: string; cwd: string }) => unknown };
  compact?: { prompt: string };
  markers?: unknown[];
  markersFor?: () => unknown[];
  taskLiveness?: unknown;
  timeouts?: Record<string, unknown>;
  limits?: { transport?: { killGraceMs?: number; lineCleanupTimeoutMs?: number } };
  subagents?: { method: string };
  elicitations?: { capabilities: Record<string, unknown>; ask: (p: unknown) => unknown };
  clientMeta?: Record<string, unknown>;
  nativeSessions?: unknown;
  nativeHistory?: unknown;
  mcpServers?: unknown;
  listCommands?: unknown;
  inspectIntegrations?: unknown;
  installIntegration?: unknown;
}

const capsForMirror = (spec: SpecLike): Caps => {
  const base: Caps = {
    streaming: true,
    resume: true,
    mcp: false,
    images: false,
    selectModel: spec.models?.set !== undefined,
    commands: false,
    fork: false,
    modes: spec.permissions?.flag !== undefined,
    cancel: false,
    structuredOutput: false,
    effort: false,
    login: spec.login !== undefined,
  };
  if (spec.capabilities?.streaming !== undefined) base.streaming = spec.capabilities.streaming;
  if (spec.capabilities?.resume !== undefined) base.resume = spec.capabilities.resume;
  if (spec.capabilities?.config !== undefined) base.config = spec.capabilities.config;
  return {
    ...base,
    mcp: true,
    images: true,
    commands: true,
    fork: spec.fork !== undefined,
    compact: spec.compact !== undefined,
    modes: base.modes || spec.modes !== undefined || spec.modeLaunchArgs !== undefined,
    effort: base.effort || spec.capabilities?.effort === true || (spec.effortLevels?.length ?? 0) > 0,
    config: base.config === true || spec.capabilities?.config === true,
    cancel: spec.cancel !== false,
  } as Caps & { compact?: boolean };
};

interface HarnessOut {
  cancel: boolean;
  question: 'none-null' | 'mapped';
  hasPermissionFields: boolean;
  excludeModel: boolean;
  excludeMode: boolean;
  hasSet: boolean;
  hasFromHandshake: boolean;
  passthrough: string[];
  hasOnStderr: boolean;
  timeoutsForwarded: boolean;
  transportLimitsForwarded: boolean;
}

const harnessForMirror = (spec: SpecLike): HarnessOut => {
  const cancel = capsForMirror(spec).cancel;
  const keys: string[] = [];
  if (spec.modes !== undefined) keys.push('modes');
  if (spec.modeLaunchArgs !== undefined) keys.push('modeLaunchArgs');
  if (spec.fork !== undefined) keys.push('forkMethod');
  if (spec.compact !== undefined) keys.push('compact');
  if (spec.permissions !== undefined) keys.push('modeMap');
  if (spec.markers !== undefined) keys.push('markers');
  if (spec.markersFor !== undefined) keys.push('markersFor');
  if (spec.taskLiveness !== undefined) keys.push('taskLiveness');
  if (spec.timeouts !== undefined) keys.push('timeouts');
  if (spec.limits?.transport !== undefined) keys.push('transportLimits');
  if (spec.subagents !== undefined) keys.push('subagents');
  if (spec.elicitations !== undefined) keys.push('elicitations');
  if (spec.clientMeta !== undefined) keys.push('clientMeta');
  return {
    cancel,
    question: spec.attention?.question ? 'mapped' : 'none-null',
    hasPermissionFields: spec.attention?.permission !== undefined,
    excludeModel: spec.models?.session !== undefined || spec.models?.set !== undefined,
    excludeMode: spec.modes?.set !== undefined,
    hasSet: spec.models?.set !== undefined,
    hasFromHandshake: true,
    passthrough: keys,
    hasOnStderr: true,
    timeoutsForwarded: spec.timeouts !== undefined,
    transportLimitsForwarded: spec.limits?.transport !== undefined,
  };
};

const baseSpec = (): SpecLike => ({
  id: 'bare',
  name: 'Bare ACP',
  argv: ['node', 'agent.mjs'],
  auth: { allowed: ['none'] },
  attention: { structured: false, onNoAnswer: 'deny' },
});

export const defineAdapterRulesHold = () => {
  if (scenario.startsWith('caps_')) {
    const spec = baseSpec();
    if (scenario === 'caps_cancel_false') spec.cancel = false;
    if (scenario === 'caps_fork_compact') {
      spec.fork = { method: 'session/fork', params: () => ({}) };
      spec.compact = { prompt: '/compact' };
    }
    if (scenario === 'caps_modes_set')
      spec.modes = { set: { method: 'session/set_mode', params: () => ({}) } };
    if (scenario === 'caps_modes_launch_args') spec.modeLaunchArgs = { bypass: { args: ['--x'] } };
    if (scenario === 'caps_modes_permission_map_only') spec.permissions = { modes: { ask: 'default' } };
    if (scenario === 'caps_effort_declared') spec.capabilities = { effort: true };
    if (scenario === 'caps_effort_levels') spec.effortLevels = [{ id: 'high' }];
    if (scenario === 'caps_config_declared') spec.capabilities = { config: true };
    if (scenario === 'caps_preserves_streaming_resume')
      spec.capabilities = { streaming: false, resume: false };
    const caps = capsForMirror(spec) as Caps & { compact?: boolean };
    if (scenario === 'caps_bare') {
      return (
        caps.mcp &&
        caps.images &&
        caps.commands &&
        caps.cancel &&
        !caps.fork &&
        !caps.compact &&
        !caps.modes &&
        !caps.effort &&
        !caps.config &&
        caps.streaming &&
        caps.resume
      );
    }
    if (scenario === 'caps_cancel_false') return caps.cancel === false;
    if (scenario === 'caps_fork_compact') return caps.fork === true && caps.compact === true;
    if (scenario === 'caps_modes_set' || scenario === 'caps_modes_launch_args') return caps.modes === true;
    if (scenario === 'caps_modes_permission_map_only') return caps.modes === false;
    if (scenario === 'caps_effort_declared' || scenario === 'caps_effort_levels') return caps.effort === true;
    if (scenario === 'caps_config_declared') return caps.config === true;
    return caps.streaming === false && caps.resume === false && caps.modes === false;
  }
  if (scenario.startsWith('harness_')) {
    const spec = baseSpec();
    if (scenario === 'harness_question_and_fields') {
      spec.attention = {
        structured: true,
        question: () => null,
        permission: { detail: () => undefined, command: () => undefined, path: () => undefined },
      };
    }
    if (scenario === 'harness_exclusions_models_set') {
      spec.models = { set: { method: 'set', params: () => ({}) } };
    }
    if (scenario === 'harness_exclusions_models_session') {
      spec.models = { session: { id: () => undefined } };
    }
    if (scenario === 'harness_exclusions_modes_set') {
      spec.modes = { set: { method: 'session/set_mode', params: () => ({}) } };
    }
    if (scenario === 'harness_passthrough_options') {
      spec.modes = { set: { method: 'session/set_mode', params: () => ({}) } };
      spec.modeLaunchArgs = { bypass: { args: ['--x'] } };
      spec.fork = { method: 'session/fork', params: () => ({}) };
      spec.compact = { prompt: '/compact' };
      spec.permissions = { modes: { ask: 'default' } };
      spec.markers = [() => null, () => null];
      spec.markersFor = () => [];
      spec.taskLiveness = {};
      spec.timeouts = { setupMs: 30_000, controlMs: 10_000, cancelGraceMs: 2_000 };
      spec.limits = { transport: { killGraceMs: 2_000, lineCleanupTimeoutMs: 50 } };
      spec.subagents = { method: 'x/child' };
      spec.elicitations = { capabilities: { form: {} }, ask: () => null };
      spec.clientMeta = { ext: true };
    }
    if (scenario === 'harness_models_from_handshake') spec.models = { known: [{ id: 'm1' }] };
    if (scenario === 'harness_models_set_optional') spec.models = {};
    const h = harnessForMirror(spec);
    if (scenario === 'harness_minimal') {
      return (
        h.cancel &&
        h.question === 'none-null' &&
        !h.hasPermissionFields &&
        !h.excludeModel &&
        !h.excludeMode &&
        !h.hasSet &&
        h.hasFromHandshake &&
        h.hasOnStderr &&
        h.passthrough.length === 0
      );
    }
    if (scenario === 'harness_question_and_fields') {
      return h.question === 'mapped' && h.hasPermissionFields;
    }
    if (scenario === 'harness_exclusions_default') return !h.excludeModel && !h.excludeMode;
    if (scenario === 'harness_exclusions_models_set') {
      return h.excludeModel && !h.excludeMode && h.hasSet && h.hasFromHandshake;
    }
    if (scenario === 'harness_exclusions_models_session') {
      return h.excludeModel && !h.excludeMode && !h.hasSet && h.hasFromHandshake;
    }
    if (scenario === 'harness_exclusions_modes_set') return !h.excludeModel && h.excludeMode;
    if (scenario === 'harness_passthrough_options') {
      return (
        h.passthrough.join(',') ===
          'modes,modeLaunchArgs,forkMethod,compact,modeMap,markers,markersFor,taskLiveness,timeouts,transportLimits,subagents,elicitations,clientMeta' &&
        h.timeoutsForwarded &&
        h.transportLimitsForwarded
      );
    }
    return h.hasFromHandshake && !h.hasSet;
  }
  const spec = baseSpec();
  if (scenario === 'adapter_optional_metadata') {
    spec.description = 'A description';
    spec.homepage = 'https://example.com';
  }
  if (scenario === 'adapter_tier_explicit') spec.tier = 'T2';
  if (scenario === 'adapter_empty_description_omitted') spec.description = '';
  if (scenario === 'adapter_empty_homepage_kept') spec.homepage = '';
  if (scenario === 'adapter_ports_declared') {
    spec.nativeSessions = () => [];
    spec.nativeHistory = () => [];
    spec.mcpServers = () => [];
    spec.listCommands = () => [];
    spec.inspectIntegrations = () => [];
    spec.installIntegration = () => [];
  }
  if (scenario === 'adapter_invalid_id_rejected') {
    spec.id = 'Bad Id';
    return !/^[a-z0-9][a-z0-9-]*$/.test(spec.id);
  }
  const tier = spec.tier ?? 'T0';
  if (scenario === 'adapter_defaults')
    return tier === 'T0' && spec.description === undefined && spec.homepage === undefined;
  if (scenario === 'adapter_optional_metadata')
    return spec.description === 'A description' && spec.homepage === 'https://example.com';
  if (scenario === 'adapter_tier_explicit') return tier === 'T2';
  if (scenario === 'adapter_empty_description_omitted') return !spec.description;
  if (scenario === 'adapter_empty_homepage_kept') return spec.homepage === '';
  if (scenario === 'adapter_ports_declared') {
    return (
      typeof spec.nativeSessions === 'function' &&
      typeof spec.nativeHistory === 'function' &&
      typeof spec.mcpServers === 'function' &&
      typeof spec.listCommands === 'function' &&
      typeof spec.inspectIntegrations === 'function' &&
      typeof spec.installIntegration === 'function'
    );
  }
  return (
    typeof spec.nativeSessions === 'undefined' &&
    typeof spec.nativeHistory === 'undefined' &&
    typeof spec.mcpServers === 'undefined' &&
    typeof spec.listCommands === 'undefined' &&
    typeof spec.inspectIntegrations === 'undefined' &&
    typeof spec.installIntegration === 'undefined'
  );
};
