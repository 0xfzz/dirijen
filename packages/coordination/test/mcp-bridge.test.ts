import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { AgentAdapter, Session } from '@dirijen/protocol';
import { buildSkillAsset, createStaticSkillAssetLoader, type SkillRenderContext } from '@dirijen/runtime';
import * as fc from 'fast-check';
import {
  createCoordService,
  createSessionSurface,
  createSkillContext,
  MCP_BRIDGE_DEFAULT_MAX_BODY_BYTES,
  MCP_BRIDGE_ENV_KEYS,
  type McpBridge,
  type PluginDispatchPort,
  parseBearerToken,
  resolveMcpCommand,
  resolveWaitTimeoutParams,
  type SkillContextPort,
  startMcpBridge,
  validateAgentRequest,
} from '../src/index.ts';
import { fcParams } from './setup-fc.ts';

interface ToolErrorShape {
  readonly code: string;
  readonly message: string;
  readonly nextStep?: string;
  readonly requiredTool?: string;
  readonly skillUri?: string;
}

interface ToolResponse {
  readonly ok: boolean;
  readonly result?: unknown;
  readonly error?: ToolErrorShape;
}

interface HttpResult {
  readonly status: number;
  readonly text: string;
  readonly json: unknown;
}

function asToolResponse(json: unknown): ToolResponse {
  assert.ok(typeof json === 'object' && json !== null, 'expected JSON object');
  return json as ToolResponse;
}

async function requestJson(
  baseUrl: string,
  path: string,
  init: {
    readonly method?: string;
    readonly token?: string;
    readonly body?: unknown;
    readonly rawBody?: string;
    readonly signal?: AbortSignal;
  } = {},
): Promise<HttpResult> {
  const headers: Record<string, string> = {};
  if (init.token !== undefined) headers['authorization'] = `Bearer ${init.token}`;
  let body: string | undefined;
  if (init.rawBody !== undefined) {
    body = init.rawBody;
    headers['content-type'] = 'application/json';
  } else if (init.body !== undefined) {
    body = JSON.stringify(init.body);
    headers['content-type'] = 'application/json';
  }
  const response = await fetch(`${baseUrl}${path}`, {
    method: init.method ?? 'POST',
    headers,
    ...(body !== undefined ? { body } : {}),
    ...(init.signal !== undefined ? { signal: init.signal } : {}),
  });
  const text = await response.text();
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  return { status: response.status, text, json };
}

async function agentCall(
  baseUrl: string,
  token: string,
  method: string,
  params: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<HttpResult> {
  return requestJson(baseUrl, '/v1/agent', {
    method: 'POST',
    token,
    body: { method, params },
    ...(signal !== undefined ? { signal } : {}),
  });
}

async function bridgePost(
  baseUrl: string,
  path: string,
  token: string | undefined,
  body: unknown,
  signal?: AbortSignal,
): Promise<HttpResult> {
  return requestJson(baseUrl, path, {
    method: 'POST',
    ...(token !== undefined ? { token } : {}),
    body,
    ...(signal !== undefined ? { signal } : {}),
  });
}

const baseSession: Session = {
  id: 'ses_base',
  adapterId: 'synthetic-adapter',
  parentSessionId: null,
  cwd: '/workspace',
  state: 'idle',
  nativeId: null,
  forkFrom: null,
  commands: [],
  availableModes: [],
  availableEfforts: [],
  createdAt: 1,
  updatedAt: 1,
  lastSeq: 0,
  pendingAttention: [],
  generation: 0,
  preAuthorized: false,
  onNoAnswer: 'deny',
  preAuthorize: null,
};

function sessionOf(id: string, cwd = '/workspace'): Session {
  return { ...baseSession, id, cwd };
}

function adapterWithMcp(mcp: boolean): Pick<AgentAdapter, 'capabilities'> {
  return {
    capabilities: { streaming: true, resume: true, mcp, images: false },
  };
}

function buildTestSkillAssets() {
  const agent = buildSkillAsset('dirijen-agent', [
    {
      path: 'SKILL.md',
      content: [
        '---',
        'name: dirijen-agent',
        'description: "Synthetic agent skill for bridge tests"',
        'triggers: coordination, dirijen-agent',
        'version: "1"',
        '---',
        '',
        '# Synthetic Agent',
        '',
        'Use agent_* tools.',
        '',
      ].join('\n'),
    },
  ]);
  const recipe = buildSkillAsset('dirijen-recipe-council', [
    {
      path: 'SKILL.md',
      content: [
        '---',
        'name: dirijen-recipe-council',
        'description: "Synthetic council recipe"',
        'triggers: council',
        'version: "1"',
        '---',
        '',
        '# Council {{recipe_id}} v{{recipe_version}}',
        '',
        'run={{run_id}} root={{root_id}} role={{role}} participant={{participant_name}} session={{session_id}} cwd={{cwd}} workspace={{workspace_mode}} worktree={{worktree_path}} state={{state_prefix}} channel={{channel}}',
        '',
        '{{tool_surface}}',
        '',
      ].join('\n'),
    },
    {
      path: 'references/recovery.md',
      content: '# Recovery for {{run_id}}\n\nRetry with {{recipe_id}}.\n',
    },
  ]);
  return [agent, recipe];
}

test('mcp bridge: loopback health, bearer auth/revocation, body cap, malformed JSON, routing', async () => {
  const service = createCoordService({ path: ':memory:', cwd: '/workspace' });
  const bridge = await startMcpBridge({ service });
  try {
    assert.match(bridge.url, /^http:\/\/127\.0\.0\.1:\d+$/);

    const health = await fetch(`${bridge.url}/health`);
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { ok: true });

    // No public /api mount and unknown routes/methods are 404.
    assert.equal((await fetch(`${bridge.url}/api/agent`)).status, 404);
    assert.equal((await fetch(`${bridge.url}/v1/agent`)).status, 404);
    assert.equal((await requestJson(bridge.url, '/health', { method: 'POST', body: {} })).status, 404);
    const notFound = await requestJson(bridge.url, '/v1/unknown', { body: {} });
    assert.equal(notFound.status, 404);
    assert.equal(asToolResponse(notFound.json).error?.code, 'NOT_FOUND');

    const unauth = await requestJson(bridge.url, '/v1/agent', {
      body: { method: 'ping', params: {} },
    });
    assert.equal(unauth.status, 401);
    assert.equal(asToolResponse(unauth.json).error?.code, 'UNAUTHORISED');

    const token = bridge.issueToken('ses_auth');
    assert.match(token, /^drj_mcp_/);
    assert.equal(bridge.issueToken('ses_auth'), token);

    const wrong = await agentCall(bridge.url, 'wrong_synthetic_token', 'ping', {});
    assert.equal(wrong.status, 401);
    assert.ok(!wrong.text.includes('wrong_synthetic_token'));

    const malformed = await requestJson(bridge.url, '/v1/agent', {
      token,
      rawBody: '{not-json',
    });
    assert.equal(malformed.status, 400);
    assert.deepEqual(malformed.json, {
      ok: false,
      error: { code: 'INVALID_STATE', message: 'invalid JSON body' },
    });

    assert.equal(MCP_BRIDGE_DEFAULT_MAX_BODY_BYTES, 256 * 1024);
    const large = await requestJson(bridge.url, '/v1/agent', {
      token,
      rawBody: JSON.stringify({
        method: 'ping',
        params: { pad: 'x'.repeat(MCP_BRIDGE_DEFAULT_MAX_BODY_BYTES + 1) },
      }),
    });
    assert.equal(large.status, 413);
    assert.equal(asToolResponse(large.json).error?.code, 'PAYLOAD_TOO_LARGE');

    const ping = await agentCall(bridge.url, token, 'ping', {});
    assert.equal(ping.status, 200);
    const pingBody = asToolResponse(ping.json);
    assert.equal(pingBody.ok, true);
    assert.equal((pingBody.result as { pong: boolean; now: number }).pong, true);

    const unknownMethod = await agentCall(bridge.url, token, 'no.such', {});
    assert.equal(unknownMethod.status, 200);
    const unknownBody = asToolResponse(unknownMethod.json);
    assert.equal(unknownBody.ok, false);
    assert.equal(unknownBody.error?.code, 'INVALID_STATE');
    assert.match(unknownBody.error?.message ?? '', /unknown method 'no\.such'/);
    assert.ok((unknownBody.error?.nextStep ?? '').length > 0);

    const badMethod = await requestJson(bridge.url, '/v1/agent', {
      token,
      body: { method: 'bad method!', params: {} },
    });
    assert.equal(badMethod.status, 200);
    assert.equal(asToolResponse(badMethod.json).error?.code, 'INVALID_STATE');
    const badParams = await requestJson(bridge.url, '/v1/agent', {
      token,
      body: { method: 'ping', params: [1, 2] },
    });
    assert.equal(badParams.status, 200);
    assert.equal(asToolResponse(badParams.json).error?.code, 'INVALID_STATE');

    bridge.revokeSession('ses_auth');
    assert.equal((await agentCall(bridge.url, token, 'ping', {})).status, 401);

    const token2 = bridge.issueToken('ses_auth');
    assert.notEqual(token2, token);
    assert.equal((await agentCall(bridge.url, token, 'ping', {})).status, 401);
    assert.equal((await agentCall(bridge.url, token2, 'ping', {})).status, 200);
    assert.ok(!ping.text.includes(token));

    bridge.revokeAll();
    assert.equal((await agentCall(bridge.url, token2, 'ping', {})).status, 401);
    assert.equal((await fetch(`${bridge.url}/health`)).status, 200);

    await bridge.close();
    await bridge.close();
  } finally {
    await bridge.close();
    await service.close();
  }
});

test('mcp bridge: actor claims derive from session, reject overrides, and map corrective errors', async () => {
  const service = createCoordService({ path: ':memory:', cwd: '/workspace' });
  const bridge = await startMcpBridge({
    service,
    defaultWaitTimeoutMs: 25,
    maxWaitTimeoutMs: 45,
  });
  try {
    const origin = await service.ensureOriginRun({ sessionId: 'ses_origin', cwd: '/workspace' });
    const worker = await service.participants.attach({
      sessionId: 'ses_worker',
      cwd: '/workspace',
      role: 'implementer',
      name: 'worker',
      rootId: origin.id,
      parentId: origin.id,
    });
    const originToken = bridge.issueToken('ses_origin');
    const workerToken = bridge.issueToken('ses_worker');

    const originLease = await service.sessionActorLease('ses_origin');
    const workerLease = await service.sessionActorLease('ses_worker');
    assert.equal(originLease.participant.id, origin.id);
    assert.ok(originLease.token.startsWith('drj_coord_'));
    assert.equal(workerLease.participant.id, worker.id);
    assert.ok(workerLease.token.startsWith('drj_agent_'));

    const write = await agentCall(bridge.url, workerToken, 'state.put', {
      key: 'worker-note',
      value: { done: true },
    });
    assert.equal(asToolResponse(write.json).ok, true);
    const written = await service.state.get(origin.rootId, 'worker-note');
    assert.equal(written?.updatedBy, worker.address);

    const override = await agentCall(bridge.url, workerToken, 'state.put', {
      key: 'spoof',
      value: 1,
      actorId: origin.id,
    });
    const overrideBody = asToolResponse(override.json);
    assert.equal(overrideBody.ok, false);
    assert.equal(overrideBody.error?.code, 'UNAUTHORISED');
    assert.ok((overrideBody.error?.nextStep ?? '').length > 0);
    assert.equal(await service.state.get(origin.rootId, 'spoof'), null);

    const nestedOverride = await agentCall(bridge.url, workerToken, 'state.put', {
      key: 'spoof2',
      value: 1,
      meta: { claims: { role: 'coordinator' } },
    });
    assert.equal(asToolResponse(nestedOverride.json).ok, false);
    assert.equal(await service.state.get(origin.rootId, 'spoof2'), null);

    const runsBefore = (await service.runs.list()).length;
    const workerRun = await agentCall(bridge.url, workerToken, 'runs.create', {
      cwd: '/workspace',
    });
    const workerRunBody = asToolResponse(workerRun.json);
    assert.equal(workerRunBody.ok, false);
    assert.equal(workerRunBody.error?.code, 'UNAUTHORISED');
    assert.equal((await service.runs.list()).length, runsBefore);

    const workerRunOverride = await agentCall(bridge.url, workerToken, 'runs.create', {
      cwd: '/workspace',
      actor: 'coordinator',
      claims: { kind: 'coordinator' },
    });
    assert.equal(asToolResponse(workerRunOverride.json).ok, false);
    assert.equal((await service.runs.list()).length, runsBefore);

    const workerSpawn = await agentCall(bridge.url, workerToken, 'participants.spawn', {
      cwd: '/workspace',
      role: 'helper',
      brief: 'synthetic task',
      rootId: origin.id,
    });
    const workerSpawnBody = asToolResponse(workerSpawn.json);
    assert.equal(workerSpawnBody.ok, false);
    assert.equal(workerSpawnBody.error?.code, 'UNAUTHORISED');

    const createdRun = await agentCall(bridge.url, originToken, 'runs.create', {
      cwd: '/workspace',
      kind: 'council',
      title: 'synthetic run',
    });
    const createdBody = asToolResponse(createdRun.json);
    assert.equal(createdBody.ok, true);
    assert.equal(typeof (createdBody.result as { id?: unknown }).id, 'string');

    const send = await agentCall(bridge.url, workerToken, 'messages.send', {
      to: origin.address,
      kind: 'instruction',
      body: 'hello',
      wake: false,
    });
    const sendBody = asToolResponse(send.json);
    assert.equal(sendBody.ok, true);
    assert.equal((sendBody.result as { from: string }).from, worker.address);

    const putFirst = await agentCall(bridge.url, workerToken, 'state.put', {
      key: 'cas-key',
      value: 1,
    });
    assert.equal(asToolResponse(putFirst.json).ok, true);
    const conflict = await agentCall(bridge.url, workerToken, 'state.put', {
      key: 'cas-key',
      value: 2,
      expectedVersion: 99,
    });
    const conflictBody = asToolResponse(conflict.json);
    assert.equal(conflictBody.ok, false);
    assert.equal(conflictBody.error?.code, 'VERSION_CONFLICT');
    assert.match(conflictBody.error?.nextStep ?? '', /expectedVersion/);
    assert.equal(conflictBody.error?.requiredTool, 'agent_state');

    const doomed = await service.participants.attach({
      sessionId: 'ses_doomed',
      cwd: '/workspace',
      role: 'implementer',
      name: 'doomed',
      rootId: origin.id,
      parentId: origin.id,
    });
    await service.participants.cancel(doomed.id, 'synthetic cancel');
    const invalid = await agentCall(bridge.url, originToken, 'messages.send', {
      to: doomed.address,
      kind: 'instruction',
      body: 'wake',
      wake: true,
    });
    const invalidBody = asToolResponse(invalid.json);
    assert.equal(invalidBody.ok, false);
    assert.equal(invalidBody.error?.code, 'INVALID_STATE');
    assert.match(invalidBody.error?.message ?? '', /cannot wake cancelled/);
    assert.ok((invalidBody.error?.nextStep ?? '').length > 0);

    const negativeTimeout = await agentCall(bridge.url, workerToken, 'messages.wait', {
      timeoutMs: -1,
    });
    const negativeBody = asToolResponse(negativeTimeout.json);
    assert.equal(negativeBody.ok, false);
    assert.equal(negativeBody.error?.code, 'INVALID_STATE');

    const clampedStart = Date.now();
    const timed = await agentCall(bridge.url, workerToken, 'messages.wait', {
      timeoutMs: 999_999,
    });
    const clampedElapsed = Date.now() - clampedStart;
    const timedBody = asToolResponse(timed.json);
    assert.equal(timedBody.ok, false);
    assert.equal(timedBody.error?.code, 'TIMEOUT');
    assert.ok((timedBody.error?.nextStep ?? '').length > 0);
    assert.equal(timedBody.error?.requiredTool, 'agent_inbox');
    assert.ok(clampedElapsed < 2_000);

    const defaultStart = Date.now();
    const timedDefault = await agentCall(bridge.url, workerToken, 'messages.wait', {});
    const defaultBody = asToolResponse(timedDefault.json);
    assert.equal(defaultBody.ok, false);
    assert.equal(defaultBody.error?.code, 'TIMEOUT');
    assert.ok(Date.now() - defaultStart < 2_000);
  } finally {
    await bridge.close();
    await service.close();
  }
});

test('mcp bridge: client abort propagates to the broker signal and releases once', async () => {
  const service = createCoordService({ path: ':memory:', cwd: '/workspace' });
  let abortEvents = 0;
  let handlerSettled = 0;
  let resolveAbortObserved: (() => void) | null = null;
  const abortObserved = new Promise<void>((resolve) => {
    resolveAbortObserved = resolve;
  });
  service.methods.registerMethod('test.awaitAbort', {
    scope: null,
    async handle(_params, _claims, ctx) {
      return await new Promise<{ aborted: boolean }>((resolve) => {
        const finish = (): void => {
          handlerSettled += 1;
          resolve({ aborted: true });
          resolveAbortObserved?.();
        };
        if (ctx.signal?.aborted === true) {
          abortEvents += 1;
          finish();
          return;
        }
        ctx.signal?.addEventListener(
          'abort',
          () => {
            abortEvents += 1;
            finish();
          },
          { once: true },
        );
      });
    },
  });
  const bridge = await startMcpBridge({ service });
  try {
    await service.ensureOriginRun({ sessionId: 'ses_abort', cwd: '/workspace' });
    const token = bridge.issueToken('ses_abort');
    const controller = new AbortController();
    const pending = agentCall(bridge.url, token, 'test.awaitAbort', {}, controller.signal);
    await new Promise((resolve) => setTimeout(resolve, 30));
    controller.abort();
    await assert.rejects(pending);
    await Promise.race([
      abortObserved,
      new Promise<void>((_resolve, reject) =>
        setTimeout(() => reject(new Error('abort was not observed')), 1_000),
      ),
    ]);
    assert.equal(abortEvents, 1);
    assert.equal(handlerSettled, 1);
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(abortEvents, 1);
    assert.equal(handlerSettled, 1);

    const ping = await agentCall(bridge.url, token, 'ping', {});
    assert.equal(asToolResponse(ping.json).ok, true);
  } finally {
    await bridge.close();
    await service.close();
  }
});

test('mcp bridge: skill context lists, renders static+dynamic recipes from live context, and rejects escapes', async () => {
  const service = createCoordService({ path: ':memory:', cwd: '/workspace' });
  const loader = createStaticSkillAssetLoader(buildTestSkillAssets());
  const skillContext = createSkillContext({ service, loader });
  const bridge = await startMcpBridge({ service, skillContext });
  const assetRoot = mkdtempSync(join(tmpdir(), 'dirijen-bridge-skills-'));
  try {
    const origin = await service.ensureOriginRun({ sessionId: 'ses_skills', cwd: '/workspace' });
    await service.runs.update(origin.id, {
      kind: 'council',
      meta: { recipe: 'council' },
    });
    const token = bridge.issueToken('ses_skills');

    const list = await bridgePost(bridge.url, '/v1/skills', token, { action: 'list' });
    const listBody = asToolResponse(list.json);
    assert.equal(listBody.ok, true);
    const summaries = listBody.result as Array<{
      name: string;
      kind: string;
      resources: string;
      digest: string;
    }>;
    const names = summaries.map((summary) => summary.name);
    assert.ok(names.includes('dirijen-agent'));
    assert.ok(names.includes('dirijen-recipe-council'));
    assert.equal(summaries.find((s) => s.name === 'dirijen-agent')?.resources, 'static');
    assert.equal(summaries.find((s) => s.name === 'dirijen-recipe-council')?.resources, 'dynamic');

    const getAgent = await bridgePost(bridge.url, '/v1/skills', token, {
      action: 'get',
      name: 'dirijen-agent',
    });
    const getAgentBody = asToolResponse(getAgent.json);
    assert.equal(getAgentBody.ok, true);
    const renderedAgent = getAgentBody.result as {
      name: string;
      kind: string;
      resources: string;
      skillFile: { content: string };
    };
    assert.equal(renderedAgent.name, 'dirijen-agent');
    assert.equal(renderedAgent.kind, 'builtin');
    assert.match(renderedAgent.skillFile.content, /Synthetic Agent/);

    const spoofHints: SkillRenderContext = {
      sessionId: 'ses_spoof',
      runId: 'run_spoof',
      rootId: 'root_spoof',
      role: 'spoof-role',
      participantName: 'spoof-name',
      cwd: '/spoof/cwd',
      workspaceMode: 'shared',
      statePrefix: 'spoof-prefix',
      toolSurface: 'cli',
      recipe: 'council',
    };
    const getRecipe = await bridgePost(bridge.url, '/v1/skills', token, {
      action: 'get',
      name: 'dirijen-recipe-council',
      context: spoofHints,
    });
    const getRecipeBody = asToolResponse(getRecipe.json);
    assert.equal(getRecipeBody.ok, true);
    const renderedRecipe = getRecipeBody.result as {
      name: string;
      kind: string;
      resources: string;
      version?: string;
      digest: string;
      skillFile: { content: string; sha256: string; bytes: number };
    };
    assert.equal(renderedRecipe.kind, 'recipe');
    assert.equal(renderedRecipe.resources, 'dynamic');
    assert.equal(renderedRecipe.version, '1');
    const recipeContent = renderedRecipe.skillFile.content;
    assert.match(recipeContent, new RegExp(`run=${origin.id} root=${origin.rootId} role=coordinator`));
    assert.match(recipeContent, /session=ses_skills cwd=\/workspace workspace=shared/);
    assert.match(recipeContent, new RegExp(`state=recipe:${origin.rootId} channel=coord`));
    assert.match(recipeContent, /MCP tools are available in this session/);
    assert.ok(!recipeContent.includes('spoof'));
    assert.ok(!recipeContent.includes('/spoof/cwd'));
    assert.ok(!recipeContent.includes('cannot consume MCP'));

    const readRef = await bridgePost(bridge.url, '/v1/skills', token, {
      action: 'read',
      uri: 'skill://dirijen/dirijen-recipe-council/references/recovery.md',
    });
    const readRefBody = asToolResponse(readRef.json);
    assert.equal(readRefBody.ok, true);
    const resource = readRefBody.result as {
      name: string;
      path: string;
      content: string;
      bytes: number;
      sha256: string;
      digest: string;
    };
    assert.equal(resource.name, 'dirijen-recipe-council');
    assert.equal(resource.path, 'references/recovery.md');
    assert.match(resource.content, new RegExp(`# Recovery for ${origin.id}`));
    assert.equal(resource.sha256.length, 64);
    assert.ok(resource.bytes > 0);

    const escapes = [
      'skill://dirijen/dirijen-agent/../../etc/passwd',
      'skill://dirijen/dirijen-agent/%2e%2e/secret.md',
      'file:///workspace/SKILL.md',
      'skill://other/dirijen-agent/SKILL.md',
      'skill://dirijen/dirijen-agent/references/../SKILL.md',
    ];
    for (const uri of escapes) {
      const res = await bridgePost(bridge.url, '/v1/skills', token, { action: 'read', uri });
      const body = asToolResponse(res.json);
      assert.equal(body.ok, false, `expected escape rejected: ${uri}`);
      assert.equal(body.error?.code, 'INVALID_STATE');
    }

    const missingSkill = await bridgePost(bridge.url, '/v1/skills', token, {
      action: 'get',
      name: 'dirijen-nope',
    });
    assert.equal(asToolResponse(missingSkill.json).error?.code, 'SKILL_NOT_FOUND');
    const missingResource = await bridgePost(bridge.url, '/v1/skills', token, {
      action: 'read',
      uri: 'skill://dirijen/dirijen-nope/SKILL.md',
    });
    assert.equal(asToolResponse(missingResource.json).error?.code, 'SKILL_NOT_FOUND');
    const badAction = await bridgePost(bridge.url, '/v1/skills', token, { action: 'delete' });
    assert.equal(asToolResponse(badAction.json).error?.code, 'INVALID_STATE');
    const badContext = await bridgePost(bridge.url, '/v1/skills', token, {
      action: 'list',
      context: 'not-an-object',
    });
    assert.equal(asToolResponse(badContext.json).error?.code, 'INVALID_STATE');

    // Default skill context loads synthetic assets through the runtime bundled loader + platform fs.
    const skillDir = join(assetRoot, 'dirijen-agent');
    mkdirSync(skillDir, { recursive: true });
    writeFileSync(
      join(skillDir, 'SKILL.md'),
      [
        '---',
        'name: dirijen-agent',
        'description: "Disk fixture skill"',
        '---',
        '',
        '# Disk fixture skill',
        '',
      ].join('\n'),
      'utf8',
    );
    const fallbackContext = createSkillContext({ service, assetsRoot: assetRoot });
    const diskList = await fallbackContext.list('ses_unattached');
    assert.equal(diskList.length, 1);
    assert.equal(diskList[0]?.name, 'dirijen-agent');
    const diskSkill = await fallbackContext.get('ses_unattached', 'dirijen-agent');
    assert.match(diskSkill?.skillFile.content ?? '', /Disk fixture skill/);
  } finally {
    await bridge.close();
    await service.close();
    rmSync(assetRoot, { recursive: true, force: true });
  }
});

test('mcp bridge: plugin guide/execute forwarding, error redaction, and PLUGINS_UNAVAILABLE', async () => {
  const service = createCoordService({ path: ':memory:', cwd: '/workspace' });
  const calls: Array<{ kind: 'guide' | 'execute'; input: unknown }> = [];
  const pluginDispatch: PluginDispatchPort = {
    async guide(input) {
      calls.push({ kind: 'guide', input });
      if (input.plugin === 'missing-plugin') {
        return {
          ok: false,
          error: { code: 'PLUGIN_NOT_FOUND', message: "unknown plugin 'missing-plugin'" },
        };
      }
      return { ok: true, plugins: [{ id: 'example-home-camera', tools: ['status', 'pause'] }] };
    },
    async execute(input) {
      calls.push({ kind: 'execute', input });
      if (input.tool === 'fail') {
        throw Object.assign(new Error('boom drj_mcp_abcdefghijklmnopqrstuvwxyz'), {
          code: 'PLUGIN_TOOL_FAILED',
        });
      }
      if (input.tool === 'invalid') {
        return { ok: false, error: { code: 'INVALID_ARGS', message: 'synthetic invalid args' } };
      }
      return { ok: true, state: 'paused', args: input.args };
    },
  };
  const bridge = await startMcpBridge({ service, pluginDispatch });
  const bridgeNoPlugins = await startMcpBridge({ service });
  try {
    const origin = await service.ensureOriginRun({ sessionId: 'ses_plugin', cwd: '/workspace' });
    const token = bridge.issueToken('ses_plugin');
    const noPluginToken = bridgeNoPlugins.issueToken('ses_plugin');

    const guide = await bridgePost(bridge.url, '/v1/plugin', token, { action: 'guide' });
    const guideBody = asToolResponse(guide.json);
    assert.equal(guideBody.ok, true);
    assert.deepEqual(guideBody.result, {
      ok: true,
      plugins: [{ id: 'example-home-camera', tools: ['status', 'pause'] }],
    });

    const guideOne = await bridgePost(bridge.url, '/v1/plugin', token, {
      action: 'guide',
      plugin: 'example-home-camera',
    });
    assert.equal(asToolResponse(guideOne.json).ok, true);

    const execute = await bridgePost(bridge.url, '/v1/plugin', token, {
      action: 'execute',
      plugin: 'example-home-camera',
      tool: 'pause',
      args: { minutes: 60 },
    });
    const executeBody = asToolResponse(execute.json);
    assert.equal(executeBody.ok, true);
    assert.deepEqual(executeBody.result, {
      ok: true,
      state: 'paused',
      args: { minutes: 60 },
    });
    assert.equal(calls.length, 3);

    const missingGuide = await bridgePost(bridge.url, '/v1/plugin', token, {
      action: 'guide',
      plugin: 'missing-plugin',
    });
    const missingGuideBody = asToolResponse(missingGuide.json);
    assert.equal(missingGuideBody.ok, false);
    assert.equal(missingGuideBody.error?.code, 'PLUGIN_NOT_FOUND');

    const invalidExec = await bridgePost(bridge.url, '/v1/plugin', token, {
      action: 'execute',
      tool: 'invalid',
    });
    const invalidExecBody = asToolResponse(invalidExec.json);
    assert.equal(invalidExecBody.ok, false);
    assert.equal(invalidExecBody.error?.code, 'INVALID_ARGS');

    const guideCall = calls[0]?.input as { sessionId: string; cwd?: string; plugin?: string };
    assert.equal(guideCall.sessionId, 'ses_plugin');
    assert.equal(guideCall.cwd, origin.cwd);
    assert.equal(guideCall.plugin, undefined);
    const executeCall = calls[2]?.input as {
      sessionId: string;
      cwd?: string;
      plugin?: string;
      tool: string;
      args?: Record<string, unknown>;
      signal?: AbortSignal;
    };
    assert.equal(executeCall.sessionId, 'ses_plugin');
    assert.equal(executeCall.cwd, origin.cwd);
    assert.equal(executeCall.plugin, 'example-home-camera');
    assert.equal(executeCall.tool, 'pause');
    assert.deepEqual(executeCall.args, { minutes: 60 });
    assert.ok(executeCall.signal instanceof AbortSignal);

    const missingTool = await bridgePost(bridge.url, '/v1/plugin', token, {
      action: 'execute',
      args: {},
    });
    assert.equal(asToolResponse(missingTool.json).error?.code, 'INVALID_STATE');
    const badArgs = await bridgePost(bridge.url, '/v1/plugin', token, {
      action: 'execute',
      tool: 'pause',
      args: [1],
    });
    assert.equal(asToolResponse(badArgs.json).error?.code, 'INVALID_STATE');
    const badAction = await bridgePost(bridge.url, '/v1/plugin', token, { action: 'delete' });
    assert.equal(asToolResponse(badAction.json).error?.code, 'INVALID_STATE');

    const fail = await bridgePost(bridge.url, '/v1/plugin', token, {
      action: 'execute',
      tool: 'fail',
    });
    const failBody = asToolResponse(fail.json);
    assert.equal(failBody.ok, false);
    assert.equal(failBody.error?.code, 'PLUGIN_TOOL_FAILED');
    assert.match(failBody.error?.message ?? '', /\[redacted\]/);
    assert.ok(!fail.text.includes('drj_mcp_'));
    assert.ok(!fail.text.includes(token));

    const unavailable = await bridgePost(bridgeNoPlugins.url, '/v1/plugin', noPluginToken, {
      action: 'guide',
    });
    const unavailableBody = asToolResponse(unavailable.json);
    assert.equal(unavailableBody.ok, false);
    assert.equal(unavailableBody.error?.code, 'PLUGINS_UNAVAILABLE');
    assert.equal(unavailableBody.error?.message, 'plugin tools are not available in this host');

    const unauth = await bridgePost(bridge.url, '/v1/plugin', undefined, { action: 'guide' });
    assert.equal(unauth.status, 401);
  } finally {
    await bridge.close();
    await bridgeNoPlugins.close();
    await service.close();
  }
});

test('session surface: mcp spec env/capability gating, recall-only, command resolution, and live skill preload context', async () => {
  const service = createCoordService({ path: ':memory:', cwd: '/workspace' });
  const issued: string[] = [];
  const fakeSkillContext: SkillContextPort = {
    list: async () => [],
    get: async () => undefined,
    read: async () => undefined,
  };
  const fakeBridge: McpBridge = {
    url: 'http://127.0.0.1:43123',
    host: '127.0.0.1',
    port: 43123,
    skillContext: fakeSkillContext,
    issueToken: (sessionId) => {
      issued.push(sessionId);
      return `synthetic-token-${sessionId}`;
    },
    revokeSession: () => {},
    revokeAll: () => {},
    close: async () => {},
  };
  try {
    const session = sessionOf('ses_surface', '/workspace');
    const mcpAdapter = adapterWithMcp(true);
    const noMcpAdapter = adapterWithMcp(false);

    const surface = createSessionSurface({
      bridge: fakeBridge,
      stateDir: '/workspace/state',
      mcpCommand: '/opt/synthetic/dirijen',
    });
    const specs = surface.mcpServers(session, mcpAdapter);
    assert.ok(specs !== undefined && specs.length === 1);
    const spec = specs[0];
    assert.ok(spec !== undefined);
    assert.equal(spec.name, 'dirijen');
    assert.equal(spec.transport, 'stdio');
    assert.equal(spec.command, '/opt/synthetic/dirijen');
    assert.deepEqual(spec.args, ['mcp']);
    const env = Object.fromEntries((spec.env ?? []).map((entry) => [entry.name, entry.value]));
    assert.deepEqual(env, {
      [MCP_BRIDGE_ENV_KEYS.sessionId]: 'ses_surface',
      [MCP_BRIDGE_ENV_KEYS.stateDir]: '/workspace/state',
      [MCP_BRIDGE_ENV_KEYS.bridgeUrl]: fakeBridge.url,
      [MCP_BRIDGE_ENV_KEYS.token]: 'synthetic-token-ses_surface',
    });
    assert.equal(issued.length, 1);

    assert.equal(surface.mcpServers(session, noMcpAdapter), undefined);
    assert.equal(issued.length, 1, 'unsupported adapters must not mint tokens');

    assert.equal(session.mcpServers, undefined);
    assert.equal(session.mcpStatus, undefined);
    assert.ok(!JSON.stringify(session).includes('synthetic-token'));

    const recallSurface = createSessionSurface({
      bridge: fakeBridge,
      stateDir: '/workspace/state',
      recallOnly: true,
      mcpCommand: '/opt/synthetic/dirijen',
    });
    const recallSpecs = recallSurface.mcpServers(session, mcpAdapter);
    assert.ok(recallSpecs !== undefined && recallSpecs.length === 1);
    const recallEnv = Object.fromEntries(
      (recallSpecs[0]?.env ?? []).map((entry) => [entry.name, entry.value]),
    );
    assert.deepEqual(recallEnv, {
      [MCP_BRIDGE_ENV_KEYS.sessionId]: 'ses_surface',
      [MCP_BRIDGE_ENV_KEYS.stateDir]: '/workspace/state',
    });
    assert.equal(
      recallSpecs[0]?.env?.some(
        (entry) => entry.name === MCP_BRIDGE_ENV_KEYS.token || entry.name === MCP_BRIDGE_ENV_KEYS.bridgeUrl,
      ),
      false,
    );
    assert.equal(issued.length, 1);
    assert.equal(recallSurface.mcpServers(session, noMcpAdapter), undefined);

    const recallNoBridge = createSessionSurface({
      stateDir: '/workspace/state',
      recallOnly: true,
      mcpCommand: '/opt/synthetic/dirijen',
    });
    assert.ok(recallNoBridge.mcpServers(session, mcpAdapter) !== undefined);

    const noneSurface = createSessionSurface({
      stateDir: '/workspace/state',
      mcpCommand: '/opt/synthetic/dirijen',
    });
    assert.equal(noneSurface.mcpServers(session, mcpAdapter), undefined);

    const origin = await service.ensureOriginRun({ sessionId: 'ses_surface', cwd: '/workspace' });
    await service.runs.update(origin.id, {
      kind: 'council',
      meta: { recipe: 'council' },
    });
    const loader = createStaticSkillAssetLoader(buildTestSkillAssets());
    const liveSurface = createSessionSurface({
      bridge: fakeBridge,
      stateDir: '/workspace/state',
      mcpCommand: '/opt/synthetic/dirijen',
      service,
      skillAssets: loader,
    });
    const preload = liveSurface.skillPreload(session);
    assert.ok(preload.loader);
    assert.equal((await preload.loader?.load('dirijen-agent'))?.name, 'dirijen-agent');
    assert.equal(preload.context?.sessionId, session.id);
    assert.equal(preload.context?.rootId, origin.rootId);
    assert.equal(preload.context?.runId, origin.id);
    assert.equal(preload.context?.role, 'coordinator');
    assert.equal(preload.context?.participantName, 'coordinator');
    assert.equal(preload.context?.cwd, '/workspace');
    assert.equal(preload.context?.statePrefix, `recipe:${origin.rootId}`);
    assert.equal(preload.context?.toolSurface, 'mcp');
    assert.equal(preload.context?.recipe, 'council');
    assert.ok(preload.context?.forceSkills?.includes('dirijen-agent'));
    assert.ok(preload.forceSkills?.includes('dirijen-agent'));
    const dynamic = preload.contextFor?.({
      session,
      text: 'synthetic prompt',
      phase: 'prompt',
    });
    assert.equal(dynamic?.rootId, origin.rootId);
    assert.equal(dynamic?.recipe, 'council');
    assert.ok(dynamic?.forceSkills?.includes('dirijen-agent'));

    const cliSurface = createSessionSurface({
      service,
      stateDir: '/workspace/state',
      mcpCommand: '/opt/synthetic/dirijen',
      skillAssets: loader,
      mcpAvailable: false,
    });
    const cliPreload = cliSurface.skillPreload(session);
    assert.equal(cliPreload.context?.toolSurface, 'cli');
    assert.equal(cliPreload.mcpAvailable, false);

    // Surface token works against a real bridge instance.
    const realBridge = await startMcpBridge({ service });
    try {
      const realSurface = createSessionSurface({
        bridge: realBridge,
        stateDir: '/workspace/state',
        mcpCommand: '/opt/synthetic/dirijen',
      });
      const realSpec = realSurface.mcpServers(session, mcpAdapter)?.[0];
      const realEnv = Object.fromEntries((realSpec?.env ?? []).map((entry) => [entry.name, entry.value]));
      assert.equal(realEnv[MCP_BRIDGE_ENV_KEYS.bridgeUrl], realBridge.url);
      const realToken = realEnv[MCP_BRIDGE_ENV_KEYS.token];
      assert.ok(typeof realToken === 'string');
      const ping = await agentCall(realBridge.url, realToken, 'ping', {});
      assert.equal(asToolResponse(ping.json).ok, true);
    } finally {
      await realBridge.close();
    }

    assert.deepEqual(
      resolveMcpCommand({
        mcpCommand: '/opt/synthetic/injected',
        env: { DIRIJEN_BIN: '/opt/synthetic/env-bin' },
      }),
      { command: '/opt/synthetic/injected', args: ['mcp'] },
    );
    assert.deepEqual(
      resolveMcpCommand({
        mcpCommand: { command: '/opt/synthetic/bun', args: ['/opt/synthetic/cli.ts', 'mcp'] },
        env: { DIRIJEN_BIN: '/opt/synthetic/env-bin' },
      }),
      { command: '/opt/synthetic/bun', args: ['/opt/synthetic/cli.ts', 'mcp'] },
    );
    assert.deepEqual(resolveMcpCommand({ env: { DIRIJEN_BIN: '  /opt/synthetic/env-bin  ' } }), {
      command: '/opt/synthetic/env-bin',
      args: ['mcp'],
    });
    assert.deepEqual(
      resolveMcpCommand({
        env: { PATH: '/opt/synthetic/bin' },
        fs: { existsSync: (path) => path === '/opt/synthetic/bin/dirijen' },
      }),
      { command: 'dirijen', args: ['mcp'] },
    );
    assert.deepEqual(
      resolveMcpCommand({
        env: { PATH: '' },
        fs: { existsSync: (path) => path === '/synthetic/repo/packages/cli/src/cli.ts' },
        repoCliEntry: '/synthetic/repo/packages/cli/src/cli.ts',
        execPath: '/synthetic/bin/bun',
      }),
      {
        command: '/synthetic/bin/bun',
        args: ['/synthetic/repo/packages/cli/src/cli.ts', 'mcp'],
      },
    );
    // An installed CLI of another version must not replace the one beside this host.
    assert.deepEqual(
      resolveMcpCommand({
        env: { PATH: '/opt/synthetic/bin' },
        fs: { existsSync: () => true },
        repoCliEntry: '/synthetic/repo/packages/cli/src/cli.ts',
        execPath: '/synthetic/bin/bun',
      }),
      { command: '/synthetic/bin/bun', args: ['/synthetic/repo/packages/cli/src/cli.ts', 'mcp'] },
    );
    assert.deepEqual(resolveMcpCommand({ env: { PATH: '' }, fs: { existsSync: () => false } }), {
      command: 'dirijen',
      args: ['mcp'],
    });
  } finally {
    await service.close();
  }
});

test('mcp bridge property: actor override keys reject at any depth and wait timeouts stay bounded', async () => {
  const forbiddenKey = fc.constantFrom(
    'actor',
    'actorId',
    'actor_id',
    'claims',
    'callerClaims',
    'auth',
    'authorization',
    'token',
    'leaseToken',
  );
  const safeKey = fc.constantFrom('key', 'value', 'name', 'body', 'rootId');
  const safeValue = fc.oneof(
    fc.string({ maxLength: 20 }),
    fc.integer({ min: -100, max: 100 }),
    fc.boolean(),
    fc.array(fc.string({ maxLength: 10 }), { maxLength: 2 }),
  );

  await fc.assert(
    fc.property(fc.array(fc.tuple(safeKey, safeValue), { maxLength: 4 }), forbiddenKey, (entries, key) => {
      const clean: Record<string, unknown> = Object.fromEntries(entries);
      const nested = { wrapper: { [key]: 'synthetic' } };
      const bad = validateAgentRequest({
        method: 'state.put',
        params: { ...clean, meta: nested },
      });
      assert.equal(bad.ok, false);
      if (!bad.ok) {
        assert.equal(bad.error.code, 'UNAUTHORISED');
        assert.ok(bad.error.message.includes(key));
      }
      const topLevel = validateAgentRequest({
        method: 'state.put',
        params: { ...clean, [key]: 'synthetic' },
      });
      assert.equal(topLevel.ok, false);
      if (!topLevel.ok) assert.equal(topLevel.error.code, 'UNAUTHORISED');
      const good = validateAgentRequest({ method: 'state.put', params: clean });
      assert.equal(good.ok, true);
    }),
    fcParams,
  );

  await fc.assert(
    fc.property(
      fc.constantFrom('wait', 'messages.wait', 'ping'),
      fc.constantFrom<number | undefined>(undefined, -5, -0.1, 0, 1, 25, 100_000),
      (method, timeoutMs) => {
        const params: Record<string, unknown> = timeoutMs === undefined ? {} : { timeoutMs };
        const result = resolveWaitTimeoutParams(method, params, {
          defaultWaitTimeoutMs: 25,
          maxWaitTimeoutMs: 50,
        });
        if (method === 'ping') {
          assert.equal(result.ok, true);
          if (result.ok) {
            assert.equal(result.timeoutMs, undefined);
            assert.deepEqual(result.params, params);
          }
          return;
        }
        if (timeoutMs !== undefined && timeoutMs < 0) {
          assert.equal(result.ok, false);
          if (!result.ok) assert.equal(result.error.code, 'INVALID_STATE');
          return;
        }
        assert.equal(result.ok, true);
        if (result.ok) {
          const expected = timeoutMs === undefined ? 25 : Math.min(timeoutMs, 50);
          assert.equal(result.timeoutMs, expected);
          assert.ok((result.timeoutMs ?? -1) >= 0 && (result.timeoutMs ?? 51) <= 50);
          assert.equal(result.params['timeoutMs'], expected);
        }
      },
    ),
    fcParams,
  );
});

test('mcp bridge property: bearer header parser accepts only one exact Bearer token', async () => {
  const safeToken = fc
    .string({ minLength: 1, maxLength: 32 })
    .filter((value) => /^[A-Za-z0-9._~+/=-]+$/.test(value));
  const otherScheme = fc.constantFrom('Basic', 'Token', 'Digest', 'BearerX');
  await fc.assert(
    fc.property(safeToken, otherScheme, (token, scheme) => {
      assert.equal(parseBearerToken(`Bearer ${token}`), token);
      assert.equal(parseBearerToken(`Bearer\t${token}`), token);
      assert.equal(parseBearerToken(`${scheme} ${token}`), null);
      assert.equal(parseBearerToken(`Bearer ${token} extra`), null);
      assert.equal(parseBearerToken(`Bearer ${token}${token}`), `${token}${token}`);
      assert.equal(parseBearerToken('Bearer'), null);
      assert.equal(parseBearerToken('Bearer '), null);
      assert.equal(parseBearerToken(null), null);
    }),
    fcParams,
  );
});

test('mcp bridge: forwards resolved workspaceId to pluginDispatch.execute and preserves timeoutMs=0 wait results', async () => {
  const service = createCoordService({ path: ':memory:', cwd: '/workspace' });
  let seenWorkspaceId: string | undefined;
  const bridge = await startMcpBridge({
    service,
    resolveSessionWorkspaceId: (sessionId) => (sessionId === 'ses_ws' ? 'ws_alpha' : undefined),
    pluginDispatch: {
      guide: async () => ({ ok: true, plugins: [] }),
      execute: async (input) => {
        seenWorkspaceId = input.workspaceId;
        return { ok: true, result: { workspaceId: input.workspaceId } };
      },
    },
  });
  try {
    const token = bridge.issueToken('ses_ws');
    const pluginRes = await requestJson(bridge.url, '/v1/plugin', {
      token,
      body: { action: 'execute', tool: 'demo.ping', args: {} },
    });
    assert.equal(pluginRes.status, 200);
    assert.equal(seenWorkspaceId, 'ws_alpha');

    const immediateWait = await agentCall(bridge.url, token, 'wait', {
      afterSeq: 0,
      timeoutMs: 0,
    });
    assert.equal(immediateWait.status, 200);
    const body = asToolResponse(immediateWait.json);
    assert.equal(body.ok, true);
  } finally {
    await bridge.close();
    await service.close();
  }
});
