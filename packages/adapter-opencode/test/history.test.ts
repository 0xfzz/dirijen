import assert from 'node:assert/strict';
import { test } from 'node:test';
import { messagesFromExport } from '../src/opencode-history.ts';

const v2Doc = {
  messages: [
    { id: 'msg_1', time: { created: 5 }, type: 'user', text: 'hi' },
    { id: 'msg_sys', time: { created: 6 }, type: 'system', text: 'The available tools have changed.' },
    {
      id: 'msg_2',
      time: { created: 7, completed: 9 },
      type: 'assistant',
      model: { id: 'deepseek-v4.1-flash-free', providerID: 'opencode' },
      content: [
        { type: 'reasoning', text: 'hm' },
        {
          type: 'tool',
          id: 'call_1',
          name: 'read',
          state: { status: 'completed', input: { path: 'a.txt' }, content: [{ type: 'text', text: 'out' }] },
        },
        {
          type: 'tool',
          id: 'call_2',
          name: 'shell',
          state: { status: 'error', input: { command: 'false' }, error: 'exit 1' },
        },
        { type: 'text', text: 'done' },
      ],
    },
    { id: 'msg_3', time: { created: 10 }, type: 'assistant', content: [] },
  ],
};

const v1Doc = {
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

test('v2 export messages become blocks; system and empty messages are dropped', () => {
  const m = messagesFromExport(v2Doc, 's');
  assert.deepEqual(
    m.map((x) => x.role),
    ['user', 'assistant'],
  );
  assert.deepEqual(m[0]?.blocks, [{ type: 'text', text: 'hi' }]);
  assert.deepEqual(
    m[1]?.blocks.map((b) => b.type),
    ['thinking', 'tool_call', 'tool_call', 'text'],
  );
  const okTool = m[1]?.blocks[1];
  assert.equal(okTool?.type, 'tool_call');
  assert.equal(okTool.id, 'call_1');
  assert.equal(okTool.name, 'read');
  assert.equal(okTool.status, 'ok');
  assert.equal(okTool.output, 'out');
  const errTool = m[1]?.blocks[2];
  assert.equal(errTool?.type, 'tool_call');
  assert.equal(errTool.status, 'failed');
  assert.equal(errTool.output, 'exit 1');
  assert.equal(m[1]?.model, 'opencode/deepseek-v4.1-flash-free');
});

test('v1 export fallback keeps working for legacy exports', () => {
  const m = messagesFromExport(v1Doc, 's');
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
