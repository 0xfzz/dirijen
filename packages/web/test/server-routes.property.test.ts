import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { type AttentionRequest, CONTRACT_VERSION } from '@dirijen/protocol';
import { createDirijen } from '@dirijen/runtime';
import { createServerHookPipeline } from '@dirijen/web-sdk/server';
import * as fc from 'fast-check';
import { createAuthService, createDisabledAuthService } from '../src/server/auth.ts';
import { createClientState } from '../src/server/client-state.ts';
import { createAdapterHarnessManager } from '../src/server/harnesses/manager.ts';
import { LogBuffer } from '../src/server/log-buffer.ts';
import { createPluginManager } from '../src/server/plugins/manager.ts';
import { createPluginRoutesModule } from '../src/server/routes/plugins.ts';
import { openWebDatabase } from '../src/server/state/sqlite-db.ts';
import { createFetchWire, createWireApp } from '../src/server/wire.ts';
import { demoSpec } from './fixtures/spec.ts';
import { boot, createTestSession, ensureTestWorkspace, post } from './helpers.ts';
import { fcParams } from './setup-fc.ts';

test('server/routes/*: adapters, attention, auth, events, plugins, policy, files, git, sessions, messages, and workspaces edges', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'web-routes-edge-'));
  try {
    // 1. adapterRoutes without harnesses (501) + pluginRoutes without user plugin dir (409) + malformed kv queries
    const db = await openWebDatabase(join(dir, 'db'));
    const cs = await createClientState(join(dir, 'cs'), undefined, db);
    const logBuffer = new LogBuffer();
    const plugSrc = join(dir, 'plug-src');
    const pGood = join(plugSrc, 'kv-plug');
    const pBadJson = join(dir, 'plug-bad');
    await mkdir(join(pGood, 'dist'), { recursive: true });
    await mkdir(pBadJson, { recursive: true });
    await writeFile(
      join(pGood, 'dirijen.plugin.json'),
      JSON.stringify({ id: 'kv-plug', displayName: 'KV', apiVersion: '*', capabilities: ['storage:kv'] }),
    );
    await writeFile(join(pGood, 'dist', 'ok.txt'), 'ok');
    const outsideAsset = join(dir, 'outside-secret.txt');
    await writeFile(outsideAsset, 'secret');
    await symlink(outsideAsset, join(pGood, 'dist', 'esc.txt')).catch(() => {});

    // Setup authenticated probe adapter for session-messages resolveSessionAuthSnapshot (lines 26-29) & busy session + turn-ending attention
    const authSpyCalls: string[] = [];
    let busyMode = false;
    let promptDelayMs = 20;
    let promptReject = false;
    let getReject = false;
    let prepareReject = false;
    const pendingAtts: AttentionRequest[] = [
      {
        id: 'att-sel',
        sessionId: 's_1',
        kind: 'question',
        behaviour: 'turn-ending',
        generation: 1,
        title: 'Choose',
        status: 'pending',
        createdAt: 1,
        options: [{ id: 'opt1', label: 'Option One' }],
      } as never,
      {
        id: 'att-form',
        sessionId: 's_1',
        kind: 'form',
        behaviour: 'turn-ending',
        generation: 1,
        title: 'Fill',
        status: 'pending',
        createdAt: 2,
      } as never,
      {
        id: 'att-multi',
        sessionId: 's_1',
        kind: 'question',
        behaviour: 'turn-ending',
        generation: 1,
        title: 'Multi',
        status: 'pending',
        createdAt: 3,
        questions: [
          { id: 'q1', prompt: 'Q1', options: [{ id: 'a', label: 'Alpha' }] },
          { id: 'q2', prompt: 'Q2', options: [{ id: 'b', label: 'Beta' }] },
        ],
      } as never,
      {
        id: 'att-fb',
        sessionId: 's_1',
        kind: 'question',
        behaviour: 'turn-ending',
        generation: 1,
        title: 'Fallback',
        status: 'pending',
        createdAt: 4,
      } as never,
    ];

    const repoDir = join(dir, 'repo');
    await mkdir(repoDir, { recursive: true });
    execFileSync('git', ['init', '-b', 'main'], { cwd: repoDir });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoDir });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repoDir });
    await writeFile(join(repoDir, 'a.txt'), 'hello');
    execFileSync('git', ['add', '.'], { cwd: repoDir });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repoDir });

    const ws = await cs.createWorkspace({ name: 'Main' });
    const sessionObj = {
      id: 's_1',
      adapterId: 'auth-adp',
      cwd: repoDir,
      state: 'idle',
      title: 'Test',
      updatedAt: 100,
      commands: [],
      mcpStatus: undefined,
    };
    await cs.onSessionCreated(sessionObj as never, ws.id);

    let eventListeners = 0;
    const hooks = createServerHookPipeline();
    const dirijenStub = {
      adapters: {
        list: async () => [],
        get: async () => ({
          id: 'auth-adp',
          name: 'Auth',
          probe: {
            installed: true,
            auth: { state: 'authenticated', mode: 'oauth', account: 'u@example.com', provider: 'oauth' },
          },
        }),
      },
      sessions: {
        list: async () => [{ ...sessionObj, state: busyMode ? 'working' : 'idle' }],
        get: async (sid: string) => {
          if (getReject) throw new Error('get failed');
          return {
            ...sessionObj,
            id: sid,
            cwd: sid === 's_miss' ? join(dir, 'gone-cwd') : sessionObj.cwd,
            state: busyMode ? 'working' : 'idle',
          };
        },
        prepare: async (sid: string) => {
          if (prepareReject) throw new Error('prepare failed');
          return { ...sessionObj, id: sid, commands: [{ name: 'help', description: 'H' }], mcpStatus: [] };
        },
        create: async () => sessionObj,
        resumeLatest: async () => sessionObj,
        importNative: async () => sessionObj,
        fork: async () => sessionObj,
        resume: async () => sessionObj,
        close: async () => {},
        delete: async () => {},
        steer: async (_id: string, text: string) => {
          authSpyCalls.push(`steer:${text}`);
        },
        nativeHistory: async () => ({ items: [], nextCursor: null }),
        messages: async () => [],
        messagesSnapshot: async () => ({ messages: [], headSeq: 0 }),
        search: async () => [{ sessionId: 's_1', snippet: 'hit' }],
        prompt: async (_id: string, text: string) => {
          authSpyCalls.push(`prompt:${text}`);
          if (promptReject) throw new Error('prompt failed');
          if (busyMode && promptDelayMs > 0) await new Promise((r) => setTimeout(r, promptDelayMs));
          return { turnId: 't_1', stopReason: 'end_turn' };
        },
        interrupt: async () => {},
      },
      events: {
        history: async () => [],
        subscribe: () => {
          eventListeners += 1;
          return {
            async *[Symbol.asyncIterator]() {
              yield { stream: 'runtime', seq: 1, event: { type: 'session.updated', session: sessionObj } };
              await new Promise((r) => setTimeout(r, 15));
              yield { stream: 'runtime', seq: 2, event: { type: 'turn.completed', sessionId: 's_1' } };
            },
          };
        },
      },
      attention: {
        list: async () => pendingAtts,
        answer: async () => 'accepted',
      },
      policy: {
        add: (rules: unknown) => {
          if (!Array.isArray(rules)) throw new Error('bad rule');
          throw new Error('rule validation failure');
        },
      },
      close: async () => {},
    } as never;

    const pMgrNoUser = await createPluginManager({
      db: db.db,
      dirijen: dirijenStub,
      clientState: cs,
      auth: createDisabledAuthService(),
      logBuffer,
      version: '0.1.0',
      startedAt: Date.now(),
      cwd: dir,
      defaultTurnTimeoutMs: 5000,
      sources: [{ type: 'workspace', dir: plugSrc }],
      hooks,
    });

    const { fetch: wireNoHarn, dispose } = createFetchWire({
      dirijen: dirijenStub,
      clientState: cs,
      auth: createDisabledAuthService(),
      logBuffer,
      version: '0.1.0',
      hooks,
      pluginManager: pMgrNoUser,
      extraModules: [createPluginRoutesModule(pMgrNoUser)],
    });

    // auth routes when auth is disabled -> 400 AUTH_DISABLED
    assert.equal(
      (await wireNoHarn(new Request('http://example.com/api/auth/login', post({ password: 'x' })))).status,
      400,
    );
    assert.equal(
      (await wireNoHarn(new Request('http://example.com/api/auth/refresh', post({})))).status,
      400,
    );

    // adapters control-plane route without harnesses -> 501 NOT_IMPLEMENTED (line 55)
    assert.equal(
      (await wireNoHarn(new Request('http://example.com/api/adapters/install', post({ source: 'x' }))))
        .status,
      501,
    );

    // plugins routes: non-dir, invalid manifest dir, no user dir, kv all entries, kv delete without key, escaping dist path
    const missingFile = join(dir, 'file.txt');
    await writeFile(missingFile, 'x');
    assert.equal(
      (await wireNoHarn(new Request('http://example.com/api/plugins/install', post({ path: missingFile }))))
        .status,
      400,
    );
    assert.equal(
      (await wireNoHarn(new Request('http://example.com/api/plugins/install', post({ path: pBadJson }))))
        .status,
      400,
    );
    assert.equal(
      (await wireNoHarn(new Request('http://example.com/api/plugins/install', post({ path: pGood })))).status,
      409,
    );
    await wireNoHarn(
      new Request('http://example.com/api/plugins/kv-plug/kv', {
        method: 'PUT',
        body: JSON.stringify({ scope: 'global', key: 'k1', value: 'v1' }),
      }),
    );
    const kvAll = await wireNoHarn(new Request('http://example.com/api/plugins/kv-plug/kv?scope=global'));
    assert.equal(kvAll.status, 200);
    assert.equal(
      (await wireNoHarn(new Request('http://example.com/api/plugins/kv-plug/kv', { method: 'DELETE' })))
        .status,
      400,
    );
    const escRes = await wireNoHarn(
      new Request('http://example.com/api/plugins/kv-plug/assets/../secret.txt'),
    );
    assert.equal(escRes.status, 404);

    // policy.add throwing error -> 400 INVALID_BODY
    assert.equal(
      (await wireNoHarn(new Request('http://example.com/api/policy', post([{ action: 'allow' }])))).status,
      400,
    );

    // session-files & session-git error routes, HEAD download, abort signal
    assert.equal(
      (await wireNoHarn(new Request('http://example.com/api/sessions/s_1/files?path=../bad'))).status,
      400,
    );
    assert.equal(
      (await wireNoHarn(new Request('http://example.com/api/sessions/s_1/files/download?path=missing.txt')))
        .status,
      404,
    );
    assert.equal(
      (
        await wireNoHarn(
          new Request('http://example.com/api/sessions/s_1/files/download?path=a.txt', { method: 'HEAD' }),
        )
      ).status,
      200,
    );
    const dlAc = new AbortController();
    const dlRes = await wireNoHarn(
      new Request('http://example.com/api/sessions/s_1/files/download?path=a.txt', { signal: dlAc.signal }),
    );
    dlAc.abort();
    await dlRes.body?.cancel().catch(() => {});
    assert.equal(
      (await wireNoHarn(new Request('http://example.com/api/sessions/s_1/git/patch'))).status,
      400,
    );
    assert.equal(
      (await wireNoHarn(new Request('http://example.com/api/sessions/s_1/git/blob?path=a.txt&side=bad')))
        .status,
      400,
    );

    // session-controls steer + session-messages history + prompt + hooks cancel
    assert.equal(
      (
        await wireNoHarn(
          new Request('http://example.com/api/sessions/s_1/steer', post({ text: '  nudge  ' })),
        )
      ).status,
      202,
    );
    assert.ok(authSpyCalls.some((s) => s.startsWith('steer:') && s.includes('nudge')));
    assert.equal(
      (await wireNoHarn(new Request('http://example.com/api/sessions/s_1/history?limit=10'))).status,
      200,
    );
    // Busy prompt queued path (lines 145-153), immediate busy prompt turn return (line 155), & error rethrow
    busyMode = true;
    const pQueued = await wireNoHarn(
      new Request('http://example.com/api/sessions/s_1/prompt', post({ text: 'hi busy', onBusy: 'queue' })),
    );
    assert.equal(pQueued.status, 202);
    assert.equal(((await pQueued.json()) as { queued?: boolean }).queued, true);
    promptDelayMs = 0;
    const pImmediate = await wireNoHarn(
      new Request('http://example.com/api/sessions/s_1/prompt', post({ text: 'hi fast', onBusy: 'queue' })),
    );
    assert.equal(pImmediate.status, 202);
    assert.equal(((await pImmediate.json()) as { queued?: boolean }).queued, undefined);
    promptDelayMs = 20;
    // Empty search query error branch (session-files line 37)
    assert.equal(
      (await wireNoHarn(new Request('http://example.com/api/sessions/s_1/files/search?q='))).status,
      400,
    );
    // Busy turn-ending attention answer triggers background prompt lines 196-205
    assert.equal(
      (
        await wireNoHarn(
          new Request(
            'http://example.com/api/attention/att-sel/answer',
            post({ type: 'selected', optionId: 'opt1' }),
          ),
        )
      ).status,
      200,
    );
    promptReject = true;
    assert.equal(
      (
        await wireNoHarn(
          new Request(
            'http://example.com/api/sessions/s_1/prompt',
            post({ text: 'hi busy err', onBusy: 'queue' }),
          ),
        )
      ).status,
      500,
    );
    busyMode = false;
    const pErr = await wireNoHarn(
      new Request('http://example.com/api/sessions/s_1/prompt', post({ text: 'hi err', onBusy: 'queue' })),
    );
    assert.equal(pErr.status, 500);
    promptReject = false;

    // Hook cancellation paths across prompt, draft save/delete, session create/delete, attention
    const hPrompt = hooks.use('session.beforePrompt', async () => ({ cancel: true, reason: 'no prompt' }));
    assert.equal(
      (await wireNoHarn(new Request('http://example.com/api/sessions/s_1/prompt', post({ text: 'blocked' }))))
        .status,
      409,
    );
    hPrompt();
    const hDraftSave = hooks.use('session.beforeDraftSave', async () => ({ cancel: true }));
    assert.equal(
      (
        await wireNoHarn(
          new Request('http://example.com/api/sessions/s_1/draft', {
            method: 'PUT',
            body: JSON.stringify({ text: 'x' }),
          }),
        )
      ).status,
      400,
    );
    hDraftSave();
    const hDraftDel = hooks.use('session.beforeDraftDelete', async () => ({ cancel: true }));
    assert.equal(
      (await wireNoHarn(new Request('http://example.com/api/sessions/s_1/draft', { method: 'DELETE' })))
        .status,
      409,
    );
    hDraftDel();
    const hCreate = hooks.use('session.beforeCreate', async () => ({ cancel: true }));
    assert.equal(
      (
        await wireNoHarn(
          new Request(
            'http://example.com/api/sessions',
            post({ adapterId: 'auth-adp', cwd: repoDir, workspaceId: ws.id }),
          ),
        )
      ).status,
      400,
    );
    hCreate();
    const hDel = hooks.use('session.beforeDelete', async () => ({ cancel: true }));
    assert.equal(
      (await wireNoHarn(new Request('http://example.com/api/sessions/s_1', { method: 'DELETE' }))).status,
      409,
    );
    hDel();

    // sessions: resume-native, search with cwd fallback (249-250), resume, hydrateSession get() miss fallback (45-47) & prepare reject fallback (73-74)
    assert.equal(
      (
        await wireNoHarn(
          new Request(
            'http://example.com/api/sessions/resume-native',
            post({ adapterId: 'auth-adp', nativeId: 'nat-1', cwd: repoDir, workspaceId: ws.id, title: 'N' }),
          ),
        )
      ).status,
      201,
    );
    assert.equal(
      (
        await wireNoHarn(
          new Request(
            `http://example.com/api/sessions/search?q=hi&workspaceId=${ws.id}&cwd=${encodeURIComponent(repoDir)}`,
          ),
        )
      ).status,
      200,
    );
    assert.equal(
      (await wireNoHarn(new Request('http://example.com/api/sessions/s_1/resume', post({})))).status,
      200,
    );
    getReject = true;
    assert.equal(
      (await wireNoHarn(new Request('http://example.com/api/sessions/s_1/resume', post({})))).status,
      200,
    );
    getReject = false;
    prepareReject = true;
    assert.equal(
      (await wireNoHarn(new Request('http://example.com/api/sessions/s_prep_fail/resume', post({})))).status,
      200,
    );
    prepareReject = false;

    // attention routes: ?kind=, empty {} invalid body (line 71), selected missing optionId, answers missing, ...
    assert.equal(
      (await wireNoHarn(new Request('http://example.com/api/attention?kind=permission'))).status,
      200,
    );
    assert.equal(
      (await wireNoHarn(new Request('http://example.com/api/attention/att-sel/answer', post({})))).status,
      400,
    );
    assert.equal(
      (
        await wireNoHarn(
          new Request('http://example.com/api/attention/att-sel/answer', post({ type: 'selected' })),
        )
      ).status,
      400,
    );
    assert.equal(
      (
        await wireNoHarn(
          new Request('http://example.com/api/attention/att-sel/answer', post({ type: 'answers' })),
        )
      ).status,
      400,
    );
    assert.equal(
      (
        await wireNoHarn(
          new Request(
            'http://example.com/api/attention/att-sel/answer',
            post({ type: 'selected', optionId: 'opt1' }),
          ),
        )
      ).status,
      200,
    );
    assert.equal(
      (
        await wireNoHarn(
          new Request(
            'http://example.com/api/attention/att-form/answer',
            post({ type: 'submitted', values: { f: 'v' } }),
          ),
        )
      ).status,
      200,
    );
    assert.equal(
      (
        await wireNoHarn(
          new Request(
            'http://example.com/api/attention/att-multi/answer',
            post({ type: 'answers', answers: { q1: ['a'], q2: 'b' } }),
          ),
        )
      ).status,
      200,
    );
    assert.equal(
      (
        await wireNoHarn(
          new Request(
            'http://example.com/api/attention/att-fb/answer',
            post({ type: 'answers', answers: { k: ['x', 'y'] } }),
          ),
        )
      ).status,
      200,
    );
    assert.equal(
      (
        await wireNoHarn(
          new Request(
            'http://example.com/api/attention/att-sel/answer',
            post({ type: 'approved', input: 'yes' }),
          ),
        )
      ).status,
      200,
    );
    assert.equal(
      (
        await wireNoHarn(
          new Request('http://example.com/api/attention/att-sel/answer', post({ type: 'rejected' })),
        )
      ).status,
      200,
    );
    const hAtt = hooks.use('attention.beforeAnswer', async () => ({ cancel: true, reason: 'no ans' }));
    assert.equal(
      (
        await wireNoHarn(
          new Request('http://example.com/api/attention/att-sel/answer', post({ type: 'approved' })),
        )
      ).status,
      409,
    );
    hAtt();

    // events SSE with events.onPublish hook throwing (lines 391-406)
    const hEv = hooks.use('events.onPublish', () => {
      throw new Error('sse hook boom');
    });
    const evAc = new AbortController();
    const sseRes = await wireNoHarn(
      new Request('http://example.com/api/events?backfill=0', { signal: evAc.signal }),
    );
    assert.equal(sseRes.status, 200);
    await new Promise((r) => setTimeout(r, 35));
    evAc.abort();
    hEv();
    assert.ok(eventListeners >= 1);

    // workspaces: worktrees missing repoCwd on workspace with no git sessions, explicit repoCwd, session-inferred repoCwd, delete missing worktreeCwd
    const emptyWs = await cs.createWorkspace({ name: 'NoGit' });
    assert.equal(
      (
        await wireNoHarn(
          new Request(`http://example.com/api/workspaces/${emptyWs.id}/worktrees`, post({ branch: 'b1' })),
        )
      ).status,
      400,
    );
    assert.equal(
      (
        await wireNoHarn(
          new Request(`http://example.com/api/workspaces/${ws.id}/worktrees`, {
            method: 'DELETE',
            body: JSON.stringify({}),
          }),
        )
      ).status,
      400,
    );
    const createdWtRes = await wireNoHarn(
      new Request(`http://example.com/api/workspaces/${ws.id}/worktrees`, post({ branch: 'feat-inf' })),
    );
    assert.equal(createdWtRes.status, 201);
    const createdWt = await createdWtRes.json();
    await wireNoHarn(
      new Request(`http://example.com/api/workspaces/${ws.id}/worktrees`, {
        method: 'DELETE',
        body: JSON.stringify({ worktreeCwd: createdWt.subworkspace.cwd, force: true }),
      }),
    );
    const expWtRes = await wireNoHarn(
      new Request(
        `http://example.com/api/workspaces/${emptyWs.id}/worktrees`,
        post({ branch: 'feat-exp', repoCwd: repoDir }),
      ),
    );
    assert.equal(expWtRes.status, 201);
    const expWt = await expWtRes.json();
    await wireNoHarn(
      new Request(`http://example.com/api/workspaces/${emptyWs.id}/worktrees`, {
        method: 'DELETE',
        body: JSON.stringify({ worktreeCwd: expWt.subworkspace.cwd, force: true }),
      }),
    );

    dispose();
    await pMgrNoUser.manager.shutdown();
    await cs.close();
    await db.close();

    // 2. Real booted auth (cookie refresh failure lines 115-116) + adapters probe & 304 asset etag + duplicate plugin install + resume-latest empty
    const pUserDir = join(dir, 'plug-user');
    const pInstSrc = join(dir, 'plug-inst');
    const adpSrc = join(dir, 'adp-src');
    await mkdir(pUserDir, { recursive: true });
    await mkdir(join(pInstSrc, 'dist'), { recursive: true });
    await mkdir(join(adpSrc, 'my-adp', 'assets'), { recursive: true });
    await writeFile(
      join(pInstSrc, 'dirijen.plugin.json'),
      JSON.stringify({ id: 'inst-plug', displayName: 'Inst', apiVersion: '*' }),
    );
    await writeFile(
      join(adpSrc, 'my-adp', 'dirijen.adapter.json'),
      JSON.stringify({
        id: 'my-adp',
        displayName: 'MyAdp',
        contractVersion: CONTRACT_VERSION,
        entry: './index.mjs',
        icon: { light: './assets/l.svg', dark: './assets/d.svg' },
      }),
    );
    await writeFile(join(adpSrc, 'my-adp', 'assets', 'l.svg'), '<svg/>');
    await writeFile(join(adpSrc, 'my-adp', 'assets', 'd.svg'), '<svg/>');
    await writeFile(
      join(adpSrc, 'my-adp', 'index.mjs'),
      `export default {
        id: 'my-adp',
        name: 'MyAdp',
        contract: ${CONTRACT_VERSION},
        tier: 'T1',
        capabilities: { streaming: true, resume: false, mcp: false, images: false },
        auth: { allowed: ['none'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
        attention: { structured: false, kinds: [], outcomes: [], persistence: 'none', policyBinding: false, policyIntercept: false },
        onNoAnswer: 'deny',
        async probe() { return { installed: true }; },
        async *run() {},
      };\n`,
    );

    const hBoot = await createDirijen({ stateDir: join(dir, 'hb-core'), adapters: [] });
    const hDb = await openWebDatabase(join(dir, 'hb-db'));
    const hAuth = await createAuthService({
      enabled: true,
      password: 'test-password',
      stateDir: join(dir, 'hb-auth'),
      webDb: hDb,
    });
    const hCs = await createClientState(join(dir, 'hb-cs'), undefined, hDb);
    const hMgr = await createAdapterHarnessManager({
      dirijen: hBoot,
      db: hDb.db,
      sources: [{ type: 'user', dir: join(adpSrc, 'my-adp') }],
      cwd: dir,
      hooks: createServerHookPipeline(),
    });
    await hMgr.start();
    const pMgrWithUser = await createPluginManager({
      db: hDb.db,
      dirijen: hBoot,
      clientState: hCs,
      auth: hAuth,
      logBuffer: new LogBuffer(),
      version: '0.1.0',
      startedAt: Date.now(),
      cwd: dir,
      defaultTurnTimeoutMs: 5000,
      sources: [{ type: 'user', dir: pUserDir }],
    });
    const { app } = createWireApp({
      dirijen: hBoot,
      clientState: hCs,
      auth: hAuth,
      version: '0.1.0',
      harnesses: hMgr,
      pluginManager: pMgrWithUser,
      extraModules: [createPluginRoutesModule(pMgrWithUser)],
    });
    // Cookie refresh failure (lines 115-116) using actual REFRESH_COOKIE_NAME ('dirijen_rt')
    const loginRes = await app.fetch(
      new Request(
        'http://example.com/api/auth/login',
        post({ password: 'test-password', tokenDelivery: 'json' }),
      ),
    );
    const { accessToken } = (await loginRes.json()) as { accessToken: string };
    const authHdr = { authorization: `Bearer ${accessToken}` };
    const badCookieRef = await app.fetch(
      new Request('http://example.com/api/auth/refresh', {
        method: 'POST',
        headers: { origin: 'http://example.com', cookie: 'dirijen_rt=bad-token' },
        body: '{}',
      }),
    );
    assert.equal(badCookieRef.status, 401);
    // Probe adapter + 304 icon asset etag
    assert.equal(
      (
        await app.fetch(
          new Request('http://example.com/api/adapters/my-adp/probe', { method: 'POST', headers: authHdr }),
        )
      ).status,
      200,
    );
    const icon1 = await app.fetch(
      new Request('http://example.com/api/adapters/my-adp/assets/assets/l.svg', { headers: authHdr }),
    );
    assert.equal(icon1.status, 200);
    const etag = icon1.headers.get('etag') ?? '';
    const icon304 = await app.fetch(
      new Request('http://example.com/api/adapters/my-adp/assets/assets/l.svg', {
        headers: { ...authHdr, 'if-none-match': etag },
      }),
    );
    assert.equal(icon304.status, 304);
    // Duplicate plugin install without overwrite -> 409 CONFLICT
    assert.equal(
      (
        await app.fetch(
          new Request('http://example.com/api/plugins/install', {
            method: 'POST',
            headers: { ...authHdr, 'content-type': 'application/json' },
            body: JSON.stringify({ path: pInstSrc }),
          }),
        )
      ).status,
      201,
    );
    assert.equal(
      (
        await app.fetch(
          new Request('http://example.com/api/plugins/install', {
            method: 'POST',
            headers: { ...authHdr, 'content-type': 'application/json' },
            body: JSON.stringify({ path: pInstSrc }),
          }),
        )
      ).status,
      409,
    );

    await pMgrWithUser.manager.shutdown();
    await hMgr.dispose();
    await hBoot.close();
    await hCs.close();
    await hAuth.close();
    await hDb.close();

    // Property sanity check on session search schema / resume-latest empty via real booted fixture server
    const b = await boot({
      wrappers: { adapters: [], adapterSpecs: [] },
      spec: demoSpec({ fast: true, noPermission: true }),
    });
    try {
      await fc.assert(
        fc.asyncProperty(fc.boolean(), async (flag) => {
          const r = await b.call('/api/sessions/resume-latest', post({ archived: flag }));
          assert.ok(r.status === 200 || r.status === 404);
        }),
        { ...fcParams, numRuns: 2 },
      );
      await ensureTestWorkspace(b);
      await createTestSession(b);
    } finally {
      await b.dispose();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
