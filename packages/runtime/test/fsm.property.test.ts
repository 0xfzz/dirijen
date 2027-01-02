/**
 * Property-based invariants for the lifecycle FSM table (`core/fsm.ts`).
 *
 * The table is data, so its safety claims are quantifiable: a live process can
 * always be recorded as dying, no state loops to itself in the table (identity
 * is handled separately), and the strict/non-strict `transition()` contract
 * agrees with `canTransition()` for every pair of states.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { HarnessState } from '@dirijen/protocol';
import { HARNESS_STATES, InvalidStateError } from '@dirijen/protocol';
import * as fc from 'fast-check';
import { canTransition, PROMPTABLE_STATES, TERMINAL_STATES, TRANSITIONS, transition } from '../src/fsm.ts';
import { fcParams } from './setup-fc.ts';

const stateArb = fc.constantFrom(...HARNESS_STATES);
// Constructive "live state": the pool itself excludes terminal states, so no
// run is ever discarded to satisfy a precondition.
const liveStateArb = fc.constantFrom(...HARNESS_STATES.filter((state) => !TERMINAL_STATES.includes(state)));

test('property: every live state can reach every terminal state', async () => {
  await fc.assert(
    fc.property(liveStateArb, (from) => {
      for (const terminal of TERMINAL_STATES) {
        assert.equal(canTransition(from, terminal), true, `${from} -> ${terminal}`);
      }
    }),
    fcParams,
  );
});

test('property: a generated attempt sequence agrees with the table at every step', async () => {
  const attemptsArb = fc.array(fc.tuple(stateArb, stateArb), { maxLength: 12 });
  await fc.assert(
    fc.property(attemptsArb, (attempts) => {
      for (const [from, to] of attempts) {
        const legal = canTransition(from, to);
        let reported = 0;
        const applied = transition(from, to, {
          strict: false,
          onIllegal: () => {
            reported += 1;
          },
        });
        assert.equal(applied, to, 'lenient mode applies the attempt anyway');
        assert.equal(reported, legal ? 0 : 1, `${from} -> ${to} reported iff illegal`);
        if (legal) {
          assert.equal(transition(from, to, { strict: true }), to);
        } else {
          assert.throws(() => transition(from, to, { strict: true }), InvalidStateError);
        }
      }
    }),
    fcParams,
  );
});

test('property: staying in the same state is always legal, terminal states included', async () => {
  await fc.assert(
    fc.property(stateArb, (state) => {
      assert.equal(canTransition(state, state), true);
      assert.equal(transition(state, state, { strict: true }), state);
    }),
    fcParams,
  );
});

test('property: transition() agrees with canTransition() in strict and lenient modes', async () => {
  await fc.assert(
    fc.property(stateArb, stateArb, (from, to) => {
      if (canTransition(from, to)) {
        assert.equal(transition(from, to, { strict: true }), to);
        let reported = 0;
        assert.equal(
          transition(from, to, {
            strict: false,
            onIllegal: () => {
              reported += 1;
            },
          }),
          to,
        );
        assert.equal(reported, 0, 'a legal transition is never reported');
        return;
      }
      assert.throws(() => transition(from, to, { strict: true }), InvalidStateError);
      const messages: string[] = [];
      assert.equal(
        transition(from, to, {
          strict: false,
          onIllegal: (message) => messages.push(message),
        }),
        to,
        'lenient mode applies the transition anyway',
      );
      assert.deepEqual(messages, [`illegal lifecycle transition ${from} -> ${to}`]);
    }),
    fcParams,
  );
});

test('property: the table has no duplicates, self-loops, or unknown targets', async () => {
  await fc.assert(
    fc.property(stateArb, (from) => {
      const targets = TRANSITIONS[from];
      assert.equal(new Set(targets).size, targets.length, `duplicate targets from ${from}`);
      assert.equal(targets.includes(from), false, `${from} lists itself`);
      for (const to of targets) {
        assert.equal((HARNESS_STATES as readonly string[]).includes(to), true, `unknown target ${to}`);
      }
    }),
    fcParams,
  );
});

test('property: unknown can reach every state (a lost process can be reclassified)', async () => {
  await fc.assert(
    fc.property(stateArb, (to) => {
      assert.equal(canTransition('unknown', to), true, `unknown -> ${to}`);
    }),
    fcParams,
  );
});

test('property: blocked is reachable only from working or unknown', async () => {
  await fc.assert(
    fc.property(stateArb, (from) => {
      if (from !== 'blocked' && canTransition(from, 'blocked')) {
        assert.ok(from === 'working' || from === 'unknown', `${from} -> blocked`);
      }
    }),
    fcParams,
  );
});

test('property: blocked can settle to idle when no question survives', () => {
  assert.equal(canTransition('blocked', 'idle'), true);
  assert.equal(transition('blocked', 'idle', { strict: true }), 'idle');
});

test('property: promptable is exactly "not starting and not working"', async () => {
  await fc.assert(
    fc.property(stateArb, (state: HarnessState) => {
      assert.equal(
        (PROMPTABLE_STATES as readonly string[]).includes(state),
        state !== 'starting' && state !== 'working',
      );
      if ((TERMINAL_STATES as readonly string[]).includes(state)) {
        assert.ok((PROMPTABLE_STATES as readonly string[]).includes(state), `${state} restarts by prompt`);
      }
    }),
    fcParams,
  );
});
