import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type AgyStep, decode, messagesFromSteps } from '../src/agy-history.ts';
import { normalizeAgyEvent } from '../src/agy-normalize.ts';

// A tiny protobuf encoder, so the fixtures are bytes like agy writes, not mocks of the decoder.
const varint = (n: number): number[] => {
  const out: number[] = [];
  let v = n;
  while (v > 127) {
    out.push((v & 127) | 128);
    v = Math.floor(v / 128);
  }
  out.push(v);
  return out;
};
const msg = (num: number, body: Uint8Array | string): number[] => {
  const bytes = typeof body === 'string' ? new TextEncoder().encode(body) : body;
  return [...varint(num * 8 + 2), ...varint(bytes.length), ...bytes];
};
const num = (n: number, v: number): number[] => [...varint(n * 8), ...varint(v)];
const bytes = (...parts: number[][]) => Uint8Array.from(parts.flat());

const stamp = (s: number) => msg(1, bytes(num(1, s)));
const user = (idx: number, text: string): AgyStep => ({
  idx,
  type: 14,
  payload: bytes(num(1, 14), msg(5, bytes(stamp(100 + idx))), msg(19, bytes(msg(2, text)))),
});
const model = (idx: number, text: string, call?: { id: string; name: string; args: string }): AgyStep => ({
  idx,
  type: 15,
  payload: bytes(
    num(1, 15),
    msg(5, bytes(stamp(100 + idx))),
    msg(
      20,
      bytes(
        msg(1, text),
        ...(call ? [msg(7, bytes(msg(1, call.id), msg(2, call.name), msg(3, call.args)))] : []),
      ),
    ),
  ),
});
const result = (idx: number, id: string, out: string): AgyStep => ({
  idx,
  type: 132,
  payload: bytes(
    num(1, 132),
    msg(5, bytes(msg(4, bytes(msg(1, id))))),
    msg(140, bytes(msg(2, bytes(msg(1, out))))),
  ),
});

const steps: AgyStep[] = [
  user(0, 'hello'),
  model(1, '', { id: 'c1', name: 'grep_search', args: '{"Query":"x"}' }),
  result(2, 'c1', '{"hits":1}'),
  model(3, 'found it'),
  { idx: 4, type: 101, payload: bytes(msg(1, 'system noise')) },
  user(5, 'thanks'),
];

test('the decoder reads fields and refuses bytes that are not a message', () => {
  assert.equal(decode(bytes(msg(2, 'hi')))?.[0]?.num, 2);
  assert.equal(decode(Uint8Array.from([0xff, 0xff])), undefined);
});

test('user turns, model replies and tool results become one readable thread', () => {
  const m = messagesFromSteps(steps, 's');
  assert.deepEqual(
    m.map((x) => x.role),
    ['user', 'assistant', 'user'],
  );
  const reply = m[1];
  assert.deepEqual(
    reply?.blocks.map((b) => b.type),
    ['tool_call', 'text'],
  );
  const call = reply?.blocks[0];
  assert.equal(call?.type === 'tool_call' && call.name, 'grep_search');
  assert.equal(call?.type === 'tool_call' && call.status, 'ok');
  assert.deepEqual(call?.type === 'tool_call' && call.input, { Query: 'x' });
});

test('injected system steps are not the conversation, and timestamps are read', () => {
  const m = messagesFromSteps(steps, 's');
  assert.equal(m.length, 3);
  assert.equal(m[0]?.at, 100_000);
});

test('a step that is not a message is skipped, not fatal', () => {
  const broken: AgyStep = { idx: 9, type: 15, payload: Uint8Array.from([0xff, 0xff, 0xff]) };
  assert.equal(messagesFromSteps([user(0, 'a'), broken], 's').length, 1);
});

test('normalization triggers, prefixes, internal tools and media placeholders are handled', () => {
  const stepsWithNoise: AgyStep[] = [
    user(0, '<system-reminder>ignore</system-reminder>\nwhy did token race?'),
    user(1, '<div class="empty">\n</div>'),
    user(2, '<local-command-stdout>hidden</local-command-stdout>'),
    model(3, '', { id: 'c1', name: 'todo_write', args: '{}' }),
    model(4, '', { id: 'c2', name: 'read_file', args: '{"Path":"a.txt"}' }),
    result(5, 'c2', '1: alpha\n2: beta'),
    model(6, 'saw data:image/png;base64,AAAA'),
  ];
  const messages = messagesFromSteps(stepsWithNoise, 's');
  assert.deepEqual(
    messages.map((message) => message.role),
    ['user', 'assistant'],
  );
  assert.equal(
    messages[0]?.blocks[0]?.type === 'text' ? messages[0].blocks[0].text : '',
    'why did token race?',
  );
  const assistant = messages[1];
  assert.deepEqual(
    assistant?.blocks.map((block) => block.type),
    ['tool_call', 'tool_call', 'text'],
  );
  const hidden = assistant?.blocks[0];
  assert.equal(hidden?.type === 'tool_call' && hidden.briefHidden, true);
  const read = assistant?.blocks[1];
  assert.equal(read?.type === 'tool_call' && read.output, 'alpha\nbeta');
  const text = assistant?.blocks[2];
  assert.ok(text?.type === 'text' && text.text.includes('[image: artifact_'));
  assert.ok(text?.type === 'text' && !text.text.includes('AAAA'));

  const projected = normalizeAgyEvent({
    type: 'tool.result',
    id: 'c2',
    status: 'ok',
    name: 'read_file',
    result: '1→alpha\n2\tbeta',
  });
  assert.equal(projected.type === 'tool.result' ? projected.result : undefined, 'alpha\nbeta');
});
