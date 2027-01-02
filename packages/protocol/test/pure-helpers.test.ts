import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fc from 'fast-check';
import {
  AGENT_ID_EVENT_TYPES,
  type AgentEvent,
  type AgentIdEventType,
  carriesAgentId,
  escapeRegex,
  fnv1a32,
  fnv1a32Hex,
  isAgentIdEventType,
  isRecord,
  ON_NO_ANSWER_VALUES,
  parseJson,
} from '../src/index.ts';
import { fcParams } from './setup-fc.ts';

test('canonical pure helpers are safe and deterministic', async () => {
  assert.equal(isRecord({}), true);
  assert.equal(isRecord(Object.create(null)), true);
  assert.equal(isRecord([]), false);
  assert.equal(isRecord(null), false);
  assert.equal(isRecord('value'), false);

  assert.deepEqual(parseJson('{"a":1}'), { a: 1 });
  assert.deepEqual(parseJson('[1,2]'), [1, 2]);
  assert.equal(parseJson('null'), null);
  assert.equal(parseJson('3'), 3);
  assert.equal(parseJson('{bad'), undefined);
  assert.equal(parseJson(undefined), undefined);
  assert.equal(parseJson({ raw: '{"a":1}' }), undefined);

  assert.equal(escapeRegex('a.b*c?'), 'a\\.b\\*c\\?');
  assert.equal(escapeRegex('[a]+(b){c}|d^$\\'), '\\[a\\]\\+\\(b\\)\\{c\\}\\|d\\^\\$\\\\');

  assert.equal(fnv1a32(''), 0x811c9dc5);
  assert.equal(fnv1a32('a'), 0xe40c292c);
  assert.equal(fnv1a32('foobar'), 0xbf9cf968);
  assert.equal(fnv1a32Hex(''), '811c9dc5');
  assert.equal(fnv1a32Hex('foobar'), 'bf9cf968');

  await fc.assert(
    fc.property(fc.string({ maxLength: 40 }), (value) => {
      assert.equal(new RegExp(`^${escapeRegex(value)}$`).test(value), true);
      const hash = fnv1a32(value);
      assert.ok(hash >= 0 && hash <= 0xffffffff);
      assert.equal(fnv1a32Hex(value), hash.toString(16).padStart(8, '0'));
    }),
    fcParams,
  );

  const jsonArb = fc.oneof(
    fc.integer(),
    fc.string({ maxLength: 20 }),
    fc.boolean(),
    fc.constant(null),
    fc.array(fc.integer(), { maxLength: 4 }),
    fc.dictionary(fc.string({ maxLength: 4 }), fc.integer(), { maxKeys: 4 }),
  );
  await fc.assert(
    fc.property(jsonArb, (value) => {
      const text = JSON.stringify(value);
      assert.deepEqual(parseJson(text), JSON.parse(text));
    }),
    fcParams,
  );
});

const EXPECTED_AGENT_ID_EVENT_TYPES: Record<AgentIdEventType, true> = {
  'text.delta': true,
  'thinking.delta': true,
  'tool.call': true,
  'tool.progress': true,
  'tool.result': true,
  diff: true,
  'task.started': true,
  'subagent.started': true,
  'subagent.finished': true,
};

test('canonical agentId event types match every agentId-carrying AgentEvent variant', () => {
  assert.deepEqual([...AGENT_ID_EVENT_TYPES].sort(), Object.keys(EXPECTED_AGENT_ID_EVENT_TYPES).sort());
  for (const type of AGENT_ID_EVENT_TYPES) {
    assert.equal(isAgentIdEventType(type), true);
    assert.equal(carriesAgentId({ type } as AgentEvent), true);
  }
  assert.equal(isAgentIdEventType('turn.completed'), false);
  assert.equal(isAgentIdEventType('session.created'), false);
  assert.equal(carriesAgentId({ type: 'turn.started' } as AgentEvent), false);
});

test('onNoAnswer vocabulary stays canonical', () => {
  assert.deepEqual([...ON_NO_ANSWER_VALUES], ['deny', 'cancel', 'defer', 'allow_once']);
});
