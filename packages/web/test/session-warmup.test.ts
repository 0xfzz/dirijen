/**
 * Opening a session warms its harness up only for facts the snapshot lacks.
 *
 * The effort catalogue is one of those facts, and it has a tell the others
 * do not: sessions persisted before effort existed carry NO `availableEfforts`
 * field, while `[]` means "learned — this model offers no levels". A
 * fully-hydrated legacy session (commands, MCP status, context window all
 * present) must still warm up when its levels are learnable, or the effort
 * pill never appears until a turn happens to re-announce the config.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Session } from '@dirijen/web-sdk';
import { sessionNeedsWarmup } from '../src/client/hooks/use-sessions.ts';

/** A session with every older fact hydrated and NO effort field (legacy). */
const legacy = (): Session =>
  ({
    id: 's',
    adapterId: 'opencode',
    commands: [{ name: 'compact' }],
    mcpStatus: [],
    usage: { contextTokens: 10_000, contextWindow: 200_000 },
  }) as unknown as Session;

test('a legacy session with no effort field warms up when levels are learnable', () => {
  assert.equal(sessionNeedsWarmup(legacy(), true), true);
});

test('an empty catalogue means "learned none" — no warm-up', () => {
  assert.equal(sessionNeedsWarmup({ ...legacy(), availableEfforts: [] }, true), false);
});

test('a learned catalogue needs no warm-up either', () => {
  assert.equal(sessionNeedsWarmup({ ...legacy(), availableEfforts: [{ id: 'high' }] }, true), false);
});

test('when levels cannot be learned, the missing field alone does not warm up', () => {
  // effortLearnable=false covers both "harness declares no effort" and
  // "levels are statically declared (rendered from the declaration)".
  assert.equal(sessionNeedsWarmup(legacy(), false), false);
});

test('the older hydration facts still trigger a warm-up regardless', () => {
  assert.equal(sessionNeedsWarmup({ ...legacy(), commands: [] }, false), true);
  const withoutMcpStatus = legacy();
  delete withoutMcpStatus.mcpStatus;
  assert.equal(sessionNeedsWarmup({ ...withoutMcpStatus, availableEfforts: [] }, false), true);
  assert.equal(
    sessionNeedsWarmup({ ...legacy(), usage: { contextTokens: 5 }, availableEfforts: [] }, false),
    true,
  );
});
