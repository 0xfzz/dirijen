/**
 * Synthetic normalization parity tests for Codex native history and projected
 * events: XML/noise removal, pure-markup hiding, internal plan tools, Read-style
 * line prefixes, media placeholders, event wrappers and fast-check idempotence.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type AgentEvent, defineAdapter } from '@dirijen/protocol/adapter';
import * as fc from 'fast-check';
import { messagesFromCodexThread } from '../src/codex-history-pure.ts';
import {
  normalizeCodexEvent,
  normalizeCodexToolOutput,
  withCodexNormalization,
} from '../src/codex-normalize.ts';
import { fcParams } from './setup-fc.ts';

const RAW_IMAGE = 'QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo=';

test('normalization — Codex native history strips noise, markup turns, prefixes and media', () => {
  const thread = {
    turns: [
      {
        startedAt: 1795924690,
        items: [
          {
            type: 'userMessage',
            id: 'u_pure_markup',
            content: [{ type: 'text', text: '<div class="empty">\n</div>' }],
          },
          {
            type: 'userMessage',
            id: 'u1',
            content: [
              {
                type: 'text',
                text: '<system-reminder>ignore this</system-reminder>\nwhy did token race?',
              },
              { type: 'input_image', image_url: `data:image/png;base64,${RAW_IMAGE}` },
            ],
          },
          {
            type: 'reasoning',
            id: 'r1',
            summary: ['<system-reminder>hidden</system-reminder>\nreading status'],
          },
          {
            type: 'agentMessage',
            id: 'a1',
            text: `\u001b[31msee data:image/png;base64,${RAW_IMAGE}`,
          },
          {
            type: 'commandExecution',
            id: 'c1',
            command: 'cat a.ts',
            status: 'completed',
            exitCode: 0,
            aggregatedOutput: '1→alpha\n2\tbeta',
          },
          {
            type: 'update_plan',
            id: 'p1',
            steps: [{ step: 'Inspect files' }],
          },
          {
            type: 'mcpToolCall',
            id: 'm1',
            server: 'docs',
            tool: 'lookup',
            status: 'completed',
            result: {
              image: {
                type: 'image',
                source: { type: 'base64', media_type: 'image/png', data: RAW_IMAGE },
              },
              note: 'ok',
            },
          },
          {
            type: 'dynamicToolCall',
            id: 'd1',
            tool: 'todo_write',
            status: 'completed',
            arguments: { items: [] },
            result: 'done',
          },
        ],
      },
    ],
  };
  const messages = messagesFromCodexThread(thread, 'ses_1');
  assert.deepEqual(
    messages.map((message) => message.role),
    ['user', 'assistant'],
  );
  assert.equal(messages.filter((message) => message.role === 'user').length, 1);
  const user = messages[0];
  assert.ok(user);
  const userText = user.blocks[0];
  assert.ok(userText?.type === 'text');
  assert.ok(userText.text.includes('why did token race?'));
  assert.ok(userText.text.includes('[image: artifact_'));
  assert.ok(!userText.text.includes('ignore this'));
  assert.ok(!userText.text.includes('<system-reminder>'));
  assert.ok(!userText.text.includes(RAW_IMAGE));

  const assistant = messages[1];
  assert.ok(assistant);
  const thinking = assistant.blocks.find((block) => block.type === 'thinking');
  assert.equal(thinking?.type === 'thinking' ? thinking.text : '', 'reading status');
  const text = assistant.blocks.find((block) => block.type === 'text');
  assert.ok(text?.type === 'text');
  assert.ok(text.text.includes('[image: artifact_'));
  assert.ok(!text.text.includes(RAW_IMAGE));
  assert.ok(!text.text.includes('\u001b'));
  const shell = assistant.blocks.find((block) => block.type === 'tool_call' && block.name === 'shell');
  assert.equal(shell?.type === 'tool_call' ? shell.output : undefined, '1→alpha\n2\tbeta');
  const plan = assistant.blocks.find((block) => block.type === 'tool_call' && block.name === 'update_plan');
  assert.equal(plan?.type === 'tool_call' && plan.kind, 'think');
  assert.equal(plan?.type === 'tool_call' && plan.briefHidden, true);
  const mcp = assistant.blocks.find((block) => block.type === 'tool_call' && block.name === 'docs/lookup');
  assert.ok(mcp?.type === 'tool_call' && typeof mcp.output === 'string');
  assert.ok(mcp.output.includes('[image: artifact_'));
  assert.ok(!mcp.output.includes(RAW_IMAGE));
  const todo = assistant.blocks.find((block) => block.type === 'tool_call' && block.name === 'todo_write');
  assert.equal(todo?.type === 'tool_call' && todo.briefHidden, true);
  assert.ok(!JSON.stringify(messages).includes(RAW_IMAGE), 'raw base64 never reaches messages');
});

test('normalization — Codex projected events and wrapper clean text, results and internal tools', async () => {
  const textEvent = normalizeCodexEvent({
    type: 'text.delta',
    text: `\u001b[31m<system-reminder>x</system-reminder>\nsafe data:image/png;base64,${RAW_IMAGE}`,
  });
  assert.equal(textEvent.type, 'text.delta');
  assert.ok(textEvent.type === 'text.delta' && textEvent.text.includes('safe'));
  assert.ok(textEvent.type === 'text.delta' && textEvent.text.includes('[image: artifact_'));
  assert.ok(textEvent.type === 'text.delta' && !textEvent.text.includes(RAW_IMAGE));

  const resultEvent = normalizeCodexEvent({
    type: 'tool.result',
    id: 'c1',
    status: 'ok',
    name: 'shell',
    result: { exitCode: 0, output: '1→alpha\n2\tbeta' },
  });
  assert.equal(resultEvent.type, 'tool.result');
  assert.deepEqual(resultEvent.type === 'tool.result' ? resultEvent.result : undefined, {
    exitCode: 0,
    output: '1→alpha\n2\tbeta',
  });

  const stringResult = normalizeCodexEvent({
    type: 'tool.result',
    id: 'c2',
    status: 'ok',
    result: `data:image/png;base64,${RAW_IMAGE}`,
  });
  assert.equal(stringResult.type, 'tool.result');
  assert.ok(
    stringResult.type === 'tool.result' &&
      typeof stringResult.result === 'string' &&
      stringResult.result.includes('[image: artifact_'),
  );

  const internalCall = normalizeCodexEvent({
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
        nativeId: 'thread_1',
        async *send() {
          yield { type: 'text.delta', text: `data:image/png;base64,${RAW_IMAGE}` };
          yield { type: 'turn.completed', stopReason: 'end_turn' };
        },
        async close() {},
      };
    },
  });
  const wrapped = withCodexNormalization(base);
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

test('property: Codex normalization is idempotent on synthetic inputs', async () => {
  await fc.assert(
    fc.property(fc.string({ maxLength: 120 }), (text) => {
      const once = normalizeCodexToolOutput(text);
      assert.equal(normalizeCodexToolOutput(once), once);
      const event = normalizeCodexEvent({ type: 'text.delta', text });
      assert.deepEqual(normalizeCodexEvent(event), event);
    }),
    { ...fcParams, numRuns: 80 },
  );
});
