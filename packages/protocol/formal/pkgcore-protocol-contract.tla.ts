/**
 * DIRECT — exercises the pure contract surface in `@dirijen/protocol`:
 * ids guards/constructors, typed errors and helpers, canonical pure helpers,
 * permission/attention/commands/events vocabularies, canonical agentId event
 * types, MCP status merge, contract version, `defineAdapter` defaults/validation
 * (typed `AdapterInvalidError`), launch-env normalization/folding and
 * receiver-preserving wrapper calls, and `withSyncedPwd` env construction.
 *
 * @covers packages/protocol/src/adapter.ts
 * @covers packages/protocol/src/errors.ts
 * @covers packages/protocol/src/ids.ts
 * @covers packages/protocol/src/index.ts
 * @covers packages/protocol/src/permissions.ts
 * @covers packages/protocol/src/pure.ts
 * @covers packages/protocol/src/contract/adapter.ts
 * @covers packages/protocol/src/contract/api.ts
 * @covers packages/protocol/src/contract/attention.ts
 * @covers packages/protocol/src/contract/commands.ts
 * @covers packages/protocol/src/contract/ctx.ts
 * @covers packages/protocol/src/contract/events.ts
 * @covers packages/protocol/src/contract/index.ts
 * @covers packages/protocol/src/contract/integrations.ts
 * @covers packages/protocol/src/contract/mcp.ts
 * @covers packages/protocol/src/contract/message.ts
 * @covers packages/protocol/src/contract/primitives.ts
 * @covers packages/protocol/src/contract/recall.ts
 * @covers packages/protocol/src/contract/version.ts
 *
 * State: `probe` selects one representative input; actions choose probe cases.
 * The type-only contract modules (`contract/adapter`, `api`, `ctx`,
 * `integrations`, `message`, `recall`, and the barrels) have no runtime
 * behavior; their source mapping records the contract vocabulary the runtime
 * modules below implement and assert.
 * Bounds: finite literal probes; no numeric/array bounds are needed.
 * No constraints or symmetry reductions.
 * Exclusions: lifecycle FSM transitions (`contract/state.ts` is covered by
 * `state.tla.ts`), prompt-block rendering (`prompt-block.tla.ts`), consumer
 * implementations of the `Dirijen` interface, I/O ports.
 */

import { defineAdapter, normalizeLaunchEnv, withLaunchEnv } from '../src/adapter.ts';
import {
  AdapterInvalidError,
  AdapterNotFoundError,
  AGENT_EVENT_TYPES,
  AGENT_ID_EVENT_TYPES,
  type AgentAdapter,
  type AgentEvent,
  ATTENTION_KINDS,
  ATTENTION_OPTION_KINDS,
  ATTENTION_OUTCOMES,
  AttentionInvalidError,
  assert,
  assertNever,
  CONTRACT_VERSION,
  ContractMismatchError,
  carriesAgentId,
  DirijenError,
  errorMessage,
  escapeRegex,
  fnv1a32,
  fnv1a32Hex,
  InvalidStateError,
  isAdapterId,
  isAgentId,
  isAgentIdEventType,
  isCommandName,
  isRecord,
  isReportedState,
  isRequestId,
  isSessionId,
  isTaskId,
  isTurnId,
  type McpServerStatus,
  ModelError,
  mergeMcpStatus,
  never,
  ON_NO_ANSWER_VALUES,
  PolicyRequiredError,
  parseJson,
  SessionNotFoundError,
  StateLockedError,
  TOOL_KINDS,
  toAttentionOptionKind,
  toDirijenEvent,
  toError,
  validCommands,
  withSyncedPwd,
} from '../src/index.ts';

type Probe =
  | 'ids_valid'
  | 'ids_invalid'
  | 'errors_contract'
  | 'attention_vocab'
  | 'commands_vocab'
  | 'events_vocab'
  | 'mcp_merge'
  | 'adapter_defaults'
  | 'adapter_invalid'
  | 'launch_env'
  | 'pure_helpers';

let probe: Probe = 'ids_valid';

export const chooseProbe = (next: Probe) => {
  probe = next;
};

const sameList = (left: readonly string[], right: readonly string[]): boolean => {
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) {
    if (left[i] !== right[i]) return false;
  }
  return true;
};

const unique = (items: readonly string[]): boolean => {
  for (let i = 0; i < items.length; i += 1) {
    for (let j = i + 1; j < items.length; j += 1) {
      if (items[i] === items[j]) return false;
    }
  }
  return true;
};

const baseAdapter = (envBox?: { env?: Record<string, string> | undefined }): AgentAdapter =>
  ({
    id: 'tool',
    name: 'Tool',
    auth: { allowed: ['none'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: true },
    probe: (env?: Record<string, string>) => {
      if (envBox !== undefined) envBox.env = env;
      return { installed: true };
    },
    run: async function* () {},
    tiers: undefined,
  }) as unknown as AgentAdapter;

export const idsGuardsAndConstructorsHold = () => {
  if (probe !== 'ids_valid' && probe !== 'ids_invalid') return true;
  const guards = [isSessionId, isTurnId, isAdapterId, isRequestId, isTaskId, isAgentId];
  for (const guard of guards) {
    if (!guard('x')) return false;
    if (guard('')) return false;
    if (guard(0)) return false;
    if (guard(null)) return false;
    if (guard(undefined)) return false;
    if (guard(['a'])) return false;
    if (guard({ x: 'a' })) return false;
  }
  if (!isRecord({ a: 1 })) return false;
  if (isRecord(null) || isRecord([]) || isRecord('a') || isRecord(1)) return false;
  if (isReportedState('idle') !== true) return false;
  if (isReportedState('starting') !== false) return false;
  return true;
};

export const errorsCarryCodesAndAssertions = () => {
  if (probe !== 'errors_contract') return true;
  const mismatch = new ContractMismatchError(1, CONTRACT_VERSION);
  if (!(mismatch instanceof DirijenError) || mismatch.code !== 'CONTRACT_MISMATCH') return false;
  if (mismatch.name !== 'ContractMismatchError') return false;
  if (new AdapterNotFoundError('x', ['a', 'b']).code !== 'ADAPTER_NOT_FOUND') return false;
  if (new AdapterNotFoundError('x', []).hint !== 'no adapters are installed') return false;
  if (new AdapterInvalidError('where', 'why').code !== 'ADAPTER_INVALID') return false;
  if (new SessionNotFoundError('s').code !== 'SESSION_NOT_FOUND') return false;
  if (new InvalidStateError('a', 'b').code !== 'INVALID_STATE') return false;
  if (new StateLockedError('/d', 7).code !== 'STATE_LOCKED') return false;
  if (new ModelError('MODEL_UNSUPPORTED', 'm').code !== 'MODEL_UNSUPPORTED') return false;
  if (new PolicyRequiredError('a').code !== 'POLICY_REQUIRED') return false;
  if (new AttentionInvalidError('bad').code !== 'ATTENTION_INVALID') return false;

  let threw = false;
  try {
    assert(0 as never, 'must hold');
  } catch (error) {
    threw = error instanceof DirijenError && error.code === 'INVALID_STATE';
  }
  if (!threw) return false;
  assert(true, 'ok');

  let neverThrew = false;
  try {
    never({ type: 'unknown' } as never);
  } catch (error) {
    neverThrew = error instanceof DirijenError && error.code === 'INVALID_STATE';
  }
  if (!neverThrew) return false;

  let aliasThrew = false;
  try {
    assertNever(0 as never, 'ctx');
  } catch (error) {
    aliasThrew = error instanceof DirijenError && error.message.includes('ctx');
  }
  if (!aliasThrew) return false;

  if (errorMessage(new Error('boom')) !== 'boom') return false;
  if (errorMessage('raw') !== 'raw') return false;
  if (errorMessage(null, 'fallback') !== 'fallback') return false;
  const err = new Error('preserved');
  if (toError(err) !== err) return false;
  if (toError('text').message !== 'text') return false;
  return true;
};

export const attentionVocabularyIsCanonical = () => {
  if (probe !== 'attention_vocab') return true;
  if (!sameList(ATTENTION_KINDS, ['permission', 'question', 'form', 'plan', 'auth', 'trust', 'limit'])) {
    return false;
  }
  if (
    !sameList(ATTENTION_OPTION_KINDS, [
      'allow_once',
      'allow_always',
      'allow_session',
      'reject_once',
      'reject_always',
      'other',
    ])
  ) {
    return false;
  }
  if (
    !sameList(ATTENTION_OUTCOMES, [
      'selected',
      'answers',
      'submitted',
      'approved',
      'rejected',
      'cancelled',
      'timed_out',
      'deferred',
    ])
  ) {
    return false;
  }
  if (!unique(ATTENTION_KINDS) || !unique(ATTENTION_OPTION_KINDS) || !unique(ATTENTION_OUTCOMES)) {
    return false;
  }
  for (const kind of ATTENTION_OPTION_KINDS) {
    if (kind === 'other') continue;
    if (toAttentionOptionKind(kind) !== kind) return false;
  }
  if (toAttentionOptionKind('unknown') !== 'other') return false;
  if (toAttentionOptionKind(undefined) !== 'other') return false;
  if (toAttentionOptionKind(12) !== 'other') return false;
  if (!sameList(ON_NO_ANSWER_VALUES, ['deny', 'cancel', 'defer', 'allow_once'])) return false;
  if (!unique(ON_NO_ANSWER_VALUES)) return false;
  return true;
};

export const commandValidationIsWellFormed = () => {
  if (probe !== 'commands_vocab') return true;
  if (!isCommandName('plan')) return false;
  if (isCommandName('')) return false;
  if (isCommandName('with space')) return false;
  if (isCommandName('tab\tname')) return false;
  const commands = [
    { name: 'a', description: 'A' },
    { name: '', description: 'bad' },
    { name: 'b c', description: 'bad2' },
    { name: 'd', description: 'D', input: { hint: 'x' } },
  ];
  const valid = validCommands(commands);
  if (valid.length !== 2) return false;
  if (valid[0]?.name !== 'a' || valid[1]?.name !== 'd') return false;
  return true;
};

export const eventVocabularyAndStreamProjection = () => {
  if (probe !== 'events_vocab') return true;
  if (!unique(TOOL_KINDS)) return false;
  if (
    !sameList(TOOL_KINDS, ['read', 'edit', 'delete', 'move', 'search', 'execute', 'think', 'fetch', 'other'])
  ) {
    return false;
  }
  if (!unique(AGENT_EVENT_TYPES)) return false;
  for (const required of [
    'session.started',
    'turn.completed',
    'tool.call',
    'tool.result',
    'permission.request',
    'compaction',
    'quota',
    'raw',
  ]) {
    if (!(AGENT_EVENT_TYPES as readonly string[]).includes(required)) return false;
  }
  if (!unique(AGENT_ID_EVENT_TYPES)) return false;
  if (
    !sameList(AGENT_ID_EVENT_TYPES, [
      'text.delta',
      'thinking.delta',
      'tool.call',
      'tool.progress',
      'tool.result',
      'diff',
      'task.started',
      'subagent.started',
      'subagent.finished',
    ])
  ) {
    return false;
  }
  for (const type of AGENT_ID_EVENT_TYPES) {
    if (!isAgentIdEventType(type)) return false;
    if (!carriesAgentId({ type } as AgentEvent)) return false;
  }
  if (isAgentIdEventType('turn.completed') || isAgentIdEventType('session.created')) return false;
  if (carriesAgentId({ type: 'turn.started' } as AgentEvent)) return false;
  const runtimeItem = {
    stream: 'runtime' as const,
    seq: 1,
    at: 10,
    sessionId: 's',
    adapterId: 'a',
    parentSessionId: null,
    event: { type: 'session.created' as const, sessionId: 's' },
  };
  if (toDirijenEvent(runtimeItem as never) !== null) return false;
  const withoutTurn = toDirijenEvent({
    stream: 'agent',
    seq: 2,
    at: 20,
    sessionId: 's',
    adapterId: 'a',
    parentSessionId: null,
    event: { type: 'text.delta', text: 'hi' },
  });
  if (withoutTurn === null) return false;
  if (withoutTurn.seq !== 2 || withoutTurn.at !== 20 || withoutTurn.sessionId !== 's') return false;
  if (withoutTurn.adapterId !== 'a' || withoutTurn.parentSessionId !== null) return false;
  if ('turnId' in withoutTurn) return false;
  if (withoutTurn.type !== 'text.delta' || withoutTurn.text !== 'hi') return false;
  const withTurn = toDirijenEvent({
    stream: 'agent',
    seq: 3,
    at: 30,
    sessionId: 's',
    adapterId: 'a',
    parentSessionId: null,
    turnId: 't1',
    event: { type: 'turn.started' },
  });
  if (withTurn === null || withTurn.turnId !== 't1') return false;
  return true;
};

export const mcpMergePrecedenceRulesHold = () => {
  if (probe !== 'mcp_merge') return true;
  const config: McpServerStatus = {
    name: 'b',
    status: 'configured',
    source: 'config',
    transport: 'stdio',
    target: 'tool',
    scope: 'user',
    tools: ['x'],
    error: 'stale',
  };
  const session: McpServerStatus = { name: 'b', status: 'connecting', source: 'session' };
  const runtime: McpServerStatus = {
    name: 'b',
    status: 'connected',
    source: 'runtime',
    target: 'tool --yes',
  };
  const other: McpServerStatus = { name: 'a', status: 'failed', source: 'config' };
  const merged = mergeMcpStatus([config, other], undefined, [session], [runtime]);
  if (merged.length !== 2) return false;
  if (merged[0]?.name !== 'a' || merged[1]?.name !== 'b') return false;
  const b = merged[1] as McpServerStatus;
  if (b.status !== 'connected' || b.source !== 'runtime') return false;
  if (b.target !== 'tool --yes') return false;
  if (b.transport !== 'stdio' || b.scope !== 'user') return false;
  if (b.tools === undefined || b.tools.length !== 1 || b.tools[0] !== 'x') return false;
  if ('error' in b) return false;
  if (b.tools === config.tools) return false;

  const tier = mergeMcpStatus(
    [{ name: 'n', status: 'configured', source: 'config', target: 'old' }],
    [{ name: 'n', status: 'failed', source: 'config', target: 'new' }],
  );
  if (tier.length !== 1 || tier[0]?.target !== 'new' || tier[0]?.status !== 'failed') return false;

  const sessionBeatsConfig = mergeMcpStatus(
    [{ name: 'n', status: 'needs_auth', source: 'session' }],
    [{ name: 'n', status: 'configured', source: 'config', target: 'fallback' }],
  );
  if (sessionBeatsConfig[0]?.source !== 'session' || sessionBeatsConfig[0]?.target !== 'fallback')
    return false;
  if (mergeMcpStatus([{ name: '', status: 'connected', source: 'runtime' }]).length !== 0) return false;
  return true;
};

export const adapterDefaultsAndValidationHold = () => {
  if (probe !== 'adapter_defaults' && probe !== 'adapter_invalid') return true;
  const adapter = defineAdapter(baseAdapter());
  if (adapter.contract !== CONTRACT_VERSION) return false;
  if (CONTRACT_VERSION !== 2) return false;
  if (adapter.tier !== 'T2') return false;
  if (adapter.capabilities.streaming !== true || adapter.capabilities.resume !== false) return false;
  if (adapter.capabilities.mcp !== false || adapter.capabilities.commands !== false) return false;
  if (adapter.capabilities.login !== false) return false;
  if (adapter.attention.structured !== false || adapter.attention.outcomes.length !== 0) return false;
  if (adapter.attention.persistence !== 'none') return false;

  const structured = defineAdapter({
    ...baseAdapter(),
    tier: 'T0',
    capabilities: { mcp: true, streaming: false },
    attention: { structured: true, kinds: ['question'], outcomes: ['answers'], policyIntercept: true },
  } as never);
  if (structured.tier !== 'T0') return false;
  if (structured.capabilities.streaming !== false || structured.capabilities.mcp !== true) return false;
  if (structured.attention.structured !== true) return false;
  if (structured.attention.outcomes.length !== 1 || structured.attention.outcomes[0] !== 'answers')
    return false;
  if (structured.attention.policyIntercept !== true) return false;

  const cases = [
    { ...baseAdapter(), id: 'Bad' },
    { ...baseAdapter(), id: '' },
    { ...baseAdapter(), id: 'a', run: undefined },
    { ...baseAdapter(), id: 'a', probe: undefined },
  ];
  for (const bad of cases) {
    let threw = false;
    try {
      defineAdapter(bad as never);
    } catch (error) {
      threw = error instanceof AdapterInvalidError && error.code === 'ADAPTER_INVALID';
    }
    if (!threw) return false;
  }
  return true;
};

export const launchEnvNormalizationAndFoldHold = () => {
  if (probe !== 'launch_env') return true;
  if (normalizeLaunchEnv(undefined)['A'] !== undefined) return false;
  if (Object.keys(normalizeLaunchEnv(undefined)).length !== 0) return false;
  const fromMap = normalizeLaunchEnv({ A: '1', B: '2' });
  if (fromMap['A'] !== '1' || fromMap['B'] !== '2') return false;
  const fromList = normalizeLaunchEnv(['A=1', 'B=2=3', 'bad', '=nope', 'C=4', 'D=']);
  if (fromList['A'] !== '1') return false;
  if (fromList['B'] !== '2=3') return false;
  if (fromList['C'] !== '4') return false;
  if (fromList['D'] !== '') return false;
  if ('bad' in fromList) return false;
  if (Object.keys(fromList).length !== 4) return false;

  const plain = baseAdapter();
  if (withLaunchEnv(plain, undefined) !== plain) return false;
  if (withLaunchEnv(plain, {}) !== plain) return false;
  const box: { env?: Record<string, string> } = {};
  const recording = defineAdapter(baseAdapter(box) as never);
  const folded = withLaunchEnv(recording, ['X=adapter', 'Y=2']);
  if (folded === recording) return false;
  if (folded.probe === recording.probe) return false;
  if (folded.run === recording.run) return false;
  (folded.probe as (env?: Record<string, string>) => unknown)({ X: 'caller', Z: 'caller' });
  if (box.env === undefined) return false;
  if (box.env['X'] !== 'adapter' || box.env['Y'] !== '2' || box.env['Z'] !== 'caller') return false;

  if (withSyncedPwd(undefined, undefined) !== undefined) return false;
  const staleEnv = { KEEP: '1', PWD: '/old' };
  if (withSyncedPwd(staleEnv, '') !== staleEnv) return false;
  const synced = withSyncedPwd(staleEnv, '/workspace');
  if (synced === undefined || synced['KEEP'] !== '1' || synced['PWD'] !== '/workspace') return false;
  if (staleEnv['PWD'] !== '/old') return false;

  const receivers: Array<unknown> = [];
  const methodAdapter = {
    ...baseAdapter(),
    probe: function (this: unknown, _env?: Record<string, string>) {
      receivers.push(this);
      return { installed: true };
    },
    models: function (this: unknown, _env?: Record<string, string>) {
      receivers.push(this);
      return [] as never;
    },
  } as unknown as AgentAdapter;
  const wrappedMethod = withLaunchEnv(methodAdapter, { M: '1' });
  void wrappedMethod.probe({ A: 'caller' });
  void wrappedMethod.models?.({ A: 'caller' });
  if (receivers.length !== 2) return false;
  if (receivers[0] !== methodAdapter || receivers[1] !== methodAdapter) return false;
  return true;
};

export const canonicalPureHelpersHold = () => {
  if (probe !== 'pure_helpers') return true;
  if (!isRecord({ a: 1 }) || isRecord(null) || isRecord([]) || isRecord('a')) return false;
  const parsed = parseJson('{"a":1}');
  if (!isRecord(parsed) || parsed['a'] !== 1) return false;
  if (parseJson('{bad') !== undefined || parseJson(42) !== undefined) return false;
  if (parseJson('null') !== null) return false;
  if (escapeRegex('a.b*c?') !== 'a\\.b\\*c\\?') return false;
  if (fnv1a32('') !== 0x811c9dc5 || fnv1a32('a') !== 0xe40c292c) return false;
  if (fnv1a32('foobar') !== 0xbf9cf968 || fnv1a32Hex('foobar') !== 'bf9cf968') return false;
  if (fnv1a32Hex('') !== '811c9dc5') return false;
  return true;
};
