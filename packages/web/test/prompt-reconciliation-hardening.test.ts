import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { openSqlDatabase } from '@dirijen/runtime';
import { Hono } from 'hono';
import { LogBuffer } from '../src/server/log-buffer.ts';
import {
  ACCEPTED_PROMPT_REQUEST_RETENTION,
  createMemoryPromptRequestStore,
  createPromptRequestCoordinator,
  createSqlitePromptRequestStore,
  fingerprintPromptRequest,
  type PromptAcceptedResponse,
  PromptRequestConflictError,
  PromptRequestOwnershipError,
  type PromptRequestStore,
} from '../src/server/prompt-requests.ts';
import { sessionMessageRoutes } from '../src/server/routes/session-messages.ts';
import { openWebDatabase } from '../src/server/state/sqlite-db.ts';
import { boot, createTestSession, post, waitForState } from './helpers.ts';

const TURN_RESPONSE: PromptAcceptedResponse = {
  sessionId: 'session-1',
  turnId: 'turn-1',
  accepted: true,
  state: 'working',
};
const fingerprint = (text = 'hello'): string =>
  fingerprintPromptRequest({ sessionId: 'session-1', body: { text }, defaultAttentionTimeoutMs: 1000 });

function deferred<T>(): {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
} {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

test('canonical fingerprints keep SHA-256 compatibility across platform adapters', () => {
  const fingerprint = fingerprintPromptRequest({
    sessionId: 'session-1',
    body: { text: 'hello', clientRequestId: 'req-1' },
    defaultAttentionTimeoutMs: 12345,
  });
  assert.equal(fingerprint, 'fb7340bb6cc72fc91ec184bddbf6de9b379fb892fb7afb272ddb9538b8d4d24f');
});

test('canonical fingerprints normalize key order, defaults, and the correlation id', () => {
  const first = fingerprintPromptRequest({
    sessionId: 'session-1',
    body: { text: 'same', recall: { maxTokens: 100, scope: 'cwd' }, clientRequestId: 'first' },
    defaultAttentionTimeoutMs: 1000,
  });
  const second = fingerprintPromptRequest({
    sessionId: 'session-1',
    body: {
      clientRequestId: 'second',
      recall: { scope: 'cwd', maxTokens: 100 },
      text: 'same',
      timeoutMs: 1000,
    },
    defaultAttentionTimeoutMs: 2000,
  });
  assert.equal(first, second);
  assert.match(first, /^[a-f0-9]{64}$/);
  assert.notEqual(first, fingerprint('changed'));
});

test('a rejected prepare write never dispatches runtime work', async () => {
  const inner = createMemoryPromptRequestStore();
  const store: PromptRequestStore = {
    ...inner,
    insertPrepared() {
      throw new Error('database is read-only');
    },
  };
  const coordinator = createPromptRequestCoordinator(store);
  let calls = 0;
  await assert.rejects(
    coordinator.execute({
      sessionId: 'session-1',
      clientRequestId: 'request-save-failure',
      fingerprint: fingerprint(),
      run: async () => {
        calls += 1;
        return TURN_RESPONSE;
      },
    }),
    /database is read-only/,
  );
  assert.equal(calls, 0);
});

test('concurrent callers share one execution and accepted replays do not dispatch again', async () => {
  const coordinator = createPromptRequestCoordinator(createMemoryPromptRequestStore());
  const gate = deferred<PromptAcceptedResponse>();
  let calls = 0;
  const input = {
    sessionId: 'session-1',
    clientRequestId: 'request-concurrent',
    fingerprint: fingerprint(),
    run: async () => {
      calls += 1;
      return gate.promise;
    },
  };
  const first = coordinator.execute(input);
  const second = coordinator.execute(input);
  await Promise.resolve();
  assert.equal(calls, 1);
  await assert.rejects(
    coordinator.execute({ ...input, fingerprint: fingerprint('different') }),
    PromptRequestConflictError,
  );
  gate.resolve(TURN_RESPONSE);
  assert.deepEqual(await first, await second);
  const replay = await coordinator.execute({
    ...input,
    run: async () => {
      calls += 1;
      return TURN_RESPONSE;
    },
  });
  assert.equal(replay.commitError, undefined);
  assert.deepEqual(replay.response, TURN_RESPONSE);
  assert.equal(calls, 1);
});

test('accepted commit failures stay sanitized without enabling an automatic retry', async () => {
  const inner = createMemoryPromptRequestStore();
  const store: PromptRequestStore = {
    ...inner,
    markAccepted() {
      throw new Error('accepted write failed');
    },
  };
  const coordinator = createPromptRequestCoordinator(store);
  let calls = 0;
  const accepted = await coordinator.execute({
    sessionId: 'session-1',
    clientRequestId: 'request-commit-failure',
    fingerprint: fingerprint(),
    run: async () => {
      calls += 1;
      return TURN_RESPONSE;
    },
  });
  assert.deepEqual(accepted.response, TURN_RESPONSE);
  assert.match(String(accepted.commitError), /accepted write failed/);
  await assert.rejects(
    coordinator.execute({
      sessionId: 'session-1',
      clientRequestId: 'request-commit-failure',
      fingerprint: fingerprint(),
      run: async () => {
        calls += 1;
        return TURN_RESPONSE;
      },
    }),
    PromptRequestOwnershipError,
  );
  assert.equal(calls, 1);
});

test('a different owner cannot auto-retry prepared or in-flight evidence', async () => {
  const store = createMemoryPromptRequestStore();
  const gate = deferred<PromptAcceptedResponse>();
  const first = createPromptRequestCoordinator(store);
  const pendingExecution = first.execute({
    sessionId: 'session-1',
    clientRequestId: 'request-ownership',
    fingerprint: fingerprint(),
    run: () => gate.promise,
  });
  await Promise.resolve();
  let calls = 0;
  const otherOwner = createPromptRequestCoordinator(store);
  await assert.rejects(
    otherOwner.execute({
      sessionId: 'session-1',
      clientRequestId: 'request-ownership',
      fingerprint: fingerprint(),
      run: async () => {
        calls += 1;
        return TURN_RESPONSE;
      },
    }),
    PromptRequestOwnershipError,
  );
  assert.equal(calls, 0);
  gate.resolve(TURN_RESPONSE);
  await pendingExecution;
});

test('SQLite accepted replay survives reopen without a second execution', async (t) => {
  const stateDir = await mkdtemp(join(tmpdir(), 'dirijen-prompt-replay-'));
  t.after(() => rm(stateDir, { recursive: true, force: true }));
  let calls = 0;
  const firstDb = await openWebDatabase(stateDir);
  const first = createPromptRequestCoordinator(createSqlitePromptRequestStore(firstDb.db));
  const accepted = await first.execute({
    sessionId: 'session-1',
    clientRequestId: 'request-restart',
    fingerprint: fingerprint(),
    run: async () => {
      calls += 1;
      return TURN_RESPONSE;
    },
  });
  assert.deepEqual(accepted.response, TURN_RESPONSE);
  const queuedResponse: PromptAcceptedResponse = {
    sessionId: 'session-1',
    queued: true,
    accepted: true,
    state: 'working',
  };
  await first.execute({
    sessionId: 'session-1',
    clientRequestId: 'request-queued-restart',
    fingerprint: fingerprint('queued request'),
    run: async () => {
      calls += 1;
      return queuedResponse;
    },
  });
  await firstDb.close();

  const reopened = await openWebDatabase(stateDir);
  const second = createPromptRequestCoordinator(createSqlitePromptRequestStore(reopened.db));
  try {
    const replay = await second.execute({
      sessionId: 'session-1',
      clientRequestId: 'request-restart',
      fingerprint: fingerprint(),
      run: async () => {
        calls += 1;
        return TURN_RESPONSE;
      },
    });
    assert.deepEqual(replay.response, TURN_RESPONSE);
    const queuedReplay = await second.execute({
      sessionId: 'session-1',
      clientRequestId: 'request-queued-restart',
      fingerprint: fingerprint('queued request'),
      run: async () => {
        calls += 1;
        return TURN_RESPONSE;
      },
    });
    assert.deepEqual(queuedReplay.response, queuedResponse);
    assert.equal(calls, 2);
    await assert.rejects(
      second.execute({
        sessionId: 'session-1',
        clientRequestId: 'request-restart',
        fingerprint: fingerprint('changed payload'),
        run: async () => TURN_RESPONSE,
      }),
      PromptRequestConflictError,
    );
  } finally {
    await reopened.close();
  }
});

test('prepared SQLite evidence fails closed after reopen', async (t) => {
  const stateDir = await mkdtemp(join(tmpdir(), 'dirijen-prompt-unknown-'));
  t.after(() => rm(stateDir, { recursive: true, force: true }));
  const firstDb = await openWebDatabase(stateDir);
  const firstStore = createSqlitePromptRequestStore(firstDb.db);
  assert.equal(
    firstStore.insertPrepared({
      id: 0,
      sessionId: 'session-1',
      clientRequestId: 'request-unknown',
      fingerprint: fingerprint(),
      ownerToken: 'former-owner',
      state: 'prepared',
      createdAt: 1,
    }),
    true,
  );
  await firstDb.close();

  const reopened = await openWebDatabase(stateDir);
  try {
    const second = createPromptRequestCoordinator(createSqlitePromptRequestStore(reopened.db));
    let calls = 0;
    await assert.rejects(
      second.execute({
        sessionId: 'session-1',
        clientRequestId: 'request-unknown',
        fingerprint: fingerprint(),
        run: async () => {
          calls += 1;
          return TURN_RESPONSE;
        },
      }),
      PromptRequestOwnershipError,
    );
    assert.equal(calls, 0);
  } finally {
    await reopened.close();
  }
});

test('truncated accepted output is a typed conflict rather than replay evidence', async (t) => {
  const stateDir = await mkdtemp(join(tmpdir(), 'dirijen-prompt-truncated-'));
  const db = await openWebDatabase(stateDir);
  t.after(async () => {
    await db.close();
    await rm(stateDir, { recursive: true, force: true });
  });
  const store = createSqlitePromptRequestStore(db.db);
  const coordinator = createPromptRequestCoordinator(store);
  await coordinator.execute({
    sessionId: 'session-1',
    clientRequestId: 'request-truncated',
    fingerprint: fingerprint(),
    run: async () => TURN_RESPONSE,
  });
  db.db
    .prepare('UPDATE prompt_requests SET turn_id = NULL WHERE session_id = ? AND client_request_id = ?')
    .run('session-1', 'request-truncated');
  let calls = 0;
  await assert.rejects(
    coordinator.execute({
      sessionId: 'session-1',
      clientRequestId: 'request-truncated',
      fingerprint: fingerprint(),
      run: async () => {
        calls += 1;
        return TURN_RESPONSE;
      },
    }),
    PromptRequestConflictError,
  );
  assert.equal(calls, 0);
});

test('retention prunes only accepted responses and preserves pending uncertainty', async () => {
  assert.equal(ACCEPTED_PROMPT_REQUEST_RETENTION, 1000);
  const db = await openWebDatabase();
  try {
    const store = createSqlitePromptRequestStore(db.db);
    const coordinator = createPromptRequestCoordinator(store, { acceptedRetention: 2 });
    for (const id of ['a', 'b', 'c']) {
      await coordinator.execute({
        sessionId: 'session-1',
        clientRequestId: `request-${id}`,
        fingerprint: fingerprint(id),
        run: async () => ({ ...TURN_RESPONSE, turnId: `turn-${id}` }),
      });
    }
    store.insertPrepared({
      id: 0,
      sessionId: 'session-1',
      clientRequestId: 'request-pending',
      fingerprint: fingerprint('pending'),
      ownerToken: 'owner',
      state: 'prepared',
      createdAt: 1,
    });
    store.pruneAccepted(2);
    const counts = db.db
      .prepare('SELECT state, COUNT(*) AS count FROM prompt_requests GROUP BY state ORDER BY state')
      .all() as Array<{ state: string; count: number }>;
    assert.deepEqual(counts, [
      { state: 'accepted', count: 2 },
      { state: 'prepared', count: 1 },
    ]);
  } finally {
    await db.close();
  }
});

function promptRouteFixture(options: { readonly failMetadata?: boolean } = {}) {
  const app = new Hono();
  const events: string[] = [];
  let promptCalls = 0;
  const session = { id: 'session-1', adapterId: 'demo', cwd: '/workspace', state: 'idle', updatedAt: 1 };
  const baseStore = createMemoryPromptRequestStore();
  const store: PromptRequestStore = {
    ...baseStore,
    markInFlight(...args) {
      events.push('in-flight');
      return baseStore.markInFlight(...args);
    },
    markAccepted(...args) {
      events.push('metadata-persisted');
      return baseStore.markAccepted(...args);
    },
  };
  const services = {
    dirijen: {
      adapters: { get: async () => ({ probe: { installed: false } }) },
      sessions: {
        get: async () => session,
        prompt: async () => {
          events.push('runtime');
          promptCalls += 1;
          return { id: 'turn-1' };
        },
      },
    },
    clientState: {
      getRecallConfig: () => ({}),
      preparePromptAttachments: () => ({ cancel: () => {}, bindSeq: async () => {} }),
      decorateSession: () => ({ ...session, workspaceId: 'workspace-1' }),
      onPromptSubmitted: async () => {
        if (options.failMetadata) throw new Error('metadata write failed');
        events.push('metadata');
      },
    },
    logBuffer: new LogBuffer(),
    defaultAttentionTimeoutMs: 1000,
    promptRequests: createPromptRequestCoordinator(store),
  };
  sessionMessageRoutes.register(app, services as never);
  app.onError((error, c) => {
    const code =
      typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : 'INTERNAL';
    const status =
      typeof error === 'object' && error !== null && 'status' in error ? Number(error.status) : 500;
    return c.json({ error: { code } }, status as 500);
  });
  return { app, events, promptCalls: () => promptCalls };
}

test('route writes metadata once before runtime and replays the same 202 fields', async () => {
  const fixture = promptRouteFixture();
  const request = () =>
    fixture.app.request('http://example.com/api/sessions/session-1/prompt', {
      ...post({ text: 'hello', clientRequestId: ' request-route ' }),
    });
  const first = await request();
  const firstText = await first.text();
  assert.equal(first.status, 202, firstText);
  const firstBody = JSON.parse(firstText) as Record<string, unknown>;
  assert.deepEqual(firstBody, { sessionId: 'session-1', turnId: 'turn-1', accepted: true, state: 'idle' });
  assert.deepEqual(fixture.events, ['in-flight', 'metadata', 'runtime', 'metadata-persisted']);

  const replay = await request();
  assert.equal(replay.status, 202);
  assert.deepEqual(await replay.json(), firstBody);
  assert.equal(fixture.promptCalls(), 1);
  assert.equal(fixture.events.filter((entry) => entry === 'metadata').length, 1);

  const conflict = await fixture.app.request('http://example.com/api/sessions/session-1/prompt', {
    ...post({ text: 'changed payload', clientRequestId: ' request-route ' }),
  });
  assert.equal(conflict.status, 409);
  assert.deepEqual(await conflict.json(), { error: { code: 'CONFLICT' } });
  assert.equal(fixture.promptCalls(), 1);
  assert.equal(fixture.events.filter((entry) => entry === 'metadata').length, 1);
});

test('metadata save rejection prevents dispatch and later evidence fails closed', async () => {
  const fixture = promptRouteFixture({ failMetadata: true });
  const send = () =>
    fixture.app.request('http://example.com/api/sessions/session-1/prompt', {
      ...post({ text: 'hello', clientRequestId: 'request-metadata-failure' }),
    });
  const first = await send();
  assert.equal(first.status, 500);
  assert.equal(fixture.promptCalls(), 0);
  const retry = await send();
  assert.equal(retry.status, 409);
  assert.deepEqual(await retry.json(), { error: { code: 'INVALID_STATE' } });
  assert.equal(fixture.promptCalls(), 0);
});

test('real server restart replays an accepted 202 without duplicate runtime or history', async (t) => {
  const stateDir = await mkdtemp(join(tmpdir(), 'dirijen-prompt-http-restart-'));
  t.after(() => rm(stateDir, { recursive: true, force: true }));
  const firstServer = await boot({ stateDir });
  const session = await createTestSession(firstServer);
  assert.equal(session.status, 201);
  const sessionId = String(session.body.id);
  const first = await firstServer.call(
    `/api/sessions/${sessionId}/prompt`,
    post({ text: 'persist this request once', clientRequestId: 'request-http-restart' }),
  );
  assert.equal(first.status, 202, JSON.stringify(first.body));
  await waitForState(firstServer, sessionId, ['done', 'idle']);
  await firstServer.dispose();

  const secondServer = await boot({ stateDir });
  t.after(() => secondServer.dispose());
  const replay = await secondServer.call(
    `/api/sessions/${sessionId}/prompt`,
    post({ text: 'persist this request once', clientRequestId: 'request-http-restart' }),
  );
  assert.equal(replay.status, 202, JSON.stringify(replay.body));
  assert.deepEqual(replay.body, first.body);
  const history = await secondServer.call<Array<{ text: string }>>(
    `/api/prompts/history?sessionId=${sessionId}`,
  );
  assert.deepEqual(
    history.body.map((entry) => entry.text),
    ['persist this request once'],
  );

  const db = openSqlDatabase(join(stateDir, 'dirijen.db'), { readonly: true });
  try {
    const row = db
      .prepare(
        `SELECT state, fingerprint, turn_id, response_state
         FROM prompt_requests WHERE session_id = ? AND client_request_id = ?`,
      )
      .get(sessionId, 'request-http-restart') as {
      state: string;
      fingerprint: string;
      turn_id: string;
      response_state: string;
    };
    assert.equal(row.state, 'accepted');
    assert.match(row.fingerprint, /^[a-f0-9]{64}$/);
    assert.equal(row.turn_id, first.body.turnId);
    assert.equal(row.response_state, first.body.state);
  } finally {
    db.close();
  }
});
