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
    steer: Array<{ id: string; text: string; opts: Record<string, unknown> }>;
    snapshot: Array<{ id: string; opts: Record<string, unknown> }>;
    view: Array<{ id: string; opts: Record<string, unknown> }>;
    recallPreview: Array<{ id: string; opts: Record<string, unknown> }>;
    resolvePointer: Array<Record<string, unknown>>;
    rebuild: number;
    importNative: Array<{ adapterId: string; nativeId: string; init: AnyRecord }>;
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
    steer: [],
    snapshot: [],
    view: [],
    recallPreview: [],
    resolvePointer: [],
    rebuild: 0,
    importNative: [],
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
      async importNative(adapterId: string, nativeId: string, init: AnyRecord): Promise<AnyRecord> {
        calls.importNative.push({ adapterId, nativeId, init });
        const imported = makeSession({
          id: 'ses_imported_native',
          adapterId,
          nativeId,
          adopted: true,
          cwd: String(init['cwd']),
          ...(typeof init['title'] === 'string' ? { title: init['title'] } : {}),
          ...(typeof init['model'] === 'string' ? { model: init['model'] } : {}),
          ...(typeof init['permissionMode'] === 'string' ? { permissionMode: init['permissionMode'] } : {}),
          ...(typeof init['effort'] === 'string' ? { effort: init['effort'] } : {}),
        });
        sessions.set(imported.id, imported);
        return imported;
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
      async steer(id: string, text: string, opts?: Record<string, unknown>): Promise<void> {
        calls.steer.push({ id, text, opts: opts ?? {} });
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
      async view(id: string, opts?: Record<string, unknown>): Promise<Record<string, unknown>> {
        calls.view.push({ id, opts: opts ?? {} });
        return {
          sessionId: id,
          view: 'adaptive',
          source: 'dirijen-log',
          projectionHeadSeq: 9,
          markdown: '[user] (ses_source:L1-L3)\n  3: needle',
          lines: ['[user] (ses_source:L1-L3)', '  3: needle'],
          pointers: [{ sessionId: id, view: 'full', startLine: 3, endLine: 3, projectionHeadSeq: 9 }],
          totalLines: 20,
          tokens: 5,
          truncated: false,
        };
      },
      async recallPreview(id: string, opts?: Record<string, unknown>): Promise<Record<string, unknown>> {
        calls.recallPreview.push({ id, opts: opts ?? {} });
        return {
          query: String(opts?.['query'] ?? ''),
          candidates: [
            {
              sessionId: 'ses_source',
              adapterId: 'adapter-a',
              cwd: '/workspace/repo',
              updatedAt: 10,
              score: 1,
              reason: 'matched 1 term',
              snippets: [],
            },
          ],
          totalTokens: 20,
        };
      },
      async resolvePointer(pointer: Record<string, unknown>, opts?: Record<string, unknown>) {
        calls.resolvePointer.push({ pointer, opts });
        return {
          sessionId: String(pointer['sessionId']),
          source: 'dirijen-log',
          projectionHeadSeq: 9,
          currentHeadSeq: 9,
          startLine: Number(pointer['startLine']),
          endLine: Number(pointer['endLine']),
          lines: ['  3: needle'],
          markdown: '  3: needle',
          stale: false,
          truncated: false,
        };
      },
      async rebuildRecallIndex(): Promise<Record<string, unknown>> {
        calls.rebuild += 1;
        return { sessions: 1, chunks: 3, indexVersion: 2 };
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
  let recallConfig: Record<string, unknown> = { scope: 'cwd', maxTokens: 1200 };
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
    getRecallConfig: () => recallConfig,
    setRecallConfig: async (config: Record<string, unknown>) => {
      recallConfig = config;
      return config;
    },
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
    hooks.use('sessions.afterView', async (payload) => {
      const current = payload as { view: AnyRecord };
      return { ...current, view: { ...current.view, markdown: 'hooked view' } } as never;
    });
    hooks.use('recall.afterInject', async (payload) => {
      const current = payload as { preview: AnyRecord };
      return {
        ...current,
        preview: { ...current.preview, pinnedByHook: true },
      } as never;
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

test('prompt session references become explicit context refs and strip token lines', async (t) => {
  const harness = makeHarness();
  t.after(() => harness.dispose());

  const res = await harness.app.request(
    '/api/sessions/ses_source/prompt',
    post({
      text: 'Continue Fix auth bug\n\n@session:Fix-auth-bug',
      references: [
        {
          kind: 'session',
          name: 'Fix auth bug',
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
  const promptCall = harness.calls.prompt[0];
  assert.equal(promptCall?.text, 'Continue Fix auth bug');
  assert.ok(
    !(promptCall?.text ?? '').includes('@session:Fix-auth-bug'),
    'standalone token lines are stripped',
  );
  const context = promptCall?.opts['context'] as Array<Record<string, unknown>> | undefined;
  assert.deepEqual(
    context?.map((entry) => entry['sessionId']),
    ['ses_source', 'ses_missing'],
    'explicit session references ride textually clean as runtime context refs',
  );
  assert.equal(context?.[0]?.['query'], 'Continue Fix auth bug');
  assert.equal(context?.[0]?.['title'], 'Fix auth bug');
  assert.equal(context?.[0]?.['view'], undefined, 'view is left to the runtime heuristic');
  assert.equal(harness.calls.recall.length, 0, 'the route no longer performs a blocking digest recall');
});

test('inline session mention tokens are stripped cleanly from text and recall query', async (t) => {
  const harness = makeHarness();
  t.after(() => harness.dispose());

  const ref = {
    kind: 'session',
    name: 'Fix auth bug',
    token: '@session:Fix-auth-bug',
    serialized: '@session:Fix-auth-bug',
    sessionId: 'ses_source',
    adapterId: 'adapter-a',
  };
  const res = await harness.app.request(
    '/api/sessions/ses_source/prompt',
    post({
      text: 'Continue @session:Fix-auth-bug what is this',
      references: [ref],
    }),
  );
  assert.equal(res.status, 202);
  assert.equal(harness.calls.prompt[0]?.text, 'Continue what is this');
  assert.ok(!(harness.calls.prompt[0]?.text ?? '').includes('@session:'));
  const context = harness.calls.prompt[0]?.opts['context'] as Array<Record<string, unknown>> | undefined;
  assert.equal(context?.[0]?.['query'], 'Continue what is this');
  assert.ok(!String(context?.[0]?.['query'] ?? '').includes('@session:'));

  // Exact token matches bounded by line start/end or whitespace only; embedded text stays.
  const embedded = await harness.app.request(
    '/api/sessions/ses_source/prompt',
    post({
      text: 'See prefix@session:Fix-auth-bug and @session:Fix-auth-bug suffix',
      references: [ref],
    }),
  );
  assert.equal(embedded.status, 202);
  assert.equal(harness.calls.prompt[1]?.text, 'See prefix@session:Fix-auth-bug and suffix');
});

test('prompt onBusy steer and direct steer route forward session context and recall options', async (t) => {
  const harness = makeHarness();
  t.after(() => harness.dispose());

  const sessionRef = {
    kind: 'session',
    name: 'Fix auth bug',
    token: '@session:Fix-auth-bug',
    serialized: '@session:Fix-auth-bug',
    sessionId: 'ses_source',
    adapterId: 'adapter-a',
  };

  const promptRes = await harness.app.request(
    '/api/sessions/ses_source/prompt',
    post({
      text: 'Steer about Fix auth bug\n\n@session:Fix-auth-bug',
      onBusy: 'steer',
      recall: { scope: 'all', maxTokens: 900 },
      references: [sessionRef],
    }),
  );
  assert.equal(promptRes.status, 202);
  const promptCall = harness.calls.prompt[0];
  assert.equal(promptCall?.opts['onBusy'], 'steer');
  assert.equal(promptCall?.text, 'Steer about Fix auth bug');
  assert.deepEqual(promptCall?.opts['context'], [
    {
      sessionId: 'ses_source',
      query: 'Steer about Fix auth bug',
      title: 'Fix auth bug',
      adapterId: 'adapter-a',
    },
  ]);
  assert.deepEqual(promptCall?.opts['recall'], { scope: 'all', maxTokens: 900 });

  const steerRes = await harness.app.request(
    '/api/sessions/ses_source/steer',
    post({
      text: 'Steer about Fix auth bug\n\n@session:Fix-auth-bug',
      clientRequestId: 'req_steer',
      recall: { maxTokens: 500 },
      references: [sessionRef],
    }),
  );
  assert.equal(steerRes.status, 202);
  const steerCall = harness.calls.steer[0];
  assert.equal(steerCall?.text, 'Steer about Fix auth bug');
  assert.deepEqual(steerCall?.opts, {
    clientRequestId: 'req_steer',
    context: [
      {
        sessionId: 'ses_source',
        query: 'Steer about Fix auth bug',
        title: 'Fix auth bug',
        adapterId: 'adapter-a',
      },
    ],
    recall: { maxTokens: 500 },
  });
});

test('resume-native forwards optional model, permissionMode, and effort launch facts', async (t) => {
  const harness = makeHarness();
  t.after(() => harness.dispose());
  const cwd = await mkdtemp(join(tmpdir(), 'dirijen-resume-native-'));
  t.after(async () => {
    await rm(cwd, { recursive: true, force: true });
  });

  const res = await harness.app.request(
    '/api/sessions/resume-native',
    post({
      adapterId: 'adapter-a',
      nativeId: 'nat-9',
      cwd,
      workspaceId: 'ws_test',
      title: 'Resumed',
      model: 'm2',
      permissionMode: 'ask',
      effort: 'high',
    }),
  );
  assert.equal(res.status, 201);
  assert.deepEqual(harness.calls.importNative, [
    {
      adapterId: 'adapter-a',
      nativeId: 'nat-9',
      init: {
        cwd,
        title: 'Resumed',
        model: 'm2',
        permissionMode: 'ask',
        effort: 'high',
      },
    },
  ]);
  const body = (await res.json()) as Record<string, unknown>;
  assert.equal(body['model'], 'm2');
  assert.equal(body['permissionMode'], 'ask');
  assert.equal(body['effort'], 'high');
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

test('recall v2 routes — view, preview, pointer, config, rebuild and hooks', async (t) => {
  const harness = makeHarness({ withHooks: true });
  t.after(() => harness.dispose());

  const view = await harness.app.request(
    '/api/sessions/ses_source/view?view=adaptive&grep=needle&lines=1-5&maxTokens=80',
  );
  assert.equal(view.status, 200);
  const viewBody = (await view.json()) as { markdown: string };
  assert.equal(viewBody.markdown, 'hooked view');
  assert.deepEqual(harness.calls.view, [
    {
      id: 'ses_source',
      opts: { view: 'adaptive', grep: 'needle', lines: { start: 1, end: 5 }, maxTokens: 80 },
    },
  ]);

  const paged = await harness.app.request(
    '/api/sessions/ses_source/view?view=full&lines=2-4&contextLines=1&cursor=chunk%3A2',
  );
  assert.equal(paged.status, 200);
  assert.deepEqual(harness.calls.view[1], {
    id: 'ses_source',
    opts: { view: 'full', lines: { start: 2, end: 4 }, contextLines: 1, cursor: 'chunk:2' },
  });
  const badContext = await harness.app.request('/api/sessions/ses_source/view?view=full&contextLines=-1');
  assert.equal(badContext.status, 400);

  const preview = await harness.app.request(
    '/api/sessions/ses_source/recall/preview',
    post({ text: 'auth token refresh', scope: 'cwd', maxSessions: 2, maxTokens: 400 }),
  );
  assert.equal(preview.status, 200);
  const previewBody = (await preview.json()) as { pinnedByHook?: boolean; query: string };
  assert.equal(previewBody.pinnedByHook, true);
  assert.equal(previewBody.query, 'auth token refresh');
  assert.deepEqual(harness.calls.recallPreview, [
    { id: 'ses_source', opts: { query: 'auth token refresh', scope: 'cwd', maxSessions: 2, maxTokens: 400 } },
  ]);

  const pointer = await harness.app.request(
    '/api/sessions/ses_source/pointer',
    post({ startLine: 3, endLine: 4, projectionHeadSeq: 9 }),
  );
  assert.equal(pointer.status, 200);
  const pointerBody = (await pointer.json()) as { stale: boolean };
  assert.equal(pointerBody.stale, false);
  assert.equal(harness.calls.resolvePointer.length, 1);

  const configGet = await harness.app.request('/api/recall/config');
  assert.equal(configGet.status, 200);
  const configBody = (await configGet.json()) as { scope: string; mode?: string };
  assert.equal(configBody.scope, 'cwd');
  assert.equal(configBody.mode, undefined, 'recall mode is gone');

  const configPut = await harness.app.request('/api/recall/config', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ scope: 'all', maxSessions: 3, maxTokens: 900 }),
  });
  assert.equal(configPut.status, 200);
  const configSaved = (await configPut.json()) as { scope: string; mode?: string };
  assert.equal(configSaved.scope, 'all');
  assert.equal(configSaved.mode, undefined);

  const rebuilt = await harness.app.request('/api/recall/rebuild', post({}));
  assert.equal(rebuilt.status, 200);
  assert.equal(((await rebuilt.json()) as { chunks: number }).chunks, 3);
  assert.equal(harness.calls.rebuild, 1);
});

test('prompt recall override reaches PromptOpts; invalid view lines fail cleanly', async (t) => {
  const harness = makeHarness();
  t.after(() => harness.dispose());

  const prompted = await harness.app.request(
    '/api/sessions/ses_source/prompt',
    post({ text: 'continue auth', recall: { maxSessions: 1, maxTokens: 800 } }),
  );
  assert.equal(prompted.status, 202);
  assert.deepEqual(harness.calls.prompt[0]?.opts['recall'], { maxSessions: 1, maxTokens: 800 });

  const legacyMode = await harness.app.request(
    '/api/sessions/ses_source/prompt',
    post({ text: 'continue auth', recall: 'off' }),
  );
  assert.equal(legacyMode.status, 400, 'string recall modes are no longer accepted');

  const badLines = await harness.app.request('/api/sessions/ses_source/view?lines=oops');
  assert.equal(badLines.status, 400);
});

test('session search surfaces un-imported native sessions and prompt submit imports them for recall', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-web-native-mention-'));
  const nativeCalls: Array<{ adapterId: string; cwd?: string }> = [];
  const importCalls: Array<{ adapterId: string; nativeId: string; init: Record<string, unknown> }> = [];
  const promptCalls: Array<{ id: string; text: string; opts: Record<string, unknown> }> = [];
  const sessions = new Map<string, AnyRecord>([
    ['ses_active', makeSession({ id: 'ses_active', adapterId: 'agy', cwd: dir, title: 'Fresh' })],
  ]);

  const dirijen = {
    events: {
      subscribe(): AsyncIterable<never> {
        return (async function* () {})();
      },
      async history(): Promise<never[]> {
        return [];
      },
      async lastSeq(): Promise<number> {
        return 0;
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
      async list() {
        return [
          {
            id: 'opencode',
            name: 'OpenCode',
            capabilities: { resume: true },
            session: { importable: true },
          },
        ];
      },
      async listNative(adapterId: string, opts?: { cwd?: string }) {
        nativeCalls.push({ adapterId, ...(opts?.cwd ? { cwd: opts.cwd } : {}) });
        return [
          {
            nativeId: 'oc_native_1',
            title: 'Optimization plan execution',
            cwd: dir,
            updatedAt: 500,
          },
        ];
      },
    },
    sessions: {
      async get(id: string) {
        const s = sessions.get(id);
        if (!s) throw Object.assign(new Error(`no ${id}`), { code: 'SESSION_NOT_FOUND' });
        return s;
      },
      async list() {
        return [...sessions.values()];
      },
      async search() {
        return [];
      },
      async importNative(adapterId: string, nativeId: string, init: Record<string, unknown>) {
        importCalls.push({ adapterId, nativeId, init });
        const imported = makeSession({
          id: 'ses_imported_1',
          adapterId,
          nativeId,
          adopted: true,
          cwd: String(init['cwd']),
          ...(typeof init['title'] === 'string' ? { title: init['title'] } : {}),
        });
        sessions.set(imported.id, imported);
        return imported;
      },
      async prompt(id: string, text: string, opts?: Record<string, unknown>) {
        promptCalls.push({ id, text, opts: opts ?? {} });
        return {
          id: 'turn_1',
          sessionId: id,
          prompt: text,
          startedAt: 0,
          completedAt: null,
          stopReason: null,
          text: '',
        };
      },
    },
  };

  const decorateSession = (session: AnyRecord): AnyRecord => ({
    ...session,
    workspaceId: 'ws_test',
    seen: false,
  });
  const clientState = {
    getWorkspace: (id: string): AnyRecord => ({ id, name: 'Test workspace', createdAt: 0 }),
    sessionIdsInWorkspace: (): string[] => [...sessions.keys()],
    decorateSession,
    onSessionCreated: async (session: AnyRecord): Promise<AnyRecord> => decorateSession(session),
    onResumed: async (session: AnyRecord): Promise<AnyRecord> => decorateSession(session),
    listSessions: (list: AnyRecord[]): AnyRecord[] => list.map(decorateSession),
    decorateMessages: (_id: string, messages: AnyRecord[]): AnyRecord[] => [...messages],
    onPromptSubmitted: async (): Promise<void> => {},
    preparePromptAttachments: () => ({ cancel: () => {}, bindSeq: async () => {} }),
    getRecallConfig: () => ({ scope: 'cwd', maxTokens: 1200 }),
    setRecallConfig: async (config: Record<string, unknown>) => config,
  };

  const wire = createWireApp({
    dirijen: dirijen as never,
    clientState: clientState as never,
    version: 'test',
  });
  t.after(async () => {
    await wire.dispose();
    await rm(dir, { recursive: true, force: true });
  });

  const searchRes = await wire.app.request('/api/sessions/search?q=Optimization&limit=10');
  assert.equal(searchRes.status, 200);
  const hits = (await searchRes.json()) as Array<Record<string, unknown>>;
  assert.equal(hits.length, 1);
  assert.equal(hits[0]?.['sessionId'], 'native:opencode:oc_native_1');
  assert.equal(hits[0]?.['adapterId'], 'opencode');
  assert.equal(hits[0]?.['nativeId'], 'oc_native_1');
  assert.equal(nativeCalls.length, 1);

  const promptRes = await wire.app.request(
    '/api/sessions/ses_active/prompt',
    post({
      text: 'Optimization plan execution what is this\n\n@session:Optimization-plan-execution',
      references: [
        {
          kind: 'session',
          sessionId: 'native:opencode:oc_native_1',
          adapterId: 'opencode',
          nativeId: 'oc_native_1',
          cwd: dir,
          name: 'Optimization plan execution',
          token: '@session:Optimization-plan-execution',
          serialized: '@session:Optimization-plan-execution',
        },
      ],
    }),
  );
  assert.equal(promptRes.status, 202);
  assert.equal(importCalls.length, 1);
  assert.equal(importCalls[0]?.adapterId, 'opencode');
  assert.equal(importCalls[0]?.nativeId, 'oc_native_1');
  assert.deepEqual(promptCalls[0]?.opts['context'], [
    {
      sessionId: 'ses_imported_1',
      adapterId: 'opencode',
      title: 'Optimization plan execution',
      query: 'Optimization plan execution what is this',
    },
  ]);

  // Chip-only submission (no extra prose in textarea) falls back cleanly instead of sending empty text.
  const chipOnlyRes = await wire.app.request(
    '/api/sessions/ses_active/prompt',
    post({
      text: '@session:Optimization-plan-execution',
      references: [
        {
          kind: 'session',
          sessionId: 'native:opencode:oc_native_1',
          adapterId: 'opencode',
          nativeId: 'oc_native_1',
          cwd: dir,
          name: 'Optimization plan execution',
          token: '@session:Optimization-plan-execution',
          serialized: '@session:Optimization-plan-execution',
        },
      ],
    }),
  );
  assert.equal(chipOnlyRes.status, 202);
  assert.equal(promptCalls[1]?.text, 'See referenced session.');
  assert.deepEqual(promptCalls[1]?.opts['context'], [
    {
      sessionId: 'ses_imported_1',
      adapterId: 'opencode',
      title: 'Optimization plan execution',
    },
  ]);
});

test('clientState persists sessionMentions and syntheticText onto decorated messages and stream items', async (t) => {
  const { createClientState } = await import('../src/server/client-state.ts');
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-web-mentions-state-'));
  const clientState = await createClientState(dir);
  t.after(async () => {
    await clientState.close();
    await rm(dir, { recursive: true, force: true });
  });

  const ws = await clientState.createWorkspace({ name: 'Work' });
  await clientState.onSessionCreated(
    {
      id: 'ses_active',
      adapterId: 'claude',
      cwd: dir,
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
      parentSessionId: null,
    },
    ws.id,
  );

  const mention = { sessionId: 'ses_55', title: 'Pi Session Memory Issue', adapterId: 'pi' };
  const pending = clientState.preparePromptAttachments('ses_active', 0, 'See referenced session.', [], true, [
    mention,
  ]);
  await pending.bindSeq(9);

  const [decorated] = clientState.decorateMessages('ses_active', [
    {
      id: 'msg_9',
      sessionId: 'ses_active',
      seq: 9,
      at: 2_000,
      role: 'user',
      blocks: [{ type: 'text', text: 'See referenced session.' }],
    },
  ]);
  assert.deepEqual(decorated?.sessionMentions, [mention]);
  assert.equal(decorated?.syntheticText, true);

  const decoratedEvent = clientState.decorateStreamItem({
    stream: 'runtime',
    seq: 9,
    at: 2_000,
    sessionId: 'ses_active',
    event: {
      type: 'prompt.submitted',
      sessionId: 'ses_active',
      turnId: 'turn_1',
      text: 'See referenced session.',
    },
  });
  const payload = decoratedEvent.event as unknown as Record<string, unknown>;
  assert.deepEqual(payload['sessionMentions'], [mention]);
  assert.equal(payload['syntheticText'], true);
});

test('resolveDefaultPermissionMode returns bypass only when the adapter declares bypass', async () => {
  const { resolveDefaultPermissionMode } = await import('../src/server/routes/prompt-context.ts');
  const fakeDirijen = {
    adapters: {
      list: async () => [
        {
          id: 'claude',
          permissions: { modes: [{ id: 'ask' }, { id: 'bypass' }] },
        },
        {
          id: 'demo',
          permissions: { modes: [{ id: 'ask' }] },
        },
      ],
    },
  } as unknown as Parameters<typeof resolveDefaultPermissionMode>[0];

  assert.equal(await resolveDefaultPermissionMode(fakeDirijen, 'claude'), 'bypass');
  assert.equal(await resolveDefaultPermissionMode(fakeDirijen, 'demo'), undefined);
});

test('non-session file and code references keep prompt prose clean, preserve order, and send structured referencedContext', async (t) => {
  const { createClientState } = await import('../src/server/client-state.ts');
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-file-refs-route-'));
  const clientState = await createClientState(dir);
  t.after(async () => {
    await clientState.close();
    await rm(dir, { recursive: true, force: true });
  });

  const ws = await clientState.createWorkspace({ name: 'Work' });
  const activeSession = {
    id: 'ses_active',
    adapterId: 'demo',
    cwd: dir,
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
    parentSessionId: null,
  };
  await clientState.onSessionCreated(activeSession as never, ws.id);

  const promptCalls: Array<{ text: string; opts: Record<string, unknown> }> = [];
  const dirijen = {
    sessions: {
      list: async () => [activeSession],
      get: async () => activeSession,
      prompt: async (_id: string, text: string, opts: Record<string, unknown>) => {
        promptCalls.push({ text, opts });
        return {
          id: 'turn_1',
          sessionId: 'ses_active',
          prompt: text,
          startedAt: Date.now(),
          completedAt: Date.now(),
          stopReason: 'end_turn',
          text: 'ok',
        };
      },
    },
    events: {
      subscribe: async function* () {},
      history: async () => [
        {
          stream: 'runtime',
          seq: 5,
          at: Date.now(),
          sessionId: 'ses_active',
          event: {
            type: 'prompt.submitted',
            sessionId: 'ses_active',
            turnId: 'turn_1',
            text: 'See referenced context.',
          },
        },
      ],
    },
    adapters: { list: async () => [], get: async () => null },
    views: {},
    recall: { stats: async () => ({}), config: async () => ({}) },
    policy: {},
  };

  const wire = createWireApp({
    dirijen: dirijen as never,
    clientState: clientState as never,
    version: 'test',
  });
  t.after(() => wire.dispose());

  // 1. Reference-only submission (empty text) works without dumping raw path or code into prompt.submitted text.
  const refOnlyRes = await wire.app.request(
    '/api/sessions/ses_active/prompt',
    post({
      references: [
        {
          id: 'ref_code_1',
          kind: 'selection',
          name: 'app.ts:10-12',
          detail: `${dir}/src/app.ts:10-12`,
          token: '@app.ts:10-12',
          path: `${dir}/src/app.ts`,
          range: { start: 10, end: 12 },
          snippet: 'export const answer = 42;',
          serialized: `${dir}/src/app.ts:10-12\n\`\`\`\nexport const answer = 42;\n\`\`\``,
        },
      ],
    }),
  );
  assert.equal(refOnlyRes.status, 202);
  assert.equal(promptCalls[0]?.text, 'See referenced context.');
  const ctx0 = String(promptCalls[0]?.opts['referencedContext'] ?? '');
  assert.match(ctx0, /^<dirijen_referenced_context note="/);
  assert.match(
    ctx0,
    /<reference index="1" kind="selection" name="app\.ts:10-12" path="src\/app\.ts" absolute-path="[^"]+" start="10" end="12"/,
  );
  assert.match(ctx0, /\[1\] Code selection: src\/app\.ts:10-12/);
  assert.match(ctx0, /export const answer = 42;/);

  const [decorated] = clientState.decorateMessages('ses_active', [
    {
      id: 'msg_5',
      sessionId: 'ses_active',
      seq: 5,
      at: Date.now(),
      role: 'user',
      blocks: [{ type: 'text', text: 'See referenced context.' }],
    },
  ]);
  assert.equal(decorated?.syntheticText, true);
  assert.equal(decorated?.promptReferences?.[0]?.relPath, 'src/app.ts');
  assert.equal(decorated?.promptReferences?.[0]?.snippet, 'export const answer = 42;');

  // 2. Inline moved tokens reorder `<dirijen_referenced_context>` without mutating or stripping `@` in prose.
  const proseRes = await wire.app.request(
    '/api/sessions/ses_active/prompt',
    post({
      text: 'Compare @second.ts:1-2 with @first.ts please',
      references: [
        {
          id: 'ref_first',
          kind: 'file',
          name: 'first.ts',
          detail: `${dir}/src/first.ts`,
          token: '@first.ts',
          path: `${dir}/src/first.ts`,
          serialized: `${dir}/src/first.ts`,
        },
        {
          id: 'ref_second',
          kind: 'selection',
          name: 'second.ts:1-2',
          detail: `${dir}/src/second.ts:1-2`,
          token: '@second.ts:1-2',
          path: `${dir}/src/second.ts`,
          range: { start: 1, end: 2 },
          snippet: 'const b = 2;',
          serialized: `${dir}/src/second.ts:1-2\n\`\`\`\nconst b = 2;\n\`\`\``,
        },
      ],
    }),
  );
  assert.equal(proseRes.status, 202);
  assert.equal(promptCalls[1]?.text, 'Compare @second.ts:1-2 with @first.ts please');
  const ctx1 = String(promptCalls[1]?.opts['referencedContext'] ?? '');
  assert.match(ctx1, /\[1\] Code selection: src\/second\.ts:1-2[\s\S]*\[2\] File: src\/first\.ts/);
});
