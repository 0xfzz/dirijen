/**
 * The delegation routes against a real server: a task sent to an existing chat,
 * followed to its result, and handed to the source chat's next prompt.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PromptOpts } from '@dirijen/protocol';
import type { DelegationDto } from '@dirijen/web-sdk';
import type { HookPayloadFor } from '@dirijen/web-sdk/server';
import { demoSpec } from './fixtures/spec.ts';
import { type Booted, boot, createTestSession, post } from './helpers.ts';

async function chat(b: Booted): Promise<string> {
  const created = await createTestSession(b);
  assert.equal(created.status, 201);
  return created.body.id;
}

async function settled(b: Booted, sessionId: string, id: string): Promise<DelegationDto> {
  for (let attempt = 0; attempt < 400; attempt += 1) {
    const listed = await b.call<{ delegations: DelegationDto[] }>(
      `/api/coordination/delegations?sessionId=${sessionId}`,
    );
    const found = listed.body.delegations.find((entry) => entry.id === id);
    if (found !== undefined && found.state !== 'submitted' && found.state !== 'working') return found;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('delegation never settled');
}

test('delegation routes: create, follow, report once, refuse, cancel', async (t) => {
  const b = await boot();
  t.after(() => b.dispose());
  const fired: string[] = [];
  for (const name of ['delegation.created', 'delegation.settled'] as const) {
    b.server.plugins.hooks.use<HookPayloadFor<typeof name>>(name, async (payload, next) => {
      fired.push(`${name}:${payload.delegation.state}`);
      return next(payload);
    });
  }
  const prompted: (PromptOpts | undefined)[] = [];
  const sessions = b.server.dirijen.sessions;
  const prompt = sessions.prompt.bind(sessions);
  sessions.prompt = (id, input, opts) => {
    prompted.push(opts);
    return prompt(id, input, opts);
  };

  const source = await chat(b);
  const target = await chat(b);
  const body = {
    sourceSessionId: source,
    targetSessionId: target,
    brief: 'List any races in the refresh path.',
    clientRequestId: 'route-1',
  };
  const created = await b.call<{ delegation: DelegationDto }>('/api/coordination/delegations', post(body));
  assert.equal(created.status, 201);
  const repeat = await b.call<{ delegation: DelegationDto }>('/api/coordination/delegations', post(body));
  assert.equal(repeat.body.delegation.id, created.body.delegation.id);

  const done = await settled(b, source, created.body.delegation.id);
  assert.equal(done.state, 'completed');
  assert.ok((done.resultSummary ?? '') !== '');
  assert.deepEqual(fired, ['delegation.created:submitted', 'delegation.settled:completed']);

  // The receiving chat labels the brief by matching the turn on its user message.
  const received = await b.call<{ role: string; turnId?: string }[]>(`/api/sessions/${target}/messages`);
  assert.ok(received.body.some((message) => message.role === 'user' && message.turnId === done.turnId));

  const contextOf = async (): Promise<string> => {
    const sent = await b.call(`/api/sessions/${source}/prompt`, post({ text: 'what did it find?' }));
    assert.equal(sent.status, 202);
    const context = prompted.at(-1)?.referencedContext ?? '';
    for (let attempt = 0; attempt < 400; attempt += 1) {
      const session = await sessions.get(source);
      if (session.state === 'idle') break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    return context;
  };
  assert.match(await contextOf(), /<dirijen_delegation_results\b/);
  assert.doesNotMatch(await contextOf(), /dirijen_delegation_results/);

  const self = await b.call(
    '/api/coordination/delegations',
    post({ ...body, clientRequestId: 'x', targetSessionId: source }),
  );
  assert.equal(self.status, 400);
  const empty = await b.call(
    '/api/coordination/delegations',
    post({ ...body, clientRequestId: 'y', brief: ' ' }),
  );
  assert.equal(empty.status, 400);

  assert.equal((await b.call(`/api/sessions/${target}/archive`, post({ archived: true }))).status, 200);
  const archived = await b.call<{ delegation: DelegationDto }>(
    '/api/coordination/delegations',
    post({ ...body, clientRequestId: 'route-2' }),
  );
  assert.equal(archived.body.delegation.state, 'rejected');

  const canceled = await b.call<{ delegation: DelegationDto }>(
    `/api/coordination/delegations/${done.id}/cancel`,
    post({}),
  );
  assert.equal(canceled.body.delegation.state, 'completed', 'a finished task stays finished');
  assert.equal((await b.call('/api/coordination/delegations/dlg_missing/cancel', post({}))).status, 404);
});

interface ToolBridge {
  readonly url: string;
  readonly token: string;
}

/** What `dirijen mcp` would be started with in each chat: the bridge and that chat's token. */
function captureToolBridges(b: Booted): ReadonlyMap<string, ToolBridge> {
  const bridges = new Map<string, ToolBridge>();
  const agentSessions = b.server.plugins.agentSessions;
  const compose = agentSessions.mcpServers.bind(agentSessions);
  agentSessions.mcpServers = (context, core) => {
    for (const spec of core ?? []) {
      if (spec.transport !== 'stdio') continue;
      const env = new Map((spec.env ?? []).map((entry) => [entry.name, entry.value]));
      const url = env.get('DIRIJEN_MCP_BRIDGE_URL');
      const token = env.get('DIRIJEN_MCP_TOKEN');
      if (url !== undefined && token !== undefined) bridges.set(context.sessionId, { url, token });
    }
    return compose(context, core);
  };
  return bridges;
}

async function until<T>(what: string, look: () => Promise<T | undefined>): Promise<T> {
  for (let attempt = 0; attempt < 400; attempt += 1) {
    const found = await look();
    if (found !== undefined) return found;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`never ${what}`);
}

const named = (sessionId: string) => ({
  id: `agent-session:${sessionId}`,
  kind: 'agent-session',
  name: 'Helium',
  token: '@Helium',
  path: sessionId,
  sessionId,
  data: { handOver: true },
});

async function tasksOf(b: Booted, sessionId: string): Promise<DelegationDto[]> {
  const listed = await b.call<{ delegations: DelegationDto[] }>(
    `/api/coordination/delegations?sessionId=${sessionId}`,
  );
  return listed.body.delegations;
}

/** Prompt a chat, wait for its turn, and return the context the harness was given. */
function prompter(b: Booted) {
  const contexts: string[] = [];
  const sessions = b.server.dirijen.sessions;
  const prompt = sessions.prompt.bind(sessions);
  sessions.prompt = (id, input, opts) => {
    contexts.push(opts?.referencedContext ?? '');
    return prompt(id, input, opts);
  };
  return async (sessionId: string, body: Record<string, unknown>) => {
    const sent = await b.call(`/api/sessions/${sessionId}/prompt`, post(body));
    if (sent.status === 202) {
      await until('idle', async () => ((await sessions.get(sessionId)).state === 'idle' ? true : undefined));
    }
    if (process.env['SHOW'] !== undefined && sent.status !== 202) console.log(JSON.stringify(sent.body));
    return { status: sent.status, context: sent.status === 202 ? (contexts.at(-1) ?? '') : '' };
  };
}

const toolHarness = () => {
  const spec = demoSpec({ fast: true, noPermission: true });
  // The flag the harness takes its tool servers on; declaring it is what makes it MCP-capable.
  return { ...spec, launch: { ...spec.launch, mcpConfig: { flag: '--mcp-config', file: 'json' as const } } };
};

test('a named chat waits for this chat’s agent, which hands over through its own tool', async (t) => {
  const b = await boot({ spec: toolHarness() });
  t.after(() => b.dispose());
  const bridges = captureToolBridges(b);
  const send = prompter(b);
  const source = await chat(b);
  const target = await chat(b);

  const first = await send(source, {
    text: 'make a PRD, then hand it to @Helium',
    references: [named(target)],
  });
  assert.equal(first.status, 202);
  assert.match(first.context, /<dirijen_delegation_handover\b/);
  assert.ok(first.context.includes(target));
  const [waiting] = await tasksOf(b, source);
  assert.equal(waiting?.state, 'planned');
  assert.equal(waiting?.brief, '');
  assert.deepEqual((await b.call(`/api/sessions/${target}/messages`)).body, [], 'nothing is sent yet');

  // A later message, as in an interview, is told again; naming twice waits once.
  assert.match((await send(source, { text: 'use passkeys' })).context, /dirijen_delegation_handover/);
  await send(source, { text: 'and @Helium again', references: [named(target)] });
  assert.equal((await tasksOf(b, source)).length, 1);
  assert.equal((await send(source, { text: '/help' })).context.includes('handover'), false);

  const bridge = bridges.get(source);
  assert.ok(bridge, 'the source chat was given the dirijen tools');
  const tool = await fetch(`${bridge.url}/v1/agent`, {
    method: 'POST',
    headers: { authorization: `Bearer ${bridge.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ method: 'delegations.handover', params: { to: target, brief: 'PRD: login' } }),
  });
  assert.equal(((await tool.json()) as { ok: boolean }).ok, true);
  const done = await until('completed', async () =>
    (await tasksOf(b, source)).find((task) => task.state === 'completed'),
  );
  assert.equal(done.brief, 'PRD: login');
  const after = await send(source, { text: 'what did it say?' });
  assert.match(after.context, /dirijen_delegation_results/);
  assert.doesNotMatch(after.context, /dirijen_delegation_handover/);
});

test('a refused prompt leaves no chat waiting, and a chat without tools cannot name one', async (t) => {
  const b = await boot({ specs: [toolHarness(), demoSpec({ id: 'plain', fast: true, noPermission: true })] });
  t.after(() => b.dispose());
  const send = prompter(b);
  const source = await chat(b);
  const target = await chat(b);
  const plain = await createTestSession(b, { adapterId: 'plain' });
  assert.equal(plain.status, 201);

  const refused = await send(plain.body.id, { text: 'hand it over', references: [named(target)] });
  assert.equal(refused.status, 409);
  assert.deepEqual(await tasksOf(b, plain.body.id), []);

  const sessions = b.server.dirijen.sessions;
  const prompt = sessions.prompt;
  sessions.prompt = () => Promise.reject(new Error('the harness is gone'));
  const failed = await send(source, { text: 'hand it over', references: [named(target)] });
  assert.ok(failed.status >= 400);
  sessions.prompt = prompt;
  await until('the waiting task dropped', async () =>
    (await tasksOf(b, source)).every((task) => task.state === 'canceled') ? true : undefined,
  );
  assert.doesNotMatch((await send(source, { text: 'hello' })).context, /dirijen_delegation_handover/);
});
