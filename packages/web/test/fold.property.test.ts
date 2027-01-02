/**
 * Differential oracle: the live client folder (`client/thread/fold`) must
 * equal core's projector (`@dirijen/protocol` `project`) for arbitrary generated
 * streams built from the item kinds in `fold.test.ts` — prompt submissions,
 * text/thinking deltas, tool call/progress/result triples, turn completions,
 * and an optional rollback of the last turn. Batch folding must match
 * sequential folding too.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { StreamItem as CoreStreamItem, ToolStatus } from '@dirijen/protocol';
import { project } from '@dirijen/runtime';
import * as fc from 'fast-check';
import { createFolder } from '../src/client/thread/fold.ts';
import { fcParams } from './setup-fc.ts';

const SESSION_ID = 'ses_prop';
const AT_BASE = 1_800_000_000_000;

type Step =
  | { kind: 'text'; text: string }
  | { kind: 'thinking'; text: string }
  | { kind: 'tool'; id: string; name: string; progress: string[]; status: ToolStatus; result: string };

const stepArb: fc.Arbitrary<Step> = fc.oneof(
  fc.record({ kind: fc.constant<'text'>('text'), text: fc.string({ unit: 'binary' }) }),
  fc.record({ kind: fc.constant<'thinking'>('thinking'), text: fc.string({ unit: 'binary' }) }),
  fc.record({
    kind: fc.constant<'tool'>('tool'),
    id: fc
      .tuple(fc.constantFrom('t', 'tool'), fc.string({ unit: 'binary' }))
      .map(([lead, rest]) => `${lead}-${rest}`),
    name: fc.string({ unit: 'binary' }),
    progress: fc.array(fc.string({ unit: 'binary' }), { maxLength: 3 }),
    status: fc.constantFrom<ToolStatus>('ok', 'failed', 'declined'),
    result: fc.string({ unit: 'binary' }),
  }),
);

interface TurnSpec {
  prompt: string;
  steps: Step[];
  completed: boolean;
  stopReason: string;
}

const turnArb: fc.Arbitrary<TurnSpec> = fc.record({
  prompt: fc.string({ unit: 'binary' }),
  steps: fc.array(stepArb, { maxLength: 3 }),
  completed: fc.boolean(),
  stopReason: fc.constantFrom('end_turn', 'stop_sequence', 'max_tokens'),
});

function buildStream(turns: readonly TurnSpec[], rollbackLast: boolean): CoreStreamItem[] {
  const items: CoreStreamItem[] = [];
  let seq = 0;
  const push = (item: CoreStreamItem) => {
    seq += 1;
    items.push({ ...item, seq, at: AT_BASE + seq });
  };

  turns.forEach((turn, index) => {
    const turnId = `turn-${index}`;
    push({
      stream: 'runtime',
      seq: 0,
      at: 0,
      sessionId: SESSION_ID,
      event: { type: 'prompt.submitted', sessionId: SESSION_ID, turnId, text: turn.prompt },
    });
    for (const step of turn.steps) {
      const agent = (event: Extract<CoreStreamItem, { stream: 'agent' }>['event']): CoreStreamItem => ({
        stream: 'agent',
        seq: 0,
        at: 0,
        sessionId: SESSION_ID,
        adapterId: 'demo',
        parentSessionId: null,
        turnId,
        event,
      });
      if (step.kind === 'text') {
        push(agent({ type: 'text.delta', text: step.text }));
      } else if (step.kind === 'thinking') {
        push(agent({ type: 'thinking.delta', text: step.text }));
      } else {
        push(agent({ type: 'tool.call', id: step.id, name: step.name }));
        for (const output of step.progress) push(agent({ type: 'tool.progress', id: step.id, output }));
        push(agent({ type: 'tool.result', id: step.id, status: step.status, result: step.result }));
      }
    }
    if (turn.completed) {
      push({
        stream: 'agent',
        seq: 0,
        at: 0,
        sessionId: SESSION_ID,
        adapterId: 'demo',
        parentSessionId: null,
        turnId,
        event: { type: 'turn.completed', stopReason: turn.stopReason },
      });
    }
  });

  if (rollbackLast && turns.length > 0) {
    push({
      stream: 'runtime',
      seq: 0,
      at: 0,
      sessionId: SESSION_ID,
      event: { type: 'session.rolledBack', sessionId: SESSION_ID, turnId: `turn-${turns.length - 1}` },
    });
  }
  return items;
}

/**
 * Known divergence, documented rather than hidden: fold's `tool_call` blocks
 * carry present-`undefined` optional keys (`input`/`kind`/`locations`/`title`)
 * when the event omits them, where core's projector omits the keys. The two
 * are wire-identical (JSON drops undefined), so the differential compares
 * after dropping undefined-valued keys on both sides. Fixing fold.ts to omit
 * the keys would make the strict comparison pass; until then this helper is
 * the precise extent of the difference.
 */
function stripUndefinedKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripUndefinedKeys);
  if (typeof value === 'object' && value !== null) {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      if (entry !== undefined) out[key] = stripUndefinedKeys(entry);
    }
    return out;
  }
  return value;
}

test('property: live fold equals core projection for generated streams', async () => {
  await fc.assert(
    fc.property(fc.array(turnArb, { maxLength: 3 }), fc.boolean(), (turns, rollbackLast) => {
      const items = buildStream(turns, rollbackLast);

      const sequential = createFolder([]);
      for (const item of items) sequential.apply(item);
      assert.deepEqual(
        stripUndefinedKeys(sequential.messages()),
        stripUndefinedKeys(project(items)),
        'sequential fold matches core project (modulo present-undefined tool_call keys)',
      );

      const batched = createFolder([]);
      batched.applyBatch(items);
      assert.deepEqual(batched.messages(), sequential.messages(), 'batch fold matches sequential fold');
    }),
    { ...fcParams, numRuns: 100 },
  );
});
