/**
 * Synthetic normalization parity tests for Pi native history and projected
 * events: XML/noise removal, pure-markup hiding, internal tool hints, media
 * placeholders, Read-style line prefixes, event wrappers and idempotence.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type AgentEvent, defineAdapter } from '@dirijen/protocol/adapter';
import * as fc from 'fast-check';
import { foldPiTranscript } from '../src/pi-history.ts';
import { normalizePiEvent, normalizePiToolOutput, withPiNormalization } from '../src/pi-normalize.ts';
import { fcParams } from './setup-fc.ts';

const RAW_IMAGE = 'QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo=';

function line(value: unknown): string {
  return JSON.stringify(value);
}

test('normalization — Pi native history strips noise, markup turns, prefixes and media', () => {
  const jsonl = [
    line({ type: 'session', version: 3, id: 'ses_1', cwd: '/workspace' }),
    line({ type: 'message', message: { role: 'system', content: 'system noise' } }),
    line({ type: 'message', message: { role: 'user', content: '<div class="empty">\n</div>' } }),
    line({
      type: 'message',
      message: {
        role: 'user',
        content: [{ type: 'text', text: '<system-reminder>ignore</system-reminder>\nwhy did token race?' }],
        timestamp: 100,
      },
    }),
    line({
      type: 'message',
      message: {
        role: 'user',
        content: [
          { type: 'text', text: 'look' },
          { type: 'image', data: `data:image/png;base64,${RAW_IMAGE}` },
        ],
        timestamp: 200,
      },
    }),
    line({
      type: 'message',
      message: {
        role: 'assistant',
        provider: 'acme',
        model: 'model-one',
        content: [
          { type: 'text', text: `\u001b[31msafe data:image/png;base64,${RAW_IMAGE}` },
          { type: 'thinking', thinking: '<system-reminder>x</system-reminder>\nchecked' },
          { type: 'image', data: `data:image/png;base64,${RAW_IMAGE}` },
          { type: 'toolCall', id: 'tc1', name: 'read', arguments: { path: '/workspace/a.ts' } },
          { type: 'toolCall', id: 'tc2', name: 'todo_write', arguments: { items: [] } },
        ],
        timestamp: 300,
      },
    }),
    line({
      type: 'message',
      message: {
        role: 'toolResult',
        toolCallId: 'tc1',
        content: [{ type: 'text', text: '1→alpha\n2\tbeta' }],
        isError: false,
        timestamp: 400,
      },
    }),
    line({
      type: 'message',
      message: {
        role: 'toolResult',
        toolCallId: 'tc2',
        content: [{ type: 'text', text: 'updated' }],
        isError: false,
        timestamp: 500,
      },
    }),
    line({
      type: 'message',
      message: {
        role: 'bashExecution',
        command: 'cat a.txt',
        output: '1: gamma\n2: delta',
        exitCode: 0,
        cancelled: false,
        timestamp: 600,
      },
    }),
  ].join('\n');
  const messages = foldPiTranscript(jsonl, 'ses_1');
  assert.deepEqual(
    messages.map((message) => message.role),
    ['user', 'user', 'assistant', 'tool'],
  );
  const firstUser = messages[0];
  assert.equal(firstUser?.blocks[0]?.type === 'text' ? firstUser.blocks[0].text : '', 'why did token race?');
  const secondUser = messages[1];
  assert.ok(secondUser?.blocks[0]?.type === 'text');
  assert.ok(secondUser.blocks[0].text.includes('look'));
  assert.ok(secondUser.blocks[0].text.includes('[image: artifact_'));
  assert.ok(!secondUser.blocks[0].text.includes(RAW_IMAGE));

  const assistant = messages[2];
  assert.ok(assistant);
  const textBlocks = assistant.blocks.filter((block) => block.type === 'text');
  assert.ok(textBlocks.length >= 2, 'assistant text plus media placeholder remain');
  assert.ok(textBlocks.every((block) => block.type === 'text' && !block.text.includes(RAW_IMAGE)));
  assert.ok(textBlocks.some((block) => block.type === 'text' && block.text.includes('safe')));
  assert.ok(textBlocks.some((block) => block.type === 'text' && block.text.includes('[image: artifact_')));
  const thought = assistant.blocks.find((block) => block.type === 'thinking');
  assert.equal(thought?.type === 'thinking' ? thought.text : '', 'checked');
  const read = assistant.blocks.find((block) => block.type === 'tool_call' && block.id === 'tc1');
  assert.equal(read?.type === 'tool_call' ? read.output : undefined, 'alpha\nbeta');
  const internal = assistant.blocks.find((block) => block.type === 'tool_call' && block.id === 'tc2');
  assert.equal(internal?.type === 'tool_call' && internal.kind, 'think');
  assert.equal(internal?.type === 'tool_call' && internal.briefHidden, true);
  assert.equal(internal?.type === 'tool_call' && internal.activity?.operation, 'plan');

  const bash = messages[3];
  assert.equal(bash?.role, 'tool');
  const bashCall = bash?.blocks[0];
  assert.equal(bashCall?.type === 'tool_call' ? bashCall.output : undefined, '1: gamma\n2: delta');
  assert.ok(!JSON.stringify(messages).includes(RAW_IMAGE));
  assert.ok(!JSON.stringify(messages).includes('<system-reminder>'));
});

test('normalization — Pi projected events and wrapper clean text, results and internal tools', async () => {
  const textEvent = normalizePiEvent({
    type: 'text.delta',
    text: `\u001b[31m<system-reminder>x</system-reminder>\nsafe data:image/png;base64,${RAW_IMAGE}`,
  });
  assert.equal(textEvent.type, 'text.delta');
  assert.ok(textEvent.type === 'text.delta' && textEvent.text.includes('safe'));
  assert.ok(textEvent.type === 'text.delta' && textEvent.text.includes('[image: artifact_'));
  assert.ok(!JSON.stringify(textEvent).includes(RAW_IMAGE));

  const resultEvent = normalizePiEvent({
    type: 'tool.result',
    id: 'tc1',
    status: 'ok',
    result: { exitCode: 0, output: '1→alpha\n2\tbeta' },
  });
  assert.deepEqual(resultEvent.type === 'tool.result' ? resultEvent.result : undefined, {
    exitCode: 0,
    output: '1→alpha\n2\tbeta',
  });
  const mediaResult = normalizePiEvent({
    type: 'tool.result',
    id: 'tc2',
    status: 'ok',
    result: `data:image/png;base64,${RAW_IMAGE}`,
  });
  assert.ok(
    mediaResult.type === 'tool.result' &&
      typeof mediaResult.result === 'string' &&
      mediaResult.result.includes('[image: artifact_'),
  );

  const internalCall = normalizePiEvent({
    type: 'tool.call',
    id: 'p1',
    name: 'update_plan',
    kind: 'other',
    input: { image: `data:image/png;base64,${RAW_IMAGE}` },
    activity: { operation: 'other', label: 'Other' },
  });
  assert.equal(internalCall.type, 'tool.call');
  if (internalCall.type === 'tool.call') {
    assert.equal(internalCall.kind, 'think');
    assert.equal(internalCall.activity?.operation, 'plan');
    assert.ok(!JSON.stringify(internalCall.input).includes(RAW_IMAGE));
  }

  const base = defineAdapter({
    id: 'synthetic-normalize',
    name: 'Synthetic normalize',
    tier: 'T2',
    probe: async () => ({
      installed: true,
      binary: 'synthetic',
      version: '1',
      auth: { state: 'unknown' },
    }),
    capabilities: { streaming: true },
    auth: { allowed: ['none'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
    attention: {
      structured: false,
      kinds: [],
      outcomes: [],
      persistence: 'none',
      policyBinding: false,
      policyIntercept: false,
    },
    onNoAnswer: 'deny',
    async *run() {
      yield { type: 'text.delta', text: '\u001b[31m<system-reminder>x</system-reminder>\nsafe' };
      yield { type: 'turn.completed', stopReason: 'end_turn' };
    },
    async openSession() {
      return {
        nativeId: 'ses_1',
        async *send() {
          yield { type: 'text.delta', text: `data:image/png;base64,${RAW_IMAGE}` };
          yield { type: 'turn.completed', stopReason: 'end_turn' };
        },
        async close() {},
      };
    },
  });
  const wrapped = withPiNormalization(base);
  const runEvents: AgentEvent[] = [];
  for await (const event of wrapped.run({
    sessionId: 'ses_1',
    cwd: '/workspace',
    prompt: 'hi',
    attention: { canAsk: false, interactive: false, onNoAnswer: 'deny' },
  })) {
    runEvents.push(event);
  }
  const runText = runEvents.find((event) => event.type === 'text.delta');
  assert.equal(runText?.type === 'text.delta' ? runText.text : '', 'safe');

  const session = await wrapped.openSession?.({
    sessionId: 'ses_1',
    cwd: '/workspace',
  });
  assert.ok(session);
  const sent: AgentEvent[] = [];
  for await (const event of session.send({
    sessionId: 'ses_1',
    cwd: '/workspace',
    prompt: 'hi',
    attention: { canAsk: false, interactive: false, onNoAnswer: 'deny' },
  })) {
    sent.push(event);
  }
  const sentText = sent.find((event) => event.type === 'text.delta');
  assert.ok(sentText?.type === 'text.delta' && sentText.text.includes('[image: artifact_'));
  assert.ok(sentText?.type === 'text.delta' && !sentText.text.includes(RAW_IMAGE));
  await session.close();
});

test('property: Pi normalization is idempotent on synthetic inputs', async () => {
  await fc.assert(
    fc.property(fc.string({ maxLength: 120 }), (text) => {
      const once = normalizePiToolOutput(text);
      assert.equal(normalizePiToolOutput(once), once);
      const event = normalizePiEvent({ type: 'text.delta', text });
      assert.deepEqual(normalizePiEvent(event), event);
    }),
    { ...fcParams, numRuns: 80 },
  );
});
