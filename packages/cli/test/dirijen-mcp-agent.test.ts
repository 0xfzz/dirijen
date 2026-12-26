/**
 * T-03/T-20 agent coordination MCP tools over an injected host bridge:
 * method/action/param mapping, bounded waits/ask deadlines, cancellation,
 * actor-override rejection, structured error payloads, and token redaction.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  BROKER_METHOD_BINDINGS,
  type BridgeFetch,
  type BridgeFetchInit,
  type BridgeFetchResponse,
  createBridgeClientFromEnv,
  createDirijenMcpServer,
} from '../src/mcp/index.ts';

interface BridgeRequest {
  readonly url: string;
  readonly init: BridgeFetchInit;
  readonly body: Record<string, unknown>;
}

function response(payload: unknown, status = 200, statusText = 'OK'): BridgeFetchResponse {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText,
    text: async () => (typeof payload === 'string' ? payload : JSON.stringify(payload)),
  };
}

function fakeBridge(
  handler: (
    body: Record<string, unknown>,
    init: BridgeFetchInit,
  ) => Promise<BridgeFetchResponse> | BridgeFetchResponse,
): { fetch: BridgeFetch; requests: BridgeRequest[] } {
  const requests: BridgeRequest[] = [];
  const fetch: BridgeFetch = async (url, init) => {
    const body = JSON.parse(init.body ?? '{}') as Record<string, unknown>;
    requests.push({ url, init, body });
    return handler(body, init);
  };
  return { fetch, requests };
}

function envWithBridge(overrides: Record<string, string | undefined> = {}) {
  return {
    DIRIJEN_SESSION_ID: 'ses_1',
    DIRIJEN_STATE_DIR: '/tmp/state',
    DIRIJEN_MCP_BRIDGE_URL: 'http://127.0.0.1:43123',
    DIRIJEN_MCP_TOKEN: 'synthetic-test-token',
    ...overrides,
  };
}

function parseToolText(raw: Record<string, unknown>): {
  readonly isError: boolean;
  readonly text: string;
  readonly json: Record<string, unknown>;
} {
  const result = raw['result'] as { content: Array<{ text: string }>; isError?: boolean };
  const text = result.content[0]?.text ?? '';
  const parsed = JSON.parse(text) as unknown;
  assert.equal(typeof parsed, 'object');
  assert.notEqual(parsed, null);
  assert.equal(Array.isArray(parsed), false);
  return {
    isError: result.isError === true,
    text,
    json: parsed as Record<string, unknown>,
  };
}

async function callTool(
  server: ReturnType<typeof createDirijenMcpServer>,
  id: number | string,
  name: string,
  args: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<Record<string, unknown>> {
  const response = await server.handleMessage(
    JSON.stringify({
      jsonrpc: '2.0',
      id,
      method: 'tools/call',
      params: { name, arguments: args },
    }),
    signal !== undefined ? { signal } : {},
  );
  assert.ok(response);
  return response;
}

test('agent tools map actions and params to broker methods through /v1/agent', async () => {
  const okResult = { ok: true, result: { done: true } };
  const { fetch, requests } = fakeBridge(() => response(okResult));
  const server = createDirijenMcpServer({
    env: envWithBridge(),
    fetch,
    agentOptions: { defaultWaitTimeoutMs: 20, maxWaitTimeoutMs: 30 },
  });

  const send = await callTool(server, 1, 'agent_send', {
    to: 'impl',
    body: 'implement the task',
    kind: 'instruction',
    onBusy: 'queue',
    meta: { taskId: 't1' },
  });
  assert.equal(parseToolText(send).isError, false);
  const sendRequest = requests.at(-1);
  assert.ok(sendRequest);
  assert.equal(sendRequest.url, 'http://127.0.0.1:43123/v1/agent');
  assert.equal(sendRequest.init.headers['authorization'], 'Bearer synthetic-test-token');
  assert.deepEqual(sendRequest.body, {
    method: 'messages.send',
    params: {
      to: 'impl',
      body: 'implement the task',
      kind: 'instruction',
      onBusy: 'queue',
      meta: { taskId: 't1' },
    },
  });

  const catalogMethods = [
    { action: 'list', args: { action: 'list', cwd: '/workspace' }, method: 'catalog.list' },
    { action: 'get', args: { action: 'get', id: 'p1' }, method: 'catalog.get' },
    {
      action: 'recommend',
      args: { action: 'recommend', capabilities: ['implement'], maxCostTier: 'standard' },
      method: 'catalog.recommend',
    },
    { action: 'discover', args: { action: 'discover' }, method: 'catalog.discover' },
  ] as const;
  for (const [index, entry] of catalogMethods.entries()) {
    const result = await callTool(server, 100 + index, 'agent_catalog', entry.args);
    assert.equal(parseToolText(result).isError, false);
    const request = requests.at(-1);
    assert.equal(request?.body['method'], entry.method);
    assert.equal(Object.hasOwn(request?.body['params'] as Record<string, unknown>, 'action'), false);
  }

  const stateCases = [
    {
      args: { action: 'get', key: 'k1' },
      method: 'state.get',
      params: { key: 'k1' },
    },
    {
      args: { action: 'put', key: 'k1', value: null, expectedVersion: 0 },
      method: 'state.put',
      params: { key: 'k1', value: null, expectedVersion: 0 },
    },
    {
      args: { action: 'list', prefix: 'p:', limit: 5 },
      method: 'state.list',
      params: { prefix: 'p:', limit: 5 },
    },
    {
      args: { action: 'delete', key: 'k1', expectedVersion: 2 },
      method: 'state.delete',
      params: { key: 'k1', expectedVersion: 2 },
    },
  ] as const;
  for (const [index, entry] of stateCases.entries()) {
    const result = await callTool(server, 200 + index, 'agent_state', entry.args);
    assert.equal(parseToolText(result).isError, false);
    const request = requests.at(-1);
    assert.equal(request?.body['method'], entry.method);
    assert.deepEqual(request?.body['params'], entry.params);
  }

  const runCases = [
    {
      args: { action: 'create', cwd: '/workspace', kind: 'orchestrator', meta: { recipe: 'orchestrator' } },
      method: 'runs.create',
      params: { cwd: '/workspace', kind: 'orchestrator', meta: { recipe: 'orchestrator' } },
    },
    { args: { action: 'get', id: 'r1' }, method: 'runs.get', params: { id: 'r1' } },
    {
      args: { action: 'list', cwd: '/workspace', state: 'active' },
      method: 'runs.list',
      params: { cwd: '/workspace', state: 'active' },
    },
    {
      args: { action: 'update', id: 'r1', title: 'T' },
      method: 'runs.update',
      params: { id: 'r1', title: 'T' },
    },
    {
      args: { action: 'close', id: 'r1', state: 'completed' },
      method: 'runs.close',
      params: { id: 'r1', state: 'completed' },
    },
  ] as const;
  for (const [index, entry] of runCases.entries()) {
    const result = await callTool(server, 300 + index, 'agent_run', entry.args);
    assert.equal(parseToolText(result).isError, false);
    const request = requests.at(-1);
    assert.equal(request?.body['method'], entry.method);
    assert.deepEqual(request?.body['params'], entry.params);
  }
});

test('every generic agent tool/action maps to its catalog broker method', async () => {
  const { fetch, requests } = fakeBridge(() => response({ ok: true, result: {} }));
  const server = createDirijenMcpServer({
    env: envWithBridge(),
    fetch,
    agentOptions: { defaultWaitTimeoutMs: 15, maxWaitTimeoutMs: 25 },
  });
  const cases: Array<{ tool: string; args: Record<string, unknown>; method: string }> = [
    {
      tool: 'agent_catalog_set',
      args: { id: 'p1', adapterId: 'adapter-a', model: null, goodFor: 'coding' },
      method: 'catalog.set',
    },
    { tool: 'agent_catalog_remove', args: { id: 'p1' }, method: 'catalog.remove' },
    {
      tool: 'agent_spawn',
      args: { cwd: '/workspace', role: 'Impl', brief: 'do it', profileId: 'p1' },
      method: 'participants.spawn',
    },
    { tool: 'agent_attach', args: { role: 'peer' }, method: 'participants.attach' },
    { tool: 'agent_cancel', args: { participantId: 'p1', cascade: true }, method: 'participants.cancel' },
    { tool: 'agent_progress', args: { body: 'halfway' }, method: 'participants.progress' },
    {
      tool: 'agent_report',
      args: { outcome: 'succeeded', summary: 'done', artifacts: [{ label: 'diff', path: '/workspace/a' }] },
      method: 'participants.report',
    },
    { tool: 'agent_status', args: { rootId: 'r1', state: 'running' }, method: 'coord.status' },
    { tool: 'agent_reply', args: { messageId: 'm1', option: 'yes' }, method: 'messages.reply' },
    { tool: 'agent_diff', args: { participantId: 'p1', stat: true }, method: 'workspace.diff' },
    {
      tool: 'agent_integrate',
      args: { participantId: 'p1', strategy: 'merge', dryRun: true },
      method: 'workspace.integrate',
    },
    { tool: 'agent_events', args: { afterSeq: 2, types: ['participant.settled'] }, method: 'events.read' },
    {
      tool: 'agent_event_emit',
      args: { type: 'recipe.orchestrator.step', data: { step: 1 } },
      method: 'events.append',
    },
  ];
  for (const [index, entry] of cases.entries()) {
    const result = await callTool(server, 400 + index, entry.tool, entry.args);
    assert.equal(parseToolText(result).isError, false, entry.tool);
    assert.equal(requests.at(-1)?.body['method'], entry.method, entry.tool);
  }
  // Ensure catalog parity covers every method touched above.
  const mappedMethods = new Set(BROKER_METHOD_BINDINGS.map((binding) => binding.method));
  for (const entry of cases) assert.ok(mappedMethods.has(entry.method as never));
});

test('agent_channel maps post/read/wait to channel:<name> broker calls', async () => {
  const { fetch, requests } = fakeBridge((body) => {
    const method = body['method'];
    if (method === 'messages.wait') {
      return response({ ok: true, result: { id: 'm_wait', kind: 'notice', body: 'hello' } });
    }
    return response({ ok: true, result: { id: 'm1', kind: 'notice', body: 'posted' } });
  });
  const server = createDirijenMcpServer({
    env: envWithBridge(),
    fetch,
    agentOptions: { defaultWaitTimeoutMs: 12, maxWaitTimeoutMs: 20 },
  });
  const post = await callTool(server, 1, 'agent_channel', {
    action: 'post',
    channel: 'council',
    body: 'open floor',
    threadId: 't1',
  });
  assert.equal(parseToolText(post).isError, false);
  assert.deepEqual(requests.at(-1)?.body, {
    method: 'messages.send',
    params: {
      to: 'channel:council',
      kind: 'notice',
      body: 'open floor',
      wake: false,
      threadId: 't1',
    },
  });
  const read = await callTool(server, 2, 'agent_channel', {
    action: 'read',
    channel: 'council',
    afterSeq: 4,
    limit: 10,
  });
  assert.equal(parseToolText(read).isError, false);
  assert.deepEqual(requests.at(-1)?.body, {
    method: 'messages.inbox',
    params: { to: 'channel:council', afterSeq: 4, limit: 10 },
  });
  const wait = await callTool(server, 3, 'agent_channel', {
    action: 'read',
    channel: 'channel:council',
    wait: true,
    timeoutMs: 99,
  });
  assert.equal(parseToolText(wait).isError, false);
  const waitRequest = requests.at(-1);
  assert.equal(waitRequest?.body['method'], 'messages.wait');
  assert.deepEqual(waitRequest?.body['params'], {
    to: 'channel:council',
    timeoutMs: 20,
  });
  const bad = await callTool(server, 4, 'agent_channel', { action: 'post', channel: 'x' });
  assert.equal(parseToolText(bad).isError, true);
});

test('agent_ask sends question/escalation and boundedly waits unless noWait', async () => {
  const { fetch, requests } = fakeBridge((body) => {
    const method = body['method'];
    if (method === 'messages.send') {
      return response({ ok: true, result: { id: 'm_q1', kind: 'question', body: 'ok?' } });
    }
    if (method === 'messages.wait') {
      return response({
        ok: true,
        result: { id: 'm_a1', kind: 'answer', replyToId: 'm_q1', answer: 'yes' },
      });
    }
    return response({ ok: true, result: {} });
  });
  const server = createDirijenMcpServer({
    env: envWithBridge(),
    fetch,
    agentOptions: { defaultWaitTimeoutMs: 15, maxWaitTimeoutMs: 25 },
  });

  const ask = await callTool(server, 1, 'agent_ask', {
    kind: 'question',
    to: 'parent',
    body: 'Should I proceed?',
    options: ['yes', 'no'],
  });
  const askResult = parseToolText(ask);
  assert.equal(askResult.isError, false);
  assert.equal((askResult.json['answer'] as { answer: string }).answer, 'yes');
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[0]?.body, {
    method: 'messages.send',
    params: { to: 'parent', kind: 'question', body: 'Should I proceed?', options: ['yes', 'no'] },
  });
  assert.deepEqual(requests[1]?.body, {
    method: 'messages.wait',
    params: { kind: ['answer'], replyToId: 'm_q1', timeoutMs: 15 },
  });

  const noWait = await callTool(server, 2, 'agent_ask', {
    kind: 'escalation',
    body: 'Need approval',
    noWait: true,
  });
  assert.equal(parseToolText(noWait).isError, false);
  assert.equal(requests.length, 3, 'noWait sends without messages.wait');
  assert.deepEqual(requests[2]?.body, {
    method: 'messages.send',
    params: { to: 'parent', kind: 'escalation', body: 'Need approval' },
  });

  const defaultKind = await callTool(server, 3, 'agent_ask', {
    body: 'Default question kind',
    noWait: true,
  });
  assert.equal(parseToolText(defaultKind).isError, false);
  const defaultRequest = requests.at(-1);
  assert.ok(defaultRequest);
  assert.equal((defaultRequest.body['params'] as Record<string, unknown>)['kind'], 'question');
});

test('bounded wait/ask timeout returns structured timed_out error instead of hanging', async () => {
  const { fetch, requests } = fakeBridge((body) => {
    if (body['method'] === 'messages.wait' || body['method'] === 'wait') {
      return response({ ok: false, error: { code: 'TIMEOUT', message: 'timed out waiting' } });
    }
    return response({ ok: true, result: { id: 'm1' } });
  });
  const server = createDirijenMcpServer({
    env: envWithBridge(),
    fetch,
    agentOptions: { defaultWaitTimeoutMs: 18, maxWaitTimeoutMs: 25 },
  });
  const ask = await callTool(server, 1, 'agent_ask', { body: 'anyone?' });
  const askPayload = parseToolText(ask);
  assert.equal(askPayload.isError, true);
  assert.equal(askPayload.json['code'], 'timed_out');
  const askRequest = requests.at(-1);
  assert.ok(askRequest);
  assert.equal((askRequest.body['params'] as Record<string, unknown>)['timeoutMs'], 18);

  const waitError = await callTool(server, 2, 'agent_wait', {
    afterSeq: 0,
    rootId: 'r1',
    timeoutMs: 999_999,
  });
  const waitPayload = parseToolText(waitError);
  assert.equal(waitPayload.isError, true);
  assert.equal(waitPayload.json['code'], 'timed_out');
  const waitRequest = requests.at(-1);
  assert.ok(waitRequest);
  assert.equal(
    (waitRequest.body['params'] as Record<string, unknown>)['timeoutMs'],
    25,
    'timeout is capped at max',
  );
  assert.ok(String(waitPayload.json['nextStep']).includes('agent_status'));

  const settledFalse = fakeBridge(() => response({ ok: true, result: { settled: false, events: [] } }));
  const serverSettled = createDirijenMcpServer({
    env: envWithBridge(),
    fetch: settledFalse.fetch,
    agentOptions: { defaultWaitTimeoutMs: 10, maxWaitTimeoutMs: 20 },
  });
  const waitSettled = await callTool(serverSettled, 3, 'agent_wait', { afterSeq: 0 });
  const settledPayload = parseToolText(waitSettled);
  assert.equal(settledPayload.isError, true);
  assert.equal(settledPayload.json['code'], 'timed_out');
});

test('client-side deadline aborts hanging fetch and maps to timed_out', async () => {
  let capturedSignal: AbortSignal | undefined;
  const hanging: BridgeFetch = (_url, init) => {
    capturedSignal = init.signal;
    return new Promise<BridgeFetchResponse>(() => {});
  };
  const server = createDirijenMcpServer({
    env: envWithBridge(),
    fetch: hanging,
    agentOptions: { defaultWaitTimeoutMs: 10, maxWaitTimeoutMs: 20 },
  });
  const started = Date.now();
  const response = await callTool(server, 1, 'agent_wait', { afterSeq: 0, timeoutMs: 10 });
  const elapsed = Date.now() - started;
  const payload = parseToolText(response);
  assert.equal(payload.isError, true);
  assert.equal(payload.json['code'], 'timed_out');
  assert.equal(capturedSignal?.aborted, true);
  assert.ok(elapsed < 4_000, `bounded wait took too long: ${elapsed}ms`);
});

test('aborting the MCP request cancels the bridge fetch and returns cancelled', async () => {
  let capturedSignal: AbortSignal | undefined;
  const hanging: BridgeFetch = (_url, init) => {
    capturedSignal = init.signal;
    return new Promise<BridgeFetchResponse>(() => {});
  };
  const server = createDirijenMcpServer({
    env: envWithBridge(),
    fetch: hanging,
  });
  const controller = new AbortController();
  const pending = callTool(server, 1, 'agent_wait', { afterSeq: 0, timeoutMs: 50_000 }, controller.signal);
  setTimeout(() => controller.abort(), 15);
  const response = await pending;
  const payload = parseToolText(response);
  assert.equal(payload.isError, true);
  assert.equal(payload.json['code'], 'cancelled');
  assert.equal(capturedSignal?.aborted, true);
});

test('actor override arguments are rejected before the bridge is called', async () => {
  const { fetch, requests } = fakeBridge(() => response({ ok: true, result: {} }));
  const server = createDirijenMcpServer({ env: envWithBridge(), fetch });
  for (const key of ['actor', 'actorId', 'claims', 'auth', 'token']) {
    const response = await callTool(server, key, 'agent_send', {
      to: 'impl',
      body: 'hi',
      [key]: 'spoofed',
    });
    const payload = parseToolText(response);
    assert.equal(payload.isError, true);
    assert.equal(payload.json['code'], 'FORBIDDEN_OVERRIDE');
  }
  const nested = await callTool(server, 'nested', 'agent_send', {
    to: 'impl',
    body: 'hi',
    meta: { claims: 'spoofed' },
  });
  assert.equal(parseToolText(nested).json['code'], 'FORBIDDEN_OVERRIDE');
  assert.equal(requests.length, 0);
  const client = createBridgeClientFromEnv(envWithBridge(), { fetch });
  await assert.rejects(
    () => client.callAgent('messages.send', { to: 'a', body: 'b', claims: 'x' }),
    /actor identity/,
  );
  assert.equal(requests.length, 0);
});

test('bridge errors are filtered: no token echo, stacks, or raw secrets', async () => {
  const { fetch } = fakeBridge((body) => {
    const method = body['method'];
    if (method === 'messages.send') {
      return response({
        ok: false,
        error: {
          code: 'UNAUTHORISED',
          message: 'invalid token synthetic-test-token at /home/user/secret',
          nextStep: 'retry with synthetic-test-token',
          requiredTool: 'agent_status',
          skillUri: 'skill://dirijen/dirijen-agent/SKILL.md',
        },
      });
    }
    return response({ ok: true, result: {} });
  });
  const server = createDirijenMcpServer({ env: envWithBridge(), fetch });
  const toolResponse = await callTool(server, 1, 'agent_send', { to: 'impl', body: 'hi' });
  const payload = parseToolText(toolResponse);
  assert.equal(payload.isError, true);
  assert.equal(payload.json['code'], 'UNAUTHORISED');
  assert.equal(payload.text.includes('synthetic-test-token'), false);
  assert.equal(payload.text.includes('    at '), false);
  assert.equal(payload.json['requiredTool'], 'agent_status');
  assert.equal(payload.json['skillUri'], 'skill://dirijen/dirijen-agent/SKILL.md');
  assert.match(String(payload.json['nextStep']), /\[redacted\]/);
});

test('HTTP 401, 413, invalid envelope, and missing bridge map to structured errors', async () => {
  const unauthorized = fakeBridge(() =>
    response({ ok: false, error: { code: 'X', message: 'x' } }, 401, 'Unauthorized'),
  );
  const server401 = createDirijenMcpServer({ env: envWithBridge(), fetch: unauthorized.fetch });
  const r401 = await callTool(server401, 1, 'agent_send', { to: 'a', body: 'b' });
  const p401 = parseToolText(r401);
  assert.equal(p401.json['code'], 'UNAUTHORISED');
  assert.equal(p401.text.includes('synthetic-test-token'), false);

  const tooLarge = fakeBridge(() => response({ ok: false }, 413, 'Payload Too Large'));
  const server413 = createDirijenMcpServer({ env: envWithBridge(), fetch: tooLarge.fetch });
  const r413 = await callTool(server413, 2, 'agent_send', { to: 'a', body: 'b' });
  assert.equal(parseToolText(r413).json['code'], 'PAYLOAD_TOO_LARGE');

  const badJson = fakeBridge(() => response('not json'));
  const serverBad = createDirijenMcpServer({ env: envWithBridge(), fetch: badJson.fetch });
  const rBad = await callTool(serverBad, 3, 'agent_send', { to: 'a', body: 'b' });
  assert.equal(parseToolText(rBad).json['code'], 'BRIDGE_PROTOCOL_ERROR');

  const serverNoBridge = createDirijenMcpServer({
    env: { DIRIJEN_SESSION_ID: 'ses_1', DIRIJEN_STATE_DIR: '/tmp/state' },
  });
  const rNoBridge = await callTool(serverNoBridge, 4, 'agent_send', { to: 'a', body: 'b' });
  assert.equal(parseToolText(rNoBridge).json['code'], 'BRIDGE_UNAVAILABLE');
});
