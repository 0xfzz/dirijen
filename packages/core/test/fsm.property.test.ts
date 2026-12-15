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
import * as fc from 'fast-check';
import type { HarnessState } from '../src/contract/state.ts';
import { HARNESS_STATES } from '../src/contract/state.ts';
import { InvalidStateError } from '../src/core/errors.ts';
import {
  canTransition,
  PROMPTABLE_STATES,
  TERMINAL_STATES,
  TRANSITIONS,
  transition,
} from '../src/core/fsm.ts';

const stateArb = fc.constantFrom(...HARNESS_STATES);

test('property: every live state can reach every terminal state', () => {
  fc.assert(
    fc.property(stateArb, (from) => {
      fc.pre(!(TERMINAL_STATES as readonly string[]).includes(from));
      for (const terminal of TERMINAL_STATES) {
        assert.equal(canTransition(from, terminal), true, `${from} -> ${terminal}`);
      }
    }),
  );
});

test('property: staying in the same state is always legal, terminal states included', () => {
  fc.assert(
    fc.property(stateArb, (state) => {
      assert.equal(canTransition(state, state), true);
      assert.equal(transition(state, state, { strict: true }), state);
    }),
  );
});

test('property: transition() agrees with canTransition() in strict and lenient modes', () => {
  fc.assert(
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
  );
});

test('property: the table has no duplicates, self-loops, or unknown targets', () => {
  fc.assert(
    fc.property(stateArb, (from) => {
      const targets = TRANSITIONS[from];
      assert.equal(new Set(targets).size, targets.length, `duplicate targets from ${from}`);
      assert.equal(targets.includes(from), false, `${from} lists itself`);
      for (const to of targets) {
        assert.equal((HARNESS_STATES as readonly string[]).includes(to), true, `unknown target ${to}`);
      }
    }),
  );
});

test('property: unknown can reach every state (a lost process can be reclassified)', () => {
  fc.assert(
    fc.property(stateArb, (to) => {
      assert.equal(canTransition('unknown', to), true, `unknown -> ${to}`);
    }),
  );
});

test('property: blocked is reachable only from working or unknown', () => {
  fc.assert(
    fc.property(stateArb, (from) => {
      if (from !== 'blocked' && canTransition(from, 'blocked')) {
        assert.ok(from === 'working' || from === 'unknown', `${from} -> blocked`);
      }
    }),
  );
});

test('property: promptable is exactly "not starting and not working"', () => {
  fc.assert(
    fc.property(stateArb, (state: HarnessState) => {
      assert.equal(
        (PROMPTABLE_STATES as readonly string[]).includes(state),
        state !== 'starting' && state !== 'working',
      );
      if ((TERMINAL_STATES as readonly string[]).includes(state)) {
        assert.ok((PROMPTABLE_STATES as readonly string[]).includes(state), `${state} restarts by prompt`);
      }
    }),
  );
});
