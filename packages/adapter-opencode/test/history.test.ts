import assert from 'node:assert/strict';
import { test } from 'node:test';
import { messagesFromExport } from '../src/opencode-history.ts';

const doc = {
  messages: [
    { info: { role: 'user', time: { created: 5 } }, parts: [{ type: 'text', text: 'hi' }] },
    {
      info: { role: 'assistant', modelID: 'm' },
      parts: [
        { type: 'step-start' },
        { type: 'reasoning', text: 'hm' },
        {
          type: 'tool',
          callID: 'c1',
          tool: 'read',
          state: { status: 'completed', input: { a: 1 }, output: 'out' },
        },
        { type: 'step-finish' },
      ],
    },
    { info: { role: 'assistant' }, parts: [{ type: 'step-start' }] },
  ],
};

test('export parts become blocks; bookkeeping and empty messages are dropped', () => {
  const m = messagesFromExport(doc, 's');
  assert.deepEqual(
    m.map((x) => x.role),
    ['user', 'assistant'],
  );
  assert.deepEqual(
    m[1]?.blocks.map((b) => b.type),
    ['thinking', 'tool_call'],
  );
  const call = m[1]?.blocks[1];
  assert.equal(call?.type === 'tool_call' && call.status, 'ok');
  assert.equal(m[1]?.model, 'm');
});

test('garbage yields nothing', () => {
  assert.deepEqual(messagesFromExport(null, 's'), []);
  assert.deepEqual(messagesFromExport({ messages: 3 }, 's'), []);
});
