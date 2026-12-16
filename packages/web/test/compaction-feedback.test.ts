/**
 * Compaction feedback.
 *
 * Two things had to stop being guesses:
 *
 *   1. the SERVER used to answer `202 accepted` whether the summary was written
 *      or the harness refused ("nothing to compact"), so a client could only say
 *      "requested";
 *   2. the MENU printed that request as a success, in green.
 *
 * The outcome now travels back from `sessions.compact()`, through the route, to
 * `compactionNote()`. These tests pin the wire shape and the sentence a user
 * actually reads.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { defineAdapter } from '@dirijen/protocol/adapter';
import { compactionNote } from '../src/client/thread/controls/compaction-note.ts';
import { boot, createTestSession, post } from './helpers.ts';

test('a completed compaction states the window it saved, in success tone', () => {
  assert.deepEqual(compactionNote({ status: 'completed', tokensBefore: 64_000, tokensAfter: 18_500 }), {
    note: 'Context compacted · 64k → 19k.',
    variant: 'success',
  });
});

test('a completed compaction with no counts still says what happened', () => {
  // codex reports completion without token counts; inventing "0 → 0" would be worse.
  assert.deepEqual(compactionNote({ status: 'completed' }), {
    note: 'Context compacted.',
    variant: 'success',
  });
  assert.deepEqual(compactionNote({ status: 'completed', tokensBefore: 1_000 }), {
    note: 'Context compacted.',
    variant: 'success',
  });
});

test('a failure carries the harness’s own reason, and is not dressed as success', () => {
  assert.deepEqual(compactionNote({ status: 'failed', message: 'Nothing to compact (session too small)' }), {
    note: 'Compaction failed: Nothing to compact (session too small)',
    variant: 'destructive',
  });
  assert.deepEqual(compactionNote({ status: 'failed' }), {
    note: 'Compaction failed.',
    variant: 'destructive',
  });
});

test('an unreported outcome is a warning, not a claim of success', () => {
  assert.deepEqual(compactionNote({ status: 'unknown' }), {
    note: 'Compaction finished, but the harness reported no result.',
    variant: 'warning',
  });
});

/** A hand-written adapter whose only interesting behaviour is compaction. */
const compactable = defineAdapter({
  id: 'compactable',
  name: 'Compactable Harness',
  auth: { allowed: ['none'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
  capabilities: { streaming: true, resume: true, compact: true },
  probe: async () => ({ installed: true, binary: 'compactable', version: '1', auth: { state: 'unknown' } }),
  async *run() {
    yield { type: 'turn.completed', stopReason: 'end_turn' };
  },
  async openSession() {
    return {
      nativeId: 'nat-compact',
      async *send() {
        yield { type: 'session.started', sessionId: 'nat-compact' };
        yield { type: 'turn.completed', stopReason: 'end_turn' };
      },
      async close() {},
      async *compact() {
        yield { type: 'compaction', status: 'started' };
        yield { type: 'compaction', status: 'completed', tokensBefore: 64_000, tokensAfter: 18_500 };
      },
    };
  },
});

test('POST /compact answers with what the harness reported, not a bare 202', async (t) => {
  const b = await boot({ wrappers: { adapters: [compactable], adapterSpecs: [] }, noAuth: true });
  t.after(() => b.dispose());

  // A hand-written adapter cannot ask, so the session must state the policy.
  const created = await createTestSession(b, { adapterId: 'compactable', onNoAnswer: 'deny' });
  const res = await b.call(`/api/sessions/${created.body.id}/compact`, post({}));

  assert.equal(res.status, 200, 'the route awaited the operation, so it can answer for it');
  assert.deepEqual(res.body, { status: 'completed', tokensBefore: 64_000, tokensAfter: 18_500 });

  // The same figures are live session telemetry, so the meter moves without a reload.
  const after = await b.call(`/api/sessions/${created.body.id}`);
  assert.equal(after.body.usage?.contextTokens, 18_500);
});
