/**
 * Thread snapshot store retention: published transcripts are capped (LRU)
 * so a long-lived shell cannot retain every visited session forever.
 * Each test imports a fresh module instance (query cache-buster) so the
 * module-level store starts empty.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Message } from '@dirijen/web-sdk';

function messages(sessionId: string, marker: string): Message[] {
  return [
    {
      id: `msg_${sessionId}`,
      sessionId,
      seq: 1,
      at: 1000,
      role: 'user',
      turnId: 'turn_1',
      blocks: [{ type: 'text', text: marker }],
    },
  ];
}

async function freshStore(tag: string) {
  return import(`../src/client/thread/thread-snapshot-store.ts?${tag}`);
}

test('snapshot store evicts least-recently-published sessions past the cap', async () => {
  const store = await freshStore('cap-test-1');
  const total = store.MAX_SNAPSHOT_SESSIONS + 4;
  for (let i = 0; i < total; i += 1) {
    store.publishThreadMessages(`ses_snap_${i}`, messages(`ses_snap_${i}`, `m${i}`));
  }
  // Oldest 4 evicted; newest MAX retained.
  for (let i = 0; i < 4; i += 1) {
    assert.deepEqual(store.getThreadMessages(`ses_snap_${i}`), [], `ses_snap_${i} should be evicted`);
  }
  for (let i = 4; i < total; i += 1) {
    assert.equal(store.getThreadMessages(`ses_snap_${i}`).length, 1, `ses_snap_${i} should be retained`);
  }
});

test('republishing refreshes recency so the session survives eviction', async () => {
  const store = await freshStore('cap-test-2');
  store.publishThreadMessages('ses_snap_old', messages('ses_snap_old', 'before'));
  for (let i = 0; i < store.MAX_SNAPSHOT_SESSIONS - 1; i += 1) {
    store.publishThreadMessages(`ses_snap_filler_${i}`, messages(`ses_snap_filler_${i}`, 'f'));
  }
  // Full at cap. Refresh the oldest entry, then overflow by one: the victim
  // must be the oldest filler, not the refreshed session.
  store.publishThreadMessages('ses_snap_old', messages('ses_snap_old', 'after'));
  store.publishThreadMessages('ses_snap_newcomer', messages('ses_snap_newcomer', 'n'));
  assert.equal(store.getThreadMessages('ses_snap_old').length, 1, 'refreshed session retained');
  assert.deepEqual(store.getThreadMessages('ses_snap_filler_0'), [], 'oldest filler evicted first');
});
