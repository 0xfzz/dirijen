import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { AGENT_EVENT_TYPES, type McpServerStatus, mergeMcpStatus } from '@dirijen/protocol';
import { defineAdapter } from '@dirijen/protocol/adapter';
import { createDirijen } from '@dirijen/runtime';

test('mergeMcpStatus enforces runtime > session > config precedence and keeps metadata', () => {
  const config: McpServerStatus[] = [
    {
      name: 'alpha',
      status: 'configured',
      source: 'config',
      transport: 'stdio',
      target: 'npx a',
      scope: 'user',
    },
    {
      name: 'beta',
      status: 'disabled',
      source: 'config',
      transport: 'http',
      target: 'https://b.example',
      scope: 'project',
    },
  ];
  const session: McpServerStatus[] = [
    { name: 'alpha', status: 'configured', source: 'session', transport: 'stdio', target: 'npx override' },
  ];
  const runtime: McpServerStatus[] = [
    { name: 'alpha', status: 'failed', source: 'runtime', error: 'timeout' },
  ];

  const merged = mergeMcpStatus(config, session, runtime);
  assert.deepEqual(merged, [
    {
      name: 'alpha',
      status: 'failed',
      source: 'runtime',
      transport: 'stdio',
      target: 'npx override',
      scope: 'user',
      error: 'timeout',
    },
    {
      name: 'beta',
      status: 'disabled',
      source: 'config',
      transport: 'http',
      target: 'https://b.example',
      scope: 'project',
    },
  ]);

  // Recovering from failed -> connected in a later runtime layer clears stale error.
  const recovered = mergeMcpStatus(merged, [
    { name: 'alpha', status: 'connected', source: 'runtime', tools: ['ping'] },
  ]);
  assert.equal(recovered[0]?.status, 'connected');
  assert.equal(recovered[0]?.error, undefined);
  assert.deepEqual(recovered[0]?.tools, ['ping']);
  assert.equal(recovered[0]?.target, 'npx override');
});

test('sessions.mcpServers discovers config + live status, caches, refreshes, and persists', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-mcp-'));
  let listCalls = 0;
  let liveStatus: McpServerStatus[] = [{ name: 'drive', status: 'connecting', source: 'runtime' }];

  const adapter = defineAdapter({
    id: 'mcp-mock',
    name: 'MCP Mock',
    capabilities: { mcp: true, commands: true },
    auth: { allowed: ['none'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
    probe: async () => ({ installed: true, binary: 'node', version: '1', auth: { state: 'unknown' } }),
    async listMcpServers() {
      listCalls += 1;
      return [
        {
          name: 'drive',
          status: 'configured',
          source: 'config',
          transport: 'stdio',
          target: 'npx @mcp/drive',
          scope: 'user',
        },
      ];
    },
    async *run(opts) {
      yield { type: 'session.started', sessionId: `nat-${opts.sessionId}` };
      yield { type: 'mcp.servers', servers: liveStatus };
      yield { type: 'turn.completed', stopReason: 'end_turn' };
    },
    async openSession() {
      return {
        nativeId: null,
        async *send(turn) {
          yield { type: 'session.started', sessionId: `nat-${turn.sessionId}` };
          yield { type: 'mcp.servers', servers: liveStatus };
          yield { type: 'turn.completed', stopReason: 'end_turn' };
        },
        async mcpServers() {
          return [{ name: 'drive', status: 'connected', source: 'runtime', tools: ['list_files'] }];
        },
        async close() {},
      };
    },
  });

  assert.ok((AGENT_EVENT_TYPES as readonly string[]).includes('mcp.servers'));

  const stateDir = join(dir, 'state');
  const d1 = await createDirijen({ adapters: [adapter], stateDir });
  let sessionId = '';
  try {
    const session = await d1.sessions.create({
      adapterId: 'mcp-mock',
      cwd: dir,
      onNoAnswer: 'deny',
      mcpServers: [
        { name: 'inline', transport: 'http', url: 'https://user:secret@mcp.example.com/sse?key=1' },
      ],
    });
    sessionId = session.id;

    // Initial query calls adapter.listMcpServers once and merges session-seeded inline server.
    const initial = await d1.sessions.mcpServers(session.id);
    assert.equal(listCalls, 1);
    assert.deepEqual(
      initial.map((s) => [s.name, s.status, s.source, s.target]),
      [
        ['drive', 'configured', 'config', 'npx @mcp/drive'],
        ['inline', 'configured', 'session', 'https://mcp.example.com'],
      ],
    );

    // Cached second call does not re-query listMcpServers.
    await d1.sessions.mcpServers(session.id);
    assert.equal(listCalls, 1);

    // Running a turn emits `mcp.servers` and updates `session.mcpStatus` + runtime event log.
    await d1.sessions.prompt(session.id, 'hi');
    const afterTurn = await d1.sessions.get(session.id);
    const driveAfterTurn = afterTurn.mcpStatus?.find((s) => s.name === 'drive');
    assert.equal(driveAfterTurn?.status, 'connecting');
    assert.equal(driveAfterTurn?.target, 'npx @mcp/drive');

    const history = await d1.events.history({ sessionId: session.id });
    assert.ok(history.some((item) => item.stream === 'runtime' && item.event.type === 'session.mcpServers'));

    // Explicit refresh hits live handle.mcpServers() + listMcpServers() again.
    liveStatus = [{ name: 'drive', status: 'connected', source: 'runtime', tools: ['list_files'] }];
    const refreshed = await d1.sessions.mcpServers(session.id, { refresh: true });
    assert.equal(listCalls, 2);
    const driveRefreshed = refreshed.find((s) => s.name === 'drive');
    assert.equal(driveRefreshed?.status, 'connected');
    assert.deepEqual(driveRefreshed?.tools, ['list_files']);
  } finally {
    await d1.close();
  }

  // Reopen store: persisted `mcpStatus` survives restart without calling listMcpServers again.
  const d2 = await createDirijen({ adapters: [adapter], stateDir });
  try {
    const reloaded = await d2.sessions.get(sessionId);
    assert.equal(reloaded.mcpStatus?.find((s) => s.name === 'drive')?.status, 'connected');
  } finally {
    await d2.close();
    await rm(dir, { recursive: true, force: true });
  }
});
