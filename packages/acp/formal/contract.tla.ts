/**
 * MODELED type/contract — covers the type-only and entrypoint modules of
 * `packages/acp/src`:
 *   - `spec.ts`: `AcpAdapterSpec` and its nested model/mode/fork/attention/
 *     compact/subagent/elicitation/liveness contracts (compile-time `satisfies`
 *     checks over representative fixtures);
 *   - `errors.ts`: tagged RPC/handshake failure payload shapes and the mapping
 *     `establishSession` applies to public `DirijenError`/`ModelError` codes
 *     (handshake/resume -> ADAPTER_FAILED; unsupported/rejected model ->
 *     MODEL_UNSUPPORTED/MODEL_REJECTED);
 *   - `index.ts`: public re-export surface whose behavior is covered by
 *     `models.tla.ts`, `define.tla.ts`, and the transport models.
 * Runtime imports of `index.ts`/`errors.ts` pull Effect/harness-kit/platform
 * dependencies TLA-ts cannot load, so the contract is replicated.
 *
 * State: `scenario` selects one representative contract/error mapping branch.
 * Bounds: literal scenario enum; fixed fixtures.
 * No constraints or symmetry reductions.
 * Properties: each handshake failure tag maps to its public error class/code;
 * unknown tags fail closed as unexpected; representative specs satisfy the
 * required/new optional ACP spec fields (including `timeouts` and transport
 * `limits`, compile-time `satisfies` checks); error payloads preserve
 * method/timeout/reason/cause fields.
 * Exclusions: Effect `Data.TaggedError` runtime internals, full adapter
 * execution, exact error message text.
 *
 * @covers packages/acp/src/spec.ts packages/acp/src/errors.ts packages/acp/src/index.ts
 */
import type {
  AcpHandshakeError,
  AcpHandshakeFailure,
  AcpModelRejectedError,
  AcpModelUnsupportedError,
  AcpResumeError,
  AcpRpcAbortedError,
  AcpRpcClosedError,
  AcpRpcError,
  AcpRpcTimeoutError,
} from '../src/errors.ts';
import type {
  AcpAdapterSpec,
  AcpAttentionSpec,
  AcpModelsSpec,
  CompactSpec,
  ElicitationSpec,
  ForkSpec,
  ModelSessionSpec,
  ModelSetSpec,
  ModesSpec,
  SubagentChannelSpec,
  TaskLivenessSpec,
} from '../src/spec.ts';

type Scenario =
  | 'rpc_timeout_payload'
  | 'rpc_closed_payload'
  | 'rpc_aborted_payload'
  | 'map_handshake_error'
  | 'map_resume_error'
  | 'map_model_unsupported'
  | 'map_model_rejected'
  | 'map_unknown_tag'
  | 'spec_minimal_fixture'
  | 'spec_full_fixture';

let scenario: Scenario = 'rpc_timeout_payload';

export const chooseScenario = (next: Scenario) => {
  scenario = next;
};

const timeout = {
  _tag: 'AcpRpcTimeoutError',
  method: 'initialize',
  timeoutMs: 30000,
} as unknown as AcpRpcTimeoutError;
const closed = {
  _tag: 'AcpRpcClosedError',
  method: 'session/prompt',
  reason: 'stdout closed',
} as unknown as AcpRpcClosedError;
const aborted = {
  _tag: 'AcpRpcAbortedError',
  method: 'session/new',
} as unknown as AcpRpcAbortedError;

const failures: AcpHandshakeFailure[] = [
  { _tag: 'AcpHandshakeError', phase: 'initialize', cause: new Error('init') },
  { _tag: 'AcpResumeError', phase: 'resume', cause: new Error('resume') },
  { _tag: 'AcpModelUnsupportedError', model: 'm1', cause: new Error('no setter') },
  { _tag: 'AcpModelRejectedError', model: 'm1', cause: new Error('rejected') },
] as unknown as AcpHandshakeFailure[];

const publicMapping = (error: AcpHandshakeFailure): { cls: string; code: string } => {
  switch (error._tag) {
    case 'AcpHandshakeError':
      return { cls: 'DirijenError', code: 'ADAPTER_FAILED' };
    case 'AcpResumeError':
      return { cls: 'DirijenError', code: 'ADAPTER_FAILED' };
    case 'AcpModelUnsupportedError':
      return { cls: 'ModelError', code: 'MODEL_UNSUPPORTED' };
    case 'AcpModelRejectedError':
      return { cls: 'ModelError', code: 'MODEL_REJECTED' };
    default:
      return { cls: 'unexpected', code: 'unexpected' };
  }
};

const modelSession: ModelSessionSpec = {
  list: (result) =>
    Array.isArray((result as { models?: unknown[] })?.models)
      ? (result as { models: unknown[] }).models
      : undefined,
  id: () => 'm1',
  name: () => 'M1',
  current: () => 'm1',
};
const modelSet: ModelSetSpec = {
  method: 'session/set_model',
  params: ({ session, model }) => ({ sessionId: session, modelId: model }),
};
const modelsSpec: AcpModelsSpec = { session: modelSession, set: modelSet };
const modesSpec: ModesSpec = {
  set: { method: 'session/set_mode', params: ({ session, mode }) => ({ sessionId: session, modeId: mode }) },
};
const forkSpec: ForkSpec = {
  method: 'session/fork',
  params: ({ session, cwd }) => ({ sessionId: session, cwd }),
};
const compactSpec: CompactSpec = {
  prompt: '/compact',
  holdPromptUsage: true,
  fromTurn: () => undefined,
};
const attentionSpec: AcpAttentionSpec = {
  structured: true,
  kinds: ['permission', 'question', 'form'],
  question: () => null,
  permission: { detail: () => undefined, command: () => undefined, path: () => undefined },
};
const subagentSpec: SubagentChannelSpec = {
  method: 'x/child',
  frame: () => null,
};
const elicitationSpec: ElicitationSpec = {
  capabilities: { form: {} },
  ask: () => null,
};
const livenessSpec: TaskLivenessSpec = {
  pidFromUpdate: () => null,
  isAlive: () => true,
  pollMs: 1000,
};
const minimalSpec: AcpAdapterSpec = {
  id: 'demo',
  name: 'Demo',
  argv: ['demo', 'acp'],
  probe: { binary: 'demo' },
  auth: { allowed: ['none'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
  attention: { structured: false, onNoAnswer: 'deny' },
};
const fullSpec = {
  id: 'full',
  name: 'Full',
  argv: ['full', 'acp'],
  probe: { binary: 'full' },
  auth: { allowed: ['api-key'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: true },
  capabilities: { streaming: true, resume: true, mcp: true, effort: true, config: true },
  models: modelsSpec,
  modes: modesSpec,
  fork: forkSpec,
  compact: compactSpec,
  attention: attentionSpec,
  subagents: subagentSpec,
  elicitations: elicitationSpec,
  taskLiveness: livenessSpec,
  timeouts: {
    setupMs: 30_000,
    controlMs: 10_000,
    cancelGraceMs: 2_000,
    taskPollMs: 1_000,
    compactTextMaxChars: 4_096,
    holds: { subagentMs: 600_000, backgroundTaskMs: 1_800_000, tailQuietMs: 150 },
  },
  limits: { transport: { killGraceMs: 2_000, lineCleanupTimeoutMs: 50 } },
  modeLaunchArgs: { bypass: { args: ['--skip'], name: 'Bypass', detail: 'Skip prompts' } },
  clientMeta: { ext: true },
  effortLevels: [{ id: 'low' }, { id: 'high' }],
  nativeSessions: async () => [],
  nativeHistory: async () => ({ messages: [] }),
  mcpServers: async () => [],
  listCommands: async () => [],
  inspectIntegrations: async () => [],
  installIntegration: async () =>
    ({ status: 'installed', harnessId: 'full', supported: true, skills: [], mcpServers: [] }) as never,
} satisfies AcpAdapterSpec;

const rpcErrors: AcpRpcError[] = [timeout, closed, aborted];

export const acpContractHold = () => {
  if (scenario === 'rpc_timeout_payload') {
    return (
      rpcErrors[0]?._tag === 'AcpRpcTimeoutError' &&
      timeout.method === 'initialize' &&
      timeout.timeoutMs === 30000
    );
  }
  if (scenario === 'rpc_closed_payload') {
    return closed.reason === 'stdout closed' && closed.method === 'session/prompt';
  }
  if (scenario === 'rpc_aborted_payload') {
    return aborted.method === 'session/new' && rpcErrors.length === 3;
  }
  if (scenario === 'map_handshake_error') {
    const m = publicMapping(failures[0] as AcpHandshakeError);
    return m.cls === 'DirijenError' && m.code === 'ADAPTER_FAILED';
  }
  if (scenario === 'map_resume_error') {
    const m = publicMapping(failures[1] as AcpResumeError);
    return m.code === 'ADAPTER_FAILED';
  }
  if (scenario === 'map_model_unsupported') {
    const m = publicMapping(failures[2] as AcpModelUnsupportedError);
    return m.cls === 'ModelError' && m.code === 'MODEL_UNSUPPORTED';
  }
  if (scenario === 'map_model_rejected') {
    const m = publicMapping(failures[3] as AcpModelRejectedError);
    return m.code === 'MODEL_REJECTED';
  }
  if (scenario === 'map_unknown_tag') {
    return publicMapping({ _tag: 'Other' } as unknown as AcpHandshakeFailure).code === 'unexpected';
  }
  if (scenario === 'spec_minimal_fixture') {
    return minimalSpec.argv.join(',') === 'demo,acp' && minimalSpec.models === undefined;
  }
  const set = fullSpec.models?.set;
  const modeSet = fullSpec.modes?.set;
  const setParams = set?.params({ session: 's', model: 'm' }) as Record<string, unknown> | undefined;
  const modeParams = modeSet?.params({ session: 's', mode: 'plan' }) as Record<string, unknown> | undefined;
  const forkParams = fullSpec.fork?.params({ session: 's', cwd: '/w' }) as
    | Record<string, unknown>
    | undefined;
  return (
    fullSpec.models?.session?.id({}) === 'm1' &&
    setParams?.['modelId'] === 'm' &&
    modeParams?.['modeId'] === 'plan' &&
    forkParams?.['cwd'] === '/w' &&
    fullSpec.compact?.prompt === '/compact' &&
    fullSpec.subagents?.method === 'x/child' &&
    fullSpec.elicitations?.capabilities['form'] !== undefined &&
    fullSpec.taskLiveness?.pollMs === 1000 &&
    fullSpec.effortLevels?.length === 2 &&
    fullSpec.timeouts?.setupMs === 30_000 &&
    fullSpec.timeouts?.holds?.subagentMs === 600_000 &&
    fullSpec.limits?.transport?.killGraceMs === 2_000
  );
};
