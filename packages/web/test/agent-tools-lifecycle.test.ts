/**
 * T-09 integration: session close/delete and host shutdown revoke MCP bridge
 * tokens and prune plugin session-scoped KV; new sessions after teardown or
 * host restart still receive builtin skill preload on their first prompt.
 */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { AgentAdapter, AgentEvent, McpServerSpec, RunOptions, SessionLaunch } from '@dirijen/protocol';
import { isRecord } from '@dirijen/protocol';
import { defineAdapter } from '@dirijen/protocol/adapter';
import { type Running, startServer } from '../server.ts';
import { type Booted, createTestSession, post, waitForState } from './helpers.ts';

const FIXTURE_DIR = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'agent-tools-device-plugin');

interface CapturedAdapter {
  readonly adapter: AgentAdapter;
  readonly launches: SessionLaunch[];
  readonly turns: RunOptions[];
}

function captureAdapter(id: string): CapturedAdapter {
  const launches: SessionLaunch[] = [];
  const turns: RunOptions[] = [];
  const adapter = defineAdapter({
    id,
    name: `Synthetic Lifecycle ${id}`,
    tier: 'T1',
    capabilities: { streaming: true, resume: true, mcp: true, images: false },
    auth: {
      allowed: ['none'],
      orchestratorConsumerOAuth: 'allowed',
      requiresUnmodifiedBinary: false,
    },
    attention: { structured: false },
    onNoAnswer: 'deny',
    async probe() {
      return { installed: true, binary: id, version: '1.0.0', auth: { state: 'unknown' } };
    },
    async *run(options: RunOptions): AsyncIterable<AgentEvent> {
      turns.push(options);
      yield { type: 'text.delta', text: 'synthetic lifecycle reply' };
      yield { type: 'turn.completed', stopReason: 'end_turn' };
    },
    async openSession(launch: SessionLaunch) {
      launches.push(launch);
      return {
        nativeId: null,
        async *send(turn: RunOptions): AsyncIterable<AgentEvent> {
          turns.push(turn);
          yield { type: 'text.delta', text: 'synthetic lifecycle reply' };
          yield { type: 'turn.completed', stopReason: 'end_turn' };
        },
        async close() {},
      };
    },
  });
  return { adapter, launches, turns };
}

function asRecord(value: unknown, label: string): Record<string, unknown> {
  assert.ok(isRecord(value), `expected object for ${label}`);
  return value;
}

function makeBooted(server: Running, stateDir: string): Booted {
  const doFetch = (path: string, init: RequestInit = {}): Promise<Response> =>
    fetch(`${server.url}${path}`, {
      ...init,
      headers: { 'content-type': 'application/json', ...(init.headers ?? {}) },
    });
  return {
    server,
    stateDir,
    fetch: doFetch,
    async call<T = unknown>(
      path: string,
      init: RequestInit = {},
    ): Promise<{
      status: number;
      body: T;
      headers: Headers;
    }> {
      const res = await doFetch(path, init);
      const text = await res.text();
      let body: unknown = null;
      try {
        body = text ? JSON.parse(text) : null;
      } catch {
        body = text;
      }
      return { status: res.status, body: body as T, headers: res.headers };
    },
    async dispose() {
      await server.close();
    },
  };
}

function envMap(spec: McpServerSpec): Map<string, string> {
  const map = new Map<string, string>();
  for (const entry of spec.env ?? []) map.set(entry.name, entry.value);
  return map;
}

function sessionIdOf(body: unknown): string {
  const record = asRecord(body, 'session response');
  const id = record['id'];
  if (typeof id !== 'string' || id === '') assert.fail('session response must have an id');
  return id;
}

async function waitFor<T>(probe: () => T | undefined, label: string, timeoutMs = 5000): Promise<T> {
  const started = Date.now();
  for (;;) {
    const value = probe();
    if (value !== undefined) return value;
    if (Date.now() - started > timeoutMs) throw new Error(`timed out waiting for ${label}`);
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 10);
    });
  }
}

interface BridgeRequest {
  readonly status: number;
  readonly body: unknown;
}

async function bridgePost(
  baseUrl: string,
  path: string,
  token: string,
  body: unknown,
): Promise<BridgeRequest> {
  const res = await fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let parsed: unknown = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = null;
  }
  return { status: res.status, body: parsed };
}

interface SessionBridgeCredentials {
  readonly bridgeUrl: string;
  readonly token: string;
}

async function prepareAndReadCredentials(
  booted: Booted,
  captured: CapturedAdapter,
  sessionId: string,
): Promise<SessionBridgeCredentials> {
  const prepared = await booted.call(`/api/sessions/${sessionId}/prepare?warmup=1`, {
    method: 'POST',
  });
  assert.equal(prepared.status, 200);
  const launch = await waitFor(
    () => captured.launches.find((entry) => entry.sessionId === sessionId),
    `openSession launch for ${sessionId}`,
  );
  const spec = launch.mcpServers?.find((entry) => entry.name === 'dirijen');
  assert.ok(spec, 'captured launch carries the dirijen host spec');
  const env = envMap(spec);
  const bridgeUrl = env.get('DIRIJEN_MCP_BRIDGE_URL');
  const token = env.get('DIRIJEN_MCP_TOKEN');
  if (typeof bridgeUrl !== 'string' || typeof token !== 'string') {
    assert.fail('launch env must include bridge URL and token');
  }
  assert.match(bridgeUrl, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.match(token, /^drj_mcp_[A-Za-z0-9_-]{8,}$/);
  return { bridgeUrl, token };
}

async function executePluginPause(credentials: SessionBridgeCredentials, minutes: number): Promise<void> {
  const paused = await bridgePost(credentials.bridgeUrl, '/v1/plugin', credentials.token, {
    action: 'execute',
    plugin: 'example-home-camera',
    tool: 'pause',
    args: { minutes },
  });
  assert.equal(paused.status, 200);
  const envelope = asRecord(paused.body, 'plugin pause envelope');
  assert.equal(envelope['ok'], true);
  const response = asRecord(envelope['result'], 'plugin pause response');
  assert.equal(response['ok'], true);
  const result = asRecord(response['result'], 'plugin pause result');
  assert.equal(result['state'], 'paused');
}

async function promptAndCapture(
  booted: Booted,
  captured: CapturedAdapter,
  sessionId: string,
  text: string,
): Promise<RunOptions> {
  const prompt = await booted.call(`/api/sessions/${sessionId}/prompt`, post({ text }));
  assert.equal(prompt.status, 202);
  const turn = await waitFor(
    () => captured.turns.find((entry) => entry.sessionId === sessionId),
    `prompt turn for ${sessionId}`,
  );
  await waitForState(booted, sessionId, ['idle', 'done']);
  return turn;
}

test('close/delete teardown revokes bridge tokens, prunes plugin session KV, and host shutdown rejects active tokens', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dirijen-agent-tools-lifecycle-'));
  const stateDir = join(root, 'state');
  const homeDir = join(root, 'home');
  const cwd = join(root, 'workspace');
  await mkdir(homeDir, { recursive: true });
  await mkdir(cwd, { recursive: true });

  const startHost = async (captured: CapturedAdapter): Promise<Running> =>
    startServer({
      port: 0,
      stateDir,
      cwd,
      homeDir,
      noAuth: true,
      quiet: true,
      env: {
        PATH: '/workspace/synthetic-bin',
        DIRIJEN_BIN: '/workspace/synthetic-bin/dirijen',
      },
      wrappers: { adapters: [captured.adapter], adapterSpecs: [] },
      pluginSources: [{ type: 'workspace', dir: FIXTURE_DIR }],
    });

  let server: Running | null = null;
  try {
    const firstCapture = captureAdapter('synth-lifecycle');
    server = await startHost(firstCapture);
    const firstBooted = makeBooted(server, stateDir);
    const scoped = server.plugins.scopedDb('example-home-camera');

    // 1. Close path: token works, plugin writes session KV, close revokes + prunes.
    const createdA = await createTestSession(firstBooted, {
      adapterId: 'synth-lifecycle',
      cwd,
      onNoAnswer: 'deny',
    });
    assert.equal(createdA.status, 201);
    const idA = sessionIdOf(createdA.body);
    const credsA = await prepareAndReadCredentials(firstBooted, firstCapture, idA);
    assert.equal(
      (await bridgePost(credsA.bridgeUrl, '/v1/skills', credsA.token, { action: 'list' })).status,
      200,
    );
    const unmentioned = await bridgePost(credsA.bridgeUrl, '/v1/plugin', credsA.token, {
      action: 'execute',
      plugin: 'example-home-camera',
      tool: 'pause',
      args: { minutes: 5 },
    });
    assert.equal(unmentioned.status, 200);
    assert.equal(asRecord(unmentioned.body, 'unmentioned envelope')['ok'], false);
    server.plugins.agentToolDispatcher.grantStore.pinForSession(idA, {
      pluginId: 'example-home-camera',
      tools: ['pause'],
      mode: 'read-write',
    });
    await executePluginPause(credsA, 5);
    assert.equal(scoped.get('actionCount', `session:${idA}`), 1);
    assert.equal(scoped.get('lastTool', `session:${idA}`), 'pause');

    const closed = await firstBooted.call(`/api/sessions/${idA}/close`, { method: 'POST' });
    assert.equal(closed.status, 204);
    assert.equal(
      (await bridgePost(credsA.bridgeUrl, '/v1/skills', credsA.token, { action: 'list' })).status,
      401,
    );
    assert.equal(
      (await bridgePost(credsA.bridgeUrl, '/v1/plugin', credsA.token, { action: 'guide' })).status,
      401,
    );
    assert.equal(scoped.get('actionCount', `session:${idA}`), undefined);
    assert.equal(scoped.get('lastTool', `session:${idA}`), undefined);
    assert.equal(server.plugins.pruneSessionState(idA), 0);

    // 2. DELETE path: separate session/token gets the same teardown guarantees.
    const createdB = await createTestSession(firstBooted, {
      adapterId: 'synth-lifecycle',
      cwd,
      onNoAnswer: 'deny',
    });
    assert.equal(createdB.status, 201);
    const idB = sessionIdOf(createdB.body);
    const credsB = await prepareAndReadCredentials(firstBooted, firstCapture, idB);
    assert.notEqual(credsB.token, credsA.token);
    server.plugins.agentToolDispatcher.grantStore.pinForSession(idB, {
      pluginId: 'example-home-camera',
      tools: ['pause'],
      mode: 'read-write',
    });
    await executePluginPause(credsB, 10);
    assert.equal(scoped.get('actionCount', `session:${idB}`), 1);
    assert.equal(scoped.get('lastTool', `session:${idB}`), 'pause');

    const deleted = await firstBooted.call(`/api/sessions/${idB}`, { method: 'DELETE' });
    assert.equal(deleted.status, 204);
    assert.equal(
      (await bridgePost(credsB.bridgeUrl, '/v1/skills', credsB.token, { action: 'list' })).status,
      401,
    );
    assert.equal(
      (await bridgePost(credsB.bridgeUrl, '/v1/plugin', credsB.token, { action: 'guide' })).status,
      401,
    );
    assert.equal(scoped.get('actionCount', `session:${idB}`), undefined);
    assert.equal(scoped.get('lastTool', `session:${idB}`), undefined);
    assert.equal(server.plugins.pruneSessionState(idB), 0);
    // Revoking B did not resurrect A's token.
    assert.equal(
      (await bridgePost(credsA.bridgeUrl, '/v1/plugin', credsA.token, { action: 'guide' })).status,
      401,
    );

    // 3. New session still gets the skill index, keeps an active token until shutdown.
    const createdC = await createTestSession(firstBooted, {
      adapterId: 'synth-lifecycle',
      cwd,
      onNoAnswer: 'deny',
    });
    assert.equal(createdC.status, 201);
    const idC = sessionIdOf(createdC.body);
    const credsC = await prepareAndReadCredentials(firstBooted, firstCapture, idC);
    assert.notEqual(credsC.token, credsB.token);
    const turnC = await promptAndCapture(firstBooted, firstCapture, idC, 'Active session before shutdown');
    assert.ok(turnC.prompt.startsWith('<dirijen_skills'));
    assert.ok(turnC.prompt.includes('Active session before shutdown'));
    assert.equal(
      (await bridgePost(credsC.bridgeUrl, '/v1/skills', credsC.token, { action: 'list' })).status,
      200,
    );

    await server.close();
    let healthFailed = false;
    try {
      await fetch(`${credsC.bridgeUrl}/health`);
    } catch {
      healthFailed = true;
    }
    let tokenRejected = false;
    try {
      const rejected = await bridgePost(credsC.bridgeUrl, '/v1/skills', credsC.token, {
        action: 'list',
      });
      tokenRejected = rejected.status === 401;
    } catch {
      tokenRejected = true;
    }
    assert.equal(
      healthFailed || tokenRejected,
      true,
      'host shutdown must close the loopback bridge or reject the active token with 401',
    );

    // 4. Restart over the same stateDir: fresh session gets skill preload + a new token,
    // while closed/deleted plugin session KV stays gone.
    const secondCapture = captureAdapter('synth-lifecycle');
    server = await startHost(secondCapture);
    const secondBooted = makeBooted(server, stateDir);
    const createdD = await createTestSession(secondBooted, {
      adapterId: 'synth-lifecycle',
      cwd,
      onNoAnswer: 'deny',
    });
    assert.equal(createdD.status, 201);
    const idD = sessionIdOf(createdD.body);
    const credsD = await prepareAndReadCredentials(secondBooted, secondCapture, idD);
    assert.notEqual(credsD.token, credsC.token);
    assert.equal(
      (await bridgePost(credsD.bridgeUrl, '/v1/skills', credsD.token, { action: 'list' })).status,
      200,
    );
    const turnD = await promptAndCapture(secondBooted, secondCapture, idD, 'After host restart');
    assert.ok(turnD.prompt.startsWith('<dirijen_skills'));
    assert.ok(turnD.prompt.includes('After host restart'));

    const restartedScoped = server.plugins.scopedDb('example-home-camera');
    assert.equal(restartedScoped.get('actionCount', `session:${idA}`), undefined);
    assert.equal(restartedScoped.get('lastTool', `session:${idA}`), undefined);
    assert.equal(restartedScoped.get('actionCount', `session:${idB}`), undefined);
    assert.equal(restartedScoped.get('lastTool', `session:${idB}`), undefined);
  } finally {
    await server?.close().catch(() => {});
    await rm(root, { recursive: true, force: true });
  }
});
