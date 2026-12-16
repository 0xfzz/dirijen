/**
 * Route tests for session search/recall and the messages snapshot:
 * a fake Dirijen (interface B) behind the real wire app, asserting the
 * interface-C shapes, hook seams, workspace filtering, and that the fake
 * metadata cache serves repeat creates without a second `prepare` scan.
 */

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createServerHookPipeline } from '@dirijen/web-sdk/server';
import { HttpError } from '../src/server/http.ts';
import { createWireApp } from '../src/server/wire.ts';

type AnyRecord = Record<string, unknown> & { id: string };

function makeSession(overrides: Partial<AnyRecord> = {}): AnyRecord {
  return {
    id: 'ses_source',
    adapterId: 'adapter-a',
    cwd: '/workspace/repo',
    title: 'Source title',
    state: 'idle',
    nativeId: null,
    parentSessionId: null,
    forkFrom: null,
    commands: [],
    availableModes: [],
    availableEfforts: [],
    pendingAttention: [],
    generation: 1,
    preAuthorize: null,
    onNoAnswer: 'deny',
    createdAt: 0,
    updatedAt: 0,
    lastSeq: 0,
    ...overrides,
  };
}

interface FakeHarness {
  app: ReturnType<typeof createWireApp>['app'];
  dispose: () => void;
  calls: {
    prepare: Array<{ id: string; warmup?: boolean }>;
    search: Array<Record<string, unknown>>;
    recall: Array<{ id: string; opts: Record<string, unknown> }>;
    create: Array<AnyRecord>;
    prompt: Array<{ id: string; text: string; opts: Record<string, unknown> }>;
    snapshot: Array<{ id: string; opts: Record<string, unknown> }>;
  };
  sessions: Map<string, AnyRecord>;
  workspaceMembers: string[];
}

function makeHarness(options: { withHooks?: boolean } = {}): FakeHarness {
  const sessions = new Map<string, AnyRecord>();
  sessions.set('ses_source', makeSession());
  const workspaceMembers = ['ses_source'];
  const calls: FakeHarness['calls'] = {
    prepare: [],
    search: [],
    recall: [],
    create: [],
    prompt: [],
    snapshot: [],
  };
  let createdCount = 0;

  const dirijen = {
    sessions: {
      async get(id: string): Promise<AnyRecord> {
        const session = sessions.get(id);
        if (!session) throw Object.assign(new Error(`no session ${id}`), { code: 'SESSION_NOT_FOUND' });
        return session;
      },
      async list(): Promise<AnyRecord[]> {
        return [...sessions.values()];
      },
      async create(init: AnyRecord): Promise<AnyRecord> {
        calls.create.push(init);
        createdCount += 1;
        const session = makeSession({
          id: `ses_new${createdCount}`,
          adapterId: String(init['adapterId']),
          cwd: String(init['cwd']),
          ...(typeof init['title'] === 'string' ? { title: init['title'] } : {}),
        });
        sessions.set(session.id, session);
        if (workspaceMembers.length > 0 && String(init['cwd']) !== '/workspace/repo') {
          workspaceMembers.push(session.id);
        }
        return session;
      },
      async prepare(id: string, opts?: { warmup?: boolean }): Promise<AnyRecord> {
        calls.prepare.push(opts?.warmup !== undefined ? { id, warmup: opts.warmup } : { id });
        const session = sessions.get(id);
        if (!session) throw Object.assign(new Error(`no session ${id}`), { code: 'SESSION_NOT_FOUND' });
        session['commands'] = [{ name: 'example' }];
        session['mcpStatus'] = [];
        return session;
      },
      async prompt(id: string, text: string, opts?: Record<string, unknown>): Promise<AnyRecord> {
        calls.prompt.push({ id, text, opts: opts ?? {} });
        return {
          id: 'turn_example',
          sessionId: id,
          prompt: text,
          startedAt: 0,
          completedAt: null,
          stopReason: null,
          text: '',
        };
      },
      async search(query: AnyRecord): Promise<Array<Record<string, unknown>>> {
        calls.search.push(query);
        return [
          {
            sessionId: 'ses_source',
            adapterId: 'adapter-a',
            title: 'Source title',
            cwd: '/workspace/repo',
            updatedAt: 10,
            nativeId: null,
            score: 2,
            snippets: [{ seq: 3, role: 'user', excerpt: 'needle in source' }],
          },
          {
            sessionId: 'ses_other',
            adapterId: 'adapter-a',
            title: 'Other title',
            cwd: '/workspace/repo',
            updatedAt: 9,
            nativeId: null,
            score: 1,
            snippets: [{ seq: 1, role: 'user', excerpt: 'needle in other' }],
          },
        ];
      },
      async recall(id: string, opts?: Record<string, unknown>): Promise<Record<string, unknown>> {
        calls.recall.push({ id, opts: opts ?? {} });
        if (!sessions.has(id)) {
          throw Object.assign(new Error(`no session ${id}`), { code: 'SESSION_NOT_FOUND' });
        }
        return {
          sessionId: id,
          title: 'Source title',
          adapterId: 'adapter-a',
          cwd: '/workspace/repo',
          updatedAt: 10,
          markdown: '# Recall digest',
          chars: 15,
          truncated: false,
        };
      },
      async snapshot(id: string, opts?: Record<string, unknown>): Promise<Record<string, unknown>> {
        calls.snapshot.push({ id, opts: opts ?? {} });
        return {
          messages: [{ id: 'm1', role: 'user', seq: 7, blocks: [{ type: 'text', text: 'hello' }] }],
          headSeq: 42,
        };
      },
      async messages(): Promise<AnyRecord[]> {
        throw new Error('sessions.messages must not be called by GET messages');
      },
    },
    events: {
      subscribe(): AsyncIterable<never> {
        return (async function* () {})();
      },
      async history(): Promise<never[]> {
        throw new Error('events.history must not be called by GET messages');
      },
      async lastSeq(): Promise<number> {
        return 42;
      },
    },
    adapters: {
      async commands(): Promise<never[]> {
        return [];
      },
      async mcpServers(): Promise<never[]> {
        return [];
      },
      async get(): Promise<never> {
        throw Object.assign(new Error('no adapter'), { code: 'ADAPTER_NOT_FOUND' });
      },
      async list(): Promise<never[]> {
        return [];
      },
    },
  };

  const decorateSession = (session: AnyRecord): AnyRecord => ({
    ...session,
    workspaceId: 'ws_test',
    seen: false,
  });
  const clientState = {
    getWorkspace: (id: string): AnyRecord => {
      if (id !== 'ws_test') throw new HttpError(404, 'WORKSPACE_NOT_FOUND', `no workspace '${id}'`);
      return { id, name: 'Test workspace', createdAt: 0 };
    },
    sessionIdsInWorkspace: (id: string): string[] => (id === 'ws_test' ? [...workspaceMembers] : []),
    decorateSession,
    onSessionCreated: async (session: AnyRecord): Promise<AnyRecord> => decorateSession(session),
    onResumed: async (session: AnyRecord): Promise<AnyRecord> => decorateSession(session),
    listSessions: (list: AnyRecord[]): AnyRecord[] => list.map(decorateSession),
    decorateMessages: (_id: string, messages: AnyRecord[]): AnyRecord[] => [...messages],
    onPromptSubmitted: async (): Promise<void> => {},
    preparePromptAttachments: () => ({ cancel: () => {}, bindSeq: async () => {} }),
  };

  const hooks = options.withHooks ? createServerHookPipeline() : undefined;
  if (hooks) {
    hooks.use('sessions.beforeSearch', async (payload) => {
      const current = payload as { query: AnyRecord };
      if (current.query['q'] === 'blocked-term')
        return { cancel: true, reason: 'blocked by test hook' } as never;
      return { query: { ...current.query, q: 'rewritten-term' } } as never;
    });
    hooks.use('sessions.afterRecall', async (payload) => {
      const current = payload as { digest: AnyRecord };
      return { ...current, digest: { ...current.digest, markdown: 'hooked digest' } } as never;
    });
  }

  const { app, dispose } = createWireApp({
    dirijen: dirijen as never,
    clientState: clientState as never,
    version: 'test',
    ...(hooks !== undefined ? { hooks } : {}),
  });
  return { app, dispose, calls, sessions, workspaceMembers };
}

const post = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

test('GET messages uses one snapshot call and reports x-dirijen-seq from headSeq', async (t) => {
  const harness = makeHarness();
  t.after(() => harness.dispose());

  const res = await harness.app.request('/api/sessions/ses_source/messages?limit=5&afterSeq=2');
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('x-dirijen-seq'), '42');
  const body = (await res.json()) as Array<Record<string, unknown>>;
  assert.equal(body[0]?.['seq'], 7);
  assert.deepEqual(harness.calls.snapshot, [{ id: 'ses_source', opts: { limit: 5, afterSeq: 2 } }]);
});

test('session search filters by workspace, pushes a single cwd down, and runs hooks', async (t) => {
  const harness = makeHarness({ withHooks: true });
  t.after(() => harness.dispose());

  const res = await harness.app.request(
    '/api/sessions/search?q=needle&workspaceId=ws_test&adapterId=adapter-a',
  );
  assert.equal(res.status, 200);
  const hits = (await res.json()) as Array<{ sessionId: string }>;
  assert.deepEqual(
    hits.map((hit) => hit.sessionId),
    ['ses_source'],
    'workspace membership filters the other hit out',
  );
  assert.deepEqual(harness.calls.search, [
    { q: 'rewritten-term', adapterId: 'adapter-a', cwd: '/workspace/repo' },
  ]);

  const blocked = await harness.app.request('/api/sessions/search?q=blocked-term');
  assert.equal(blocked.status, 400);
  const blockedBody = (await blocked.json()) as { error: { message: string } };
  assert.match(blockedBody.error.message, /blocked by test hook/);

  const missing = await harness.app.request('/api/sessions/search');
  assert.equal(missing.status, 400);
});

test('session recall maps q to query, parses numbers, and runs the after hook', async (t) => {
  const harness = makeHarness({ withHooks: true });
  t.after(() => harness.dispose());

  const res = await harness.app.request('/api/sessions/ses_source/recall?q=needle&maxChars=6000&lastTurns=3');
  assert.equal(res.status, 200);
  const digest = (await res.json()) as { markdown: string };
  assert.equal(digest.markdown, 'hooked digest');
  assert.deepEqual(harness.calls.recall, [
    { id: 'ses_source', opts: { query: 'needle', maxChars: 6000, lastTurns: 3 } },
  ]);
});

test('prompt session references prepend a recall digest and strip token lines', async (t) => {
  const harness = makeHarness();
  t.after(() => harness.dispose());

  const res = await harness.app.request(
    '/api/sessions/ses_source/prompt',
    post({
      text: 'Continue Fix auth bug\n\n@session:Fix-auth-bug',
      references: [
        {
          kind: 'session',
          token: '@session:Fix-auth-bug',
          serialized: '@session:Fix-auth-bug',
          sessionId: 'ses_source',
          adapterId: 'adapter-a',
        },
        { kind: 'session', token: '@session:Stale', serialized: '@session:Stale', sessionId: 'ses_missing' },
        { kind: 'file', token: '@app.ts', serialized: 'app.ts' },
      ],
    }),
  );
  assert.equal(res.status, 202);
  assert.equal(harness.calls.prompt.length, 1);
  const sentText = harness.calls.prompt[0]?.text ?? '';
  assert.match(sentText, /^\[Referenced session ses_source \(adapter-a\)\]\n# Recall digest\n\nContinue/);
  assert.ok(!sentText.includes('@session:Fix-auth-bug'), 'standalone token lines are stripped');
  assert.ok(!sentText.includes('ses_missing'), 'stale mentions contribute no digest block');
  assert.deepEqual(
    harness.calls.recall.map((entry) => entry.id),
    ['ses_source', 'ses_missing'],
  );
});

test('repeat session creates reuse cached metadata instead of re-preparing', async (t) => {
  const harness = makeHarness();
  t.after(() => harness.dispose());
  const cwd = await mkdtemp(join(tmpdir(), 'dirijen-metadata-'));
  t.after(async () => {
    await rm(cwd, { recursive: true, force: true });
  });

  const first = await harness.app.request(
    '/api/sessions',
    post({ adapterId: 'adapter-a', cwd, workspaceId: 'ws_test' }),
  );
  assert.equal(first.status, 201);
  const second = await harness.app.request(
    '/api/sessions',
    post({ adapterId: 'adapter-a', cwd, workspaceId: 'ws_test' }),
  );
  assert.equal(second.status, 201);
  const secondBody = (await second.json()) as { commands: Array<{ name: string }> };
  assert.deepEqual(secondBody.commands, [{ name: 'example' }]);

  const awaitedPrepares = harness.calls.prepare.filter((entry) => entry.warmup !== true);
  assert.equal(awaitedPrepares.length, 1, 'the second create is served from the metadata cache');
});
