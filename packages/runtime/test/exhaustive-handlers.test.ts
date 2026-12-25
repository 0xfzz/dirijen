/**
 * Exhaustive protocol dispatch guards: unknown event/block/role/view variants
 * fail loudly instead of being silently dropped, while explicitly ignored
 * variants remain no-ops.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AgentEvent, Block, Message, RuntimeEvent, Session, StreamItem } from '@dirijen/protocol';
import { createBus } from '../src/bus.ts';
import { ingestToolEvent } from '../src/media.ts';
import { buildDigest } from '../src/recall.ts';
import { createEventReducer } from '../src/sessions/session/reducer.ts';
import { createTurnConsumeState } from '../src/sessions/session/turn-consume-state.ts';
import { extractIndexText } from '../src/store-search.ts';
import { createProjector, project } from '../src/transcript.ts';
import { buildSessionView, compileTranscript } from '../src/views/compiler.ts';
import { buildTranscriptIr } from '../src/views/ir.ts';

function unhandled(error: unknown): boolean {
  return (error as { code?: string }).code === 'INVALID_STATE';
}

function runtimeItem(event: RuntimeEvent): StreamItem {
  return { stream: 'runtime', seq: 1, at: 1, sessionId: 'ses_1', event };
}

function agentItem(event: AgentEvent): StreamItem {
  return {
    stream: 'agent',
    seq: 1,
    at: 1,
    sessionId: 'ses_1',
    adapterId: 'adapter-a',
    parentSessionId: null,
    event,
  };
}

function message(blocks: Block[], role: Message['role'] = 'assistant'): Message {
  return { id: 'm1', sessionId: 'ses_1', seq: 1, at: 1, role, blocks };
}

const compiledFixture = () =>
  compileTranscript({
    sessionId: 'ses_1',
    messages: [message([{ type: 'text', text: 'safe body' }], 'user')],
    projectionHeadSeq: 1,
    source: 'dirijen-log',
    redact: false,
  });

test('transcript projection throws on an unknown protocol event variant', () => {
  const unknownRuntime = { type: 'future.runtime.variant' } as unknown as RuntimeEvent;
  const unknownAgent = { type: 'future.agent.variant' } as unknown as AgentEvent;
  assert.throws(() => project([runtimeItem(unknownRuntime)]), unhandled);
  assert.throws(() => project([agentItem(unknownAgent)]), unhandled);
  const projector = createProjector();
  assert.throws(() => projector.apply(runtimeItem(unknownRuntime)), unhandled);
});

test('session reducer throws on an unknown agent event variant', () => {
  const reduce = createEventReducer({
    bus: createBus({ now: () => 0 }),
    lifecycle: {
      require: () => {
        throw new Error('unused');
      },
      touch: () => undefined,
      setState: () => undefined,
      settleState: () => undefined,
      recoverState: () => undefined,
    },
    models: {
      list: async () => [],
      assertKnown: async () => undefined,
      learn: () => undefined,
      invalidate: () => undefined,
    },
  });
  const unknown = { type: 'future.agent.variant' } as unknown as AgentEvent;
  assert.throws(() => reduce({} as Session, unknown), unhandled);
});

test('store-search extraction throws on unknown stream event variants', () => {
  assert.throws(
    () => extractIndexText(runtimeItem({ type: 'future.runtime.variant' } as unknown as RuntimeEvent)),
    unhandled,
  );
  assert.throws(
    () => extractIndexText(agentItem({ type: 'future.agent.variant' } as unknown as AgentEvent)),
    unhandled,
  );
});

test('media ingestion and lifetime accounting throw on unknown event variants', async () => {
  const unknown = { type: 'future.agent.variant' } as unknown as AgentEvent;
  await assert.rejects(() => ingestToolEvent(unknown, undefined), unhandled);
  const state = createTurnConsumeState();
  assert.throws(() => state.observe(unknown), unhandled);
});

test('transcript IR, digest, and view compiler reject unknown block/role/view variants', () => {
  const unknownBlock = { type: 'future.block' } as unknown as Block;
  const badBlockMessage = message([unknownBlock]);
  assert.throws(
    () =>
      buildTranscriptIr({
        sessionId: 'ses_1',
        messages: [badBlockMessage],
        projectionHeadSeq: 1,
        source: 'dirijen-log',
      }),
    unhandled,
  );

  const badRoleMessage = message([{ type: 'text', text: 'body' }], 'future' as Message['role']);
  assert.throws(
    () =>
      buildTranscriptIr({
        sessionId: 'ses_1',
        messages: [badRoleMessage],
        projectionHeadSeq: 1,
        source: 'dirijen-log',
      }),
    unhandled,
  );

  const digestSession = {
    id: 'ses_1',
    adapterId: 'adapter-a',
    cwd: '/workspace',
    updatedAt: 0,
    state: 'idle',
  } as Session;
  assert.throws(() => buildDigest(digestSession, [badBlockMessage]), unhandled);

  const compiled = compiledFixture();
  assert.throws(() => buildSessionView(compiled, { view: 'future' as never }), unhandled);
});

test('explicitly ignored protocol variants remain no-ops', () => {
  const items: StreamItem[] = [
    runtimeItem({ type: 'session.state', sessionId: 'ses_1', state: 'idle' }),
    runtimeItem({ type: 'stream.lagged', fromSeq: 0, toSeq: 1, missed: 1 }),
    runtimeItem({
      type: 'recall.skipped',
      sessionId: 'ses_1',
      turnId: 'turn_1',
      reason: 'error',
    }),
    agentItem({ type: 'raw', transport: 'synthetic', payload: { x: 1 } }),
    agentItem({ type: 'session.info', title: 'ignored title' }),
    agentItem({ type: 'quota', status: 'allowed' }),
  ];
  assert.deepEqual(project(items), []);
  assert.equal(extractIndexText(items[0] as StreamItem), null);
  assert.equal(extractIndexText(items[3] as StreamItem), null);

  const reduce = createEventReducer({
    bus: createBus({ now: () => 0 }),
    lifecycle: {
      require: () => {
        throw new Error('unused');
      },
      touch: () => undefined,
      setState: () => undefined,
      settleState: () => undefined,
      recoverState: () => undefined,
    },
    models: {
      list: async () => [],
      assertKnown: async () => undefined,
      learn: () => undefined,
      invalidate: () => undefined,
    },
  });
  const session = {
    id: 'ses_1',
    adapterId: 'adapter-a',
    parentSessionId: null,
    cwd: '/workspace',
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
  } satisfies Session;
  reduce(session, { type: 'text.delta', text: 'ignored delta' });
  assert.equal(session.state, 'idle');
  assert.equal(session.lastSeq, 0);
});
