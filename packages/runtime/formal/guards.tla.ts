/**
 * DIRECT — exercises `packages/runtime/src/sessions/session/guards.ts`
 * (`requireCapability`, `requireDeclared`, `assertSelectable`, `knownModes`,
 * `assertKnownMode`, `knownEfforts`, `assertKnownEffort`, `assertLaunchable`,
 * `assertTurnOptions`, `assertPromptable`) with in-memory adapter/session
 * fixtures; no runtime or process is needed by design.
 *
 * State: `checkKind`, `result`, and the scenario fields (`capFlag`,
 * `modePreset`, `modeQuery`, `effortPreset`, `effortQuery`, `launchPreset`,
 * `turnPreset`, `promptState`, `promptInFlight`). Every action resets the other
 * scenario fields to their sentinels.
 * Bounds: capability flags are `true|false|absent` (absent = `undefined`, which
 * gating checks treat as allowed via `!== false` and declaration checks treat
 * as refused via `=== true`); modes `m1|m2`; efforts `e1|e2`; launch presets
 * (20); turn-option presets (14); all 8 harness states x turn-in-flight.
 * Properties: every guard result matches its source rule; selectable refusals
 * carry `MODEL_UNSUPPORTED`; learned session modes/efforts override declared
 * ones; an empty catalogue stays permissive; `assertPromptable` accepts the
 * promptable table and refuses `blocked` only while a turn is in flight.
 * Exclusions: adapter catalogue probes that throw, error message text/hints.
 */
import type { AgentAdapter, CreateSession, PromptOpts, Session } from '@dirijen/protocol';
import { DirijenError } from '@dirijen/protocol';
import { PROMPTABLE_STATES } from '../src/fsm.ts';
import type { DeclaredCapability, GatingCapability } from '../src/sessions/session/guards.ts';
import {
  assertKnownEffort,
  assertKnownMode,
  assertLaunchable,
  assertPromptable,
  assertSelectable,
  assertTurnOptions,
  requireCapability,
  requireDeclared,
} from '../src/sessions/session/guards.ts';

type CapFlag = 'true' | 'false' | 'absent';
type GuardResult = 'ok' | 'invalid_state' | 'model_unsupported' | 'unexpected';
type ModeName = 'm1' | 'm2';
type EffortName = 'e1' | 'e2';
type CheckKind =
  | 'none'
  | 'capability'
  | 'declared'
  | 'selectable'
  | 'mode'
  | 'effort'
  | 'launchable'
  | 'turn_options'
  | 'promptable';
type ModePreset = 'none' | 'learned_m1' | 'declared_m1' | 'no_catalogue' | 'declared_no_session';
type EffortPreset = 'none' | 'learned_e1' | 'declared_e1' | 'no_catalogue' | 'declared_no_session';
type LaunchPreset =
  | 'none'
  | 'plain'
  | 'model_ok'
  | 'model_absent_ok'
  | 'model_denied'
  | 'model_denied_first'
  | 'mcp_ok'
  | 'mcp_absent_ok'
  | 'mcp_denied'
  | 'mcp_empty'
  | 'mode_ok'
  | 'mode_absent_ok'
  | 'mode_denied'
  | 'mode_unknown'
  | 'mode_no_catalogue'
  | 'effort_ok'
  | 'effort_absent_ok'
  | 'effort_denied'
  | 'effort_unknown'
  | 'effort_no_catalogue';
type TurnPreset =
  | 'none'
  | 'plain_ok'
  | 'images_allowed'
  | 'images_denied'
  | 'images_absent'
  | 'images_empty'
  | 'schema_allowed'
  | 'schema_denied'
  | 'schema_absent'
  | 'effort_allowed_learned'
  | 'effort_denied'
  | 'effort_unknown_learned'
  | 'effort_declared'
  | 'effort_no_catalogue'
  | 'effort_absent_allowed';
type HarnessState =
  | 'starting'
  | 'idle'
  | 'working'
  | 'blocked'
  | 'cancelled'
  | 'exited'
  | 'errored'
  | 'unknown';

interface CapSet {
  selectModel: CapFlag;
  fork: CapFlag;
  mcp: CapFlag;
  modes: CapFlag;
  effort: CapFlag;
  images: CapFlag;
  structuredOutput: CapFlag;
  compact: CapFlag;
  rollback: CapFlag;
  config: CapFlag;
  shell: CapFlag;
  tasks: CapFlag;
}

const capValue = (value: CapFlag): boolean | undefined =>
  value === 'true' ? true : value === 'false' ? false : undefined;

const allAbsent: CapSet = {
  selectModel: 'absent',
  fork: 'absent',
  mcp: 'absent',
  modes: 'absent',
  effort: 'absent',
  images: 'absent',
  structuredOutput: 'absent',
  compact: 'absent',
  rollback: 'absent',
  config: 'absent',
  shell: 'absent',
  tasks: 'absent',
};

const withFlag = (
  base: CapSet,
  flag: GatingCapability | DeclaredCapability | 'selectModel',
  value: CapFlag,
): CapSet => ({
  selectModel: flag === 'selectModel' ? value : base.selectModel,
  fork: flag === 'fork' ? value : base.fork,
  mcp: flag === 'mcp' ? value : base.mcp,
  modes: flag === 'modes' ? value : base.modes,
  effort: flag === 'effort' ? value : base.effort,
  images: flag === 'images' ? value : base.images,
  structuredOutput: flag === 'structuredOutput' ? value : base.structuredOutput,
  compact: flag === 'compact' ? value : base.compact,
  rollback: flag === 'rollback' ? value : base.rollback,
  config: flag === 'config' ? value : base.config,
  shell: flag === 'shell' ? value : base.shell,
  tasks: flag === 'tasks' ? value : base.tasks,
});

const modesOf = (names: ModeName[]): { id: string }[] =>
  names.length === 0
    ? []
    : names.length === 1
      ? [{ id: names[0] === undefined ? '' : names[0] }]
      : [{ id: names[0] === undefined ? '' : names[0] }, { id: names[1] === undefined ? '' : names[1] }];

const effortsOf = (names: EffortName[]): { id: string }[] =>
  names.length === 0
    ? []
    : names.length === 1
      ? [{ id: names[0] === undefined ? '' : names[0] }]
      : [{ id: names[0] === undefined ? '' : names[0] }, { id: names[1] === undefined ? '' : names[1] }];

const adapterOf = (caps: CapSet, modes: ModeName[] | 'none', efforts: EffortName[] | 'none'): AgentAdapter =>
  ({
    id: 'a1',
    name: 'FormalAdapter',
    capabilities: {
      streaming: true,
      resume: true,
      mcp: capValue(caps.mcp),
      images: capValue(caps.images),
      selectModel: capValue(caps.selectModel),
      fork: capValue(caps.fork),
      modes: capValue(caps.modes),
      effort: capValue(caps.effort),
      structuredOutput: capValue(caps.structuredOutput),
      compact: capValue(caps.compact),
      rollback: capValue(caps.rollback),
      config: capValue(caps.config),
      shell: capValue(caps.shell),
      tasks: capValue(caps.tasks),
    },
    ...(modes !== 'none' ? { permissionModes: () => modesOf(modes) } : {}),
    ...(efforts !== 'none' ? { effortLevels: () => effortsOf(efforts) } : {}),
  }) as unknown as AgentAdapter;

const sessionOf = (modes: ModeName[], efforts: EffortName[], state: HarnessState): Session =>
  ({
    id: 's1',
    state,
    availableModes: modesOf(modes),
    availableEfforts: effortsOf(efforts),
  }) as unknown as Session;

const attempt = (fn: () => void): GuardResult => {
  try {
    fn();
    return 'ok';
  } catch (error) {
    if (error instanceof DirijenError) {
      return error.code === 'MODEL_UNSUPPORTED' ? 'model_unsupported' : 'invalid_state';
    }
    return 'unexpected';
  }
};

interface ModeFixture {
  adapter: AgentAdapter;
  session: Session | undefined;
}

const modeFixture = (preset: ModePreset): ModeFixture => {
  if (preset === 'learned_m1') {
    return {
      adapter: adapterOf(allAbsent, ['m2'], 'none'),
      session: sessionOf(['m1'], [], 'idle'),
    };
  }
  if (preset === 'declared_m1') {
    return {
      adapter: adapterOf(allAbsent, ['m1'], 'none'),
      session: sessionOf([], [], 'idle'),
    };
  }
  if (preset === 'no_catalogue') {
    return {
      adapter: adapterOf(allAbsent, [], 'none'),
      session: sessionOf([], [], 'idle'),
    };
  }
  if (preset === 'declared_no_session') {
    return {
      adapter: adapterOf(allAbsent, ['m1'], 'none'),
      session: undefined,
    };
  }
  return {
    adapter: adapterOf(allAbsent, [], 'none'),
    session: sessionOf([], [], 'idle'),
  };
};

const effortFixture = (preset: EffortPreset): ModeFixture => {
  if (preset === 'learned_e1') {
    return {
      adapter: adapterOf(allAbsent, 'none', ['e2']),
      session: sessionOf([], ['e1'], 'idle'),
    };
  }
  if (preset === 'declared_e1') {
    return {
      adapter: adapterOf(allAbsent, 'none', ['e1']),
      session: sessionOf([], [], 'idle'),
    };
  }
  if (preset === 'no_catalogue') {
    return {
      adapter: adapterOf(allAbsent, 'none', []),
      session: sessionOf([], [], 'idle'),
    };
  }
  if (preset === 'declared_no_session') {
    return {
      adapter: adapterOf(allAbsent, 'none', ['e1']),
      session: undefined,
    };
  }
  return {
    adapter: adapterOf(allAbsent, 'none', []),
    session: sessionOf([], [], 'idle'),
  };
};

const expectedMode = (preset: ModePreset, query: ModeName): boolean => {
  if (preset === 'learned_m1' || preset === 'declared_m1' || preset === 'declared_no_session') {
    return query === 'm1';
  }
  return true;
};

const expectedEffort = (preset: EffortPreset, query: EffortName): boolean => {
  if (preset === 'learned_e1' || preset === 'declared_e1' || preset === 'declared_no_session') {
    return query === 'e1';
  }
  return true;
};

interface LaunchFixture {
  adapter: AgentAdapter;
  init: CreateSession;
}

const set = (selectModel: CapFlag, mcp: CapFlag, modes: CapFlag, effort: CapFlag): CapSet => ({
  ...allAbsent,
  selectModel,
  mcp,
  modes,
  effort,
});

const initOf = (input: { model?: string; mcp?: boolean; mode?: string; effort?: string }): CreateSession =>
  ({
    adapterId: 'a1',
    cwd: '/workspace',
    ...(input.model !== undefined ? { model: input.model } : {}),
    ...(input.mcp !== undefined
      ? { mcpServers: input.mcp ? [{ name: 'srv', transport: 'stdio' }] : [] }
      : {}),
    ...(input.mode !== undefined ? { permissionMode: input.mode } : {}),
    ...(input.effort !== undefined ? { effort: input.effort } : {}),
  }) as unknown as CreateSession;

const launchFixture = (preset: LaunchPreset): LaunchFixture => {
  if (preset === 'model_ok') {
    return {
      adapter: adapterOf(set('true', 'absent', 'absent', 'absent'), 'none', 'none'),
      init: initOf({ model: 'm1' }),
    };
  }
  if (preset === 'model_absent_ok') {
    return {
      adapter: adapterOf(set('absent', 'absent', 'absent', 'absent'), 'none', 'none'),
      init: initOf({ model: 'm1' }),
    };
  }
  if (preset === 'model_denied') {
    return {
      adapter: adapterOf(set('false', 'absent', 'absent', 'absent'), 'none', 'none'),
      init: initOf({ model: 'm1' }),
    };
  }
  if (preset === 'model_denied_first') {
    return {
      adapter: adapterOf(set('false', 'false', 'false', 'false'), 'none', 'none'),
      init: initOf({ model: 'm1', mcp: true, mode: 'm1' }),
    };
  }
  if (preset === 'mcp_ok') {
    return {
      adapter: adapterOf(set('absent', 'true', 'absent', 'absent'), 'none', 'none'),
      init: initOf({ mcp: true }),
    };
  }
  if (preset === 'mcp_absent_ok') {
    return {
      adapter: adapterOf(set('absent', 'absent', 'absent', 'absent'), 'none', 'none'),
      init: initOf({ mcp: true }),
    };
  }
  if (preset === 'mcp_denied') {
    return {
      adapter: adapterOf(set('absent', 'false', 'absent', 'absent'), 'none', 'none'),
      init: initOf({ mcp: true }),
    };
  }
  if (preset === 'mcp_empty') {
    return {
      adapter: adapterOf(set('absent', 'false', 'absent', 'absent'), 'none', 'none'),
      init: initOf({ mcp: false }),
    };
  }
  if (preset === 'mode_ok') {
    return {
      adapter: adapterOf(set('absent', 'absent', 'true', 'absent'), ['m1'], 'none'),
      init: initOf({ mode: 'm1' }),
    };
  }
  if (preset === 'mode_absent_ok') {
    return {
      adapter: adapterOf(set('absent', 'absent', 'absent', 'absent'), ['m1'], 'none'),
      init: initOf({ mode: 'm1' }),
    };
  }
  if (preset === 'mode_denied') {
    return {
      adapter: adapterOf(set('absent', 'absent', 'false', 'absent'), ['m1'], 'none'),
      init: initOf({ mode: 'm1' }),
    };
  }
  if (preset === 'mode_unknown') {
    return {
      adapter: adapterOf(set('absent', 'absent', 'true', 'absent'), ['m1'], 'none'),
      init: initOf({ mode: 'm2' }),
    };
  }
  if (preset === 'mode_no_catalogue') {
    return {
      adapter: adapterOf(set('absent', 'absent', 'true', 'absent'), [], 'none'),
      init: initOf({ mode: 'm2' }),
    };
  }
  if (preset === 'effort_ok') {
    return {
      adapter: adapterOf(set('absent', 'absent', 'absent', 'true'), 'none', ['e1']),
      init: initOf({ effort: 'e1' }),
    };
  }
  if (preset === 'effort_absent_ok') {
    return {
      adapter: adapterOf(set('absent', 'absent', 'absent', 'absent'), 'none', ['e1']),
      init: initOf({ effort: 'e1' }),
    };
  }
  if (preset === 'effort_denied') {
    return {
      adapter: adapterOf(set('absent', 'absent', 'absent', 'false'), 'none', ['e1']),
      init: initOf({ effort: 'e1' }),
    };
  }
  if (preset === 'effort_unknown') {
    return {
      adapter: adapterOf(set('absent', 'absent', 'absent', 'true'), 'none', ['e1']),
      init: initOf({ effort: 'e2' }),
    };
  }
  if (preset === 'effort_no_catalogue') {
    return {
      adapter: adapterOf(set('absent', 'absent', 'absent', 'true'), 'none', []),
      init: initOf({ effort: 'e2' }),
    };
  }
  return {
    adapter: adapterOf(set('absent', 'absent', 'absent', 'absent'), 'none', 'none'),
    init: initOf({}),
  };
};

const expectedLaunch = (preset: LaunchPreset): GuardResult => {
  if (preset === 'model_denied' || preset === 'model_denied_first') return 'model_unsupported';
  if (
    preset === 'mcp_denied' ||
    preset === 'mode_denied' ||
    preset === 'mode_unknown' ||
    preset === 'effort_denied' ||
    preset === 'effort_unknown'
  ) {
    return 'invalid_state';
  }
  return 'ok';
};

interface TurnFixture {
  adapter: AgentAdapter;
  opts: PromptOpts;
  session: Session | undefined;
}

const optsOf = (input: { images?: boolean; schema?: boolean; effort?: string }): PromptOpts =>
  ({
    ...(input.images !== undefined
      ? { attachments: input.images ? [{ uri: 'file:///a.png', name: 'a.png' }] : [] }
      : {}),
    ...(input.schema !== undefined ? { outputSchema: input.schema ? { type: 'object' } : undefined } : {}),
    ...(input.effort !== undefined ? { effort: input.effort } : {}),
  }) as unknown as PromptOpts;

const turnFixture = (preset: TurnPreset): TurnFixture => {
  if (preset === 'images_allowed') {
    return {
      adapter: adapterOf({ ...allAbsent, images: 'true' }, 'none', 'none'),
      opts: optsOf({ images: true }),
      session: undefined,
    };
  }
  if (preset === 'images_denied') {
    return {
      adapter: adapterOf({ ...allAbsent, images: 'false' }, 'none', 'none'),
      opts: optsOf({ images: true }),
      session: undefined,
    };
  }
  if (preset === 'images_absent') {
    return {
      adapter: adapterOf(allAbsent, 'none', 'none'),
      opts: optsOf({ images: true }),
      session: undefined,
    };
  }
  if (preset === 'images_empty') {
    return {
      adapter: adapterOf({ ...allAbsent, images: 'false' }, 'none', 'none'),
      opts: optsOf({ images: false }),
      session: undefined,
    };
  }
  if (preset === 'schema_allowed') {
    return {
      adapter: adapterOf({ ...allAbsent, structuredOutput: 'true' }, 'none', 'none'),
      opts: optsOf({ schema: true }),
      session: undefined,
    };
  }
  if (preset === 'schema_denied') {
    return {
      adapter: adapterOf({ ...allAbsent, structuredOutput: 'false' }, 'none', 'none'),
      opts: optsOf({ schema: true }),
      session: undefined,
    };
  }
  if (preset === 'schema_absent') {
    return {
      adapter: adapterOf(allAbsent, 'none', 'none'),
      opts: optsOf({ schema: true }),
      session: undefined,
    };
  }
  if (preset === 'effort_allowed_learned') {
    return {
      adapter: adapterOf({ ...allAbsent, effort: 'true' }, 'none', ['e2']),
      opts: optsOf({ effort: 'e1' }),
      session: sessionOf([], ['e1'], 'idle'),
    };
  }
  if (preset === 'effort_denied') {
    return {
      adapter: adapterOf({ ...allAbsent, effort: 'false' }, 'none', []),
      opts: optsOf({ effort: 'e1' }),
      session: sessionOf([], [], 'idle'),
    };
  }
  if (preset === 'effort_unknown_learned') {
    return {
      adapter: adapterOf({ ...allAbsent, effort: 'true' }, 'none', ['e1', 'e2']),
      opts: optsOf({ effort: 'e2' }),
      session: sessionOf([], ['e1'], 'idle'),
    };
  }
  if (preset === 'effort_declared') {
    return {
      adapter: adapterOf({ ...allAbsent, effort: 'true' }, 'none', ['e2']),
      opts: optsOf({ effort: 'e2' }),
      session: sessionOf([], [], 'idle'),
    };
  }
  if (preset === 'effort_no_catalogue') {
    return {
      adapter: adapterOf({ ...allAbsent, effort: 'true' }, 'none', []),
      opts: optsOf({ effort: 'e2' }),
      session: sessionOf([], [], 'idle'),
    };
  }
  if (preset === 'effort_absent_allowed') {
    return {
      adapter: adapterOf(allAbsent, 'none', []),
      opts: optsOf({ effort: 'e2' }),
      session: sessionOf([], [], 'idle'),
    };
  }
  return {
    adapter: adapterOf(
      { ...allAbsent, images: 'false', structuredOutput: 'false', effort: 'false' },
      'none',
      'none',
    ),
    opts: optsOf({}),
    session: undefined,
  };
};

const expectedTurn = (preset: TurnPreset): GuardResult => {
  if (
    preset === 'images_denied' ||
    preset === 'schema_denied' ||
    preset === 'effort_denied' ||
    preset === 'effort_unknown_learned'
  ) {
    return 'invalid_state';
  }
  return 'ok';
};

// ---- State (one scenario at a time; every action resets the rest) ----
let checkKind: CheckKind = 'none';
let result: GuardResult = 'ok';
let capFlag: CapFlag = 'true';
let modePreset: ModePreset = 'none';
let modeQuery: ModeName = 'm1';
let effortPreset: EffortPreset = 'none';
let effortQuery: EffortName = 'e1';
let launchPreset: LaunchPreset = 'none';
let turnPreset: TurnPreset = 'none';
let promptState: HarnessState | 'none' = 'none';
let promptInFlight = false;

export const checkCapability = (flag: GatingCapability, value: CapFlag) => {
  checkKind = 'capability';
  capFlag = value;
  modePreset = 'none';
  modeQuery = 'm1';
  effortPreset = 'none';
  effortQuery = 'e1';
  launchPreset = 'none';
  turnPreset = 'none';
  promptState = 'none';
  promptInFlight = false;
  const adapter = adapterOf(withFlag(allAbsent, flag, value), 'none', 'none');
  result = attempt(() => requireCapability(adapter, flag, 'feature'));
};

export const checkDeclared = (flag: DeclaredCapability, value: CapFlag) => {
  checkKind = 'declared';
  capFlag = value;
  modePreset = 'none';
  modeQuery = 'm1';
  effortPreset = 'none';
  effortQuery = 'e1';
  launchPreset = 'none';
  turnPreset = 'none';
  promptState = 'none';
  promptInFlight = false;
  const adapter = adapterOf(withFlag(allAbsent, flag, value), 'none', 'none');
  result = attempt(() => requireDeclared(adapter, flag, 'feature'));
};

export const checkSelectable = (value: CapFlag, model: ModeName) => {
  checkKind = 'selectable';
  capFlag = value;
  modePreset = 'none';
  modeQuery = model;
  effortPreset = 'none';
  effortQuery = 'e1';
  launchPreset = 'none';
  turnPreset = 'none';
  promptState = 'none';
  promptInFlight = false;
  const adapter = adapterOf(withFlag(allAbsent, 'selectModel', value), 'none', 'none');
  result = attempt(() => assertSelectable(adapter, model));
};

export const checkKnownMode = (preset: ModePreset, mode: ModeName) => {
  checkKind = 'mode';
  capFlag = 'true';
  modePreset = preset;
  modeQuery = mode;
  effortPreset = 'none';
  effortQuery = 'e1';
  launchPreset = 'none';
  turnPreset = 'none';
  promptState = 'none';
  promptInFlight = false;
  const fixture = modeFixture(preset);
  if (fixture.session === undefined) {
    result = attempt(() => assertKnownMode(fixture.adapter, mode));
  } else {
    result = attempt(() => assertKnownMode(fixture.adapter, mode, fixture.session));
  }
};

export const checkKnownEffort = (preset: EffortPreset, effort: EffortName) => {
  checkKind = 'effort';
  capFlag = 'true';
  modePreset = 'none';
  modeQuery = 'm1';
  effortPreset = preset;
  effortQuery = effort;
  launchPreset = 'none';
  turnPreset = 'none';
  promptState = 'none';
  promptInFlight = false;
  const fixture = effortFixture(preset);
  if (fixture.session === undefined) {
    result = attempt(() => assertKnownEffort(fixture.adapter, effort));
  } else {
    result = attempt(() => assertKnownEffort(fixture.adapter, effort, fixture.session));
  }
};

export const checkLaunchable = (preset: LaunchPreset) => {
  checkKind = 'launchable';
  capFlag = 'true';
  modePreset = 'none';
  modeQuery = 'm1';
  effortPreset = 'none';
  effortQuery = 'e1';
  launchPreset = preset;
  turnPreset = 'none';
  promptState = 'none';
  promptInFlight = false;
  const fixture = launchFixture(preset);
  result = attempt(() => assertLaunchable(fixture.adapter, fixture.init));
};

export const checkTurnOptions = (preset: TurnPreset) => {
  checkKind = 'turn_options';
  capFlag = 'true';
  modePreset = 'none';
  modeQuery = 'm1';
  effortPreset = 'none';
  effortQuery = 'e1';
  launchPreset = 'none';
  turnPreset = preset;
  promptState = 'none';
  promptInFlight = false;
  const fixture = turnFixture(preset);
  if (fixture.session === undefined) {
    result = attempt(() => assertTurnOptions(fixture.adapter, fixture.opts));
  } else {
    result = attempt(() => assertTurnOptions(fixture.adapter, fixture.opts, fixture.session));
  }
};

export const checkPromptable = (state: HarnessState, inFlight: boolean) => {
  checkKind = 'promptable';
  capFlag = 'true';
  modePreset = 'none';
  modeQuery = 'm1';
  effortPreset = 'none';
  effortQuery = 'e1';
  launchPreset = 'none';
  turnPreset = 'none';
  promptState = state;
  promptInFlight = inFlight;
  const session = sessionOf([], [], state);
  result = attempt(() => assertPromptable(session, inFlight));
};

export const neverUnexpectedResult = () => result !== 'unexpected';

export const capabilityGatingMatches = () =>
  checkKind !== 'capability' ||
  ((result === 'ok') === (capFlag !== 'false') && (result === 'ok' || result === 'invalid_state'));

export const declaredRequiresTrue = () =>
  checkKind !== 'declared' || ((result === 'ok') === (capFlag === 'true') && result !== 'model_unsupported');

export const selectableReportsModelUnsupported = () =>
  checkKind !== 'selectable' ||
  (result === 'ok' ? capFlag !== 'false' : result === 'model_unsupported' && capFlag === 'false');

export const knownModeMatchesCatalogue = () =>
  checkKind !== 'mode' ||
  ((result === 'ok') === expectedMode(modePreset, modeQuery) && result !== 'model_unsupported');

export const knownEffortMatchesCatalogue = () =>
  checkKind !== 'effort' ||
  ((result === 'ok') === expectedEffort(effortPreset, effortQuery) && result !== 'model_unsupported');

export const launchableMatchesChecks = () =>
  checkKind !== 'launchable' || result === expectedLaunch(launchPreset);

export const turnOptionsMatchChecks = () =>
  checkKind !== 'turn_options' || result === expectedTurn(turnPreset);

export const promptableMatchesTable = () => {
  if (checkKind !== 'promptable') return true;
  if (promptState === 'none') return false;
  const allowed = PROMPTABLE_STATES.includes(promptState) && !(promptState === 'blocked' && promptInFlight);
  return (result === 'ok') === allowed && (result === 'ok' || result === 'invalid_state');
};
