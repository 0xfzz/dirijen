/** Recall 2.0 CLI flags, view commands, and the read-only MCP recall server. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Dirijen } from '@dirijen/protocol';
import { parseArgs } from '../src/cli/args.ts';
import { type CliContext, COMMANDS, formatSearchHit } from '../src/cli/commands.ts';
import { handleMcpMessage } from '../src/recall-mcp.ts';
import { fakeCliPorts } from './fake-cli-ports.ts';

interface Call {
  method: string;
  args: unknown[];
}

function fakeRuntime() {
  const calls: Call[] = [];
  const record = (method: string, args: unknown[]): void => {
    calls.push({ method, args });
  };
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
  const dirijen = {
    sessions: {
      search: async (query: unknown) => {
        record('search', [query]);
        return hits;
      },
      view: async (id: string, opts?: unknown) => {
        record('view', [id, opts]);
        return view;
      },
      recallStats: async () => {
        record('recallStats', []);
        return { sessions: 2, chunks: 7, indexVersion: 2, sources: { 'dirijen-log': 7 } };
      },
      rebuildRecallIndex: async () => {
        record('rebuildRecallIndex', []);
        return { sessions: 2, chunks: 7 };
      },
      list: async (filter?: unknown) => {
        record('list', [filter]);
        return [
          {
            id: 'ses_1',
            adapterId: 'adapter-a',
            cwd: '/workspace/repo',
            title: 'Auth',
            updatedAt: 10,
            nativeId: null,
            state: 'idle',
            pendingAttention: [],
          },
        ];
      },
    },
  };
  return { dirijen: dirijen as unknown as Dirijen, calls };
}

function fakeCtx(argv: readonly string[], dirijen: Dirijen) {
  const lines: string[] = [];
  const runtime = { readOnly: false, writable: false };
  const ctx: CliContext = {
    ...fakeCliPorts({ out: (line) => lines.push(line) }),
    args: parseArgs(argv),
    withRuntime: async (fn) => {
      runtime.writable = true;
      await fn(dirijen);
    },
    withReadOnlyRuntime: async (fn) => {
      runtime.readOnly = true;
      await fn(dirijen);
    },
  };
  return { ctx, lines, runtime };
}

test('parseArgs — view, grep, lines, context lines, cursor, and max-tokens flags', () => {
  const args = parseArgs([
    'read',
    'ses_1',
    '--view',
    'adaptive',
    '--grep',
    'token',
    '--lines',
    '4-9',
    '--context-lines',
    '2',
    '--cursor',
    'chunk:1',
    '--max-tokens',
    '300',
  ]);
  assert.equal(args.flag('view'), 'adaptive');
  assert.equal(args.flag('grep'), 'token');
  assert.equal(args.flag('lines'), '4-9');
  assert.equal(args.flag('context-lines'), '2');
  assert.equal(args.flag('cursor'), 'chunk:1');
  assert.equal(args.flag('max-tokens'), '300');
});

test('read and recall — context-lines and cursor forward to sessions.view', async () => {
  const { dirijen, calls } = fakeRuntime();
  const { ctx } = fakeCtx(
    ['read', 'ses_1', '--view', 'full', '--lines', '3-5', '--context-lines', '2', '--cursor', 'chunk:1'],
    dirijen,
  );
  await COMMANDS['read']?.(ctx);
  assert.deepEqual(calls[0], {
    method: 'view',
    args: ['ses_1', { view: 'full', lines: { start: 3, end: 5 }, contextLines: 2, cursor: 'chunk:1' }],
  });
  const recallFake = fakeRuntime();
  const recallCtx = fakeCtx(
    ['recall', '--session', 'ses_1', '--context-lines', '1', '--cursor', 'chunk:2'],
    recallFake.dirijen,
  );
  await COMMANDS['recall']?.(recallCtx.ctx);
  assert.deepEqual(recallFake.calls[0], {
    method: 'view',
    args: ['ses_1', { view: 'brief', contextLines: 1, cursor: 'chunk:2' }],
  });
  const bad = fakeCtx(['read', 'ses_1', '--view', 'full', '--context-lines', '-1'], dirijen);
  assert.throws(() => COMMANDS['read']?.(bad.ctx), /--context-lines must be a non-negative integer/);
});

test('formatSearchHit — VCC-style pointer range, role/block tag, and matched line', () => {
  const hit = {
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
        blockType: 'assistant',
        line: 7,
        pointer: { sessionId: 'ses_1', view: 'full', startLine: 4, endLine: 8 },
        blockRange: { startLine: 4, endLine: 8 },
        excerpt: 'single-flight fix',
      },
      {
        seq: 4,
        role: 'tool',
        blockType: 'tool_result',
        line: 12,
        blockRange: { startLine: 10, endLine: 12 },
        excerpt: 'const token = refresh();',
      },
      { seq: 5, role: 'user', excerpt: 'plain snippet' },
    ],
  } as const;
  const lines = formatSearchHit(hit as never, { now: 10 });
  assert.deepEqual(lines, [
    'ses_1  adapter-a  just now  Auth',
    '  /workspace/repo',
    '  (ses_1:L4-L8) [assistant] 7: single-flight fix',
    '  (ses_1:L10-L12) [tool/tool_result] 12: const token = refresh();',
    '  [user #5] plain snippet',
  ]);
});

test('read — view flags call sessions.view and print the view markdown', async () => {
  const { dirijen, calls } = fakeRuntime();
  const { ctx, lines, runtime } = fakeCtx(
    ['read', 'ses_1', '--view', 'adaptive', '--grep', 'token', '--lines', '3-5', '--max-tokens', '80'],
    dirijen,
  );
  await COMMANDS['read']?.(ctx);
  assert.equal(runtime.readOnly, true);
  assert.deepEqual(calls[0], {
    method: 'view',
    args: ['ses_1', { view: 'adaptive', grep: 'token', lines: { start: 3, end: 5 }, maxTokens: 80 }],
  });
  assert.match(lines.join('\n'), /token refresh/);
  const bad = fakeCtx(['read', 'ses_1', '--view', 'weird'], dirijen);
  assert.throws(() => COMMANDS['read']?.(bad.ctx), /--view must be one of/);
});

test('recall — --grep uses regex mode and pointers render on hits', async () => {
  const { dirijen, calls } = fakeRuntime();
  const { ctx, lines } = fakeCtx(['recall', 'auth', '--grep', 'single-?flight', '--json'], dirijen);
  await COMMANDS['recall']?.(ctx);
  assert.deepEqual(calls[0], {
    method: 'search',
    args: [
      {
        q: 'auth',
        mode: 'regex',
        pattern: 'single-?flight',
      },
    ],
  });
  const parsed = JSON.parse(lines.join('\n')) as Array<{ snippets: Array<{ pointer: unknown }> }>;
  assert.ok(parsed[0]?.snippets[0]?.pointer);
});

test('recall — --session reads a session view; stats and rebuild use the core surface', async () => {
  const sessionFake = fakeRuntime();
  const sessionCtx = fakeCtx(
    ['recall', '--session', 'ses_1', '--grep', 'token', '--view', 'adaptive', '--max-tokens', '120'],
    sessionFake.dirijen,
  );
  await COMMANDS['recall']?.(sessionCtx.ctx);
  assert.deepEqual(sessionFake.calls[0], {
    method: 'view',
    args: ['ses_1', { view: 'adaptive', grep: 'token', maxTokens: 120 }],
  });
  assert.match(sessionCtx.lines.join('\n'), /token refresh/);

  const statsFake = fakeRuntime();
  const statsCtx = fakeCtx(['recall', 'stats', '--json'], statsFake.dirijen);
  await COMMANDS['recall']?.(statsCtx.ctx);
  assert.equal(statsCtx.runtime.readOnly, true);
  assert.equal(JSON.parse(statsCtx.lines.join('\n')).chunks, 7);

  const rebuildFake = fakeRuntime();
  const rebuildCtx = fakeCtx(['recall', 'rebuild', '--json'], rebuildFake.dirijen);
  await COMMANDS['recall']?.(rebuildCtx.ctx);
  assert.equal(rebuildCtx.runtime.writable, true);
  assert.equal(JSON.parse(rebuildCtx.lines.join('\n')).sessions, 2);
});

test('MCP recall server — initialize, tools/list, recall_search/view/sessions', async () => {
  const { dirijen, calls } = fakeRuntime();

  const init = await handleMcpMessage(
    dirijen,
    JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2024-11-05' },
    }),
  );
  assert.ok(init);
  assert.equal((init['result'] as { serverInfo: { name: string } }).serverInfo.name, 'dirijen-recall');

  const list = await handleMcpMessage(
    dirijen,
    JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
  );
  assert.ok(list);
  const tools = (list['result'] as { tools: Array<{ name: string; description: string }> }).tools;
  assert.deepEqual(
    tools.map((tool) => tool.name),
    ['recall_search', 'recall_view', 'recall_sessions'],
  );
  const viewTool = tools.find((tool) => tool.name === 'recall_view');
  const searchTool = tools.find((tool) => tool.name === 'recall_search');
  assert.match(viewTool?.description ?? '', /lossless full view is authoritative/i);
  assert.match(viewTool?.description ?? '', /summaries are lossy/i);
  assert.match(viewTool?.description ?? '', /sessionId:Lstart-Lend/);
  assert.match(viewTool?.description ?? '', /contextLines/);
  assert.match(viewTool?.description ?? '', /verify referenced workspace files fresh/i);
  assert.match(searchTool?.description ?? '', /VCC workflow/i);
  assert.doesNotMatch(viewTool?.description ?? '', /\.agents\/skills/);

  const search = await handleMcpMessage(
    dirijen,
    JSON.stringify({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'recall_search', arguments: { query: 'auth', mode: 'regex' } },
    }),
  );
  assert.ok(search);
  assert.match(
    (search['result'] as { content: Array<{ text: string }> }).content[0]?.text ?? '',
    /single-flight/,
  );
  assert.equal(calls[0]?.method, 'search');

  const view = await handleMcpMessage(
    dirijen,
    JSON.stringify({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'recall_view', arguments: { sessionId: 'ses_1', view: 'full', lines: '3-5' } },
    }),
  );
  assert.ok(view);
  const viewText = (view['result'] as { content: Array<{ text: string }> }).content[0]?.text ?? '';
  assert.match(viewText, /"projectionHeadSeq": 9/);
  assert.deepEqual(calls[1], {
    method: 'view',
    args: ['ses_1', { view: 'full', lines: { start: 3, end: 5 } }],
  });

  const sessions = await handleMcpMessage(
    dirijen,
    JSON.stringify({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'recall_sessions', arguments: { cwd: '/workspace/repo' } },
    }),
  );
  assert.ok(sessions);
  assert.match((sessions['result'] as { content: Array<{ text: string }> }).content[0]?.text ?? '', /ses_1/);

  const notification = await handleMcpMessage(
    dirijen,
    JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
  );
  assert.equal(notification, null);

  const invalid = await handleMcpMessage(dirijen, JSON.stringify({ jsonrpc: '2.0', id: 6, method: 'nope' }));
  assert.ok(invalid);
  assert.equal((invalid['error'] as { code: number }).code, -32601);

  const parseError = await handleMcpMessage(dirijen, '{bad');
  assert.ok(parseError);
  assert.equal((parseError['error'] as { code: number }).code, -32700);
});
