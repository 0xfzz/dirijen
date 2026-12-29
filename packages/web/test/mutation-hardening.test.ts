import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createAuthService } from '../src/server/auth.ts';
import { type ClientState, createClientState } from '../src/server/client-state.ts';
import { openWebDatabase, type WebDatabase } from '../src/server/state/sqlite-db.ts';
import { createSqliteStateStore, type StateStore } from '../src/server/state/store.ts';

async function fixture(t: test.TestContext): Promise<{
  state: ClientState;
  store: StateStore;
  fail(value: boolean): void;
  db: WebDatabase;
}> {
  const dir = await mkdtemp(join(tmpdir(), 'web-command-persistence-'));
  const db = await openWebDatabase(dir);
  const store = createSqliteStateStore(dir, db);
  let fail = false;
  const state = await createClientState(dir, {
    ...store,
    async save(snapshot) {
      if (fail) throw new Error('synthetic save rejection');
      await store.save(snapshot);
    },
  });
  t.after(async () => {
    await state.close();
    await db.close();
    await rm(dir, { force: true, recursive: true });
  });
  return {
    state,
    store,
    fail(value) {
      fail = value;
    },
    db,
  };
}

test('rejected save rolls back workspace updates, preferred write, and delete', async (t) => {
  const { state, store, fail } = await fixture(t);
  const workspace = await state.createWorkspace({ name: 'before' });
  fail(true);
  await assert.rejects(() => state.updateWorkspace(workspace.id, { name: 'rolled-back' }), /save rejection/);
  assert.equal(state.getWorkspace(workspace.id).name, 'before');
  const failed = (await store.load()).workspaces[0];
  assert.equal(failed?.name, 'before');
  await assert.rejects(() => state.deleteWorkspace(workspace.id), /save rejection/);
  assert.equal(state.getWorkspace(workspace.id).name, 'before');
  fail(false);
  await state.updateWorkspace(workspace.id, { name: 'after' });
  assert.equal((await store.load()).workspaces[0]?.name, 'after');
  await state.deleteWorkspace(workspace.id);
  assert.deepEqual((await store.load()).workspaces, []);
  assert.throws(() => state.getWorkspace(workspace.id));
});

test('failed older save does not suppress or roll back a successful later command', async (t) => {
  const { state, store, fail } = await fixture(t);
  const workspace = await state.createWorkspace({ name: 'first' });
  fail(true);
  await state.updateWorkspace(workspace.id, { name: 'old-fails' }).catch(() => undefined);
  fail(false);
  await state.updateWorkspace(workspace.id, { name: 'new-succeeds' });
  assert.deepEqual(
    state.listWorkspaces().map((item) => item.name),
    ['new-succeeds'],
  );
  assert.deepEqual(
    (await store.load()).workspaces.map((item) => item.name),
    ['new-succeeds'],
  );
});

const fastHasher = {
  saltBytes: 4,
  async hash(password: string) {
    return new TextEncoder().encode(password);
  },
  async verify(password: string, _salt: Uint8Array, digest: Uint8Array) {
    return password === new TextDecoder().decode(digest);
  },
};

test('parallel refresh rotates once and replay revokes the corresponding family', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'web-refresh-ordering-'));
  const db = await openWebDatabase(dir);
  const auth = await createAuthService({
    password: 'synthetic password',
    passwordHasher: fastHasher,
    webDb: db,
    refreshTtlSeconds: 60,
    accessTtlSeconds: 60,
  });
  t.after(async () => {
    await auth.close();
    await db.close();
    await rm(dir, { recursive: true, force: true });
  });
  const login = await auth.login({ password: 'synthetic password', delivery: 'json', clientIp: '127.0.0.1' });
  const rotated = await Promise.allSettled([
    auth.refresh({ refreshToken: login.refreshToken, delivery: 'json', clientIp: '127.0.0.1' }),
    auth.refresh({ refreshToken: login.refreshToken, delivery: 'json', clientIp: '127.0.0.1' }),
  ]);
  assert.deepEqual(rotated.map((result) => result.status).sort(), ['fulfilled', 'rejected']);
  const secondLogin = await auth.login({
    password: 'synthetic password',
    delivery: 'json',
    clientIp: '127.0.0.1',
  });
  const firstRotation = await auth.refresh({
    refreshToken: secondLogin.refreshToken,
    delivery: 'json',
    clientIp: '127.0.0.1',
  });
  await auth.refresh({
    refreshToken: firstRotation.refreshToken,
    delivery: 'json',
    clientIp: '127.0.0.1',
  });
  await assert.rejects(
    () =>
      auth.refresh({
        refreshToken: firstRotation.refreshToken,
        delivery: 'json',
        clientIp: '127.0.0.1',
      }),
    (error: unknown) => {
      return error instanceof Error && 'code' in error && error.code === 'AUTH_REFRESH_REUSED';
    },
  );
  const family = db.db
    .prepare('SELECT current_token_hash FROM auth_families WHERE id = ?')
    .get(secondLogin.familyId);
  assert.equal(family, undefined);
});
