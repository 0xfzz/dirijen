/**
 * Lifecycle rules of `delegation/state.ts` and the turn reader over arbitrary input.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { StreamItem } from '@dirijen/protocol';
import * as fc from 'fast-check';
import {
  DELEGATION_TRANSITIONS,
  isOpenDelegation,
  nextDelegationState,
  runningStep,
} from '../src/delegation/state.ts';
import { readDelegationTurn } from '../src/delegation/turn-view.ts';
import { DELEGATION_STATES, type DelegationEvent } from '../src/delegation/types.ts';

const events: readonly DelegationEvent[] = [
  'handOver',
  'start',
  'block',
  'resume',
  'complete',
  'fail',
  'cancel',
  'reject',
];

test('only a hand-over lets a planned task start towards its chat', () => {
  for (const event of events) {
    const next = nextDelegationState('planned', event);
    assert.equal(next, event === 'handOver' ? 'submitted' : event === 'cancel' ? 'canceled' : null);
  }
  for (const state of DELEGATION_STATES) {
    if (state !== 'planned') assert.equal(nextDelegationState(state, 'handOver'), null);
  }
});

test('no sequence of events leaves a settled state', async () => {
  await fc.assert(
    fc.property(fc.array(fc.constantFrom(...events), { maxLength: 30 }), (sequence) => {
      let state: (typeof DELEGATION_STATES)[number] = 'planned';
      for (const event of sequence) {
        const next = nextDelegationState(state, event);
        if (!isOpenDelegation(state)) assert.equal(next, null);
        state = next ?? state;
      }
      assert.ok(DELEGATION_STATES.includes(state));
    }),
  );
  for (const state of DELEGATION_STATES) {
    assert.equal(Object.keys(DELEGATION_TRANSITIONS[state]).length > 0, isOpenDelegation(state));
  }
});

const agentItem = fc.record({
  turnId: fc.constantFrom('turn_1', 'turn_2'),
  agentId: fc.option(fc.constant('sub'), { nil: undefined }),
  event: fc.oneof(
    fc.record({ type: fc.constant('text.delta' as const), text: fc.string() }),
    fc.record({ type: fc.constant('tool.call' as const) }),
    fc.record({
      type: fc.constant('turn.completed' as const),
      stopReason: fc.constantFrom('end_turn', 'cancelled'),
    }),
    fc.record({ type: fc.constant('error' as const), message: fc.string(), fatal: fc.boolean() }),
  ),
});

const items = fc.array(agentItem, { maxLength: 40 }).map(
  (list) =>
    list.map(({ turnId, agentId, event }, seq) => ({
      stream: 'agent',
      seq,
      turnId,
      event: agentId === undefined ? event : { ...event, agentId },
    })) as unknown as StreamItem[],
);

test('only the delegated turn’s own words make its reply, and every read is decidable', async () => {
  await fc.assert(
    fc.property(items, fc.boolean(), fc.boolean(), (history, running, blocked) => {
      const turn = readDelegationTurn(history, 'turn_1');
      const own = history.flatMap((item) =>
        item.stream === 'agent' &&
        item.turnId === 'turn_1' &&
        item.event.type === 'text.delta' &&
        !('agentId' in item.event)
          ? [item.event.text]
          : [],
      );
      assert.ok(own.join('').includes(turn.reply));
      const target = { running, blocked, asking: false, archived: false, title: null };
      for (const state of ['working', 'input_required'] as const) {
        const step = runningStep(state, target, turn);
        if (turn.done) assert.ok(step.kind === 'complete' || step.kind === 'fail');
      }
    }),
  );
});
