/**
 * MODELED type/contract — covers the type-only and barrel modules of
 * `packages/exec/src`:
 *   - `spec.ts`: `ArgSpec`, `LaunchSpec`, `StreamRule`, `ControlSpec`,
 *     `ExecSessionSpec`, `ExecAdapterSpec`, `AdapterSpec` contracts (checked at
 *     compile time through type imports and representative typed fixtures);
 *   - `errors.ts`: `ExecControlTimeoutError` / `ExecControlRefusedError` tagged
 *     failure payloads mapped to the public `DirijenError` messages used by
 *     `openExecSession`;
 *   - `adapters/common.ts` and `index.ts`: barrel re-exports whose behavior is
 *     covered by the target modules (`launch`, `rules`, `validate`,
 *     `adapter-loader`, `replay`, transport/session models).
 * Runtime imports of the barrels pull Node/Effect dependencies TLA-ts cannot
 * load, so the contract is replicated.
 *
 * State: `scenario` selects one representative contract/error branch.
 * Bounds: literal scenario enum; fixed fixtures.
 * No constraints or symmetry reductions.
 * Properties: raw `{tag, harnessName, label, timeoutMs}` control failures map
 * to the exact public timeout/refused messages; non-matching/unknown failure
 * tags are not misreported; representative exec-spec fixtures satisfy the
 * required launch/rules/session/control/arg contracts plus optional
 * `controlTimeoutMs`/`limits` fields (compile-time `satisfies` checks); barrel
 * exports retain the documented names indirectly through the models listed
 * above.
 * Exclusions: runtime Effect error-class construction/tagging internals,
 * TypeScript type identity beyond representative fixtures, module loader.
 *
 * @covers packages/exec/src/spec.ts packages/exec/src/errors.ts packages/exec/src/adapters/common.ts packages/exec/src/index.ts
 */
import type { ExecControlFailure, ExecControlRefusedError, ExecControlTimeoutError } from '../src/errors.ts';
import type {
  AdapterSpec,
  ArgSpec,
  ControlSpec,
  ExecAdapterSpec,
  ExecSessionSpec,
  LaunchSpec,
  StreamRule,
} from '../src/spec.ts';

type Scenario =
  | 'error_timeout_maps'
  | 'error_refused_maps'
  | 'error_unknown_tag_falls_back'
  | 'spec_minimal_fixture'
  | 'spec_arg_variants'
  | 'spec_control_fixture'
  | 'spec_session_fixture'
  | 'spec_launch_fixture'
  | 'spec_rule_fixture';

let scenario: Scenario = 'error_timeout_maps';

export const chooseScenario = (next: Scenario) => {
  scenario = next;
};

const timeoutPayload = {
  _tag: 'ExecControlTimeoutError',
  harnessName: 'Harness',
  label: "the model 'm1'",
  timeoutMs: 10000,
} as unknown as ExecControlTimeoutError;
const refusedPayload = {
  _tag: 'ExecControlRefusedError',
  harnessName: 'Harness',
  label: "the model 'm1'",
} as unknown as ExecControlRefusedError;

const argFixture: ArgSpec = { flag: '--model', repeat: true };
const launchFixture: LaunchSpec = {
  argv: ['tool'],
  prompt: { via: 'stdin', format: 'json' },
  model: argFixture,
};
const ruleFixture: StreamRule = {
  event: 'text.delta',
  when: (line) => line['type'] === 'text',
  set: { text: (line) => line['text'] },
};
const controlFixture: ControlSpec = {
  ask: (frame) => (frame['ask'] === true ? { kind: 'permission', title: 'Allow?', canDefer: false } : null),
  reply: (_draft, outcome) => ({ outcome: outcome.type }),
  ack: (frame) => frame['ack'] === true,
};
const sessionFixture: ExecSessionSpec = {
  turnFrame: (prompt) => ({ type: 'turn', prompt }),
  response: (line, requestId) => (line['requestId'] === requestId ? true : null),
};
const minimalSpec: ExecAdapterSpec = {
  id: 'demo',
  name: 'Demo',
  probe: { binary: 'demo' },
  auth: { allowed: ['none'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
  launch: launchFixture,
  rules: [ruleFixture],
  controlTimeoutMs: 10_000,
  limits: { transport: { killGraceMs: 2_000, lineCleanupTimeoutMs: 50 } },
};
const aliasSpec: AdapterSpec = minimalSpec;

const publicFailureMessage = (failure: ExecControlFailure): string => {
  switch (failure._tag) {
    case 'ExecControlTimeoutError':
      return `${failure.harnessName} did not answer ${failure.label} in time`;
    case 'ExecControlRefusedError':
      return `${failure.harnessName} refused ${failure.label}`;
    default:
      return 'unexpected';
  }
};

export const execContractHold = () => {
  if (scenario === 'error_timeout_maps') {
    return (
      timeoutPayload.timeoutMs === 10000 &&
      publicFailureMessage(timeoutPayload) === "Harness did not answer the model 'm1' in time"
    );
  }
  if (scenario === 'error_refused_maps') {
    return publicFailureMessage(refusedPayload) === "Harness refused the model 'm1'";
  }
  if (scenario === 'error_unknown_tag_falls_back') {
    return publicFailureMessage({ _tag: 'Other' } as unknown as ExecControlFailure) === 'unexpected';
  }
  if (scenario === 'spec_minimal_fixture') {
    return (
      aliasSpec.launch.argv[0] === 'tool' &&
      aliasSpec.rules.length === 1 &&
      minimalSpec.id === 'demo' &&
      minimalSpec.controlTimeoutMs === 10_000 &&
      minimalSpec.limits?.transport?.killGraceMs === 2_000
    );
  }
  if (scenario === 'spec_arg_variants') {
    return (
      argFixture.flag === '--model' && argFixture.repeat === true && launchFixture.prompt?.via === 'stdin'
    );
  }
  if (scenario === 'spec_control_fixture') {
    return (
      controlFixture.ask?.({ ask: true })?.kind === 'permission' &&
      controlFixture.ask?.({ ask: false }) === null &&
      controlFixture.ack?.({ ack: true }) === true
    );
  }
  if (scenario === 'spec_session_fixture') {
    const frame = sessionFixture.turnFrame('hi') as { type?: string; prompt?: string };
    return (
      frame.type === 'turn' &&
      frame.prompt === 'hi' &&
      sessionFixture.response?.({ requestId: 'r' }, 'r') === true
    );
  }
  if (scenario === 'spec_launch_fixture') {
    return launchFixture.model?.flag === '--model' && launchFixture.prompt?.format === 'json';
  }
  const reads = ruleFixture.set?.['text'];
  return (
    ruleFixture.when?.({ type: 'text' }) === true &&
    ruleFixture.when?.({ type: 'other' }) === false &&
    reads?.({ text: 'hello' }) === 'hello'
  );
};
