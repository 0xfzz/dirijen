/**
 * Server mention-block compilation tests: pure template injection, origin
 * coordinator env bootstrap only (never spawn/attach), metadata persistence,
 * root isolation, draft option preservation, and removed spawn/attach routes.
 */

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { boot, createTestSession, post, waitForState } from './helpers.ts';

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

function sessionReference(overrides: Record<string, unknown> = {}) {
  return {
    id: 'm_2',
    kind: 'agent-session',
    name: 'Design review',
    detail: 'Design review (session ses_peer)',
    token: '@agent:Design-review',
    path: 'ses_peer',
    serialized: 'Design review',
    sessionId: 'ses_peer',
    adapterId: 'adapter-b',
    agentOptions: { role: 'peer', name: 'design-review', autoSettle: 'explicit_only' },
    ...overrides,
  };
}

test('prompt mention compilation injects the template block, persists intent metadata, and never spawns/attaches', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-mentions-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const b = await boot();
  t.after(() => b.dispose());

  const captured: Array<{ text: string; opts: Record<string, unknown> }> = [];
  const originalPrompt = b.server.dirijen.sessions.prompt.bind(b.server.dirijen.sessions);
  b.server.dirijen.sessions.prompt = (async (id: string, text: string, opts?: Record<string, unknown>) => {
    captured.push({ text, opts: opts ?? {} });
    return originalPrompt(id, text, opts as never);
  }) as typeof b.server.dirijen.sessions.prompt;

  const coordinationHookCalls: string[] = [];
  b.server.plugins.hooks.use('coord.beforeSpawn', async (payload, next) => {
    coordinationHookCalls.push('beforeSpawn');
    return next(payload);
  });
  b.server.plugins.hooks.use('coord.afterSpawn', async (payload, next) => {
    coordinationHookCalls.push('afterSpawn');
    return next(payload);
  });
  b.server.plugins.hooks.use('coord.beforeMessage', async (payload, next) => {
    coordinationHookCalls.push('beforeMessage');
    return next(payload);
  });

  const sessionRes = await createTestSession(b, { cwd: dir });
  assert.equal(sessionRes.status, 201);
  const sessionId = sessionRes.body.id as string;

  const promptRes = await b.call(
    `/api/sessions/${sessionId}/prompt`,
    post({
      text: 'can you make a prd and handoff into @spawn:backend-coder then tell the agent to execute it',
      references: [profileReference(), sessionReference()],
    }),
  );
  assert.equal(promptRes.status, 202, JSON.stringify(promptRes.body));
  assert.equal(captured.length, 1);
  const call = captured[0] as { text: string; opts: Record<string, unknown> };
  assert.equal(call.text, 'can you make a prd and handoff into backend then tell the agent to execute it');
  assert.doesNotMatch(call.text, /@spawn:|<dirijen_coordination_mentions>/);
  const referencedContext = String(call.opts['referencedContext'] ?? '');
  assert.match(
    referencedContext,
    /^<dirijen_coordination_mentions note="Delegation mentions from the user\./,
  );
  assert.match(
    referencedContext,
    /<mention kind="spawn" ref="m_1" profile="backend-coder" adapter="adapter-a" model="coder-model" cost="standard" role="Implementer" name="backend" workspace="shared" effort="high" \/>/,
  );
  assert.match(
    referencedContext,
    /<mention kind="attach" ref="m_2" session="ses_peer" adapter="adapter-b" role="peer" name="design-review" auto-settle="explicit_only" \/>/,
  );
  assert.ok(
    !referencedContext.includes('<dirijen_referenced_context'),
    'targets never leak into referenced_context',
  );
  assert.deepEqual(coordinationHookCalls, [], 'no spawn/attach/message hooks fired in the prompt route');

  await waitForState(b, sessionId, ['done', 'idle']);
  const messagesRes = await b.call(`/api/sessions/${sessionId}/messages`);
  assert.equal(messagesRes.status, 200);
  const userMessage = (messagesRes.body as Array<Record<string, unknown>>).find(
    (message) => message['role'] === 'user',
  );
  assert.ok(userMessage !== undefined);
  const targets = userMessage['coordinationTargets'] as Array<Record<string, unknown>>;
  assert.equal(targets?.length, 2);
  assert.equal(targets[0]?.['kind'], 'agent-profile');
  assert.equal(targets[0]?.['profileId'], 'backend-coder');
  assert.equal(targets[0]?.['name'], 'backend');
  assert.equal(targets[0]?.['workspaceMode'], 'shared');
  assert.equal(targets[0]?.['role'], 'Implementer');
  assert.equal('participantId' in (targets[0] ?? {}), false);
  assert.equal(targets[1]?.['sessionId'], 'ses_peer');
  assert.equal(targets[1]?.['agentOptions'] !== undefined, true);

  const runRes = await b.call(`/api/coordination/sessions/${sessionId}/run`);
  assert.equal(runRes.status, 200);
  assert.equal(typeof runRes.body.rootId, 'string');
  assert.equal(runRes.body.selfParticipant?.role, 'coordinator');
  assert.equal(runRes.body.selfParticipant?.sessionId, sessionId);
  assert.equal(
    runRes.body.participants.length,
    1,
    'prompt route bootstraps only the origin coordinator, never mention targets',
  );
  assert.equal(
    runRes.body.participants.some(
      (participant: Record<string, unknown>) => participant['profileId'] === 'backend-coder',
    ),
    false,
  );

  // Spawn/attach UI endpoints are not exposed.
  const spawnRes = await b.call(
    '/api/coordination/spawn',
    post({ originSessionId: sessionId, profileId: 'backend-coder' }),
  );
  assert.equal(spawnRes.status, 404);
  const attachRes = await b.call('/api/coordination/attach', post({ sessionId: 'ses_peer' }));
  assert.equal(attachRes.status, 404);
});

test('mention-only prompts use synthetic text, malformed shapes are rejected without a turn, and roots are isolated', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-mentions-iso-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const b = await boot();
  t.after(() => b.dispose());

  const captured: Array<{ sessionId: string; text: string; opts: Record<string, unknown> }> = [];
  const originalPrompt = b.server.dirijen.sessions.prompt.bind(b.server.dirijen.sessions);
  b.server.dirijen.sessions.prompt = (async (id: string, text: string, opts?: Record<string, unknown>) => {
    captured.push({ sessionId: id, text, opts: opts ?? {} });
    return originalPrompt(id, text, opts as never);
  }) as typeof b.server.dirijen.sessions.prompt;

  const first = (await createTestSession(b, { cwd: dir })).body.id as string;
  const second = (await createTestSession(b, { cwd: dir })).body.id as string;

  const syntheticRes = await b.call(
    `/api/sessions/${first}/prompt`,
    post({ text: '@spawn:backend-coder', references: [profileReference()] }),
  );
  assert.equal(syntheticRes.status, 202);
  assert.equal(captured.at(-1)?.text, 'See delegation mentions.');
  await waitForState(b, first, ['done', 'idle']);
  const messages = (await b.call(`/api/sessions/${first}/messages`)).body as Array<Record<string, unknown>>;
  const user = messages.find((message) => message['role'] === 'user');
  assert.equal(user?.['syntheticText'], true);

  // Malformed option shape -> 400 before starting a turn.
  const beforeCount = captured.length;
  const malformed = await b.call(
    `/api/sessions/${second}/prompt`,
    post({
      text: 'delegate @spawn:backend-coder',
      references: [
        profileReference({
          agentOptions: { workspaceMode: 'teleport' },
        }),
      ],
    }),
  );
  assert.equal(malformed.status, 400);
  assert.equal(malformed.body?.error?.code, 'INVALID_BODY');
  assert.equal(captured.length, beforeCount);

  // Second origin in same cwd gets its own root.
  const secondPrompt = await b.call(
    `/api/sessions/${second}/prompt`,
    post({ text: 'handoff @spawn:backend-coder', references: [profileReference()] }),
  );
  assert.equal(secondPrompt.status, 202);
  const runFirst = (await b.call(`/api/coordination/sessions/${first}/run`)).body as Record<string, unknown>;
  const runSecond = (await b.call(`/api/coordination/sessions/${second}/run`)).body as Record<
    string,
    unknown
  >;
  assert.equal(typeof runFirst['rootId'], 'string');
  assert.equal(typeof runSecond['rootId'], 'string');
  assert.notEqual(runFirst['rootId'], runSecond['rootId']);

  // A recall/file-only prompt does not bootstrap an origin run.
  const third = (await createTestSession(b, { cwd: dir })).body.id as string;
  const recallOnly = await b.call(`/api/sessions/${third}/prompt`, post({ text: 'plain prompt' }));
  assert.equal(recallOnly.status, 202);
  const runThird = (await b.call(`/api/coordination/sessions/${third}/run`)).body as Record<string, unknown>;
  assert.equal(runThird['rootId'], null);
});

test('draft save preserves delegation reference options', async (t) => {
  const b = await boot();
  t.after(() => b.dispose());
  const sessionId = (await createTestSession(b)).body.id as string;
  const references = [profileReference(), sessionReference()];
  const saved = await b.call(`/api/sessions/${sessionId}/draft`, {
    method: 'PUT',
    body: JSON.stringify({ text: 'handoff @spawn:backend-coder @agent:Design-review', references }),
  });
  assert.equal(saved.status, 200);
  const draft = await b.call(`/api/sessions/${sessionId}/draft`);
  assert.equal(draft.status, 200);
  assert.equal(draft.body.references.length, 2);
  assert.deepEqual(draft.body.references[0].agentOptions, references[0]?.agentOptions);
  assert.deepEqual(draft.body.references[1].agentOptions, references[1]?.agentOptions);
});
