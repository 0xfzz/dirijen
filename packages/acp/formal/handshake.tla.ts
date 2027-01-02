/**
 * MODELED — mirrors the ACP session setup rules in
 * `packages/acp/src/transport/handshake.ts` (`establishSessionEffect`,
 * `openSession`, `applyModel`, `applyEffort`, `applyMode`,
 * `assertMcpTransports`, `launchArgsForMode`, `negotiatedCapabilities`) plus
 * the shared protocol helpers it uses (`adoptedConfigOptions`,
 * `thoughtOptionOffers`, `createConfigAdoption`, `replyErrorMessage`). The
 * production module imports `@dirijen/harness-kit`
 * (and transitively `@dirijen/platform` -> `node:readline`) plus Effect, which
 * TLA-ts cannot load, so the fixed call order and gates are reproduced here.
 *
 * State: `caseId` selects one representative handshake configuration; `stage`
 * is the fixed progression `configured -> initialized -> mcp_checked ->
 * opened -> model_done -> effort_done -> established`; `failed`,
 * `failureStage`, `failureCode`, `initializeCalled`, `lifecycleKind`,
 * `modelCalled`, `modelReply`, `thoughtAvailable`, `staleThoughtDropped`,
 * `effortGateOpen`, `effortCalled`, `effortUnsupported`, `modeCalled` record
 * the RPC calls and gate outcomes.
 * Bounds: 28 representative configurations over fork/resume/capabilities,
 * MCP server transports, model/effort/mode request gates, launch-flag modes
 * and one full sequence; model/effort/mode RPC replies have ok/error variants.
 * No constraints or symmetry reductions.
 * Exclusions: wire I/O, JSON-RPC client, resume error classification
 * (`classifyResumeError` in `@dirijen/harness-kit`), `modeMap` identity vs
 * mapped value (offeredMatch is an input), config adoption after the effort
 * reply, `sessionStartedEvent`/`initialSessionEvents` shaping, `models.set` /
 * `modes.set` / `forkMethod` parameter builders, `establishSession` Exit/Cause
 * unwrapping, and `resolveAcpArgv` / `sameLaunchArgs` pure helpers.
 */
import { TLA } from 'tla-ts';

type Stage =
  | 'unset'
  | 'configured'
  | 'initialized'
  | 'mcp_checked'
  | 'opened'
  | 'model_done'
  | 'effort_done'
  | 'established';
type FailureStage = 'none' | 'initialize' | 'open' | 'fork' | 'resume' | 'model' | 'effort' | 'mode';
type FailureCode =
  'none' | 'ADAPTER_FAILED' | 'ADAPTER_INVALID' | 'INVALID_STATE' | 'MODEL_UNSUPPORTED' | 'MODEL_REJECTED';
type LifecycleKind = 'none' | 'fork' | 'resume' | 'load' | 'new';
type ModelReply = 'none' | 'with_options' | 'no_options' | 'error';
type EffortLevel = 'no_choices' | 'empty_choices' | 'includes' | 'excludes';
type McpKind = 'none' | 'stdio' | 'http' | 'sse';

interface HandshakeConfig {
  fork: boolean;
  resume: boolean;
  forkMethod: boolean;
  canResume: boolean;
  loadSession: boolean;
  mcp: McpKind;
  mcpHttp: boolean;
  mcpSse: boolean;
  sessionIdEmpty: boolean;
  modelRequested: boolean;
  modelSet: boolean;
  initialThought: boolean;
  refreshedThought: boolean;
  effortRequested: boolean;
  effortLevel: EffortLevel;
  modeRequested: boolean;
  launchArgs: boolean;
  modeSet: boolean;
  modeOfferedOk: boolean;
}

type HandshakeCase =
  | 'new_basic'
  | 'mcp_stdio_ok'
  | 'mcp_http_ok'
  | 'mcp_http_unsupported'
  | 'mcp_sse_ok'
  | 'mcp_sse_unsupported'
  | 'fork_and_resume'
  | 'fork_without_method'
  | 'fork_with_method'
  | 'resume_prefers_resume'
  | 'resume_falls_back_load'
  | 'resume_no_capability'
  | 'new_session_empty_id'
  | 'model_without_setter'
  | 'model_switch_with_fresh_thought'
  | 'model_switch_without_refresh'
  | 'effort_without_thought'
  | 'effort_level_excluded'
  | 'effort_no_choices_advertised'
  | 'effort_empty_choices_advertised'
  | 'mode_without_setter'
  | 'mode_launch_args_skips'
  | 'mode_launch_args_skips_validation'
  | 'mode_mapped_offered'
  | 'mode_not_offered'
  | 'mode_offered_empty_accepts'
  | 'full_resume_model_effort_mode'
  | 'full_fork_model_mode';

let caseId: HandshakeCase | 'unset' = 'unset';
let stage: Stage = 'unset';
let failed = false;
let failureStage: FailureStage = 'none';
let failureCode: FailureCode = 'none';
let initializeCalled = false;
let lifecycleKind: LifecycleKind = 'none';
let modelCalled = false;
let modelReply: ModelReply = 'none';
let thoughtAvailable = false;
let staleThoughtDropped = false;
let effortGateOpen = false;
let effortCalled = false;
let effortUnsupported = false;
let modeCalled = false;

const baseConfig = (): HandshakeConfig => ({
  fork: false,
  resume: false,
  forkMethod: false,
  canResume: false,
  loadSession: false,
  mcp: 'none',
  mcpHttp: false,
  mcpSse: false,
  sessionIdEmpty: false,
  modelRequested: false,
  modelSet: false,
  initialThought: false,
  refreshedThought: false,
  effortRequested: false,
  effortLevel: 'includes',
  modeRequested: false,
  launchArgs: false,
  modeSet: false,
  modeOfferedOk: true,
});

const configOf = (id: HandshakeCase): HandshakeConfig => {
  const config = baseConfig();
  if (id === 'mcp_stdio_ok') {
    config.mcp = 'stdio';
  } else if (id === 'mcp_http_ok') {
    config.mcp = 'http';
    config.mcpHttp = true;
  } else if (id === 'mcp_http_unsupported') {
    config.mcp = 'http';
  } else if (id === 'mcp_sse_ok') {
    config.mcp = 'sse';
    config.mcpSse = true;
  } else if (id === 'mcp_sse_unsupported') {
    config.mcp = 'sse';
  } else if (id === 'fork_and_resume') {
    config.fork = true;
    config.resume = true;
    config.forkMethod = true;
    config.canResume = true;
  } else if (id === 'fork_without_method') {
    config.fork = true;
  } else if (id === 'fork_with_method') {
    config.fork = true;
    config.forkMethod = true;
  } else if (id === 'resume_prefers_resume') {
    config.resume = true;
    config.canResume = true;
    config.loadSession = true;
  } else if (id === 'resume_falls_back_load') {
    config.resume = true;
    config.loadSession = true;
  } else if (id === 'resume_no_capability') {
    config.resume = true;
  } else if (id === 'new_session_empty_id') {
    config.sessionIdEmpty = true;
  } else if (id === 'model_without_setter') {
    config.modelRequested = true;
    config.initialThought = true;
    config.effortRequested = true;
    config.modeRequested = true;
    config.modeSet = true;
  } else if (id === 'model_switch_with_fresh_thought') {
    config.modelRequested = true;
    config.modelSet = true;
    config.initialThought = true;
    config.refreshedThought = true;
    config.effortRequested = true;
  } else if (id === 'model_switch_without_refresh') {
    config.modelRequested = true;
    config.modelSet = true;
    config.initialThought = true;
    config.refreshedThought = false;
    config.effortRequested = true;
  } else if (id === 'effort_without_thought') {
    config.effortRequested = true;
  } else if (id === 'effort_level_excluded') {
    config.initialThought = true;
    config.effortRequested = true;
    config.effortLevel = 'excludes';
  } else if (id === 'effort_no_choices_advertised') {
    config.initialThought = true;
    config.effortRequested = true;
    config.effortLevel = 'no_choices';
  } else if (id === 'effort_empty_choices_advertised') {
    config.initialThought = true;
    config.effortRequested = true;
    config.effortLevel = 'empty_choices';
  } else if (id === 'mode_without_setter') {
    config.modeRequested = true;
  } else if (id === 'mode_launch_args_skips') {
    config.modeRequested = true;
    config.launchArgs = true;
  } else if (id === 'mode_launch_args_skips_validation') {
    config.modeRequested = true;
    config.launchArgs = true;
    config.modeSet = true;
    config.modeOfferedOk = false;
  } else if (id === 'mode_mapped_offered') {
    config.modeRequested = true;
    config.modeSet = true;
  } else if (id === 'mode_not_offered') {
    config.modeRequested = true;
    config.modeSet = true;
    config.modeOfferedOk = false;
  } else if (id === 'mode_offered_empty_accepts') {
    config.modeRequested = true;
    config.modeSet = true;
  } else if (id === 'full_resume_model_effort_mode') {
    config.resume = true;
    config.canResume = true;
    config.loadSession = true;
    config.modelRequested = true;
    config.modelSet = true;
    config.initialThought = true;
    config.refreshedThought = true;
    config.effortRequested = true;
    config.modeRequested = true;
    config.modeSet = true;
  } else if (id === 'full_fork_model_mode') {
    config.fork = true;
    config.forkMethod = true;
    config.modelRequested = true;
    config.modelSet = true;
    config.refreshedThought = true;
    config.modeRequested = true;
    config.modeSet = true;
  }
  return config;
};

const currentConfig = (): HandshakeConfig => (caseId === 'unset' ? baseConfig() : configOf(caseId));

const mcpUnsupported = (config: HandshakeConfig): boolean => {
  if (config.mcp === 'http') return !config.mcpHttp;
  if (config.mcp === 'sse') return !config.mcpSse;
  return false;
};

const stageRank = (value: Stage): number => {
  if (value === 'unset') return 0;
  if (value === 'configured') return 1;
  if (value === 'initialized') return 2;
  if (value === 'mcp_checked') return 3;
  if (value === 'opened') return 4;
  if (value === 'model_done') return 5;
  if (value === 'effort_done') return 6;
  return 7;
};

const openSucceeded = (): boolean => stageRank(stage) >= 4;

const openStepDone = (): boolean =>
  stageRank(stage) >= 4 ||
  (failed &&
    (failureStage === 'open' ||
      failureStage === 'fork' ||
      failureStage === 'resume' ||
      failureStage === 'model' ||
      failureStage === 'effort' ||
      failureStage === 'mode'));

const mcpStepDone = (): boolean =>
  stageRank(stage) >= 3 || (failed && failureStage === 'initialize' && stageRank(stage) >= 2);

const modelStepDone = (): boolean => stageRank(stage) >= 5 || (failed && failureStage === 'model');

const effortStepDone = (): boolean => stageRank(stage) >= 6 || (failed && failureStage === 'effort');

const modeStepDone = (): boolean => stage === 'established' || (failed && failureStage === 'mode');

export const chooseCase = (next: HandshakeCase) => {
  if (!(stage === 'unset' || stage === 'established' || failed)) return;
  const config = configOf(next);
  caseId = next;
  stage = 'configured';
  failed = false;
  failureStage = 'none';
  failureCode = 'none';
  initializeCalled = false;
  lifecycleKind = 'none';
  modelCalled = false;
  modelReply = 'none';
  thoughtAvailable = config.initialThought;
  staleThoughtDropped = false;
  effortGateOpen = false;
  effortCalled = false;
  effortUnsupported = false;
  modeCalled = false;
};

export const runInitialize = (rpcOk: boolean) => {
  if (failed || stage !== 'configured') return;
  initializeCalled = true;
  if (!rpcOk) {
    failed = true;
    failureStage = 'initialize';
    failureCode = 'ADAPTER_FAILED';
    return;
  }
  stage = 'initialized';
};

export const checkMcpCapabilities = () => {
  if (failed || stage !== 'initialized') return;
  if (mcpUnsupported(currentConfig())) {
    failed = true;
    failureStage = 'initialize';
    failureCode = 'ADAPTER_FAILED';
    return;
  }
  stage = 'mcp_checked';
};

export const openSessionStep = () => {
  if (failed || stage !== 'mcp_checked') return;
  const config = currentConfig();
  if (config.fork && config.resume) {
    failed = true;
    failureStage = 'fork';
    failureCode = 'ADAPTER_INVALID';
    return;
  }
  if (config.fork) {
    if (!config.forkMethod) {
      failed = true;
      failureStage = 'fork';
      failureCode = 'ADAPTER_INVALID';
      return;
    }
    lifecycleKind = 'fork';
    stage = 'opened';
    return;
  }
  if (config.resume) {
    if (config.canResume) {
      lifecycleKind = 'resume';
    } else if (config.loadSession) {
      lifecycleKind = 'load';
    } else {
      failed = true;
      failureStage = 'resume';
      failureCode = 'ADAPTER_FAILED';
      return;
    }
    stage = 'opened';
    return;
  }
  lifecycleKind = 'new';
  if (config.sessionIdEmpty) {
    failed = true;
    failureStage = 'open';
    failureCode = 'ADAPTER_FAILED';
    return;
  }
  stage = 'opened';
};

export const runModel = (reply: 'with_options' | 'no_options' | 'error') => {
  if (failed || stage !== 'opened') return;
  const config = currentConfig();
  if (!config.modelRequested) {
    stage = 'model_done';
    return;
  }
  if (!config.modelSet) {
    failed = true;
    failureStage = 'model';
    failureCode = 'MODEL_UNSUPPORTED';
    return;
  }
  modelCalled = true;
  if (reply === 'error') {
    modelReply = 'error';
    failed = true;
    failureStage = 'model';
    failureCode = 'MODEL_REJECTED';
    return;
  }
  if (reply === 'with_options') {
    modelReply = 'with_options';
    thoughtAvailable = config.refreshedThought;
    staleThoughtDropped = false;
    stage = 'model_done';
    return;
  }
  modelReply = 'no_options';
  thoughtAvailable = false;
  staleThoughtDropped = true;
  stage = 'model_done';
};

export const runEffort = (rpcOk: boolean) => {
  if (failed || stage !== 'model_done') return;
  const config = currentConfig();
  effortGateOpen = false;
  if (!config.effortRequested) {
    effortUnsupported = false;
    stage = 'effort_done';
    return;
  }
  const gate = thoughtAvailable && config.effortLevel !== 'excludes';
  if (!gate) {
    effortUnsupported = true;
    stage = 'effort_done';
    return;
  }
  effortGateOpen = true;
  effortCalled = true;
  if (!rpcOk) {
    failed = true;
    failureStage = 'effort';
    failureCode = 'ADAPTER_FAILED';
    return;
  }
  effortUnsupported = false;
  stage = 'effort_done';
};

export const runMode = (rpcOk: boolean) => {
  if (failed || stage !== 'effort_done') return;
  const config = currentConfig();
  if (!config.modeRequested) {
    stage = 'established';
    return;
  }
  if (config.launchArgs) {
    stage = 'established';
    return;
  }
  if (!config.modeSet) {
    failed = true;
    failureStage = 'mode';
    failureCode = 'ADAPTER_INVALID';
    return;
  }
  if (!config.modeOfferedOk) {
    failed = true;
    failureStage = 'mode';
    failureCode = 'INVALID_STATE';
    return;
  }
  modeCalled = true;
  if (!rpcOk) {
    failed = true;
    failureStage = 'mode';
    failureCode = 'ADAPTER_FAILED';
    return;
  }
  stage = 'established';
};

export const failedMatchesFailureRecord = () =>
  failed
    ? failureStage !== 'none' && failureCode !== 'none'
    : failureStage === 'none' && failureCode === 'none';

export const failureRecordIsConsistent = () => {
  if (failureStage === 'initialize' || failureStage === 'open' || failureStage === 'resume') {
    return failureCode === 'ADAPTER_FAILED';
  }
  if (failureStage === 'fork') return failureCode === 'ADAPTER_INVALID';
  if (failureStage === 'model') {
    return failureCode === 'MODEL_UNSUPPORTED' || failureCode === 'MODEL_REJECTED';
  }
  if (failureStage === 'effort') return failureCode === 'ADAPTER_FAILED';
  if (failureStage === 'mode') {
    return (
      failureCode === 'ADAPTER_FAILED' || failureCode === 'ADAPTER_INVALID' || failureCode === 'INVALID_STATE'
    );
  }
  return failureCode === 'none';
};

export const establishedOnlyWhenNotFailed = () => stage !== 'established' || !failed;

export const caseAndStageResetTogether = () => (caseId === 'unset') === (stage === 'unset');

export const initializeRecordedBeforeLaterWork = () => {
  if (stageRank(stage) >= 2 || failureStage === 'initialize') return initializeCalled;
  return true;
};

export const initializeRequiredForEveryCall = () => {
  if (lifecycleKind !== 'none' && !initializeCalled) return false;
  if (modelCalled && !initializeCalled) return false;
  if (effortCalled && !initializeCalled) return false;
  if (modeCalled && !initializeCalled) return false;
  return true;
};

export const openSucceededRequiresLifecycleCall = () => !openSucceeded() || lifecycleKind !== 'none';

export const lifecycleMatchesConfigWhenOpenStepDone = () => {
  if (caseId === 'unset' || !openStepDone()) return true;
  const config = currentConfig();
  if (config.fork && config.resume) {
    return (
      !openSucceeded() &&
      failed &&
      failureStage === 'fork' &&
      failureCode === 'ADAPTER_INVALID' &&
      lifecycleKind === 'none'
    );
  }
  if (config.fork) {
    if (config.forkMethod) return openSucceeded() && lifecycleKind === 'fork';
    return (
      !openSucceeded() &&
      failed &&
      failureStage === 'fork' &&
      failureCode === 'ADAPTER_INVALID' &&
      lifecycleKind === 'none'
    );
  }
  if (config.resume) {
    if (config.canResume) return openSucceeded() && lifecycleKind === 'resume';
    if (config.loadSession) return openSucceeded() && lifecycleKind === 'load';
    return (
      !openSucceeded() &&
      failed &&
      failureStage === 'resume' &&
      failureCode === 'ADAPTER_FAILED' &&
      lifecycleKind === 'none'
    );
  }
  if (config.sessionIdEmpty) {
    return (
      !openSucceeded() &&
      lifecycleKind === 'new' &&
      failed &&
      failureStage === 'open' &&
      failureCode === 'ADAPTER_FAILED'
    );
  }
  return openSucceeded() && lifecycleKind === 'new';
};

export const forkResumeExclusiveNeverOpens = () => {
  if (caseId === 'unset') return true;
  const config = currentConfig();
  if (!(config.fork && config.resume)) return true;
  return lifecycleKind === 'none' && !openSucceeded();
};

export const mcpCapabilityGate = () => {
  if (caseId === 'unset' || !mcpStepDone()) return true;
  const config = currentConfig();
  if (mcpUnsupported(config)) {
    return (
      failed &&
      failureStage === 'initialize' &&
      failureCode === 'ADAPTER_FAILED' &&
      !openSucceeded() &&
      lifecycleKind === 'none'
    );
  }
  return failureStage !== 'initialize';
};

export const modelRequestGate = () => {
  if (caseId === 'unset') return true;
  const config = currentConfig();
  if (!config.modelRequested) {
    return !modelCalled && modelReply === 'none' && !staleThoughtDropped;
  }
  if (!config.modelSet) {
    if (!modelStepDone()) return true;
    return (
      failed &&
      failureStage === 'model' &&
      failureCode === 'MODEL_UNSUPPORTED' &&
      !modelCalled &&
      modelReply === 'none'
    );
  }
  if (!modelStepDone()) return true;
  if (failureStage === 'model') {
    return failureCode === 'MODEL_REJECTED' && modelCalled && modelReply === 'error';
  }
  return modelCalled && (modelReply === 'with_options' || modelReply === 'no_options');
};

export const modelCallRequiresSessionOpen = () =>
  !modelCalled || (openSucceeded() && lifecycleKind !== 'none');

export const staleThoughtDropMatchesReply = () => staleThoughtDropped === (modelReply === 'no_options');

export const staleThoughtDropClearsThoughtOption = () =>
  !staleThoughtDropped || (modelCalled && !thoughtAvailable);

export const modelReplyDeterminesThoughtOption = () => {
  if (caseId === 'unset') return true;
  const config = currentConfig();
  if (modelReply === 'with_options') return thoughtAvailable === config.refreshedThought;
  if (modelReply === 'no_options') return !thoughtAvailable;
  if (modelReply === 'none') return thoughtAvailable === config.initialThought;
  return true;
};

export const effortCallGate = () => {
  if (caseId === 'unset') return true;
  const config = currentConfig();
  if (effortCalled && !config.effortRequested) return false;
  if (effortCalled && !effortGateOpen) return false;
  if (effortUnsupported && effortCalled) return false;
  if (effortGateOpen && (!effortStepDone() || !config.effortRequested)) return false;
  if (!effortStepDone()) return true;
  if (!config.effortRequested) return !effortCalled && !effortUnsupported && !effortGateOpen;
  const gate = thoughtAvailable && config.effortLevel !== 'excludes';
  if (!gate) return effortUnsupported && !effortCalled && !effortGateOpen;
  return effortCalled && effortGateOpen && !effortUnsupported;
};

export const staleThoughtDropBlocksEffort = () => {
  if (caseId === 'unset') return true;
  const config = currentConfig();
  if (modelReply !== 'no_options' || !config.effortRequested || !effortStepDone()) return true;
  return effortUnsupported && !effortCalled && !effortGateOpen;
};

export const effortReplyFailureIsLoud = () =>
  failureStage !== 'effort' ||
  (failureCode === 'ADAPTER_FAILED' && effortCalled && effortGateOpen && !effortUnsupported);

export const effortRequiresModelStep = () =>
  !effortCalled || (modelStepDone() && (!currentConfig().modelRequested || modelCalled));

export const modeCallGate = () => {
  if (caseId === 'unset') return true;
  const config = currentConfig();
  if (modeCalled) {
    return (
      config.modeRequested && !config.launchArgs && config.modeSet && config.modeOfferedOk && effortStepDone()
    );
  }
  if (!modeStepDone()) return true;
  if (!config.modeRequested || config.launchArgs) {
    return stage === 'established' && !failed && failureStage === 'none';
  }
  if (!config.modeSet) {
    return (
      failed &&
      failureStage === 'mode' &&
      failureCode === 'ADAPTER_INVALID' &&
      !modeCalled &&
      stage === 'effort_done'
    );
  }
  if (!config.modeOfferedOk) {
    return (
      failed &&
      failureStage === 'mode' &&
      failureCode === 'INVALID_STATE' &&
      !modeCalled &&
      stage === 'effort_done'
    );
  }
  if (failureStage === 'mode') return failureCode === 'ADAPTER_FAILED' && modeCalled;
  return stage === 'established' && !failed && modeCalled;
};

export const launchArgsModeNeverSendsSetMode = () => {
  if (caseId === 'unset') return true;
  const config = currentConfig();
  if (!config.modeRequested || !config.launchArgs) return true;
  return !modeCalled && failureStage !== 'mode';
};

export const modeRequiresEffortStep = () => !modeCalled || effortStepDone();

export const fullSequenceCallsInOrder = () => {
  if (stage !== 'established' || failed) return true;
  if (caseId === 'full_resume_model_effort_mode') {
    if (modelReply === 'no_options') {
      return lifecycleKind === 'resume' && modelCalled && modeCalled && !effortCalled && effortUnsupported;
    }
    return lifecycleKind === 'resume' && modelCalled && effortCalled && modeCalled && !effortUnsupported;
  }
  if (caseId === 'full_fork_model_mode') {
    return lifecycleKind === 'fork' && modelCalled && modeCalled && !effortCalled;
  }
  return true;
};

export const stageAdvancesOneStepInOrder = TLA.always((before: { stage: Stage; failed: boolean }) => {
  const beforeRank = stageRank(before.stage);
  const afterRank = stageRank(stage);
  if (before.stage === 'established' || before.failed || before.stage === 'unset') {
    return afterRank === beforeRank || afterRank === 1;
  }
  return afterRank === beforeRank || afterRank === beforeRank + 1;
});

export const failedRunIsTerminalUntilRestart = TLA.always((before: { failed: boolean; stage: Stage }) => {
  if (!before.failed) return true;
  if (failed) return stageRank(stage) === stageRank(before.stage);
  return !failed && stage === 'configured';
});

export const initializeCalledNeverClearsWithinRun = TLA.always(
  (before: { initializeCalled: boolean }) =>
    !before.initializeCalled || initializeCalled || stage === 'configured',
);

export const modelCalledNeverClearsWithinRun = TLA.always(
  (before: { modelCalled: boolean }) => !before.modelCalled || modelCalled || stage === 'configured',
);

export const lifecycleKindNeverChangesWithinRun = TLA.always(
  (before: { lifecycleKind: LifecycleKind }) =>
    before.lifecycleKind === 'none' || lifecycleKind === before.lifecycleKind || stage === 'configured',
);

export const effortUnsupportedNeverClearsWithinRun = TLA.always(
  (before: { effortUnsupported: boolean }) =>
    !before.effortUnsupported || effortUnsupported || stage === 'configured',
);
