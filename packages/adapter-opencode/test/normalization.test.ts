/**
 * Synthetic normalization parity tests for opencode history and projected
 * transcript handling: injected reminders, markup-only turns, internal tools,
 * Read envelopes/line prefixes, base64 placeholders and idempotence.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fc from 'fast-check';
import { messagesFromExport } from '../src/opencode-history.ts';
import { normalizeOpencodeEvent, normalizeOpencodeToolOutput } from '../src/opencode-normalize.ts';
import { fcParams } from './setup-fc.ts';

const READ_OUTPUT =
  '<path>/workspace/a.txt</path>\n<type>file</type>\n<content>\n1: alpha\n2: beta\n\n(End of file - total 2 lines)\n</content>';

test('normalization — opencode history strips noise, markup turns, prefixes and base64', () => {
  const doc = {
    messages: [
      { type: 'user', text: '<system-reminder>ignore</system-reminder>\nwhy did token race?' },
      { type: 'user', text: '<div class="empty">\n</div>' },
      { type: 'user', text: '<local-command-stdout>hidden</local-command-stdout>' },
      {
        type: 'assistant',
        content: [
          { type: 'reasoning', text: '<system-reminder>x</system-reminder>\nchecking' },
          { type: 'text', text: 'see data:image/png;base64,AAAA' },
          { type: 'image', image: 'data:image/png;base64,AAAA' },
          {
            type: 'tool',
            id: 'c1',
            name: 'read',
            state: { status: 'completed', input: { filePath: '/workspace/a.txt' }, output: READ_OUTPUT },
          },
          {
            type: 'tool',
            id: 'c2',
            name: 'todowrite',
            state: { status: 'completed', input: { todos: [] }, output: 'updated' },
          },
        ],
      },
    ],
  };
  const messages = messagesFromExport(doc, 'ses_norm');
  assert.deepEqual(
    messages.map((message) => message.role),
    ['user', 'assistant'],
  );
  assert.equal(
    messages[0]?.blocks[0]?.type === 'text' ? messages[0].blocks[0].text : '',
    'why did token race?',
  );
  const assistant = messages[1];
  assert.ok(assistant);
  const textBlocks = assistant.blocks.filter((block) => block.type === 'text');
  assert.ok(textBlocks.every((block) => block.type === 'text' && !block.text.includes('AAAA')));
  assert.ok(textBlocks.some((block) => block.type === 'text' && block.text.includes('[image: artifact_')));
  const thought = assistant.blocks.find((block) => block.type === 'thinking');
  assert.equal(thought?.type === 'thinking' ? thought.text : '', 'checking');
  const read = assistant.blocks.find((block) => block.type === 'tool_call' && block.id === 'c1');
  assert.ok(read && read.type === 'tool_call');
  assert.equal(read.output, 'alpha\nbeta');
  assert.ok(!read.output?.includes('<content>'));
  const hidden = assistant.blocks.find((block) => block.type === 'tool_call' && block.id === 'c2');
  assert.equal(hidden?.type === 'tool_call' && hidden.briefHidden, true);
});

test('normalization — opencode projected events clean text, envelopes and inline media', () => {
  const textEvent = normalizeOpencodeEvent({
    type: 'text.delta',
    text: '\u001b[31m<system-reminder>x</system-reminder>\nsafe data:image/png;base64,AAAA',
  });
  assert.equal(textEvent.type, 'text.delta');
  assert.ok(textEvent.type === 'text.delta' && textEvent.text.includes('safe'));
  assert.ok(textEvent.type === 'text.delta' && textEvent.text.includes('[image: artifact_'));
  assert.ok(textEvent.type === 'text.delta' && !textEvent.text.includes('\u001b'));

  const rawResultEvent = normalizeOpencodeEvent({
    type: 'tool.result',
    id: 'c1',
    status: 'ok',
    name: 'read',
    result: { output: READ_OUTPUT, metadata: { truncated: false } },
  });
  assert.equal(rawResultEvent.type, 'tool.result');
  if (rawResultEvent.type === 'tool.result') {
    assert.deepEqual(rawResultEvent.result, {
      output: 'alpha\nbeta',
      metadata: { truncated: false },
    });
  }
  const stringResultEvent = normalizeOpencodeEvent({
    type: 'tool.result',
    id: 'c2',
    status: 'ok',
    name: 'read',
    result: READ_OUTPUT,
  });
  assert.equal(
    stringResultEvent.type === 'tool.result' ? stringResultEvent.result : undefined,
    'alpha\nbeta',
  );
});

test('property: opencode tool-output normalization is idempotent', async () => {
  await fc.assert(
    fc.property(fc.string({ maxLength: 120 }), (text) => {
      const once = normalizeOpencodeToolOutput(text, 'read');
      assert.equal(normalizeOpencodeToolOutput(once, 'read'), once);
    }),
    { ...fcParams, numRuns: 80 },
  );
});
