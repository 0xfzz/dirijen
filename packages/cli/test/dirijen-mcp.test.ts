/**
 * Unified `dirijen mcp` server core: env fail-closed, JSON-RPC handshake,
 * recall tools, stdio framing/notifications, cancellation, errors, bounds.
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import type {
  AgentAdapter,
  AgentEvent,
  Message,
  SessionSearchQuery,
  SessionViewOptions,
} from '@dirijen/protocol';
import { defineAdapter } from '@dirijen/protocol/adapter';
import { createDirijen } from '@dirijen/runtime';
import {
  createDirijenMcpServer,
  createMcpServer,
  evaluateMcpEnv,
  runDirijenMcpServer,
  runMcpStdio,
  toolSpecFor,
} from '../src/mcp/index.ts';
import { McpToolError } from '../src/mcp/protocol.ts';
import type { RecallDirijenPort, RecallSessionSummary } from '../src/mcp/recall.ts';

interface RecallCall {
  readonly method: string;
  readonly args: readonly unknown[];
}

function fakeRecallRuntime(): {
  runtime: RecallDirijenPort;
  calls: RecallCall[];
  closeCalls: () => number;
} {
  const calls: RecallCall[] = [];
  let closeCount = 0;
  const sessions = [
    {
      id: 'ses_1',
      adapterId: 'adapter-a',
      cwd: '/workspace/repo',
      title: 'Auth',
      updatedAt: 10,
      nativeId: null,
    },
  ] satisfies readonly RecallSessionSummary[];
  const hits = [
    {
      sessionId: 'ses_1',
      adapterId: 'adapter-a',
      title: 'Auth',
      cwd: '/workspace/repo',
      updatedAt: 10,
      nativeId: null,
      score: 1,
      snippets: [
        {
          seq: 3,
          role: 'assistant',
          excerpt: 'single-flight fix',
          pointer: { sessionId: 'ses_1', view: 'full', startLine: 4, endLine: 6 },
        },
      ],
    },
  ];
  const view = {
    sessionId: 'ses_1',
    view: 'adaptive',
    source: 'dirijen-log',
    projectionHeadSeq: 9,
    markdown: '[user] (ses_1:L1-L3)\n  3: token refresh',
    lines: ['[user] (ses_1:L1-L3)', '  3: token refresh'],
    pointers: [{ sessionId: 'ses_1', view: 'full', startLine: 3, endLine: 3, projectionHeadSeq: 9 }],
    totalLines: 20,
    tokens: 5,
    truncated: false,
  };
  const runtime: RecallDirijenPort = {
    sessions: {
      async search(query: SessionSearchQuery) {
        calls.push({ method: 'search', args: [query] });
        return hits;
      },
      async view(id: string, options?: SessionViewOptions) {
        calls.push({ method: 'view', args: [id, options] });
        return view;
      },
      async list() {
        calls.push({ method: 'list', args: [] });
        return sessions;
      },
    },
    async close() {
      closeCount += 1;
    },
  };
  return { runtime, calls, closeCalls: () => closeCount };
}

function parsePayload(response: Record<string, unknown>): Record<string, unknown> {
  const result = response['result'] as {
    content: Array<{ text: string }>;
    isError?: boolean;
  };
  assert.equal(result.isError, true);
  const text = result.content[0]?.text ?? '';
  return JSON.parse(text) as Record<string, unknown>;
}

test('env gate fails closed without session id or state dir', async () => {
  const missingBoth = evaluateMcpEnv({});
  assert.equal(missingBoth.ok, false);
  if (!missingBoth.ok) {
    assert.equal(missingBoth.code, 'SESSION_ENV_MISSING');
    assert.deepEqual([...missingBoth.missing].sort(), ['DIRIJEN_SESSION_ID', 'DIRIJEN_STATE_DIR']);
    assert.match(missingBoth.message, /DIRIJEN_SESSION_ID/);
    assert.match(missingBoth.message, /DIRIJEN_STATE_DIR/);
  }
  assert.equal(evaluateMcpEnv({ DIRIJEN_SESSION_ID: 'ses_1' }).ok, false);
  assert.equal(evaluateMcpEnv({ DIRIJEN_STATE_DIR: '/tmp/state' }).ok, false);
  assert.equal(evaluateMcpEnv({ DIRIJEN_SESSION_ID: 'ses_1', DIRIJEN_STATE_DIR: '/tmp/state' }).ok, true);

  const server = createDirijenMcpServer({ env: {} });
  assert.deepEqual(server.toolNames, []);
  const list = await server.handleMessage(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }));
  assert.ok(list);
  assert.deepEqual((list['result'] as { tools: unknown[] }).tools, []);
  const call = await server.handleMessage(
    JSON.stringify({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'recall_sessions', arguments: {} },
    }),
  );
  assert.ok(call);
  const payload = parsePayload(call);
  assert.equal(payload['code'], 'UNKNOWN_TOOL');

  const input = new PassThrough();
  const output = new PassThrough();
  input.end(`${JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/list' })}\n`);
  let stderrText = '';
  await runDirijenMcpServer({
    env: {},
    streams: { input, output },
    stderr: (text) => {
      stderrText += text;
    },
  });
  assert.match(stderrText, /requires session environment/);
  assert.equal(output.read(), null, 'fail-closed run writes nothing to stdout');
});

test('initialize advertises tools/resources/skills extension and echoes protocolVersion', async () => {
  const { runtime } = fakeRecallRuntime();
  const server = createDirijenMcpServer({
    env: { DIRIJEN_SESSION_ID: 'ses_1', DIRIJEN_STATE_DIR: '/tmp/state' },
    dirijen: runtime,
  });
  const init = await server.handleMessage(
    JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2024-11-05' },
    }),
  );
  assert.ok(init);
  const result = init['result'] as {
    protocolVersion: string;
    capabilities: {
      tools: Record<string, unknown>;
      resources: Record<string, unknown>;
      extensions: Record<string, { directoryRead: boolean }>;
    };
    serverInfo: { name: string; version: string };
  };
  assert.equal(result.protocolVersion, '2024-11-05');
  assert.equal(result.serverInfo.name, 'dirijen');
  assert.match(result.serverInfo.version, /^\d+\.\d+\.\d+/);
  assert.deepEqual(result.capabilities.tools, {});
  assert.deepEqual(result.capabilities.resources, {});
  assert.deepEqual(result.capabilities.extensions['io.modelcontextprotocol/skills'], {
    directoryRead: false,
  });

  const ping = await server.handleMessage(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'ping' }));
  assert.deepEqual(ping, { jsonrpc: '2.0', id: 2, result: {} });

  const list = await server.handleMessage(JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/list' }));
  assert.ok(list);
  const tools = (
    list['result'] as {
      tools: Array<{ name: string; inputSchema: unknown }>;
    }
  ).tools;
  const names = tools.map((tool) => tool.name);
  assert.equal(tools.length, 29);
  for (const expected of [
    'agent_guide',
    'agent_catalog',
    'agent_catalog_set',
    'agent_catalog_remove',
    'agent_spawn',
    'agent_attach',
    'agent_cancel',
    'agent_progress',
    'agent_report',
    'agent_delegate',
    'agent_status',
    'agent_send',
    'agent_ask',
    'agent_reply',
    'agent_inbox',
    'agent_channel',
    'agent_diff',
    'agent_integrate',
    'agent_wait',
    'agent_events',
    'agent_event_emit',
    'agent_state',
    'agent_run',
    'recall_search',
    'recall_view',
    'recall_sessions',
    'plugin_guide',
    'plugin_execute',
    'skill_load',
  ]) {
    assert.ok(names.includes(expected), `missing tool ${expected}`);
  }
  for (const tool of tools) {
    assert.doesNotThrow(() => JSON.stringify(tool.inputSchema));
  }
  assert.deepEqual(
    names.filter((name) => name.startsWith('recall_')),
    ['recall_search', 'recall_view', 'recall_sessions'],
  );
});

test('recall tools validate arguments, forward view options, and format JSON results', async () => {
  const { runtime, calls } = fakeRecallRuntime();
  const server = createDirijenMcpServer({
    env: { DIRIJEN_SESSION_ID: 'ses_1', DIRIJEN_STATE_DIR: '/tmp/state' },
    dirijen: runtime,
  });
  const call = async (id: number, args: Record<string, unknown>) => {
    const response = await server.handleMessage(
      JSON.stringify({
        jsonrpc: '2.0',
        id,
        method: 'tools/call',
        params: { name: 'recall_view', arguments: args },
      }),
    );
    assert.ok(response);
    return response;
  };

  const ok = await call(1, {
    sessionId: 'ses_1',
    view: 'full',
    lines: '3-5',
    contextLines: 2,
    cursor: 'chunk:1',
    maxTokens: 50,
  });
  const okResult = ok['result'] as { content: Array<{ text: string }>; isError?: boolean };
  assert.notEqual(okResult.isError, true);
  assert.match(okResult.content[0]?.text ?? '', /"projectionHeadSeq": 9/);
  assert.deepEqual(calls[0], {
    method: 'view',
    args: [
      'ses_1',
      {
        view: 'full',
        lines: { start: 3, end: 5 },
        contextLines: 2,
        cursor: 'chunk:1',
        maxTokens: 50,
      },
    ],
  });

  const invalid = await call(2, { sessionId: 'ses_1', view: 'xml' });
  const payload = parsePayload(invalid);
  assert.equal(payload['code'], 'INVALID_PARAMS');
  assert.match(String(payload['message']), /'view' must be one of/);
  assert.equal(calls.length, 1, 'invalid recall_view never reaches runtime');

  const missingSession = await call(3, { view: 'full' });
  assert.match(String(parsePayload(missingSession)['message']), /sessionId/);

  const searchBad = await server.handleMessage(
    JSON.stringify({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'recall_search', arguments: { query: 'auth', limit: -1 } },
    }),
  );
  assert.ok(searchBad);
  const searchPayload = parsePayload(searchBad);
  assert.equal(searchPayload['code'], 'INVALID_PARAMS');
  assert.match(String(searchPayload['message']), /--limit must be a non-negative integer/);

  const sessions = await server.handleMessage(
    JSON.stringify({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'recall_sessions', arguments: {} },
    }),
  );
  assert.ok(sessions);
  assert.match((sessions['result'] as { content: Array<{ text: string }> }).content[0]?.text ?? '', /ses_1/);
});

test('protocol errors: parse error, unknown method, notifications, invalid resource URI', async () => {
  const { runtime } = fakeRecallRuntime();
  const server = createDirijenMcpServer({
    env: { DIRIJEN_SESSION_ID: 'ses_1', DIRIJEN_STATE_DIR: '/tmp/state' },
    dirijen: runtime,
  });
  const parseError = await server.handleMessage('{bad');
  assert.ok(parseError);
  assert.equal(parseError['id'], null);
  assert.equal((parseError['error'] as { code: number }).code, -32700);

  const unknownMethod = await server.handleMessage(
    JSON.stringify({ jsonrpc: '2.0', id: 'r1', method: 'nope' }),
  );
  assert.ok(unknownMethod);
  assert.equal(unknownMethod['id'], 'r1');
  assert.equal((unknownMethod['error'] as { code: number }).code, -32601);

  const notification = await server.handleMessage(
    JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
  );
  assert.equal(notification, null);

  const traversal = await server.handleMessage(
    JSON.stringify({
      jsonrpc: '2.0',
      id: 7,
      method: 'resources/read',
      params: { uri: 'skill://dirijen/dirijen-agent/../../secret.md' },
    }),
  );
  assert.ok(traversal);
  assert.equal((traversal['error'] as { code: number }).code, -32602);

  const encoded = await server.handleMessage(
    JSON.stringify({
      jsonrpc: '2.0',
      id: 8,
      method: 'resources/read',
      params: { uri: 'skill://dirijen/dirijen-agent/%2e%2e/secret.md' },
    }),
  );
  assert.ok(encoded);
  assert.equal((encoded['error'] as { code: number }).code, -32602);

  const badQuery = await server.handleMessage(
    JSON.stringify({
      jsonrpc: '2.0',
      id: 9,
      method: 'resources/read',
      params: { uri: 'skill://dirijen/dirijen-agent/SKILL.md?x=1' },
    }),
  );
  assert.ok(badQuery);
  assert.equal((badQuery['error'] as { code: number }).code, -32602);
});

test('stdio loop replies to requests, stays silent on notifications, and closes runtime on exit', async () => {
  const { runtime, closeCalls } = fakeRecallRuntime();
  const input = new PassThrough();
  const output = new PassThrough();
  const lines: string[] = [];
  output.on('data', (chunk: Buffer) => {
    for (const line of chunk.toString('utf8').split('\n')) if (line !== '') lines.push(line);
  });
  input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })}\n`);
  input.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
  input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'ping' })}\n`);
  input.write(
    `${JSON.stringify({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'recall_sessions', arguments: {} },
    })}\n`,
  );
  input.end();
  await runDirijenMcpServer({
    env: { DIRIJEN_SESSION_ID: 'ses_1', DIRIJEN_STATE_DIR: '/tmp/state' },
    dirijen: runtime,
    closeInjectedRuntime: true,
    streams: { input, output },
  });
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(lines.length, 3, 'notification produced no response');
  const parsed = lines.map((line) => JSON.parse(line) as Record<string, unknown>);
  assert.deepEqual(
    parsed.map((entry) => entry['id']),
    [1, 2, 3],
  );
  assert.match(JSON.stringify(parsed[2]), /ses_1/);
  assert.equal(closeCalls(), 1);
});

test('stdio cancellation aborts an in-flight tool call with structured cancelled error', async () => {
  const spec = toolSpecFor('recall_sessions');
  assert.ok(spec);
  const server = createMcpServer({
    tools: [
      {
        spec,
        handler: async (_args, context) =>
          new Promise((_resolve, reject) => {
            context.signal.addEventListener(
              'abort',
              () => reject(new McpToolError('cancelled', 'cancelled by client')),
              { once: true },
            );
          }),
      },
    ],
  });
  const input = new PassThrough();
  const output = new PassThrough();
  const lines: string[] = [];
  output.on('data', (chunk: Buffer) => {
    for (const line of chunk.toString('utf8').split('\n')) if (line !== '') lines.push(line);
  });
  input.write(
    `${JSON.stringify({
      jsonrpc: '2.0',
      id: 'slow',
      method: 'tools/call',
      params: { name: 'recall_sessions', arguments: {} },
    })}\n`,
  );
  input.write(
    `${JSON.stringify({
      jsonrpc: '2.0',
      method: 'notifications/cancelled',
      params: { requestId: 'slow', reason: 'client cancelled' },
    })}\n`,
  );
  input.end();
  await runMcpStdio(server, { streams: { input, output } });
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(lines.length, 1);
  const response = JSON.parse(lines[0] ?? '{}') as Record<string, unknown>;
  assert.equal(response['id'], 'slow');
  const payload = parsePayload(response);
  assert.equal(payload['code'], 'cancelled');
});

test('tool output is bounded in UTF-8 bytes', async () => {
  const spec = toolSpecFor('recall_sessions');
  assert.ok(spec);
  const server = createMcpServer({
    maxOutputBytes: 320,
    tools: [{ spec, handler: async () => ({ huge: 'x'.repeat(5000) }) }],
  });
  const response = await server.handleMessage(
    JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'recall_sessions', arguments: {} },
    }),
  );
  assert.ok(response);
  const text = (response['result'] as { content: Array<{ text: string }> }).content[0]?.text ?? '';
  assert.ok(new TextEncoder().encode(text).length <= 320);
  assert.match(text, /output truncated/);
});

function nativeHistoryAdapter(native: readonly Message[]): AgentAdapter {
  return defineAdapter({
    id: 'synthetic-native',
    name: 'Synthetic Native',
    tier: 'T0',
    capabilities: { streaming: true, resume: true },
    onNoAnswer: 'deny',
    auth: { allowed: ['none'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
    async probe() {
      return { installed: true, binary: 'synthetic', version: '1', auth: { state: 'unknown' } };
    },
    listNativeSessions: async () => [
      { nativeId: 'native-1', title: 'Imported session', cwd: '/workspace/app', updatedAt: 1 },
    ],
    readNativeHistory: async () => ({ messages: [...native] }),
    async *run(): AsyncIterable<AgentEvent> {
      yield { type: 'turn.completed', stopReason: 'end_turn' };
    },
  });
}

test('recall tools load read-only adapters for native-history sessions and fail open', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-mcp-native-'));
  try {
    const nativeMessages: Message[] = [
      {
        id: 'native_0',
        sessionId: 'native-1',
        seq: 0,
        at: 1_700_000_000_000,
        role: 'user',
        blocks: [{ type: 'text', text: 'imported native nativeNeedleToken context' }],
      },
      {
        id: 'native_1',
        sessionId: 'native-1',
        seq: 1,
        at: 1_700_000_001_000,
        role: 'assistant',
        blocks: [{ type: 'text', text: 'native conclusion about nativeNeedleToken' }],
      },
    ];
    const adapter = nativeHistoryAdapter(nativeMessages);
    const writable = await createDirijen({ adapters: [adapter], stateDir: dir });
    let importedId = '';
    try {
      importedId = (
        await writable.sessions.importNative(adapter.id, 'native-1', {
          cwd: '/workspace/app',
          title: 'Imported session',
          onNoAnswer: 'deny',
        })
      ).id;
    } finally {
      await writable.close();
    }

    let loadCalls = 0;
    const server = createDirijenMcpServer({
      env: { DIRIJEN_SESSION_ID: 'ses_current', DIRIJEN_STATE_DIR: dir },
      loadAdapters: async () => {
        loadCalls += 1;
        return [adapter];
      },
    });
    assert.equal(loadCalls, 0, 'adapter loading stays lazy until a recall tool opens the runtime');

    const viewResponse = await server.handleMessage(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'recall_view', arguments: { sessionId: importedId, view: 'full' } },
      }),
    );
    assert.ok(viewResponse);
    const viewResult = viewResponse['result'] as { content: Array<{ text: string }>; isError?: boolean };
    assert.notEqual(viewResult.isError, true);
    const view = JSON.parse(viewResult.content[0]?.text ?? '{}') as {
      source: string;
      markdown: string;
      totalLines: number;
    };
    assert.equal(view.source, 'native:synthetic-native');
    assert.ok(view.markdown.includes('native conclusion about nativeNeedleToken'));
    assert.equal(loadCalls, 1, 'adapter loading runs once when the runtime opens');

    const searchResponse = await server.handleMessage(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'recall_search', arguments: { query: 'nativeNeedleToken', limit: 5 } },
      }),
    );
    assert.ok(searchResponse);
    const searchResult = searchResponse['result'] as {
      content: Array<{ text: string }>;
      isError?: boolean;
    };
    assert.notEqual(searchResult.isError, true);
    const hits = JSON.parse(searchResult.content[0]?.text ?? '{}') as {
      hits: Array<{ sessionId: string; snippets: Array<{ excerpt: string }> }>;
    };
    const hit = hits.hits.find((entry) => entry.sessionId === importedId);
    assert.ok(hit, 'native-history content is searchable through the MCP recall tool');
    assert.ok(hit.snippets[0]?.excerpt.includes('nativeNeedleToken'));
    assert.equal(loadCalls, 1, 'the loaded adapters are reused across recall calls');
    await server.close();

    const failingServer = createDirijenMcpServer({
      env: { DIRIJEN_SESSION_ID: 'ses_current', DIRIJEN_STATE_DIR: dir },
      loadAdapters: async () => {
        throw new Error('adapter discovery failed');
      },
    });
    const failOpen = await failingServer.handleMessage(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'recall_view', arguments: { sessionId: importedId, view: 'brief' } },
      }),
    );
    assert.ok(failOpen);
    assert.notEqual((failOpen['result'] as { isError?: boolean }).isError, true);
    await failingServer.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('tools/call defaults omitted arguments to {}, validates recall_* args, and env gate returns exit code 1', async () => {
  const spec = toolSpecFor('recall_sessions');
  assert.ok(spec);
  const server = createMcpServer({
    tools: [{ spec, handler: async (args) => ({ received: args }) }],
  });
  const omitted = await server.handleMessage(
    JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'recall_sessions' },
    }),
  );
  assert.ok(omitted);
  assert.equal((omitted['result'] as { isError?: boolean }).isError, undefined);

  const override = await server.handleMessage(
    JSON.stringify({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'recall_sessions', arguments: { token: 'bad' } },
    }),
  );
  assert.ok(override);
  assert.equal(parsePayload(override)['code'], 'FORBIDDEN_OVERRIDE');

  const code = await runDirijenMcpServer({ env: {}, stderr: () => {} });
  assert.equal(code, 1);
});
