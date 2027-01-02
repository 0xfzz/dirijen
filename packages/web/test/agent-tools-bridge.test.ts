/**
 * T-06 integration: the web host starts a loopback-only MCP bridge with
 * per-session bearer tokens. Skills list/read, traversal rejection, fixture
 * plugin guide/execute, error envelopes, and public-surface separation are
 * exercised over real loopback HTTP using the token from the captured launch.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { AgentAdapter, AgentEvent, McpServerSpec, RunOptions, SessionLaunch } from '@dirijen/protocol';
import { isRecord } from '@dirijen/protocol';
import { defineAdapter } from '@dirijen/protocol/adapter';
import { buildPlugin } from '@dirijen/web-sdk/dev';
import { type Running, startServer } from '../server.ts';
import { type Booted, createTestSession } from './helpers.ts';

const FIXTURE_DIR = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'agent-tools-device-plugin');

interface CapturedAdapter {
  readonly adapter: AgentAdapter;
  readonly launches: SessionLaunch[];
}

function captureAdapter(id: string): CapturedAdapter {
  const launches: SessionLaunch[] = [];
  const adapter = defineAdapter({
    id,
    name: `Synthetic Bridge ${id}`,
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
    async *run(_options: RunOptions): AsyncIterable<AgentEvent> {
      yield { type: 'turn.completed', stopReason: 'end_turn' };
    },
    async openSession(launch: SessionLaunch) {
      launches.push(launch);
      return {
        nativeId: null,
        async *send(_turn: RunOptions): AsyncIterable<AgentEvent> {
          yield { type: 'turn.completed', stopReason: 'end_turn' };
        },
        async close() {},
      };
    },
  });
  return { adapter, launches };
}

function asRecord(value: unknown, label: string): Record<string, unknown> {
  assert.ok(isRecord(value), `expected object for ${label}`);
  return value;
}

function asArray(value: unknown, label: string): readonly unknown[] {
  assert.ok(Array.isArray(value), `expected array for ${label}`);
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

interface BridgeRequest {
  readonly status: number;
  readonly body: unknown;
  readonly text: string;
}

async function bridgePost(
  baseUrl: string,
  path: string,
  token: string | undefined,
  body: unknown,
): Promise<BridgeRequest> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (token !== undefined) headers['authorization'] = `Bearer ${token}`;
  const res = await fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let parsed: unknown = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = null;
  }
  return { status: res.status, body: parsed, text };
}

function stagePluginGrant(server: Running, sessionId: string, pluginId: string): void {
  const tools = server.plugins.agentTools.snapshotPlugin(pluginId)?.tools.map((tool) => tool.name) ?? [];
  server.plugins.agentToolDispatcher.grantStore.stageTurn(sessionId, [
    { pluginId, tools, mode: 'read-write' },
  ]);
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

test('loopback MCP bridge serves skills and fixture plugin tools with token auth and public isolation', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-bridge-test-'));
  const stateDir = join(dir, 'state');
  const homeDir = join(dir, 'home');
  const cwd = join(dir, 'workspace');
  await mkdir(homeDir, { recursive: true });
  await mkdir(cwd, { recursive: true });
  const captured = captureAdapter('synth-bridge-mcp');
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
    wrappers: { adapters: [captured.adapter], adapterSpecs: [] },
    pluginSources: [{ type: 'workspace', dir: FIXTURE_DIR }],
  });
  const booted = makeBooted(server, stateDir);
  try {
    const created = await createTestSession(booted, {
      adapterId: 'synth-bridge-mcp',
      cwd,
      onNoAnswer: 'deny',
    });
    assert.equal(created.status, 201);
    const createdBody = asRecord(created.body, 'created session');
    const sessionId = createdBody['id'];
    assert.equal(typeof sessionId, 'string');
    if (typeof sessionId !== 'string') assert.fail('created session id must be a string');
    stagePluginGrant(server, sessionId, 'example-home-camera');

    const prepared = await booted.call(`/api/sessions/${sessionId}/prepare?warmup=1`, {
      method: 'POST',
    });
    assert.equal(prepared.status, 200);
    const launch = await waitFor(
      () => captured.launches.find((entry) => entry.sessionId === sessionId),
      'openSession launch',
    );
    const spec = launch.mcpServers?.find((entry) => entry.name === 'dirijen');
    assert.ok(spec, 'captured launch carries the dirijen host spec');
    const env = envMap(spec);
    const bridgeUrl = env.get('DIRIJEN_MCP_BRIDGE_URL');
    const token = env.get('DIRIJEN_MCP_TOKEN');
    assert.ok(typeof bridgeUrl === 'string' && bridgeUrl.length > 0, 'bridge URL present in launch env');
    assert.ok(typeof token === 'string' && token.length > 0, 'bridge token present in launch env');
    if (typeof bridgeUrl !== 'string' || typeof token !== 'string') {
      assert.fail('bridge credentials must be strings');
    }
    const bridge = new URL(bridgeUrl);
    assert.equal(bridge.protocol, 'http:');
    assert.equal(bridge.hostname, '127.0.0.1');

    const health = await fetch(`${bridgeUrl}/health`);
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { ok: true });

    const unauth = await bridgePost(bridgeUrl, '/v1/skills', undefined, { action: 'list' });
    assert.equal(unauth.status, 401);
    const unauthBody = asRecord(unauth.body, 'unauthenticated response');
    assert.equal(unauthBody['ok'], false);
    assert.equal(asRecord(unauthBody['error'], 'unauthenticated error')['code'], 'UNAUTHORISED');

    const wrongToken = 'drj_mcp_synthetic_wrong_token_1234';
    const wrong = await bridgePost(bridgeUrl, '/v1/skills', wrongToken, { action: 'list' });
    assert.equal(wrong.status, 401);
    assert.equal(wrong.text.includes(wrongToken), false, 'bridge must not echo a wrong token');

    const list = await bridgePost(bridgeUrl, '/v1/skills', token, { action: 'list' });
    assert.equal(list.status, 200);
    const listBody = asRecord(list.body, 'skills list envelope');
    assert.equal(listBody['ok'], true);
    const skills = asArray(listBody['result'], 'skills list result').map((entry, index) =>
      asRecord(entry, `skill summary ${index}`),
    );
    assert.ok(skills.length > 0);
    const skillNames = skills.map((entry) => String(entry['name']));
    for (const expected of [
      'dirijen-agent',
      'dirijen-recall',
      'dirijen-recipe-council',
      'dirijen-recipe-workflow',
      'dirijen-recipe-pair-review',
      'dirijen-recipe-map-reduce',
    ]) {
      assert.ok(skillNames.includes(expected), `skills list includes ${expected}`);
    }
    const agentSummary = skills.find((entry) => entry['name'] === 'dirijen-agent');
    assert.ok(agentSummary);
    assert.equal(agentSummary['kind'], 'builtin');
    assert.equal(agentSummary['resources'], 'static');

    const agentUri = 'skill://dirijen/dirijen-agent/SKILL.md';
    const read = await bridgePost(bridgeUrl, '/v1/skills', token, {
      action: 'read',
      uri: agentUri,
    });
    assert.equal(read.status, 200);
    const readBody = asRecord(read.body, 'skill read envelope');
    assert.equal(readBody['ok'], true);
    const resource = asRecord(readBody['result'], 'skill resource');
    assert.equal(resource['uri'], agentUri);
    assert.equal(resource['name'], 'dirijen-agent');
    assert.equal(resource['path'], 'SKILL.md');
    assert.equal(resource['resources'], 'static');
    const content = resource['content'];
    assert.ok(typeof content === 'string' && content.length > 0, 'skill read returns content');
    if (typeof content !== 'string') assert.fail('skill content must be a string');
    assert.ok(content.includes('name: dirijen-agent'));
    assert.equal(resource['bytes'], Buffer.byteLength(content, 'utf8'));
    assert.equal(
      resource['sha256'],
      createHash('sha256').update(content).digest('hex'),
      'skill response sha256 matches returned bytes',
    );
    assert.equal(resource['digest'], agentSummary['digest']);
    assert.match(String(resource['digest']), /^[0-9a-f]{64}$/);

    for (const bad of [
      {
        uri: 'skill://dirijen/dirijen-agent/../dirijen-recall/SKILL.md',
        code: 'INVALID_STATE',
      },
      { uri: 'skill://dirijen/dirijen-agent/%2e%2e/SKILL.md', code: 'INVALID_STATE' },
      { uri: 'skill://dirijen/unknown-skill/SKILL.md', code: 'SKILL_NOT_FOUND' },
    ]) {
      const rejected = await bridgePost(bridgeUrl, '/v1/skills', token, {
        action: 'read',
        uri: bad.uri,
      });
      assert.equal(rejected.status, 200);
      const rejectedBody = asRecord(rejected.body, `rejected skill ${bad.uri}`);
      assert.equal(rejectedBody['ok'], false);
      const error = asRecord(rejectedBody['error'], 'rejected skill error');
      assert.equal(error['code'], bad.code);
      assert.ok(typeof error['message'] === 'string' && error['message'].length > 0);
    }

    const guide = await bridgePost(bridgeUrl, '/v1/plugin', token, { action: 'guide' });
    assert.equal(guide.status, 200);
    const guideEnvelope = asRecord(guide.body, 'plugin guide envelope');
    assert.equal(guideEnvelope['ok'], true);
    const guideResult = asRecord(guideEnvelope['result'], 'plugin guide result');
    assert.equal(guideResult['ok'], true);
    const plugins = asArray(guideResult['plugins'], 'plugin guide plugins').map((entry, index) =>
      asRecord(entry, `plugin summary ${index}`),
    );
    const camera = plugins.find((entry) => entry['id'] === 'example-home-camera');
    assert.ok(camera, 'fixture plugin is listed by guide');
    const toolNames = asArray(camera['toolNames'], 'fixture tool names').map((name) => String(name));
    for (const toolName of ['pause', 'resume', 'status']) {
      assert.ok(toolNames.includes(toolName), `fixture plugin exposes ${toolName}`);
    }

    const detail = await bridgePost(bridgeUrl, '/v1/plugin', token, {
      action: 'guide',
      plugin: 'example-home-camera',
    });
    assert.equal(detail.status, 200);
    const detailEnvelope = asRecord(detail.body, 'plugin detail envelope');
    assert.equal(detailEnvelope['ok'], true);
    const detailResult = asRecord(detailEnvelope['result'], 'plugin detail result');
    assert.equal(detailResult['ok'], true);
    const pluginDetail = asRecord(detailResult['plugin'], 'plugin detail');
    assert.equal(pluginDetail['id'], 'example-home-camera');
    assert.ok(String(pluginDetail['guide']).includes('# Example Home Camera'));
    const detailTools = asArray(pluginDetail['tools'], 'plugin detail tools').map((entry, index) =>
      asRecord(entry, `plugin detail tool ${index}`),
    );
    assert.ok(detailTools.some((entry) => entry['id'] === 'example-home-camera.pause'));

    const paused = await bridgePost(bridgeUrl, '/v1/plugin', token, {
      action: 'execute',
      plugin: 'example-home-camera',
      tool: 'pause',
      args: { minutes: 15 },
    });
    assert.equal(paused.status, 200);
    const pausedEnvelope = asRecord(paused.body, 'plugin pause envelope');
    assert.equal(pausedEnvelope['ok'], true);
    const pausedResponse = asRecord(pausedEnvelope['result'], 'plugin pause response');
    assert.equal(pausedResponse['ok'], true);
    assert.equal(pausedResponse['pluginId'], 'example-home-camera');
    assert.equal(pausedResponse['toolName'], 'pause');
    assert.equal(typeof pausedResponse['canonicalId'], 'string');
    const pausedResult = asRecord(pausedResponse['result'], 'plugin pause result');
    assert.equal(pausedResult['ok'], true);
    assert.equal(pausedResult['state'], 'paused');
    assert.equal(pausedResult['minutes'], 15);
    assert.equal(typeof pausedResult['pausedUntil'], 'number');
    assert.equal(pausedResult['sessionActionCount'], 1);

    const status = await bridgePost(bridgeUrl, '/v1/plugin', token, {
      action: 'execute',
      plugin: 'example-home-camera',
      tool: 'status',
      args: {},
    });
    assert.equal(status.status, 200);
    const statusEnvelope = asRecord(status.body, 'plugin status envelope');
    assert.equal(statusEnvelope['ok'], true);
    const statusResponse = asRecord(statusEnvelope['result'], 'plugin status response');
    assert.equal(statusResponse['ok'], true);
    const statusResult = asRecord(statusResponse['result'], 'plugin status result');
    assert.equal(statusResult['state'], 'paused');
    const statusSession = asRecord(statusResult['session'], 'plugin status session');
    assert.equal(statusSession['actionCount'], 1);
    assert.equal(statusSession['lastTool'], 'pause');

    const invalidArgs = await bridgePost(bridgeUrl, '/v1/plugin', token, {
      action: 'execute',
      plugin: 'example-home-camera',
      tool: 'pause',
      args: { minutes: 5000 },
    });
    assert.equal(invalidArgs.status, 200);
    const invalidArgsBody = asRecord(invalidArgs.body, 'invalid args envelope');
    assert.equal(invalidArgsBody['ok'], false);
    const invalidArgsError = asRecord(invalidArgsBody['error'], 'invalid args error');
    assert.equal(invalidArgsError['code'], 'INVALID_ARGS');
    assert.ok(typeof invalidArgsError['message'] === 'string');

    const invalidTool = await bridgePost(bridgeUrl, '/v1/plugin', token, {
      action: 'execute',
      plugin: 'example-home-camera',
      tool: 'does-not-exist',
      args: {},
    });
    assert.equal(invalidTool.status, 200);
    const invalidToolBody = asRecord(invalidTool.body, 'invalid tool envelope');
    assert.equal(invalidToolBody['ok'], false);
    const invalidToolError = asRecord(invalidToolBody['error'], 'invalid tool error');
    assert.equal(invalidToolError['code'], 'TOOL_NOT_FOUND');
    assert.ok(typeof invalidToolError['message'] === 'string');

    // The bridge is not mounted on the public web server surface.
    const publicProbe = await fetch(`${server.url}/v1/skills`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ action: 'list' }),
    });
    assert.equal(publicProbe.status, 404);
    const publicApiProbe = await fetch(`${server.url}/api/v1/skills`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ action: 'list' }),
    });
    assert.equal(publicApiProbe.status, 404);
  } finally {
    await server.close();
    await rm(dir, { recursive: true, force: true });
  }
});

const KANBAN_PLUGIN_DIR = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  '..',
  'plugins',
  'kanban',
);

test('kanban workspace plugin works end-to-end across loopback MCP bridge and global HTTP API', async () => {
  // The manifest points at `dist/`, which a fresh checkout does not have.
  const built = await buildPlugin({ root: KANBAN_PLUGIN_DIR });
  assert.equal(built.ok, true, built.error);
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-kanban-bridge-test-'));
  const stateDir = join(dir, 'state');
  const homeDir = join(dir, 'home');
  const cwd = join(dir, 'workspace');
  await mkdir(homeDir, { recursive: true });
  await mkdir(cwd, { recursive: true });
  const captured = captureAdapter('synth-kanban-mcp');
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
    wrappers: { adapters: [captured.adapter], adapterSpecs: [] },
    pluginSources: [{ type: 'workspace', dir: KANBAN_PLUGIN_DIR }],
  });
  const booted = makeBooted(server, stateDir);
  try {
    const created = await createTestSession(booted, {
      adapterId: 'synth-kanban-mcp',
      cwd,
      onNoAnswer: 'deny',
    });
    assert.equal(created.status, 201);
    const sessionId = String(asRecord(created.body, 'created session')['id']);
    stagePluginGrant(server, sessionId, 'kanban');

    await booted.call(`/api/sessions/${sessionId}/prepare?warmup=1`, { method: 'POST' });
    const launch = await waitFor(
      () => captured.launches.find((entry) => entry.sessionId === sessionId),
      'openSession launch',
    );
    const spec = launch.mcpServers?.find((entry) => entry.name === 'dirijen');
    assert.ok(spec);
    const env = envMap(spec);
    const bridgeUrl = env.get('DIRIJEN_MCP_BRIDGE_URL');
    const token = env.get('DIRIJEN_MCP_TOKEN');
    assert.ok(bridgeUrl && token);
    if (!bridgeUrl || !token) assert.fail('bridge credentials required');

    // Guide lists kanban as active with agent:tools.
    const guide = await bridgePost(bridgeUrl, '/v1/plugin', token, { action: 'guide' });
    const guideResult = asRecord(asRecord(guide.body, 'guide envelope')['result'], 'guide result');
    const plugins = asArray(guideResult['plugins'], 'plugins').map((entry, idx) =>
      asRecord(entry, `plugin ${idx}`),
    );
    assert.ok(plugins.some((entry) => entry['id'] === 'kanban'));

    // Observe SSE plugin.kv.updated when agent creates a task.
    const kvEvents: unknown[] = [];
    const unsub = server.plugins.events.subscribe((event) => {
      if (event.pluginId === 'kanban' && event.type === 'plugin.kv.updated') kvEvents.push(event.data);
    });
    try {
      const createdTask = await bridgePost(bridgeUrl, '/v1/plugin', token, {
        action: 'execute',
        plugin: 'kanban',
        tool: 'task_create',
        args: { title: 'Global bridge task', columnId: 'todo', priority: 'high' },
      });
      const taskEnvelope = asRecord(createdTask.body, 'task_create envelope');
      assert.equal(taskEnvelope['ok'], true);
      assert.equal(kvEvents.length, 1, 'agent tool mutation broadcasts plugin.kv.updated');

      // Delete session and verify global task survives and is visible via HTTP.
      const deleted = await booted.call(`/api/sessions/${sessionId}`, { method: 'DELETE' });
      assert.ok(deleted.status === 200 || deleted.status === 204);
      const boardResp = await booted.call<Record<string, unknown>>('/api/plugins/kanban/board');
      assert.equal(boardResp.status, 200);
      const tasks = asArray(boardResp.body['tasks'], 'global kanban tasks').map((entry, idx) =>
        asRecord(entry, `task ${idx}`),
      );
      assert.equal(tasks.length, 1);
      assert.equal(tasks[0]?.['title'], 'Global bridge task');
    } finally {
      unsub();
    }
  } finally {
    await server.close();
    await rm(dir, { recursive: true, force: true });
  }
});
