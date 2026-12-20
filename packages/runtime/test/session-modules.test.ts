/**
 * Unit tests for the pure `core/session/*` modules.
 *
 * These exist because the refactor made them separable: each one takes plain
 * values, so it is tested here with no runtime, no store and no process.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AgentAdapter, CreateSession, Session } from '@dirijen/protocol';
import { CONTRACT_VERSION, DirijenError, InvalidStateError, ModelError } from '@dirijen/protocol';
import { createBus } from '../src/bus.ts';
import type { PolicyEngine } from '../src/policy.ts';
import { createSessionFactory } from '../src/sessions/session/factory.ts';
import {
  assertKnownEffort,
  assertKnownMode,
  assertPromptable,
  assertSelectable,
  assertTurnOptions,
  knownEfforts,
  requireCapability,
} from '../src/sessions/session/guards.ts';
import { endedState, mergeSignals } from '../src/sessions/session/turn.ts';
import type { Store } from '../src/store.ts';

const baseAdapter: AgentAdapter = {
  contract: CONTRACT_VERSION,
  id: 'fake',
  name: 'Fake',
  tier: 'T2',
  capabilities: { streaming: true, resume: false, mcp: false, images: false },
  auth: { allowed: ['api-key'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
  attention: {
    structured: true,
    kinds: [],
    outcomes: [],
    persistence: 'none',
    policyBinding: false,
    policyIntercept: false,
  },
  probe: async () => ({ installed: false, reason: 'test double' }),
  async *run() {},
};
const adapter = (
  over: Partial<Omit<AgentAdapter, 'capabilities' | 'attention'>> & {
    capabilities?: Partial<AgentAdapter['capabilities']>;
    attention?: Partial<AgentAdapter['attention']>;
  } = {},
): AgentAdapter => {
  const { capabilities, attention, ...rest } = over;
  return {
    ...baseAdapter,
    ...rest,
    capabilities: { ...baseAdapter.capabilities, ...capabilities },
    attention: { ...baseAdapter.attention, ...attention },
  };
};

const baseSession: Session = {
  id: 'ses_test',
  adapterId: 'fake',
  parentSessionId: null,
  cwd: '/tmp',
  state: 'idle',
  nativeId: null,
  forkFrom: null,
  commands: [],
  availableModes: [],
  availableEfforts: [],
  createdAt: 0,
  updatedAt: 0,
  lastSeq: 0,
  pendingAttention: [],
  generation: 0,
  preAuthorized: false,
  onNoAnswer: 'deny',
  preAuthorize: null,
};
const session = (over: Partial<Session> = {}): Session => ({ ...baseSession, ...over });

test('requireCapability — only an explicit false refuses', () => {
  assert.doesNotThrow(() => requireCapability(adapter({ capabilities: {} }), 'fork', 'fork'));
  assert.doesNotThrow(() => requireCapability(adapter({ capabilities: { fork: true } }), 'fork', 'fork'));
  assert.throws(
    () => requireCapability(adapter({ capabilities: { fork: false } }), 'fork', 'fork a session'),
    (error: unknown) => error instanceof DirijenError && /cannot fork a session/.test(error.message),
  );
});

test('assertSelectable — refuses a model the adapter cannot apply', () => {
  assert.throws(
    () => assertSelectable(adapter({ capabilities: { selectModel: false } }), 'm1'),
    (error: unknown) => error instanceof ModelError && error.code === 'MODEL_UNSUPPORTED',
  );
  assert.doesNotThrow(() => assertSelectable(adapter(), 'm1'));
});

test('assertKnownMode — prefers what the harness reported over the declared map', () => {
  const declared = adapter({ permissionModes: () => [{ id: 'ask' }] });
  const learned = session({ availableModes: [{ id: 'plan' }] });
  assert.doesNotThrow(() => assertKnownMode(declared, 'plan', learned));
  assert.throws(() => assertKnownMode(declared, 'ask', learned), /not a mode/);
  // Nothing known at all must never block: "we could not list" is not "no".
  assert.doesNotThrow(() => assertKnownMode(adapter(), 'anything'));
});

test('knownEfforts/assertKnownEffort — learned (per-model) levels beat the declared list', () => {
  const declared = adapter({ effortLevels: () => [{ id: 'low' }, { id: 'high' }] });
  const learned = session({ availableEfforts: [{ id: 'medium', name: 'Medium' }] });
  assert.deepEqual(knownEfforts(declared, learned), [{ id: 'medium', name: 'Medium' }]);
  assert.deepEqual(knownEfforts(declared), [{ id: 'low' }, { id: 'high' }]);
  assert.deepEqual(knownEfforts(adapter()), []);
  assert.doesNotThrow(() => assertKnownEffort(declared, 'medium', learned));
  // A level only the DECLARED list offers is refused once learning narrows it:
  // the current model will not accept it.
  assert.throws(() => assertKnownEffort(declared, 'high', learned), /not a thinking\/effort level/);
  assert.doesNotThrow(() => assertKnownEffort(declared, 'high'));
  // Nothing known at all must never block, like modes.
  assert.doesNotThrow(() => assertKnownEffort(adapter(), 'anything'));
});

test('assertTurnOptions — each extra is gated by its own capability', () => {
  const none = adapter({ capabilities: { images: false, structuredOutput: false, effort: false } });
  assert.throws(
    () => assertTurnOptions(none, { attachments: [{ uri: 'a', mediaType: 'image/png' }] }),
    /attachments/,
  );
  assert.throws(() => assertTurnOptions(none, { outputSchema: {} }), /output schema/);
  assert.throws(() => assertTurnOptions(none, { effort: 'high' }), /effort/);
  assert.doesNotThrow(() => assertTurnOptions(none, {}));
});

test('assertPromptable — a blocked session is promptable only once its turn is gone', () => {
  assert.doesNotThrow(() => assertPromptable(session({ state: 'idle' }), false));
  assert.doesNotThrow(() => assertPromptable(session({ state: 'blocked' }), false));
  assert.throws(() => assertPromptable(session({ state: 'blocked' }), true), InvalidStateError);
  assert.throws(() => assertPromptable(session({ state: 'working' }), true), InvalidStateError);
});

test('endedState — how a turn leaves its session', () => {
  assert.equal(endedState('cancelled', false), 'cancelled');
  assert.equal(endedState('error', true), 'errored', 'an error outranks an outstanding question');
  assert.equal(endedState('end_turn', true), 'blocked');
  assert.equal(endedState('end_turn', false), 'idle');
});

test('mergeSignals — either side aborting aborts the merged signal', () => {
  const a = new AbortController();
  const b = new AbortController();
  const merged = mergeSignals(a.signal, b.signal);
  assert.equal(merged.aborted, false);
  b.abort(new Error('from b'));
  assert.equal(merged.aborted, true);
  assert.equal((merged.reason as Error).message, 'from b');

  assert.equal(mergeSignals(a.signal, undefined), a.signal, 'no second signal means no wrapper');
  const done = AbortSignal.abort();
  assert.equal(mergeSignals(a.signal, done), done, 'an already-aborted signal wins outright');
});

// --- factory ---------------------------------------------------------------

const fakeStore = (existing: string[] = []): Store => {
  const sessions = new Map(existing.map((id) => [id, session({ id })]));
  return {
    readonly: false,
    search: () => [],
    putSession: (s) => {
      sessions.set(s.id, s);
    },
    touchSession: () => {},
    getSession: (id) => sessions.get(id),
    allSessions: () => [...sessions.values()],
    deleteSession: (id) => {
      sessions.delete(id);
    },
    putRequest: () => {},
    getRequest: () => undefined,
    sessionRequests: () => [],
    append: () => {},
    readLog: async () => [],
    load: async () => {},
    flush: async () => {},
    close: async () => {},
    recallStats: () => ({ sessions: sessions.size, chunks: 0 }),
    rebuildSearchIndex: () => ({ sessions: sessions.size, chunks: 0 }),
  };
};
const policy = (empty: boolean): PolicyEngine => ({
  add: () => 0,
  isEmpty: () => empty,
  rules: () => [],
  explain: () => ({ action: 'reject_once', rule: null, reason: 'test' }),
  forgetSession: () => 0,
});
const init: CreateSession = { adapterId: 'fake', cwd: '/tmp' };

test('factory — a session id never collides with one already on disk', () => {
  const factory = createSessionFactory({
    store: fakeStore(['ses_1', 'ses_2']),
    policy: policy(false),
    defaultOnNoAnswer: 'deny',
    now: () => 7,
  });
  const built = factory.build(adapter(), init, 'deny');
  assert.equal(built.id, 'ses_3');
  assert.equal(built.state, 'starting');
  assert.equal(built.createdAt, 7);
});

test('factory — a session id never reuses an id still present in bus history', () => {
  const factory = createSessionFactory({
    store: fakeStore(['ses_1', 'ses_3']),
    bus: (() => {
      const bus = createBus({ now: () => 0 });
      bus.publishRuntime({ type: 'session.deleted', sessionId: 'ses_2' }, 'ses_2');
      bus.publishRuntime({ type: 'session.deleted', sessionId: 'ses_4' }, 'ses_4');
      return bus;
    })(),
    policy: policy(false),
    defaultOnNoAnswer: 'deny',
    now: () => 9,
  });
  const built = factory.build(adapter(), init, 'deny');
  assert.equal(built.id, 'ses_5');
});

test('factory — a harness that cannot ask needs a policy or an explicit onNoAnswer', () => {
  const blind = adapter({ attention: { structured: false } });
  const empty = createSessionFactory({
    store: fakeStore(),
    policy: policy(true),
    defaultOnNoAnswer: 'deny',
    now: () => 0,
  });
  assert.throws(() => empty.resolveNoAnswer(blind, init), /no policy was supplied/);
  assert.equal(empty.resolveNoAnswer(blind, { ...init, onNoAnswer: 'deny' }), 'deny');
  // `defer` with nobody to answer is a deadlock dressed as a policy.
  assert.throws(
    () => empty.resolveNoAnswer(blind, { ...init, onNoAnswer: 'defer' }),
    /no policy was supplied/,
  );
  // A structured harness can ask, so the default applies.
  assert.equal(empty.resolveNoAnswer(adapter(), init), 'deny');
});
