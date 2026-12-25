import { Database } from 'bun:sqlite';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createClientState } from '../src/server/client-state.ts';
import { openWebDatabase } from '../src/server/state/sqlite-db.ts';
import { createSqliteStateStore } from '../src/server/state/store.ts';

const AUTH_SNAPSHOT = {
  mode: 'oauth',
  account: 'user@example.com',
  provider: 'demo-provider',
};

test('state store round-trips authSnapshot across close and reopen', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'web-auth-snapshot-store-'));
  try {
    const store = createSqliteStateStore(dir);
    await store.save({
      workspaces: [{ id: 'w1', name: 'Work', createdAt: 1 }],
      meta: {
        s1: {
          workspaceId: 'w1',
          seen: true,
          authSnapshot: AUTH_SNAPSHOT,
        },
      },
      panes: [],
    });
    await store.close?.();

    const reopened = createSqliteStateStore(dir);
    const loaded = await reopened.load();
    assert.equal(loaded.meta['s1']?.workspaceId, 'w1');
    assert.equal(loaded.meta['s1']?.seen, true);
    assert.deepEqual(loaded.meta['s1']?.authSnapshot, AUTH_SNAPSHOT);

    await reopened.save({
      workspaces: [{ id: 'w1', name: 'Work', createdAt: 1 }],
      meta: { s1: { workspaceId: 'w1', seen: false } },
      panes: [],
    });
    await reopened.close?.();

    const cleared = createSqliteStateStore(dir);
    const loadedAfterClear = await cleared.load();
    assert.equal(loadedAfterClear.meta['s1']?.authSnapshot, undefined);
    await cleared.close?.();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('openWebDatabase migrates legacy session_meta rows without auth_snapshot_json', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'web-auth-snapshot-migrate-'));
  try {
    const legacy = new Database(join(dir, 'dirijen.db'));
    try {
      legacy.exec(`
        CREATE TABLE workspaces (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          panes_json TEXT
        );
        CREATE TABLE session_meta (
          session_id TEXT PRIMARY KEY,
          workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
          seen INTEGER NOT NULL DEFAULT 0,
          unread_turn INTEGER NOT NULL DEFAULT 0,
          archived INTEGER NOT NULL DEFAULT 0,
          custom_title TEXT,
          title_source TEXT,
          prompt_attachments_json TEXT
        );
        INSERT INTO workspaces (id, name, created_at) VALUES ('w1', 'Work', 1);
        INSERT INTO session_meta (session_id, workspace_id, seen) VALUES ('s1', 'w1', 1);
      `);
    } finally {
      legacy.close();
    }

    const db = await openWebDatabase(dir);
    try {
      const columns = db.db.prepare('PRAGMA table_info(session_meta)').all() as Array<{ name: string }>;
      assert.ok(columns.some((column) => column.name === 'auth_snapshot_json'));

      const store = createSqliteStateStore(dir, db);
      const migrated = await store.load();
      assert.equal(migrated.meta['s1']?.workspaceId, 'w1');
      assert.equal(migrated.meta['s1']?.seen, true);
      assert.equal(migrated.meta['s1']?.authSnapshot, undefined);

      await store.save({
        workspaces: [{ id: 'w1', name: 'Work', createdAt: 1 }],
        meta: { s1: { workspaceId: 'w1', authSnapshot: AUTH_SNAPSHOT } },
        panes: [],
      });
      const afterSave = await store.load();
      assert.deepEqual(afterSave.meta['s1']?.authSnapshot, AUTH_SNAPSHOT);
    } finally {
      await db.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('authSnapshot survives client state restart and decorates sessions', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'web-auth-snapshot-client-'));
  try {
    const session = {
      id: 'ses_auth',
      adapterId: 'demo',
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
      parentSessionId: null,
    };
    const clientState = await createClientState(dir);
    const workspace = await clientState.createWorkspace({ name: 'Work' });
    await clientState.onSessionCreated(session as never, workspace.id);
    await clientState.onPromptSubmitted('ses_auth', 'hello', AUTH_SNAPSHOT);
    assert.deepEqual(clientState.decorateSession(session as never).authSnapshot, AUTH_SNAPSHOT);
    await clientState.close();

    const reopened = await createClientState(dir);
    try {
      assert.deepEqual(reopened.decorateSession(session as never).authSnapshot, AUTH_SNAPSHOT);
    } finally {
      await reopened.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
