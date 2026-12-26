import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { AGENT_EVENT_TYPES, type McpServerStatus, mergeMcpStatus, type Session } from '@dirijen/protocol';
import { defineAdapter } from '@dirijen/protocol/adapter';
import { createDirijen } from '@dirijen/runtime';
import { resolveSessionMcp } from '../src/sessions/session/mcp.ts';
import { HOST_MCP_SERVER_NAME } from '../src/sessions/session/mcp-surface.ts';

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

test('resolveSessionMcp surfaces sanitized host status, host wins same name, and never persists secrets', async () => {
  const token = 'SYNTHETIC_SECRET_mcpHostStatusToken_5e7d';
  const persisted = [
    {
      name: HOST_MCP_SERVER_NAME,
      transport: 'stdio' as const,
      command: '/opt/user/bin/dirijen',
      args: ['mcp'],
    },
    { name: 'alpha', transport: 'stdio' as const, command: '/usr/bin/alpha' },
  ];
  const originalPersisted = JSON.stringify(persisted);
  const session: Session = {
    id: 'ses_1',
    adapterId: 'mcp-host-mock',
    parentSessionId: null,
    cwd: '/workspace',
    state: 'idle',
    nativeId: null,
    forkFrom: null,
    mcpServers: persisted,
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
  const adapter = defineAdapter({
    id: 'mcp-host-mock',
    name: 'MCP Host Mock',
    capabilities: { streaming: true, resume: false, mcp: true, images: false },
    auth: {
      allowed: ['none'],
      orchestratorConsumerOAuth: 'allowed',
      requiresUnmodifiedBinary: false,
    },
    attention: { structured: false },
    onNoAnswer: 'deny',
    probe: async () => ({
      installed: true,
      binary: 'synthetic',
      version: '1',
      auth: { state: 'unknown' },
    }),
    async *run() {
      yield { type: 'turn.completed', stopReason: 'end_turn' };
    },
  });
  const published: Array<{ type?: string; servers?: McpServerStatus[] }> = [];
  let touches = 0;
  const result = await resolveSessionMcp({
    session,
    adapter,
    handle: undefined,
    hostMcpServers: [
      {
        name: HOST_MCP_SERVER_NAME,
        transport: 'stdio',
        command: '/opt/synthetic/bin/dirijen',
        args: ['mcp'],
        env: [{ name: 'DIRIJEN_MCP_TOKEN', value: token }],
      },
    ],
    bus: {
      publishRuntime: (event: { type?: string; servers?: McpServerStatus[] }) => {
        published.push(event);
      },
    } as never,
    lifecycle: {
      touch: () => {
        touches += 1;
      },
    } as never,
    refresh: true,
  });

  assert.deepEqual(
    result.map((entry) => entry.name),
    ['alpha', 'dirijen'],
  );
  const hostStatus = result.find((entry) => entry.name === HOST_MCP_SERVER_NAME);
  assert.equal(hostStatus?.source, 'session');
  assert.equal(hostStatus?.scope, 'host');
  assert.equal(hostStatus?.transport, 'stdio');
  assert.equal(hostStatus?.target, 'dirijen mcp');
  assert.equal(Object.hasOwn(hostStatus ?? {}, 'env'), false);
  assert.equal(JSON.stringify(session.mcpServers), originalPersisted);
  assert.equal(persisted.length, 2);
  assert.equal(session.mcpStatus, result);
  assert.equal(published.length, 1);
  assert.equal(published[0]?.type, 'session.mcpServers');
  assert.equal(touches, 1);
  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes(token), false);
  assert.equal(serialized.includes('DIRIJEN_MCP_TOKEN'), false);
  assert.equal(serialized.includes('"env"'), false);
  assert.equal(JSON.stringify(published).includes(token), false);
});
