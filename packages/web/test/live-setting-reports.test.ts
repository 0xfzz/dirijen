/**
 * The SSE client patches the cached session from runtime events. A model/mode
 * change is a selection made HERE, not a harness report: the report from the
 * previous turn must not stay on screen as "Active: <old value>" while the new
 * selection is pending.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Session, StreamItem } from '@dirijen/web-sdk';
import { patchSessionFromEvent } from '../src/client/hooks/use-sessions.ts';

const session = (over: Partial<Session> = {}): Session =>
  ({
    id: 's',
    adapterId: 'harness',
    availableModes: [],
    model: 'old-model',
    activeModel: 'old-model',
    usage: { contextTokens: 44_000, contextWindow: 200_000 },
    permissionMode: 'plan',
    modeCurrent: 'plan',
    ...over,
  }) as Session;

const runtime = (event: StreamItem['event'], stream: 'runtime' | 'agent' = 'runtime'): StreamItem =>
  ({ stream, seq: 1, at: 1, sessionId: 's', event }) as StreamItem;

test('a session.model frame drops the report from the previous turn', () => {
  const patched = patchSessionFromEvent(
    session(),
    runtime({ type: 'session.model', sessionId: 's', model: 'new-model' }),
  );
  assert.equal(patched?.model, 'new-model');
  assert.equal(patched?.activeModel, undefined, 'no stale "Active: old-model"');
  assert.deepEqual(
    patched?.usage,
    { contextTokens: 44_000 },
    'the old model window is gone but occupancy stays',
  );
  assert.equal(patched?.modeCurrent, 'plan', 'unrelated reports are untouched');
});

test('resetting the model drops the report too', () => {
  const patched = patchSessionFromEvent(
    session(),
    runtime({ type: 'session.model', sessionId: 's', model: null }),
  );
  assert.equal(patched?.model, undefined);
  assert.equal(patched?.activeModel, undefined);
  assert.deepEqual(patched?.usage, { contextTokens: 44_000 });
});

test('a session.mode frame drops the old mode report', () => {
  const patched = patchSessionFromEvent(
    session(),
    runtime({ type: 'session.mode', sessionId: 's', permissionMode: 'default' }),
  );
  assert.equal(patched?.permissionMode, 'default');
  assert.equal(patched?.modeCurrent, undefined);
  assert.equal(patched?.activeModel, 'old-model', 'unrelated reports are untouched');
});

test('a new harness report repopulates the active model', () => {
  const patched = patchSessionFromEvent(
    session({ model: 'new-model' }),
    runtime({ type: 'session.started', sessionId: 'native-1', model: 'new-model' }, 'agent'),
  );
  assert.equal(patched?.activeModel, 'new-model');
});

test('a session.model frame resets the learned effort catalogue to unlearned so warm-up retries', () => {
  const patched = patchSessionFromEvent(
    session({ availableEfforts: [{ id: 'low' }, { id: 'high' }], activeEffort: 'low' }),
    runtime({ type: 'session.model', sessionId: 's', model: 'new-model' }),
  );
  assert.equal(patched?.availableEfforts, undefined, 'not learned-empty');
  assert.equal(patched?.activeEffort, undefined);
});
