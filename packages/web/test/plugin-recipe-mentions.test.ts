/**
 * T-06/T-07 integration: composer plugin/recipe mentions compile into canonical
 * blocks, bind/pin recipe runs, stage fail-closed grants through queued turns
 * and turn end, reject submit-time failures with rollback, and expose the
 * recipe CRUD + host agent-tools APIs.
 */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { AgentAdapter, AgentEvent, RunOptions, SessionLaunch } from '@dirijen/protocol';
import { defineAdapter } from '@dirijen/protocol/adapter';
import type { HookPayloadFor } from '@dirijen/web-sdk/server';
import { type Running, startServer } from '../server.ts';
import { type Booted, boot, createTestSession, post, waitForState } from './helpers.ts';

const FIXTURE_DIR = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'agent-tools-device-plugin');

function pluginReference(overrides: Record<string, unknown> = {}) {
  return {
    id: 'ref_plugin_1',
    kind: 'plugin',
    name: 'Example Home Camera',
    detail: 'Example Home Camera (status)',
    token: '@plugin:example-home-camera',
    path: 'example-home-camera',
    serialized: 'Example Home Camera',
    data: {
      pluginId: 'example-home-camera',
      scope: 'turn',
      mode: 'read-write',
      tools: ['status'],
    },
    ...overrides,
  };
}

function recipeReference(id = 'security-audit', overrides: Record<string, unknown> = {}) {
  return {
    id: `ref_recipe_${id}`,
    kind: 'recipe',
    name: id,
    detail: `Recipe ${id}`,
    token: `@recipe:${id}`,
    path: id,
    serialized: id,
    data: { recipeId: id },
    ...overrides,
  };
}

function profileReference(overrides: Record<string, unknown> = {}) {
  return {
    id: 'm_1',
    kind: 'agent-profile',
    name: 'backend',
    detail: 'backend (profile backend-coder, adapter-a:coder-model, standard)',
    token: '@spawn:backend-coder',
    path: 'backend-coder',
    serialized: 'backend',
    profileId: 'backend-coder',
    adapterId: 'adapter-a',
    model: 'coder-model',
    costTier: 'standard',
    agentOptions: {
      role: 'Implementer',
      name: 'backend',
      workspaceMode: 'shared',
      effort: 'high',
    },
    ...overrides,
  };
}

async function createRecipe(
  b: Booted,
  id: string,
  overrides: Record<string, unknown> = {},
): Promise<{ status: number; body: any }> {
  const body = {
    name: 'Security Audit',
    description: 'Audit a workspace change set',
    body: 'Audit {{run_id}} in {{root_id}}.',
    phases: ['scoping', 'checks', 'closed'],
    references: [{ path: 'references/checklist.md', content: 'Checklist for {{root_id}}.' }],
    scope: 'user',
    ...overrides,
  };
  return b.call(`/api/coordination/recipes/${id}`, {
    method: 'PUT',
    body: JSON.stringify(body),
  });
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
    async call<T = unknown>(path: string, init: RequestInit = {}) {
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

function gatedAdapter(id: string): {
  readonly adapter: AgentAdapter;
  readonly turnCount: () => number;
  readonly releaseNext: () => void;
} {
  let turns = 0;
  const resolvers: Array<() => void> = [];
  const adapter = defineAdapter({
    id,
    name: `Gated ${id}`,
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
    async openSession(_launch: SessionLaunch) {
      return {
        nativeId: null,
        async *send(_turn: RunOptions): AsyncIterable<AgentEvent> {
          turns += 1;
          yield { type: 'turn.started' };
          await new Promise<void>((resolve) => {
            resolvers.push(resolve);
          });
          yield { type: 'turn.completed', stopReason: 'end_turn' };
        },
        async close() {},
      };
    },
  });
  return {
    adapter,
    turnCount: () => turns,
    releaseNext: () => {
      const resolve = resolvers.shift();
      resolve?.();
    },
  };
}

async function waitForProbe<T>(
  probe: () => Promise<T | undefined> | T | undefined,
  label: string,
  timeoutMs = 5000,
): Promise<T> {
  const started = Date.now();
  for (;;) {
    const value = await probe();
    if (value !== undefined) return value;
    if (Date.now() - started > timeoutMs) throw new Error(`timed out waiting for ${label}`);
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
  }
}

test('recipe CRUD + plugin agent-tools APIs, prompt mention compilation, pins, and submit-time rollback', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-mentions-api-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const b = await boot({ pluginSources: [{ type: 'workspace', dir: FIXTURE_DIR }] });
  t.after(() => b.dispose());

  const hookCalls: string[] = [];
  b.server.plugins.hooks.use<HookPayloadFor<'coord.beforeRecipeUpsert'>>(
    'coord.beforeRecipeUpsert',
    async (payload, next) => {
      hookCalls.push(`beforeUpsert:${payload.id}`);
      return next(payload);
    },
  );
  b.server.plugins.hooks.use<HookPayloadFor<'coord.afterRecipeUpsert'>>(
    'coord.afterRecipeUpsert',
    async (payload, next) => {
      hookCalls.push(`afterUpsert:${payload.recipe.id}`);
      return next(payload);
    },
  );
  b.server.plugins.hooks.use<HookPayloadFor<'coord.beforeRecipeCompile'>>(
    'coord.beforeRecipeCompile',
    async (payload, next) => {
      hookCalls.push(`beforeCompile:${payload.recipeId}`);
      return next(payload);
    },
  );
  b.server.plugins.hooks.use<HookPayloadFor<'coord.afterRecipeRemove'>>(
    'coord.afterRecipeRemove',
    async (payload, next) => {
      hookCalls.push(`afterRemove:${payload.id}:${payload.removed}`);
      return next(payload);
    },
  );

  // Host plugin picker endpoint lists active agent:tools plugins.
  const toolsList = await b.call<{ plugins: Array<Record<string, unknown>> }>('/api/plugins/agent-tools');
  assert.equal(toolsList.status, 200);
  const camera = toolsList.body.plugins.find((plugin) => plugin['id'] === 'example-home-camera');
  assert.ok(camera !== undefined);
  assert.deepEqual(camera?.['toolNames'], ['pause', 'resume', 'status']);

  // Recipe CRUD user tier + filters + validation.
  const created = await createRecipe(b, 'security-audit');
  assert.equal(created.status, 200);
  const createdBody = created.body as { recipe: Record<string, unknown> };
  assert.equal(createdBody.recipe['source'], 'user');
  assert.equal(createdBody.recipe['editable'], true);
  assert.equal(createdBody.recipe['skillName'], 'dirijen-recipe-security-audit');
  assert.equal(typeof createdBody.recipe['skillDigest'], 'string');
  assert.equal((createdBody.recipe['skillDigest'] as string).length, 64);
  assert.match(hookCalls.join(','), /beforeUpsert:security-audit/);
  assert.match(hookCalls.join(','), /afterUpsert:security-audit/);

  const userList = await b.call<{ recipes: Array<Record<string, unknown>> }>(
    '/api/coordination/recipes?scope=user',
  );
  assert.equal(userList.status, 200);
  const listed = userList.body.recipes.find((recipe) => recipe['id'] === 'security-audit');
  assert.equal(listed?.['source'], 'user');
  assert.equal(listed?.['initialPhase'], 'scoping');

  const builtins = await b.call<{ recipes: Array<Record<string, unknown>> }>(
    '/api/coordination/recipes?scope=builtin',
  );
  assert.equal(builtins.status, 400, 'scope filter only accepts user/workspace');

  const one = await b.call<{ recipe: Record<string, unknown> }>('/api/coordination/recipes/security-audit');
  assert.equal(one.status, 200);
  assert.deepEqual(one.body.recipe['phases'], ['scoping', 'checks', 'closed']);
  assert.equal(
    (one.body.recipe['references'] as Array<Record<string, unknown>>)[0]?.['path'],
    'references/checklist.md',
  );

  const missing = await b.call('/api/coordination/recipes/does-not-exist');
  assert.equal(missing.status, 404);
  assert.equal(missing.body.error?.code, 'RECIPE_NOT_FOUND');

  const reserved = await createRecipe(b, 'council', { name: 'Shadow Council' });
  assert.equal(reserved.status, 400);
  assert.equal(reserved.body.error?.code, 'INVALID_BODY');

  const workspaceFrontier = await createRecipe(b, 'ws-frontier', {
    scope: 'workspace',
    cwd: dir,
    defaultMaxCostTier: 'frontier',
  });
  assert.equal(workspaceFrontier.status, 400);
  assert.equal(workspaceFrontier.body.error?.code, 'INVALID_BODY');

  // Prompt mention compilation: recipe + plugin + delegation mentions.
  const captured: Array<{ id: string; text: string; opts: Record<string, unknown> }> = [];
  const originalPrompt = b.server.dirijen.sessions.prompt.bind(b.server.dirijen.sessions);
  let promptFailure: Error | undefined;
  b.server.dirijen.sessions.prompt = (async (id: string, text: string, opts?: Record<string, unknown>) => {
    captured.push({ id, text, opts: opts ?? {} });
    if (promptFailure !== undefined) {
      const failure = promptFailure;
      promptFailure = undefined;
      throw failure;
    }
    return originalPrompt(id, text, opts as never);
  }) as typeof b.server.dirijen.sessions.prompt;

  const sessionRes = await createTestSession(b, { cwd: dir });
  assert.equal(sessionRes.status, 201);
  const sessionId = sessionRes.body.id as string;

  const promptRes = await b.call(
    `/api/sessions/${sessionId}/prompt`,
    post({
      text: 'Run @recipe:security-audit with @plugin:example-home-camera and @spawn:backend-coder',
      references: [pluginReference(), recipeReference(), profileReference()],
    }),
  );
  assert.equal(promptRes.status, 202, JSON.stringify(promptRes.body));
  assert.equal(captured.length, 1);
  const call = captured[0];
  assert.ok(call !== undefined);
  assert.doesNotMatch(call.text, /@plugin:|@recipe:|<dirijen_/);
  assert.match(call.text, /Example Home Camera/);
  const context = String(call.opts['referencedContext'] ?? '');
  const recipeBlock = /<dirijen_recipe_mention[\s\S]*?<\/dirijen_recipe_mention>/.exec(context)?.[0] ?? '';
  const pluginBlock = /<dirijen_plugin_mentions[\s\S]*?<\/dirijen_plugin_mentions>/.exec(context)?.[0] ?? '';
  assert.match(recipeBlock, /id="security-audit"/);
  assert.match(recipeBlock, /source="user"/);
  assert.match(recipeBlock, /skill="dirijen-recipe-security-audit"/);
  assert.match(recipeBlock, /phases="scoping,checks,closed"/);
  assert.match(recipeBlock, /ref="recipe:security-audit"/);
  assert.match(pluginBlock, /<plugin id="example-home-camera"/);
  assert.match(pluginBlock, /scope="turn"/);
  assert.match(pluginBlock, /mode="read-write"/);
  assert.match(pluginBlock, /tools="status"/);
  assert.match(context, /<dirijen_coordination_mentions/);
  assert.ok(context.indexOf('<dirijen_recipe_mention') < context.indexOf('<dirijen_plugin_mentions'));
  assert.match(hookCalls.join(','), /beforeCompile:security-audit/);

  const runRes = await b.call<{
    rootId: string;
    run: Record<string, unknown> | null;
    stateEntries: Array<Record<string, unknown>>;
  }>(`/api/coordination/sessions/${sessionId}/run`);
  assert.equal(runRes.status, 200);
  assert.equal(runRes.body.run?.['kind'], 'security-audit');
  const meta = runRes.body.run?.['meta'] as Record<string, unknown>;
  assert.deepEqual(meta?.['recipePhases'], ['scoping', 'checks', 'closed']);
  assert.equal(meta?.['recipeInitialPhase'], 'scoping');
  assert.equal(meta?.['viewerKind'], 'default');
  assert.equal(meta?.['recipeVersion'], '1');
  assert.match(String(meta?.['skillDigest']), /^[0-9a-f]{64}$/);
  const recipeMetaEntry = runRes.body.stateEntries.find(
    (entry) => entry['key'] === `recipe:${String(runRes.body.rootId)}:meta`,
  );
  assert.equal((recipeMetaEntry?.['value'] as Record<string, unknown>)?.['phase'], 'scoping');
  // Recipe + coordination mentions reused the single bound recipe run (no origin split-brain).
  const runsList = await b.call<{ runs: Array<Record<string, unknown>> }>('/api/coordination/runs');
  assert.equal(runsList.status, 200);
  const sessionRuns = runsList.body.runs.filter((run) => run['originSessionId'] === sessionId);
  assert.equal(sessionRuns.filter((run) => run['state'] === 'active').length, 1);
  assert.equal(sessionRuns.find((run) => run['state'] === 'active')?.['kind'], 'security-audit');
  await waitForState(b, sessionId, ['done', 'idle']);

  // Turn-scoped plugin grants clear on turn end.
  const turnScopedResult = await b.server.plugins.agentToolDispatcher.execute({
    plugin: 'example-home-camera',
    tool: 'status',
    args: {},
    sessionId,
    cwd: dir,
  });
  assert.equal(turnScopedResult.ok, false);
  if (!turnScopedResult.ok) assert.equal(turnScopedResult.error.code, 'PLUGIN_NOT_MENTIONED');

  // Session-scoped mentions pin across turn end until explicitly cleared.
  const pinPrompt = await b.call(
    `/api/sessions/${sessionId}/prompt`,
    post({
      text: 'Keep @plugin:example-home-camera available',
      references: [
        pluginReference({
          data: {
            pluginId: 'example-home-camera',
            scope: 'session',
            mode: 'read-only',
            tools: ['status', 'pause'],
          },
        }),
      ],
    }),
  );
  assert.equal(pinPrompt.status, 202);
  await waitForState(b, sessionId, ['done', 'idle']);
  const pinnedStatus = await b.server.plugins.agentToolDispatcher.execute({
    plugin: 'example-home-camera',
    tool: 'status',
    args: {},
    sessionId,
    cwd: dir,
  });
  assert.equal(pinnedStatus.ok, true);
  const deniedWrite = await b.server.plugins.agentToolDispatcher.execute({
    plugin: 'example-home-camera',
    tool: 'pause',
    args: {},
    sessionId,
    cwd: dir,
  });
  assert.equal(deniedWrite.ok, false);
  if (!deniedWrite.ok) assert.equal(deniedWrite.error.code, 'PLUGIN_TOOL_NOT_AUTHORIZED');
  b.server.plugins.agentToolDispatcher.grantStore.clearSessionPins(sessionId);
  const afterUnpin = await b.server.plugins.agentToolDispatcher.execute({
    plugin: 'example-home-camera',
    tool: 'status',
    args: {},
    sessionId,
    cwd: dir,
  });
  assert.equal(afterUnpin.ok, false);

  // Prompt submit throw rolls staged grants back to the previous active turn.
  b.server.plugins.agentToolDispatcher.grantStore.stageTurn(sessionId, [
    { pluginId: 'example-home-camera', tools: ['pause'], mode: 'read-write' },
  ]);
  promptFailure = new Error('synthetic prompt submit failure');
  const failing = await b.call(
    `/api/sessions/${sessionId}/prompt`,
    post({
      text: 'Try @plugin:example-home-camera',
      references: [
        pluginReference({
          data: {
            pluginId: 'example-home-camera',
            scope: 'turn',
            mode: 'read-write',
            tools: ['status'],
          },
        }),
      ],
    }),
  );
  assert.ok(failing.status >= 400);
  const previousGrant = await b.server.plugins.agentToolDispatcher.execute({
    plugin: 'example-home-camera',
    tool: 'pause',
    args: {},
    sessionId,
    cwd: dir,
  });
  assert.equal(previousGrant.ok, true, 'rollback restores the previous active-turn grants');
  const rolledBackGrant = await b.server.plugins.agentToolDispatcher.execute({
    plugin: 'example-home-camera',
    tool: 'status',
    args: {},
    sessionId,
    cwd: dir,
  });
  assert.equal(rolledBackGrant.ok, false);
  b.server.plugins.agentToolDispatcher.grantStore.clearTurn(sessionId);

  // Multi-recipe and unknown-recipe mention errors.
  const twoRecipes = await b.call(
    `/api/sessions/${sessionId}/prompt`,
    post({
      text: 'two recipes',
      references: [recipeReference('security-audit'), recipeReference('other-recipe')],
    }),
  );
  assert.equal(twoRecipes.status, 400);
  assert.equal(twoRecipes.body.error?.code, 'INVALID_BODY');

  const unknownRecipe = await b.call(
    `/api/sessions/${sessionId}/prompt`,
    post({ text: 'missing recipe', references: [recipeReference('nope')] }),
  );
  assert.equal(unknownRecipe.status, 404);
  assert.equal(unknownRecipe.body.error?.code, 'RECIPE_NOT_FOUND');

  // Recipe removal hook + missing-after-delete.
  const removed = await b.call(`/api/coordination/recipes/security-audit?scope=user`, {
    method: 'DELETE',
  });
  assert.equal(removed.status, 200);
  assert.equal(removed.body.removed, true);
  assert.match(hookCalls.join(','), /afterRemove:security-audit:true/);
  const removedAgain = await b.call(`/api/coordination/recipes/security-audit?scope=user`, {
    method: 'DELETE',
  });
  assert.equal(removedAgain.status, 404);
  assert.equal(removedAgain.body.error?.code, 'RECIPE_NOT_FOUND');
});

test('mid-run recipe edits and deletes keep pinned run phases and overrides intact via 409 rollover', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-recipe-pin-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const b = await boot();
  t.after(() => b.dispose());

  const created = await createRecipe(b, 'release-check', {
    body: 'Check {{run_id}}.',
    phases: ['prep', 'verify', 'closed'],
    references: [],
  });
  assert.equal(created.status, 200);

  const sessionRes = await createTestSession(b, { cwd: dir });
  const sessionId = sessionRes.body.id as string;
  const first = await b.call(
    `/api/sessions/${sessionId}/prompt`,
    post({ text: 'Run @recipe:release-check', references: [recipeReference('release-check')] }),
  );
  assert.equal(first.status, 202, JSON.stringify(first.body));
  await waitForState(b, sessionId, ['idle', 'done']);
  const runRes = await b.call<{ rootId: string; run: Record<string, unknown> }>(
    `/api/coordination/sessions/${sessionId}/run`,
  );
  const rootId = runRes.body.rootId;

  // Edit recipe (new phases/version) while the run is active/closed.
  const edited = await createRecipe(b, 'release-check', {
    body: 'Check {{run_id}} v2.',
    phases: ['alpha', 'beta', 'closed'],
    version: '2',
    references: [],
  });
  assert.equal(edited.status, 200);

  // Pinned meta stays at v1 phases; patching run meta validates against pinned phases.
  const patchPinned = await b.call(`/api/coordination/runs/${rootId}`, {
    method: 'PATCH',
    body: JSON.stringify({
      meta: { ...(runRes.body.run['meta'] as Record<string, unknown>), phase: 'verify' },
    }),
  });
  assert.equal(patchPinned.status, 200, JSON.stringify(patchPinned.body));
  assert.deepEqual((patchPinned.body.run['meta'] as Record<string, unknown>)['recipePhases'], [
    'prep',
    'verify',
    'closed',
  ]);

  const patchNewPhase = await b.call(`/api/coordination/runs/${rootId}`, {
    method: 'PATCH',
    body: JSON.stringify({
      meta: { ...(runRes.body.run['meta'] as Record<string, unknown>), phase: 'alpha' },
    }),
  });
  assert.equal(patchNewPhase.status, 400);

  // Deleting the recipe does not break updates on the active pinned run.
  const del = await b.call('/api/coordination/recipes/release-check?scope=user', {
    method: 'DELETE',
  });
  assert.equal(del.status, 200);
  const patchAfterDelete = await b.call(`/api/coordination/runs/${rootId}`, {
    method: 'PATCH',
    body: JSON.stringify({
      meta: {
        ...(runRes.body.run['meta'] as Record<string, unknown>),
        phase: 'verify',
        note: 'still pinned',
      },
    }),
  });
  assert.equal(patchAfterDelete.status, 200, JSON.stringify(patchAfterDelete.body));

  // Switching recipes after a stale-idle closed run rolls over cleanly.
  const secondRecipe = await createRecipe(b, 'second-recipe', {
    phases: ['start', 'closed'],
    references: [],
  });
  assert.equal(secondRecipe.status, 200);
  const rollover = await b.call(
    `/api/sessions/${sessionId}/prompt`,
    post({ text: 'Switch to @recipe:second-recipe', references: [recipeReference('second-recipe')] }),
  );
  assert.equal(rollover.status, 202, JSON.stringify(rollover.body));
  const rolledRun = await b.call<{ rootId: string; run: Record<string, unknown> }>(
    `/api/coordination/sessions/${sessionId}/run`,
  );
  assert.notEqual(rolledRun.body.rootId, rootId);
  assert.equal(rolledRun.body.run['kind'], 'second-recipe');
  const oldRun = await b.call<{ run: Record<string, unknown> }>(`/api/coordination/runs/${rootId}`);
  assert.notEqual(oldRun.body.run['state'], 'active', 'superseded run is closed');
});

test('queued prompts promote plugin grants on turn.started while turn completion clears turn grants', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-grant-queue-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const stateDir = join(dir, 'state');
  const homeDir = join(dir, 'home');
  const cwd = join(dir, 'workspace');
  await mkdir(homeDir, { recursive: true });
  await mkdir(cwd, { recursive: true });
  const gated = gatedAdapter('gated-events');
  const server = await startServer({
    port: 0,
    stateDir,
    cwd,
    homeDir,
    noAuth: true,
    quiet: true,
    wrappers: { adapters: [gated.adapter], adapterSpecs: [] },
    pluginSources: [{ type: 'workspace', dir: FIXTURE_DIR }],
  });
  const b = makeBooted(server, stateDir);
  t.after(() => b.dispose());
  try {
    const sessionRes = await createTestSession(b, {
      adapterId: 'gated-events',
      cwd,
      onNoAnswer: 'deny',
    });
    assert.equal(sessionRes.status, 201);
    const sessionId = (sessionRes.body as Record<string, unknown>)['id'] as string;

    const started = await b.call(
      `/api/sessions/${sessionId}/prompt`,
      post({
        text: 'Check @plugin:example-home-camera',
        references: [
          pluginReference({
            data: {
              pluginId: 'example-home-camera',
              scope: 'turn',
              mode: 'read-write',
              tools: ['status'],
            },
          }),
        ],
      }),
    );
    assert.equal(started.status, 202, JSON.stringify(started.body));
    await waitForProbe(() => (gated.turnCount() >= 1 ? true : undefined), 'first turn start');
    const activeStatus = await b.server.plugins.agentToolDispatcher.execute({
      plugin: 'example-home-camera',
      tool: 'status',
      args: {},
      sessionId,
      cwd,
    });
    assert.equal(activeStatus.ok, true);

    const queued = await b.call(
      `/api/sessions/${sessionId}/prompt`,
      post({
        text: 'Pause @plugin:example-home-camera',
        onBusy: 'queue',
        references: [
          pluginReference({
            id: 'ref_plugin_2',
            detail: 'Example Home Camera (pause)',
            data: {
              pluginId: 'example-home-camera',
              scope: 'turn',
              mode: 'read-write',
              tools: ['pause'],
            },
          }),
        ],
      }),
    );
    assert.equal(queued.status, 202, JSON.stringify(queued.body));
    assert.equal((queued.body as Record<string, unknown>)['queued'], true);

    // Queued grant is invisible while the first turn still runs.
    const queuedPause = await b.server.plugins.agentToolDispatcher.execute({
      plugin: 'example-home-camera',
      tool: 'pause',
      args: {},
      sessionId,
      cwd,
    });
    assert.equal(queuedPause.ok, false);
    if (!queuedPause.ok) assert.equal(queuedPause.error.code, 'PLUGIN_TOOL_NOT_AUTHORIZED');

    // First turn ends; runtime starts the queued turn and promotes its grant.
    gated.releaseNext();
    await waitForProbe(() => (gated.turnCount() >= 2 ? true : undefined), 'second turn start');
    await waitForProbe(async () => {
      const result = await b.server.plugins.agentToolDispatcher.execute({
        plugin: 'example-home-camera',
        tool: 'pause',
        args: {},
        sessionId,
        cwd,
      });
      return result.ok ? true : undefined;
    }, 'queued grant promotion');
    const staleStatus = await b.server.plugins.agentToolDispatcher.execute({
      plugin: 'example-home-camera',
      tool: 'status',
      args: {},
      sessionId,
      cwd,
    });
    assert.equal(staleStatus.ok, false);
    if (!staleStatus.ok) assert.equal(staleStatus.error.code, 'PLUGIN_TOOL_NOT_AUTHORIZED');

    gated.releaseNext();
    await waitForState(b, sessionId, ['idle', 'done']);
    await waitForProbe(async () => {
      const result = await b.server.plugins.agentToolDispatcher.execute({
        plugin: 'example-home-camera',
        tool: 'pause',
        args: {},
        sessionId,
        cwd,
      });
      return result.ok === false ? true : undefined;
    }, 'turn-end grant clear');

    // Plugin disable + reload evict grants across all sessions.
    b.server.plugins.agentToolDispatcher.grantStore.stageTurn(sessionId, [
      { pluginId: 'example-home-camera', tools: ['status'], mode: 'read-write' },
    ]);
    const disabled = await b.call('/api/plugins/example-home-camera/disable', post({}));
    assert.equal(disabled.status, 200, JSON.stringify(disabled.body));
    const enabled = await b.call('/api/plugins/example-home-camera/enable', post({}));
    assert.equal(enabled.status, 200, JSON.stringify(enabled.body));
    const afterDisable = await b.server.plugins.agentToolDispatcher.execute({
      plugin: 'example-home-camera',
      tool: 'status',
      args: {},
      sessionId,
      cwd,
    });
    assert.equal(afterDisable.ok, false);
    if (!afterDisable.ok) assert.equal(afterDisable.error.code, 'PLUGIN_NOT_MENTIONED');

    b.server.plugins.agentToolDispatcher.grantStore.stageTurn(sessionId, [
      { pluginId: 'example-home-camera', tools: ['status'], mode: 'read-write' },
    ]);
    const reloaded = await b.call('/api/plugins/example-home-camera/reload', post({}));
    assert.equal(reloaded.status, 200, JSON.stringify(reloaded.body));
    const afterReload = await b.server.plugins.agentToolDispatcher.execute({
      plugin: 'example-home-camera',
      tool: 'status',
      args: {},
      sessionId,
      cwd,
    });
    assert.equal(afterReload.ok, false);
    if (!afterReload.ok) assert.equal(afterReload.error.code, 'PLUGIN_NOT_MENTIONED');
  } finally {
    // Ensure any blocked synthetic turn drains before server shutdown.
    gated.releaseNext();
    await server.close();
  }
});
