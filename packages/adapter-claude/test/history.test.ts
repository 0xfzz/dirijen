import assert from 'node:assert/strict';
import { test } from 'node:test';
import { foldTranscript, pageOf } from '../src/claude-history.ts';

const line = (o: unknown) => JSON.stringify(o);
const T = [
  line({
    type: 'user',
    timestamp: '2026-11-01T10:00:00Z',
    message: { role: 'user', content: [{ type: 'text', text: 'hi' }] },
  }),
  line({
    type: 'assistant',
    message: { id: 'm1', model: 'x', content: [{ type: 'thinking', thinking: 'hm' }] },
  }),
  line({
    type: 'assistant',
    message: { id: 'm1', content: [{ type: 'tool_use', id: 't1', name: 'bash', input: { c: 1 } }] },
  }),
  line({
    type: 'user',
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'out' }] },
  }),
  line({ type: 'assistant', message: { id: 'm2', content: [{ type: 'text', text: 'done' }] } }),
  line({
    type: 'assistant',
    isSidechain: true,
    message: { id: 'm3', content: [{ type: 'text', text: 'sub' }] },
  }),
  '{"type":"assistant","message":{"id":"cut',
].join('\n');

test('lines of one model message merge, and a tool result lands on its call', () => {
  const m = foldTranscript(T, 's');
  assert.deepEqual(
    m.map((x) => x.role),
    ['user', 'assistant', 'assistant'],
  );
  const call = m[1]?.blocks.find((b) => b.type === 'tool_call');
  assert.equal(call?.type === 'tool_call' && call.status, 'ok');
  assert.equal(call?.type === 'tool_call' && call.output, 'out');
});

test('sidechains and a half-written last line are skipped', () => {
  assert.equal(foldTranscript(T, 's').length, 3);
});

test('paging walks back to the oldest with no gap or repeat', () => {
  const all = foldTranscript(T, 's');
  const first = pageOf(all, undefined, 2);
  assert.deepEqual(
    first.messages.map((x) => x.seq),
    all.slice(1).map((x) => x.seq),
  );
  const second = pageOf(all, first.nextCursor, 2);
  assert.equal(second.nextCursor, undefined);
  assert.equal(second.messages[0]?.seq, all[0]?.seq);
});

test('a bad cursor is refused', () => {
  assert.throws(() => pageOf(foldTranscript(T, 's'), 'x', 2));
  assert.throws(() => pageOf(foldTranscript(T, 's'), '99', 2));
});
