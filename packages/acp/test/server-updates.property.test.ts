import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fc from 'fast-check';
import { agentEventToAcpUpdate } from '../src/index.ts';
import { fcParams } from './setup-fc.ts';

test('property: text and thinking deltas map faithfully to ACP session/update notifications', async () => {
  await fc.assert(
    fc.property(
      fc.string({ minLength: 1, maxLength: 32 }),
      fc.string({ maxLength: 200 }),
      fc.boolean(),
      (sessionId, text, thinking) => {
        const frame = thinking
          ? { type: 'thinking.delta' as const, text }
          : { type: 'text.delta' as const, text };
        const notification = agentEventToAcpUpdate(sessionId, frame);
        assert.ok(notification !== null);
        assert.equal(notification.jsonrpc, '2.0');
        assert.equal(notification.method, 'session/update');
        assert.equal(notification.params.sessionId, sessionId);
        assert.equal(
          notification.params.update['sessionUpdate'],
          thinking ? 'agent_thought_chunk' : 'agent_message_chunk',
        );
        assert.deepEqual(notification.params.update['content'], { type: 'text', text });
      },
    ),
    fcParams,
  );
});

test('tool lifecycle and turn completion map cleanly; unmapped events return null', () => {
  const call = agentEventToAcpUpdate('ses_1', {
    type: 'tool.call',
    id: 't1',
    name: 'read_file',
    title: 'Read README',
    kind: 'read',
  });
  assert.equal(call?.params.update['sessionUpdate'], 'tool_call');
  assert.equal(call?.params.update['status'], 'in_progress');

  const done = agentEventToAcpUpdate('ses_1', {
    type: 'tool.result',
    id: 't1',
    status: 'failed',
  });
  assert.equal(done?.params.update['status'], 'failed');

  const completed = agentEventToAcpUpdate('ses_1', {
    type: 'turn.completed',
    stopReason: 'end_turn',
  });
  assert.equal(completed?.params.update['sessionUpdate'], 'turn_completed');
  assert.equal(agentEventToAcpUpdate('ses_1', { type: 'raw', transport: 'stdio', payload: {} }), null);
});
