/**
 * The browser cache and core must merge `usage` reports by the same rule.
 *
 * A spec rule can list a field it could not read (`usage.contextTokens:
 * undefined`). Core drops absent fields; the client used to spread them, so the
 * end-of-turn report erased the live meter even though the session on the server
 * still had the reading.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Session, StreamItem } from '@dirijen/web-sdk';
import { patchSessionFromEvent } from '../src/client/hooks/use-sessions.ts';

const session = (): Session =>
  ({
    id: 's',
    adapterId: 'harness',
    availableModes: [],
    usage: { contextTokens: 44_000, contextWindow: 200_000, outputTokens: 9 },
  }) as unknown as Session;

const agent = (event: StreamItem['event']): StreamItem =>
  ({ stream: 'agent', seq: 1, at: 1, sessionId: 's', event }) as StreamItem;

test('an all-undefined turn.completed usage is a no-op, not an erasure', () => {
  const patched = patchSessionFromEvent(
    session(),
    agent({
      type: 'turn.completed',
      stopReason: 'end_turn',
      usage: {
        inputTokens: 10,
        outputTokens: undefined,
        contextTokens: undefined,
        contextWindow: undefined,
      } as never,
    }),
  );
  assert.deepEqual(patched?.usage, {
    contextTokens: 44_000,
    contextWindow: 200_000,
    outputTokens: 9,
    inputTokens: 10,
  });
});

test('a usage frame with absent fields keeps the earlier window', () => {
  const patched = patchSessionFromEvent(
    session(),
    agent({
      type: 'usage',
      contextTokens: 61_000,
      contextWindow: undefined,
    } as never),
  );
  assert.deepEqual(patched?.usage, {
    contextTokens: 61_000,
    contextWindow: 200_000,
    outputTokens: 9,
  });
});

test('a completed compaction with counts moves the meter', () => {
  const patched = patchSessionFromEvent(
    session(),
    agent({ type: 'compaction', status: 'completed', tokensBefore: 44_000, tokensAfter: 12_000 }),
  );
  assert.deepEqual(patched?.usage, { contextTokens: 12_000, contextWindow: 200_000, outputTokens: 9 });
});

test('a completed compaction without counts clears the stale numerator', () => {
  const patched = patchSessionFromEvent(session(), agent({ type: 'compaction', status: 'completed' }));
  assert.deepEqual(patched?.usage, { contextWindow: 200_000, outputTokens: 9 });
});

test('a started compaction changes nothing', () => {
  const patched = patchSessionFromEvent(session(), agent({ type: 'compaction', status: 'started' }));
  assert.equal(patched, null);
});

test('a cancelled turn.completed does not replace the meter with its zero usage', () => {
  const patched = patchSessionFromEvent(
    session(),
    agent({
      type: 'turn.completed',
      stopReason: 'cancelled',
      usage: { contextTokens: 0, contextWindow: 200_000 },
    }),
  );
  assert.deepEqual(patched?.usage, {
    contextTokens: 44_000,
    contextWindow: 200_000,
    outputTokens: 9,
  });
});
