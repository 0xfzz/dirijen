/**
 * Unit tests for the `transport/acp/*` modules, with no child process.
 *
 * The RPC client takes a `write` function, so a scripted "agent" is just a closure
 * that answers frames. That is what the split bought: the handshake and the inbound
 * handler are testable as plain functions.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AgentEvent, AttentionOutcome } from '@dirijen/core/adapter';
import { establishSession } from '../src/transport/handshake.ts';
import { createInboundHandler } from '../src/transport/inbound.ts';
import { eventsFromUpdate, type RpcMessage } from '../src/transport/protocol.ts';
import { createRpcClient } from '../src/transport/rpc.ts';

type Reply = (params: Record<string, unknown>) => Record<string, unknown> | { error: unknown };

/** An in-memory agent: answers each request from `replies`, and records what it saw. */
function scriptedAgent(replies: Record<string, Reply>) {
  const seen: Array<{ method: string; params: Record<string, unknown> }> = [];
  const written: unknown[] = [];
  let rpc: ReturnType<typeof createRpcClient>;
  rpc = createRpcClient((frame) => {
    const message = JSON.parse(frame) as RpcMessage;
    written.push(message);
    if (message.id === undefined || !message.method) return;
    const params = (message.params ?? {}) as Record<string, unknown>;
    seen.push({ method: message.method, params });
    const reply = replies[message.method]?.(params) ?? {};
    // Answer asynchronously, as a real process would.
    queueMicrotask(() =>
      rpc.settle({
        jsonrpc: '2.0',
        id: message.id,
        ...('error' in reply ? reply : { result: reply }),
      } as RpcMessage),
    );
  });
  return { rpc, seen, written };
}

test('rpc — a response settles only the request that caused it', async () => {
  const sent: string[] = [];
  const rpc = createRpcClient((frame) => sent.push(frame));
  const a = rpc.request('a', {});
  const b = rpc.request('b', {});
  assert.equal(rpc.settle({ jsonrpc: '2.0', id: '2', result: { n: 2 } }), true);
  assert.deepEqual((await b).result, { n: 2 });
  assert.equal(rpc.settle({ jsonrpc: '2.0', id: '2', result: {} }), false, 'a duplicate settles nothing');
  assert.equal(
    rpc.settle({ jsonrpc: '2.0', id: '9', method: 'x' }),
    false,
    'a request FROM the peer is not a response',
  );
  rpc.settle({ jsonrpc: '2.0', id: '1', result: { n: 1 } });
  assert.deepEqual((await a).result, { n: 1 });
  assert.equal(sent.length, 2);
});

test('rpc — rejectAll rejects all in-flight requests on EOF', async () => {
  const rpc = createRpcClient(() => {});
  const settled = rpc.request('done', {});
  rpc.settle({ jsonrpc: '2.0', id: '1', result: { ok: true } });
  assert.deepEqual((await settled).result, { ok: true });

  const inflightA = rpc.request('initialize', {});
  const inflightB = rpc.request('session/prompt', {});
  rpc.rejectAll('stdout closed');

  await assert.rejects(inflightA, { code: 'INVALID_STATE', message: /initialize: stdout closed/ });
  await assert.rejects(inflightB, { code: 'INVALID_STATE', message: /session\/prompt: stdout closed/ });
});

test('handshake — a new session sends initialize then session/new', async () => {
  const { rpc, seen } = scriptedAgent({
    initialize: () => ({ agentCapabilities: {} }),
    'session/new': () => ({
      sessionId: 's1',
      modes: { currentModeId: 'default', availableModes: [{ id: 'default' }] },
    }),
  });
  const session = await establishSession(rpc, { cwd: '/w' });
  assert.deepEqual(
    seen.map((s) => s.method),
    ['initialize', 'session/new'],
  );
  assert.equal(session.sessionId, 's1');
  assert.equal(session.currentMode, 'default');
  assert.deepEqual(
    session.offeredModes.map((m) => m.id),
    ['default'],
  );
});

test('handshake — resume prefers session/resume, falls back to load, else refuses', async () => {
  const resumable = scriptedAgent({
    initialize: () => ({ agentCapabilities: { sessionCapabilities: { resume: {} }, loadSession: true } }),
    'session/resume': () => ({ sessionId: 's1' }),
  });
  await establishSession(resumable.rpc, { cwd: '/w', resume: 's1' });
  assert.equal(resumable.seen[1]?.method, 'session/resume');

  const loadable = scriptedAgent({
    initialize: () => ({ agentCapabilities: { loadSession: true } }),
    'session/load': () => ({ sessionId: 's1' }),
  });
  await establishSession(loadable.rpc, { cwd: '/w', resume: 's1' });
  assert.equal(loadable.seen[1]?.method, 'session/load');

  const bare = scriptedAgent({ initialize: () => ({ agentCapabilities: {} }) });
  await assert.rejects(
    establishSession(bare.rpc, { cwd: '/w', resume: 's1' }),
    /neither session\/resume nor loadSession/,
  );
});

test('handshake — an undeclared transport and a fork without an extension are refused', async () => {
  const stdioOnly = scriptedAgent({ initialize: () => ({ agentCapabilities: {} }) });
  await assert.rejects(
    establishSession(stdioOnly.rpc, {
      cwd: '/w',
      mcpServers: [{ name: 'r', transport: 'http', url: 'http://x' }],
    }),
    /MCP over 'http'/,
  );
  const noFork = scriptedAgent({ initialize: () => ({ agentCapabilities: {} }) });
  await assert.rejects(establishSession(noFork.rpc, { cwd: '/w', fork: 'p' }), /no session\/fork/);
});

test('handshake — a canonical mode is translated, then validated against what the agent offers', async () => {
  const modes = { set: { method: 'session/set_mode', params: (v: { session: string; mode: string }) => v } };
  const replies = {
    initialize: () => ({ agentCapabilities: {} }),
    'session/new': () => ({ sessionId: 's1', modes: { availableModes: [{ id: 'auto' }] } }),
    'session/set_mode': () => ({}),
  };
  const ok = scriptedAgent(replies);
  await establishSession(ok.rpc, { cwd: '/w', permissionMode: 'bypass', modes, modeMap: { bypass: 'auto' } });
  assert.deepEqual(ok.seen.at(-1)?.params, { session: 's1', mode: 'auto' }, "sent in the agent's vocabulary");

  const bad = scriptedAgent(replies);
  await assert.rejects(
    establishSession(bad.rpc, { cwd: '/w', permissionMode: 'ask', modes, modeMap: { ask: 'nope' } }),
    /no mode 'nope'/,
  );
});

// --- inbound ---------------------------------------------------------------

const permission = (id: number): RpcMessage => ({
  jsonrpc: '2.0',
  id,
  method: 'session/request_permission',
  params: {
    toolCall: { title: 'Run rm' },
    options: [
      { optionId: 'yes', kind: 'allow_once', name: 'Yes' },
      { optionId: 'no', kind: 'reject_once', name: 'No' },
    ],
  },
});

function inbound(onRequest?: (draft: unknown) => Promise<AttentionOutcome>) {
  const events: AgentEvent[] = [];
  const written: Array<Record<string, unknown>> = [];
  const rpc = createRpcClient((frame) => written.push(JSON.parse(frame)));
  const handle = createInboundHandler(
    rpc,
    {
      attention: () =>
        onRequest
          ? {
              canAsk: true,
              interactive: true,
              onNoAnswer: 'deny',
              onRequest: onRequest as never,
            }
          : undefined,
    },
    (event) => events.push(event),
  );
  return { handle, events, written };
}

test('inbound — with nobody to ask, a permission request is REFUSED, never left hanging', async () => {
  const { handle, written } = inbound(undefined);
  await handle(permission(7));
  assert.deepEqual(written[0]?.result, { outcome: { outcome: 'selected', optionId: 'no' } });
});

test('inbound — an approval is answered with the matching native option', async () => {
  const { handle, written } = inbound(async () => ({ type: 'approved' }));
  await handle(permission(8));
  assert.deepEqual(written[0]?.result, { outcome: { outcome: 'selected', optionId: 'yes' } });
});

test('inbound — a throwing attention hook still answers, with a refusal', async () => {
  const { handle, written } = inbound(async () => {
    throw new Error('router down');
  });
  await handle(permission(9));
  assert.deepEqual(written[0]?.result, { outcome: { outcome: 'selected', optionId: 'no' } });
});

test('inbound — a notification becomes events; an unknown agent request gets an empty reply', async () => {
  const { handle, events, written } = inbound(undefined);
  await handle({
    jsonrpc: '2.0',
    method: 'session/update',
    params: { update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'hi' } } },
  });
  assert.deepEqual(events, [{ type: 'text.delta', text: 'hi' }]);
  await handle({ jsonrpc: '2.0', id: 3, method: 'fs/read_text_file', params: {} });
  assert.deepEqual(written[0], { jsonrpc: '2.0', id: 3, result: {} });
});

test('eventsFromUpdate — preserves kind/locations, forwards in_progress updates, and handles cancelled/diff content', () => {
  assert.deepEqual(
    eventsFromUpdate({
      sessionUpdate: 'tool_call',
      toolCallId: 'tc_1',
      title: 'read',
      kind: 'read',
      status: 'pending',
      locations: [],
      rawInput: {},
    }),
    [
      {
        type: 'tool.call',
        id: 'tc_1',
        name: 'read',
        title: 'read',
        kind: 'read',
      },
    ],
  );

  assert.deepEqual(
    eventsFromUpdate({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'tc_1',
      status: 'in_progress',
      kind: 'read',
      title: 'read',
      locations: [{ path: '/work/.env', line: 2 }],
      rawInput: { filePath: '/work/.env' },
    }),
    [
      {
        type: 'tool.call',
        id: 'tc_1',
        name: 'read',
        input: { filePath: '/work/.env' },
        title: 'read',
        kind: 'read',
        locations: [{ path: '/work/.env', line: 2 }],
      },
    ],
  );

  assert.deepEqual(
    eventsFromUpdate({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'tc_1',
      status: 'completed',
      title: 'work/.env',
      content: [{ type: 'diff', path: '/work/.env', oldText: 'a', newText: 'b' }],
      rawOutput: { output: 'updated' },
    }),
    [
      {
        type: 'tool.result',
        id: 'tc_1',
        status: 'ok',
        title: 'work/.env',
        result: {
          output: 'updated',
          content: [{ type: 'diff', path: '/work/.env', oldText: 'a', newText: 'b' }],
        },
      },
    ],
  );

  assert.deepEqual(
    eventsFromUpdate({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'tc_2',
      status: 'cancelled',
      title: 'Cancelled by user',
    }),
    [
      {
        type: 'tool.result',
        id: 'tc_2',
        status: 'declined',
        title: 'Cancelled by user',
      },
    ],
  );
});

test('eventsFromUpdate — ACP compaction updates and declared vendor markers become one lifecycle', () => {
  assert.deepEqual(
    eventsFromUpdate({ sessionUpdate: 'compaction_update', compactionId: 'c1', status: 'in_progress' }),
    [{ type: 'compaction', status: 'started' }],
  );
  assert.deepEqual(
    eventsFromUpdate({ sessionUpdate: 'compaction_update', compactionId: 'c1', status: 'completed' }),
    [{ type: 'compaction', status: 'completed' }],
  );
  assert.deepEqual(
    eventsFromUpdate({
      sessionUpdate: 'compaction_summary_chunk',
      compactionId: 'c1',
      content: { type: 'text', text: 'x' },
    }),
    [],
  );
  assert.deepEqual(
    eventsFromUpdate({
      sessionUpdate: 'compaction_update',
      compactionId: 'c2',
      status: 'failed',
      error: 'nothing to compact',
    }),
    [
      { type: 'compaction', status: 'failed' },
      { type: 'error', message: 'nothing to compact' },
    ],
  );
  assert.deepEqual(
    eventsFromUpdate(
      { sessionUpdate: 'session_info_update', _meta: { vendor: { status: 'completed' } } },
      (update) => {
        const meta = update._meta;
        if (typeof meta !== 'object' || meta === null || !('vendor' in meta)) return null;
        return [{ type: 'compaction', status: 'completed' }] as AgentEvent[];
      },
    ),
    [{ type: 'compaction', status: 'completed' }],
  );
});
