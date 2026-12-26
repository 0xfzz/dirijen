/**
 * Session-scoped MCP surface: pure merge/sanitization rules plus runtime
 * integration (host provider -> launch options -> sanitized status) proving
 * host specs never leak secrets or get persisted into session config.
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { openSqlDatabase } from '@dirijen/platform';
import type {
  AgentAdapter,
  AgentEvent,
  McpServerSpec,
  McpServerStatus,
  RunOptions,
  Session,
  SessionLaunch,
} from '@dirijen/protocol';
import { defineAdapter } from '@dirijen/protocol/adapter';
import { createDirijen } from '../src/runtime.ts';
import { effectiveLaunch, launchFor } from '../src/sessions/session/handles.ts';
import { resolveSessionMcp } from '../src/sessions/session/mcp.ts';
import {
  HOST_MCP_SERVER_NAME,
  isHostMcpSpec,
  mergeSessionMcpServers,
  sanitizeHostMcpStatus,
  sanitizeMcpSpecTarget,
} from '../src/sessions/session/mcp-surface.ts';

const HOST_TOKEN = 'SYNTHETIC_SECRET_hostMcpToken_9f3a';
const BRIDGE_QUERY_TOKEN = 'SYNTHETIC_SECRET_bridgeQuery_4c1b';
const URL_PASSWORD = 'SYNTHETIC_SECRET_urlPassword_7d2e';
const URL_QUERY_TOKEN = 'SYNTHETIC_SECRET_urlQuery_1a5f';
const ENV_ARG_TOKEN = 'SYNTHETIC_SECRET_commandArg_6b8c';
const BRIDGE_URL = `http://127.0.0.1:4567/bridge?token=${BRIDGE_QUERY_TOKEN}`;

function capabilities(mcp: boolean): AgentAdapter['capabilities'] {
  return { streaming: true, resume: false, mcp, images: false };
}

function sessionFixture(overrides: Partial<Session> = {}): Session {
  return {
    id: 'ses_1',
    adapterId: 'synthetic-mcp',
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
    ...overrides,
  };
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    Object.freeze(value);
    for (const child of Object.values(value as Record<string, unknown>)) {
      deepFreeze(child);
    }
  }
  return value;
}

const persistedSpecs: readonly McpServerSpec[] = Object.freeze([
  {
    name: HOST_MCP_SERVER_NAME,
    transport: 'stdio' as const,
    command: '/opt/user/bin/user-dirijen',
    args: ['mcp', '--user'],
  },
  {
    name: 'alpha',
    transport: 'stdio' as const,
    command: '/usr/bin/alpha',
    args: ['first'],
  },
  {
    name: 'alpha',
    transport: 'http' as const,
    url: 'https://alpha.example.com/sse',
  },
  {
    name: 'beta',
    transport: 'sse' as const,
    url: 'https://beta.example.com/events',
  },
]);

const hostDirijenSpec: McpServerSpec = {
  name: HOST_MCP_SERVER_NAME,
  transport: 'stdio',
  command: '/opt/synthetic/bin/dirijen',
  args: ['mcp'],
  env: [
    { name: 'DIRIJEN_SESSION_ID', value: 'ses_1' },
    { name: 'DIRIJEN_STATE_DIR', value: '/workspace/state' },
    { name: 'DIRIJEN_MCP_BRIDGE_URL', value: BRIDGE_URL },
    { name: 'DIRIJEN_MCP_TOKEN', value: HOST_TOKEN },
  ],
};

const hostGammaSpec: McpServerSpec = {
  name: 'gamma',
  transport: 'http',
  url: `https://user:${URL_PASSWORD}@gamma.example.com/sse?token=${URL_QUERY_TOKEN}`,
  env: [{ name: 'GAMMA_TOKEN', value: HOST_TOKEN }],
};

test('mergeSessionMcpServers gates host specs by capabilities.mcp and preserves persisted specs', () => {
  const frozen = deepFreeze([...persistedSpecs]);
  const snapshot = JSON.stringify(frozen);

  const unsupported = mergeSessionMcpServers({
    adapter: { capabilities: capabilities(false) },
    persisted: frozen,
    host: [hostDirijenSpec, hostGammaSpec],
  });
  assert.equal(unsupported.hostSupported, false);
  assert.equal(unsupported.omittedUnsupportedHost, true);
  assert.deepEqual(unsupported.hostApplied, []);
  assert.deepEqual(
    unsupported.servers.map((spec) => spec.name),
    ['dirijen', 'alpha', 'beta'],
  );
  assert.equal(
    unsupported.servers[0],
    frozen[0],
    'persisted reserved spec is preserved when MCP is unsupported',
  );
  assert.equal(unsupported.servers[1], frozen[2], 'last duplicate persisted spec wins without mutation');
  assert.equal(unsupported.servers[2], frozen[3]);
  assert.equal(JSON.stringify(frozen), snapshot, 'input arrays/specs are never mutated');

  const noHost = mergeSessionMcpServers({
    adapter: { capabilities: capabilities(false) },
    persisted: frozen,
  });
  assert.equal(noHost.omittedUnsupportedHost, false);
  assert.equal(noHost.hostSupported, false);
  assert.deepEqual(noHost.servers, unsupported.servers);
});

test('mergeSessionMcpServers dedupes by name with reserved host spec deterministically overriding persisted', () => {
  const frozen = deepFreeze([...persistedSpecs]);
  const snapshot = JSON.stringify(frozen);

  const result = mergeSessionMcpServers({
    adapter: { capabilities: capabilities(true) },
    persisted: frozen,
    host: [hostGammaSpec, hostDirijenSpec],
  });

  assert.equal(result.hostSupported, true);
  assert.equal(result.omittedUnsupportedHost, false);
  assert.deepEqual(result.hostApplied, [hostGammaSpec, hostDirijenSpec]);
  assert.deepEqual(
    result.servers.map((spec) => spec.name),
    ['dirijen', 'alpha', 'beta', 'gamma'],
    'first-occurrence insertion order stays deterministic with duplicate persisted and host overrides',
  );
  assert.equal(new Set(result.servers.map((spec) => spec.name)).size, result.servers.length);
  assert.equal(result.servers[0], hostDirijenSpec, 'reserved dirijen host spec wins in place');
  assert.equal(result.servers[1], frozen[2], 'last persisted duplicate wins');
  assert.equal(result.servers[3], hostGammaSpec);
  assert.deepEqual(
    result.servers[0]?.env,
    hostDirijenSpec.env,
    'launch output keeps in-memory env while status sanitization strips it later',
  );
  assert.equal(JSON.stringify(frozen), snapshot, 'persisted input is untouched');

  const again = mergeSessionMcpServers({
    adapter: { capabilities: capabilities(true) },
    persisted: frozen,
    host: [hostGammaSpec, hostDirijenSpec],
  });
  assert.deepEqual(again, result, 'same inputs produce the same deterministic merge');
  const idempotent = mergeSessionMcpServers({
    adapter: { capabilities: capabilities(true) },
    persisted: result.servers,
    host: [hostGammaSpec, hostDirijenSpec],
  });
  assert.deepEqual(idempotent.servers, result.servers, 'merging an already-merged surface is stable');

  const duplicates = mergeSessionMcpServers({
    adapter: { capabilities: capabilities(true) },
    persisted: [],
    host: [
      { name: 'delta', transport: 'stdio', command: 'old' },
      { name: 'delta', transport: 'stdio', command: 'new' },
    ],
  });
  assert.deepEqual(
    duplicates.servers.map((spec) => spec.name),
    ['delta'],
  );
  assert.equal(duplicates.servers[0]?.command, 'new', 'last host spec wins duplicate host names');
});

test('mergeSessionMcpServers filters blank server names without throwing', () => {
  const result = mergeSessionMcpServers({
    adapter: { capabilities: capabilities(true) },
    persisted: [
      { name: '', transport: 'stdio', command: 'ignored' },
      { name: '   ', transport: 'stdio', command: 'also-ignored' },
      { name: 'valid', transport: 'stdio', command: 'kept' },
    ],
    host: [
      { name: '', transport: 'stdio', command: 'ignored-host' },
      { name: HOST_MCP_SERVER_NAME, transport: 'stdio', command: 'dirijen' },
    ],
  });
  assert.deepEqual(
    result.servers.map((spec) => spec.name),
    ['valid', 'dirijen'],
  );
  assert.ok(result.servers.every((spec) => spec.name.trim() !== ''));
  assert.deepEqual(
    result.hostApplied.map((spec) => spec.name),
    ['dirijen'],
  );
  assert.equal(isHostMcpSpec({ name: HOST_MCP_SERVER_NAME, transport: 'stdio' }), true);
  assert.equal(isHostMcpSpec({ name: 'other', transport: 'stdio' }), false);
});

test('sanitizeMcpSpecTarget redacts URLs and command arguments', () => {
  assert.equal(
    sanitizeMcpSpecTarget({
      name: 'remote',
      transport: 'http',
      url: `https://user:${URL_PASSWORD}@mcp.example.com/sse?token=${URL_QUERY_TOKEN}#frag`,
    }),
    'https://mcp.example.com',
  );
  assert.equal(
    sanitizeMcpSpecTarget({
      name: 'invalid-url',
      transport: 'sse',
      url: `not a valid url/path?token=${URL_QUERY_TOKEN}#frag`,
    }),
    'not a valid url/path',
  );
  assert.equal(
    sanitizeMcpSpecTarget({
      name: 'malformed-credentials',
      transport: 'http',
      url: 'https://user:SYNTHETIC_SECRET_malformed@',
    }),
    undefined,
  );
  assert.equal(
    sanitizeMcpSpecTarget({
      name: 'dirijen',
      transport: 'stdio',
      command: '/opt/synthetic/bin/dirijen',
      args: ['mcp', '--token', ENV_ARG_TOKEN],
    }),
    'dirijen mcp',
  );
  assert.equal(
    sanitizeMcpSpecTarget({
      name: 'option',
      transport: 'stdio',
      command: '/usr/bin/node',
      args: ['--inspect', 'server.js'],
    }),
    'node',
  );
  assert.equal(
    sanitizeMcpSpecTarget({
      name: 'equals',
      transport: 'stdio',
      command: '/usr/bin/node',
      args: [`TOKEN=${ENV_ARG_TOKEN}`, 'server.js'],
    }),
    'node',
  );
  assert.equal(sanitizeMcpSpecTarget({ name: 'bare', transport: 'stdio', command: '/usr/bin/node' }), 'node');
  assert.equal(sanitizeMcpSpecTarget({ name: 'empty', transport: 'stdio' }), undefined);
});

test('sanitizeHostMcpStatus emits sanitized status entries with no env or secrets', () => {
  const specs: McpServerSpec[] = [
    hostDirijenSpec,
    {
      name: 'remote',
      transport: 'http',
      url: `https://user:${URL_PASSWORD}@mcp.example.com/sse?token=${URL_QUERY_TOKEN}#section`,
      env: [
        { name: 'REMOTE_TOKEN', value: HOST_TOKEN },
        { name: 'REMOTE_BRIDGE', value: BRIDGE_URL },
      ],
    },
    { name: '   ', transport: 'stdio', command: 'ignored' },
  ];
  const statuses = sanitizeHostMcpStatus(specs);
  assert.equal(statuses.length, 2);
  assert.deepEqual(
    statuses.map((entry) => ({
      name: entry.name,
      status: entry.status,
      source: entry.source,
      transport: entry.transport,
      scope: entry.scope,
      target: entry.target,
    })),
    [
      {
        name: 'dirijen',
        status: 'configured',
        source: 'session',
        transport: 'stdio',
        scope: 'host',
        target: 'dirijen mcp',
      },
      {
        name: 'remote',
        status: 'configured',
        source: 'session',
        transport: 'http',
        scope: 'host',
        target: 'https://mcp.example.com',
      },
    ],
  );
  for (const entry of statuses) {
    assert.equal(Object.hasOwn(entry, 'env'), false, 'status entries never carry env');
  }
  const serialized = JSON.stringify(statuses);
  for (const secret of [HOST_TOKEN, BRIDGE_URL, BRIDGE_QUERY_TOKEN, URL_PASSWORD, URL_QUERY_TOKEN]) {
    assert.equal(serialized.includes(secret), false, `status must not include ${secret}`);
  }
  assert.equal(serialized.includes('DIRIJEN_MCP_TOKEN'), false);
  assert.equal(serialized.includes('127.0.0.1'), false);

  const overridden = sanitizeHostMcpStatus([hostDirijenSpec], {
    source: 'runtime',
    scope: 'custom-scope',
    status: 'connecting',
  });
  assert.deepEqual(
    overridden.map((entry) => [entry.source, entry.scope, entry.status]),
    [['runtime', 'custom-scope', 'connecting']],
  );
});

test('launchFor/effectiveLaunch merge host MCP specs only when the adapter supports MCP', () => {
  const session = sessionFixture({ mcpServers: [...persistedSpecs] });
  const supported = { capabilities: capabilities(true) };
  const unsupported = { capabilities: capabilities(false) };

  const launch = effectiveLaunch(
    session,
    { BASE_ENV: 'base' },
    { env: { DIRIJEN_SESSION_ID: 'ses_1' }, addDirs: ['/workspace/extra'] },
    { adapter: supported, hostMcpServers: [hostDirijenSpec] },
  );
  assert.equal(launch.sessionId, 'ses_1');
  assert.deepEqual(launch.env, { BASE_ENV: 'base', DIRIJEN_SESSION_ID: 'ses_1' });
  assert.deepEqual(launch.addDirs, ['/workspace/extra']);
  assert.deepEqual(
    launch.mcpServers?.map((spec) => spec.name),
    ['dirijen', 'alpha', 'beta'],
  );
  assert.equal(launch.mcpServers?.[0], hostDirijenSpec);
  assert.equal(launch.mcpServers?.[1], persistedSpecs[2]);

  const gated = launchFor(session, undefined, undefined, {
    adapter: unsupported,
    hostMcpServers: [hostDirijenSpec],
  });
  assert.deepEqual(
    gated.mcpServers?.map((spec) => spec.name),
    ['dirijen', 'alpha', 'beta'],
  );
  assert.equal(gated.mcpServers?.[0], persistedSpecs[0], 'unsupported adapter keeps persisted dirijen spec');
  assert.equal(
    gated.mcpServers?.some((spec) => spec.env !== undefined),
    false,
  );

  const plainSession = sessionFixture();
  const omitted = launchFor(plainSession, undefined, undefined, {
    adapter: unsupported,
    hostMcpServers: [hostDirijenSpec],
  });
  assert.equal(omitted.mcpServers, undefined, 'no empty mcpServers array is emitted');
  assert.equal(session.mcpServers?.length, 4, 'session record is never mutated');
});

test('resolveSessionMcp merges sanitized host status and never mutates persisted mcpServers', async () => {
  const persisted: McpServerSpec[] = [
    {
      name: HOST_MCP_SERVER_NAME,
      transport: 'stdio',
      command: '/opt/user/bin/user-dirijen',
      args: ['mcp'],
    },
    { name: 'alpha', transport: 'stdio', command: '/usr/bin/alpha' },
  ];
  const session = sessionFixture({ mcpServers: persisted });
  const originalPersisted = JSON.stringify(persisted);
  const published: unknown[] = [];
  let touches = 0;

  const result = await resolveSessionMcp({
    session,
    adapter: {
      id: 'synthetic-mcp',
      capabilities: capabilities(true),
    } as AgentAdapter,
    handle: undefined,
    hostMcpServers: [hostDirijenSpec],
    bus: {
      publishRuntime: (event: unknown) => {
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

  const byName = new Map(result.map((entry) => [entry.name, entry]));
  assert.deepEqual([...byName.keys()].sort(), ['alpha', 'dirijen']);
  const dirijen = byName.get(HOST_MCP_SERVER_NAME);
  assert.equal(dirijen?.source, 'session');
  assert.equal(dirijen?.scope, 'host');
  assert.equal(dirijen?.transport, 'stdio');
  assert.equal(dirijen?.target, 'dirijen mcp');
  assert.equal(Object.hasOwn(dirijen ?? {}, 'env'), false);
  const serialized = JSON.stringify(result);
  for (const secret of [HOST_TOKEN, BRIDGE_URL, BRIDGE_QUERY_TOKEN]) {
    assert.equal(serialized.includes(secret), false);
  }
  assert.equal(JSON.stringify(session.mcpServers), originalPersisted);
  assert.equal(persisted.length, 2);
  assert.equal(session.mcpStatus, result);
  assert.equal(published.length, 1);
  assert.equal(touches, 1);
  const event = published[0] as { type?: string; servers?: McpServerStatus[] };
  assert.equal(event.type, 'session.mcpServers');
  assert.equal(JSON.stringify(event.servers).includes(HOST_TOKEN), false);
  assert.equal(JSON.stringify(event.servers).includes('"env"'), false);
});

function makeSyntheticAdapter(options: {
  readonly id: string;
  readonly mcp: boolean;
  readonly withHandle: boolean;
  readonly launches?: SessionLaunch[];
  readonly runs?: RunOptions[];
  readonly sends?: RunOptions[];
  readonly compactEvents?: readonly AgentEvent[];
}): AgentAdapter {
  const base = {
    id: options.id,
    name: 'Synthetic MCP Harness',
    probe: async () => ({
      installed: true as const,
      binary: 'synthetic',
      version: '1',
      auth: { state: 'unknown' as const },
    }),
    capabilities: { streaming: true, resume: true, mcp: options.mcp },
    attention: { structured: false },
    onNoAnswer: 'deny' as const,
    auth: {
      allowed: ['none' as const],
      orchestratorConsumerOAuth: 'allowed' as const,
      requiresUnmodifiedBinary: false,
    },
  };
  return defineAdapter({
    ...base,
    async *run(turn: RunOptions): AsyncIterable<AgentEvent> {
      options.runs?.push(turn);
      yield { type: 'turn.completed', stopReason: 'end_turn' };
    },
    ...(options.withHandle
      ? {
          async openSession(launch: SessionLaunch) {
            options.launches?.push(launch);
            return {
              nativeId: `native-${options.id}`,
              ...(options.compactEvents !== undefined
                ? {
                    async *compact(): AsyncIterable<AgentEvent> {
                      for (const event of options.compactEvents ?? []) yield event;
                    },
                  }
                : {}),
              async *send(turn: RunOptions): AsyncIterable<AgentEvent> {
                options.sends?.push(turn);
                for (const event of options.compactEvents ?? []) {
                  if (turn.prompt.includes('emit-compaction')) yield event;
                }
                yield { type: 'turn.completed', stopReason: 'end_turn' };
              },
              async close() {},
            };
          },
        }
      : {}),
  });
}

test('runtime injects host MCP spec into warmup + turn launches and keeps it memory-only', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-mcp-surface-'));
  const stateDir = join(dir, 'state');
  const launches: SessionLaunch[] = [];
  const runs: RunOptions[] = [];
  const sends: RunOptions[] = [];
  const providerCalls: Array<{ session: Session; adapter: AgentAdapter }> = [];
  const adapter = makeSyntheticAdapter({
    id: 'synthetic-mcp',
    mcp: true,
    withHandle: true,
    launches,
    runs,
    sends,
  });
  const persisted: McpServerSpec[] = [
    {
      name: HOST_MCP_SERVER_NAME,
      transport: 'stdio',
      command: '/opt/user/bin/user-dirijen',
      args: ['mcp', '--user'],
    },
    { name: 'alpha', transport: 'stdio', command: '/usr/bin/alpha', args: ['serve'] },
  ];
  const originalPersisted = JSON.stringify(persisted);

  const dirijen = await createDirijen({
    adapters: [adapter],
    stateDir,
    sessionMcpServers: (session, adapterArg) => {
      providerCalls.push({ session, adapter: adapterArg });
      return [hostDirijenSpec];
    },
  });
  let sessionId = '';
  try {
    const session = await dirijen.sessions.create({
      adapterId: 'synthetic-mcp',
      cwd: dir,
      onNoAnswer: 'deny',
      mcpServers: persisted,
    });
    sessionId = session.id;

    await dirijen.sessions.prepare(session.id, { warmup: true });
    assert.ok(providerCalls.length > 0, 'host MCP provider was called');
    assert.ok(
      providerCalls.every(
        (call) =>
          call.session.id === session.id &&
          call.adapter.id === 'synthetic-mcp' &&
          call.adapter.capabilities.mcp === true,
      ),
      'provider receives the session and its adapter',
    );
    assert.equal(launches.length, 1, 'warmup opened the live handle once');
    assert.deepEqual(
      launches[0]?.mcpServers?.map((spec) => spec.name),
      ['dirijen', 'alpha'],
    );
    assert.equal(
      launches[0]?.mcpServers?.[0],
      hostDirijenSpec,
      'host spec overrides same-name persisted spec',
    );
    assert.equal(launches[0]?.mcpServers?.[1], persisted[1]);
    assert.deepEqual(launches[0]?.mcpServers?.[0]?.env, hostDirijenSpec.env);

    const prepared = await dirijen.sessions.get(session.id);
    assert.equal(JSON.stringify(prepared.mcpServers), originalPersisted, 'session record is unmodified');
    assert.equal(JSON.stringify(persisted), originalPersisted);
    assert.equal(
      JSON.stringify(prepared.mcpStatus).includes(HOST_TOKEN),
      false,
      'cached session status has no host token',
    );

    await dirijen.sessions.prompt(session.id, 'hello');
    assert.equal(launches.length, 1, 'turn reuses the warmed handle');
    assert.equal(sends.length, 1, 'turn sent through the handle');
    assert.deepEqual(
      sends[0]?.mcpServers?.map((spec) => spec.name),
      ['dirijen', 'alpha'],
      'turn options still carry merged MCP surface',
    );
    assert.equal(sends[0]?.mcpServers?.[0], hostDirijenSpec);
    assert.equal(runs.length, 0);

    const status = await dirijen.sessions.mcpServers(session.id);
    const dirijenStatus = status.find((entry) => entry.name === HOST_MCP_SERVER_NAME);
    assert.deepEqual(
      {
        name: dirijenStatus?.name,
        status: dirijenStatus?.status,
        source: dirijenStatus?.source,
        transport: dirijenStatus?.transport,
        scope: dirijenStatus?.scope,
        target: dirijenStatus?.target,
      },
      {
        name: 'dirijen',
        status: 'configured',
        source: 'session',
        transport: 'stdio',
        scope: 'host',
        target: 'dirijen mcp',
      },
    );
    assert.equal(Object.hasOwn(dirijenStatus ?? {}, 'env'), false);
    assert.equal(status.filter((entry) => entry.name === HOST_MCP_SERVER_NAME).length, 1);
    const statusJson = JSON.stringify(status);
    for (const secret of [HOST_TOKEN, BRIDGE_URL, BRIDGE_QUERY_TOKEN]) {
      assert.equal(statusJson.includes(secret), false, 'sanitized status never includes host secrets');
    }
    assert.equal(statusJson.includes('DIRIJEN_MCP_TOKEN'), false);
    assert.equal(statusJson.includes('"env"'), false);

    const history = await dirijen.events.history({ sessionId: session.id });
    const historyJson = JSON.stringify(history);
    for (const secret of [HOST_TOKEN, BRIDGE_URL, BRIDGE_QUERY_TOKEN]) {
      assert.equal(historyJson.includes(secret), false, 'event log never includes host secrets');
    }
    assert.equal(historyJson.includes('DIRIJEN_MCP_TOKEN'), false);
    assert.equal(historyJson.includes('/opt/synthetic/bin/dirijen'), false);
  } finally {
    await dirijen.close();
  }

  const db = openSqlDatabase(join(stateDir, 'dirijen.db'), { readonly: true });
  try {
    const sessionRow = db.prepare('SELECT data_json FROM core_sessions WHERE id = ?').get(sessionId) as
      | { data_json: string }
      | undefined;
    assert.ok(sessionRow !== undefined, 'session row exists');
    const parsed = JSON.parse(sessionRow.data_json) as {
      mcpServers?: McpServerSpec[];
      mcpStatus?: McpServerStatus[];
    };
    assert.equal(
      JSON.stringify(parsed.mcpServers),
      originalPersisted,
      'host spec never replaces persisted record',
    );
    assert.equal(parsed.mcpServers?.length, 2);
    assert.equal(
      parsed.mcpStatus?.find((entry) => entry.name === HOST_MCP_SERVER_NAME)?.target,
      'dirijen mcp',
    );
    for (const secret of [HOST_TOKEN, BRIDGE_URL, BRIDGE_QUERY_TOKEN]) {
      assert.equal(sessionRow.data_json.includes(secret), false, 'persisted session row has no host secret');
    }
    assert.equal(sessionRow.data_json.includes('DIRIJEN_MCP_TOKEN'), false);
    assert.equal(sessionRow.data_json.includes('DIRIJEN_MCP_BRIDGE_URL'), false);
    assert.equal(sessionRow.data_json.includes('"env"'), false);

    const events = db.prepare('SELECT data_json FROM core_events').all() as Array<{ data_json: string }>;
    assert.ok(events.length > 0, 'events were recorded');
    for (const row of events) {
      for (const secret of [HOST_TOKEN, BRIDGE_URL, BRIDGE_QUERY_TOKEN]) {
        assert.equal(row.data_json.includes(secret), false, 'persisted event never includes host secrets');
      }
      assert.equal(row.data_json.includes('DIRIJEN_MCP_TOKEN'), false);
      assert.equal(row.data_json.includes('"env"'), false);
    }
  } finally {
    db.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('runtime gates host MCP for MCP-unsupported adapters without persisting status', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-mcp-unsupported-'));
  const stateDir = join(dir, 'state');
  const launches: SessionLaunch[] = [];
  const sends: RunOptions[] = [];
  const providerCalls: Array<{ session: Session; adapter: AgentAdapter }> = [];
  const adapter = makeSyntheticAdapter({
    id: 'synthetic-no-mcp',
    mcp: false,
    withHandle: true,
    launches,
    sends,
  });
  const dirijen = await createDirijen({
    adapters: [adapter],
    stateDir,
    sessionMcpServers: (session, adapterArg) => {
      providerCalls.push({ session, adapter: adapterArg });
      return [hostDirijenSpec];
    },
  });
  try {
    const session = await dirijen.sessions.create({
      adapterId: 'synthetic-no-mcp',
      cwd: dir,
      onNoAnswer: 'deny',
    });
    await dirijen.sessions.prompt(session.id, 'hello');

    assert.ok(providerCalls.length > 0);
    assert.ok(providerCalls.every((call) => call.adapter.capabilities.mcp === false));
    assert.equal(launches.length, 1);
    assert.equal(launches[0]?.mcpServers, undefined, 'host spec is not delivered to unsupported adapter');
    assert.equal(sends[0]?.mcpServers, undefined);
    const sessionAfter = await dirijen.sessions.get(session.id);
    assert.equal(sessionAfter.mcpServers, undefined);

    const status = await dirijen.sessions.mcpServers(session.id);
    assert.equal(
      status.some((entry) => entry.name === HOST_MCP_SERVER_NAME),
      false,
      'unsupported adapters do not report host-injected MCP status',
    );
    const serialized = JSON.stringify(sessionAfter);
    assert.equal(serialized.includes(HOST_TOKEN), false);
    assert.equal(serialized.includes('DIRIJEN_MCP_TOKEN'), false);
  } finally {
    await dirijen.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('run-only MCP adapter receives merged host specs in run options', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-mcp-run-only-'));
  const stateDir = join(dir, 'state');
  const runs: RunOptions[] = [];
  const adapter = makeSyntheticAdapter({
    id: 'synthetic-run-only',
    mcp: true,
    withHandle: false,
    runs,
  });
  const dirijen = await createDirijen({
    adapters: [adapter],
    stateDir,
    sessionMcpServers: () => [hostDirijenSpec],
  });
  try {
    const session = await dirijen.sessions.create({
      adapterId: 'synthetic-run-only',
      cwd: dir,
      onNoAnswer: 'deny',
      mcpServers: [
        {
          name: HOST_MCP_SERVER_NAME,
          transport: 'stdio',
          command: '/opt/user/bin/user-dirijen',
          args: ['mcp', '--user'],
        },
        { name: 'alpha', transport: 'stdio', command: '/usr/bin/alpha' },
      ],
    });
    await dirijen.sessions.prompt(session.id, 'hello');
    assert.equal(runs.length, 1);
    assert.deepEqual(
      runs[0]?.mcpServers?.map((spec) => spec.name),
      ['dirijen', 'alpha'],
    );
    assert.equal(runs[0]?.mcpServers?.[0], hostDirijenSpec);
    const sessionAfter = await dirijen.sessions.get(session.id);
    assert.equal(sessionAfter.mcpServers?.[0]?.command, '/opt/user/bin/user-dirijen');
    assert.equal(sessionAfter.mcpServers?.length, 2);
  } finally {
    await dirijen.close();
    await rm(dir, { recursive: true, force: true });
  }
});
