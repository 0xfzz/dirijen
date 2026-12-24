import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { openWebDatabase } from '../src/server/state/sqlite-db.ts';
import { createSqliteStateStore } from '../src/server/state/store.ts';

test('listPromptHistory treats %, _, and backslash as literal substring characters', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'web-prompt-history-'));
  const db = await openWebDatabase(dir);
  const store = createSqliteStateStore(dir, db);
  try {
    db.db.prepare('INSERT INTO workspaces (id, name, created_at) VALUES (?, ?, ?)').run('w1', 'W', 1);
    db.db.prepare('INSERT INTO session_meta (session_id, workspace_id) VALUES (?, ?)').run('s1', 'w1');
    store.recordPromptHistory?.('s1', 'w1', 'hello world', 1);
    store.recordPromptHistory?.('s1', 'w1', '100% done', 2);
    store.recordPromptHistory?.('s1', 'w1', 'a_b', 3);
    store.recordPromptHistory?.('s1', 'w1', 'axb', 4);
    store.recordPromptHistory?.('s1', 'w1', 'back\\slash', 5);
    store.recordPromptHistory?.('s1', 'w1', 'TOOLS 50%', 6);

    const texts = (q: string): string[] =>
      (store.listPromptHistory?.({ workspaceId: 'w1', q }) ?? []).map((entry) => entry.text);

    assert.deepEqual(texts('%'), ['TOOLS 50%', '100% done']);
    assert.deepEqual(texts('_'), ['a_b']);
    assert.deepEqual(texts('a_b'), ['a_b']);
    assert.deepEqual(texts('50%'), ['TOOLS 50%']);
    assert.deepEqual(texts('\\'), ['back\\slash']);
  } finally {
    await store.close?.();
    await db.close();
    await rm(dir, { recursive: true, force: true });
  }
});
