/**
 * T-05/T-04 integration: the web host attaches the memory-only session surface
 * (dirijen stdio MCP spec + builtin skill preload) per adapter capability,
 * exposes only sanitized mcpStatus, and never persists tokens/bridge env.
 */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { AgentAdapter, AgentEvent, McpServerSpec, RunOptions, SessionLaunch } from '@dirijen/protocol';
import { isRecord } from '@dirijen/protocol';
import { defineAdapter } from '@dirijen/protocol/adapter';
import { type Running, startServer } from '../server.ts';
import { type Booted, createTestSession, post, waitForState } from './helpers.ts';

interface CapturedAdapter {
  readonly adapter: AgentAdapter;
  readonly launches: SessionLaunch[];
  readonly turns: RunOptions[];
}

function captureAdapter(id: string, mcp: boolean): CapturedAdapter {
  const launches: SessionLaunch[] = [];
  const turns: RunOptions[] = [];
  const adapter = defineAdapter({
    id,
    name: `Synthetic Surface ${id}`,
    tier: 'T1',
    capabilities: { streaming: true, resume: true, mcp, images: false },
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
      yield { type: 'text.delta', text: 'synthetic surface reply' };
      yield { type: 'turn.completed', stopReason: 'end_turn' };
    },
    async openSession(launch: SessionLaunch) {
      launches.push(launch);
      return {
        nativeId: null,
        async *send(turn: RunOptions): AsyncIterable<AgentEvent> {
          turns.push(turn);
          yield { type: 'text.delta', text: 'synthetic surface reply' };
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

function hostDirijenSpec(specs: readonly McpServerSpec[] | undefined): McpServerSpec | undefined {
  return specs?.find((spec) => spec.name === 'dirijen');
}

function dirijenStatusEntry(body: unknown): Record<string, unknown> | undefined {
  const record = asRecord(body, 'session response');
  const statuses = record['mcpStatus'];
  if (!Array.isArray(statuses)) return undefined;
  const entry = statuses.find((candidate) => isRecord(candidate) && candidate['name'] === 'dirijen');
  return isRecord(entry) ? entry : undefined;
}

function assertSanitizedMcpStatus(body: unknown, label: string): void {
  const entry = dirijenStatusEntry(body);
  assert.ok(entry, `${label}: dirijen status entry is present`);
  assert.equal(entry['name'], 'dirijen');
  assert.equal(entry['transport'], 'stdio');
  assert.equal(entry['target'], 'dirijen mcp');
  assert.equal(entry['source'], 'session');
  assert.equal(entry['scope'], 'host');
  assert.equal('env' in entry, false);
  const serialized = JSON.stringify(entry);
  for (const forbidden of [
    'DIRIJEN_MCP_TOKEN',
    'DIRIJEN_MCP_BRIDGE_URL',
    'DIRIJEN_STATE_DIR',
    'drj_mcp_',
    'http://127.0.0.1',
  ]) {
    assert.equal(serialized.includes(forbidden), false, `${label}: status must not leak ${forbidden}`);
  }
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

interface HostFixture {
  readonly booted: Booted;
  readonly server: Running;
  readonly dir: string;
  readonly stateDir: string;
  cleanup(): Promise<void>;
}

async function startSurfaceHost(adapters: readonly AgentAdapter[]): Promise<HostFixture> {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-surface-test-'));
  const stateDir = join(dir, 'state');
  const homeDir = join(dir, 'home');
  const cwd = join(dir, 'workspace');
  await mkdir(homeDir, { recursive: true });
  await mkdir(cwd, { recursive: true });
  const server = await startServer({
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
    wrappers: { adapters: [...adapters], adapterSpecs: [] },
    pluginSources: [],
  });
  const booted = makeBooted(server, stateDir);
  return {
    booted,
    server,
    dir: cwd,
    stateDir,
    async cleanup() {
      await server.close();
      await rm(dir, { recursive: true, force: true });
    },
  };
}

test('MCP-capable web session receives a memory-only dirijen spec with bridge credentials and sanitized status', async () => {
  const captured = captureAdapter('synth-surface-mcp', true);
  const host = await startSurfaceHost([captured.adapter]);
  try {
    const created = await createTestSession(host.booted, {
      adapterId: 'synth-surface-mcp',
      cwd: host.dir,
      onNoAnswer: 'deny',
    });
    assert.equal(created.status, 201);
    const createdBody = asRecord(created.body, 'created session');
    const sessionId = createdBody['id'];
    assert.equal(typeof sessionId, 'string');
    if (typeof sessionId !== 'string') assert.fail('created session id must be a string');
    assertSanitizedMcpStatus(createdBody, 'create');

    const prepared = await host.booted.call(`/api/sessions/${sessionId}/prepare?warmup=0`, {
      method: 'POST',
    });
    assert.equal(prepared.status, 200);
    assertSanitizedMcpStatus(prepared.body, 'prepare');

    const warmed = await host.booted.call(`/api/sessions/${sessionId}/prepare?warmup=1`, {
      method: 'POST',
    });
    assert.equal(warmed.status, 200);

    const launch = await waitFor(
      () => captured.launches.find((entry) => entry.sessionId === sessionId),
      'openSession launch',
    );
    const spec = hostDirijenSpec(launch.mcpServers);
    assert.ok(spec, 'MCP-capable launch carries the host dirijen spec');
    assert.equal(spec.name, 'dirijen');
    assert.equal(spec.transport, 'stdio');
    assert.equal(spec.command, '/workspace/synthetic-bin/dirijen');
    assert.deepEqual(spec.args, ['mcp']);
    const env = envMap(spec);
    assert.deepEqual([...env.keys()].sort(), [
      'DIRIJEN_MCP_BRIDGE_URL',
      'DIRIJEN_MCP_TOKEN',
      'DIRIJEN_SESSION_ID',
      'DIRIJEN_STATE_DIR',
    ]);
    assert.equal(env.get('DIRIJEN_SESSION_ID'), sessionId);
    assert.equal(env.get('DIRIJEN_STATE_DIR'), host.stateDir);
    const bridgeUrl = env.get('DIRIJEN_MCP_BRIDGE_URL') ?? '';
    const token = env.get('DIRIJEN_MCP_TOKEN') ?? '';
    assert.match(bridgeUrl, /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.match(token, /^drj_mcp_[A-Za-z0-9_-]{8,}$/);

    const prompt = await host.booted.call(
      `/api/sessions/${sessionId}/prompt`,
      post({
        text: 'Hello from the surface test',
      }),
    );
    assert.equal(prompt.status, 202);

    const turn = await waitFor(
      () => captured.turns.find((entry) => entry.sessionId === sessionId),
      'prompt turn',
    );
    assert.ok(turn.prompt.startsWith('<dirijen_skills'));
    assert.ok(turn.prompt.includes('name="dirijen-agent"'));
    assert.ok(turn.prompt.includes('Hello from the surface test'));
    const turnSpec = hostDirijenSpec(turn.mcpServers);
    assert.ok(turnSpec, 'prompt turn also carries the host dirijen spec');
    assert.deepEqual(envMap(turnSpec), env);

    await waitForState(host.booted, sessionId, ['idle', 'done']);

    const persisted = await host.booted.call(`/api/sessions/${sessionId}`);
    assert.equal(persisted.status, 200);
    const persistedRecord = asRecord(persisted.body, 'persisted session');
    assert.equal(persistedRecord['mcpServers'], undefined, 'host spec is not persisted on the session');
    assertSanitizedMcpStatus(persistedRecord, 'GET session');
    const persistedJson = JSON.stringify(persistedRecord);
    for (const forbidden of [
      token,
      bridgeUrl,
      host.stateDir,
      'DIRIJEN_MCP_TOKEN',
      'DIRIJEN_MCP_BRIDGE_URL',
      'DIRIJEN_STATE_DIR',
    ]) {
      assert.equal(persistedJson.includes(forbidden), false, `persisted session must not leak ${forbidden}`);
    }

    const history = await host.server.dirijen.events.history({ sessionId });
    const historyJson = JSON.stringify(history);
    assert.equal(historyJson.includes(token), false, 'event log must not leak token');
    assert.equal(historyJson.includes(bridgeUrl), false, 'event log must not leak bridge URL');
    assert.equal(historyJson.includes(host.stateDir), false, 'event log must not leak state dir env');
    assert.equal(historyJson.includes('DIRIJEN_MCP_TOKEN'), false);
    assert.equal(historyJson.includes('DIRIJEN_MCP_BRIDGE_URL'), false);
    assert.equal(historyJson.includes('DIRIJEN_STATE_DIR'), false);
  } finally {
    await host.cleanup();
  }
});

test('non-MCP web session never receives the host spec but still gets builtin skill preload', async () => {
  const captured = captureAdapter('synth-surface-plain', false);
  const host = await startSurfaceHost([captured.adapter]);
  try {
    const created = await createTestSession(host.booted, {
      adapterId: 'synth-surface-plain',
      cwd: host.dir,
      onNoAnswer: 'deny',
    });
    assert.equal(created.status, 201);
    const createdBody = asRecord(created.body, 'created session');
    const sessionId = createdBody['id'];
    assert.equal(typeof sessionId, 'string');
    if (typeof sessionId !== 'string') assert.fail('created session id must be a string');
    assert.equal(dirijenStatusEntry(createdBody), undefined);

    const warmed = await host.booted.call(`/api/sessions/${sessionId}/prepare?warmup=1`, {
      method: 'POST',
    });
    assert.equal(warmed.status, 200);
    const launch = await waitFor(
      () => captured.launches.find((entry) => entry.sessionId === sessionId),
      'openSession launch',
    );
    assert.equal(hostDirijenSpec(launch.mcpServers), undefined);
    assert.equal(launch.mcpServers, undefined);

    const prompt = await host.booted.call(
      `/api/sessions/${sessionId}/prompt`,
      post({
        text: 'Plain harness prose mentioning dirijen-recipe-orchestrator and recipe: council',
      }),
    );
    assert.equal(prompt.status, 202);
    const turn = await waitFor(
      () => captured.turns.find((entry) => entry.sessionId === sessionId),
      'prompt turn',
    );
    assert.equal(hostDirijenSpec(turn.mcpServers), undefined);
    assert.equal(turn.mcpServers, undefined);
    assert.ok(turn.prompt.startsWith('<dirijen_skills'));
    assert.ok(turn.prompt.includes('name="dirijen-agent"'));
    assert.ok(turn.prompt.includes('name="dirijen-recall"'));
    assert.equal(
      turn.prompt.includes('<dirijen_skill name="dirijen-recipe-'),
      false,
      'loose prose must never preload a coordination recipe',
    );
    assert.equal(turn.prompt.includes('<dirijen_recipe_mention'), false);
    assert.equal(turn.prompt.includes('<dirijen_plugins'), false);
    assert.ok(
      turn.prompt.includes('Plain harness prose mentioning dirijen-recipe-orchestrator and recipe: council'),
    );

    await waitForState(host.booted, sessionId, ['idle', 'done']);
    const persisted = await host.booted.call(`/api/sessions/${sessionId}`);
    assert.equal(persisted.status, 200);
    assert.equal(dirijenStatusEntry(persisted.body), undefined);
  } finally {
    await host.cleanup();
  }
});
