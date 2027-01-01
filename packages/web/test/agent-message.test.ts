/**
 * A message another agent sent must not read as something the person typed: the raw
 * `[message from agent:p_…]` prefix leaves the bubble and a header names the sender.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CoordParticipantDto, Message } from '@dirijen/web-sdk';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  AgentMessageHeader,
  agentSenderLabel,
  splitAgentMessage,
} from '../src/client/coordination/agent-message.tsx';

const message = (text: string, role: Message['role'] = 'user'): Message => ({
  id: 'msg_1',
  sessionId: 'ses_child',
  seq: 1,
  at: 0,
  role,
  blocks: [{ type: 'text', text }],
});

const sender = (over: Partial<CoordParticipantDto>): CoordParticipantDto =>
  ({ address: 'agent:p_a', role: 'worker', sessionId: 'ses_a', ...over }) as CoordParticipantDto;

test('splits the sender from the text and keeps multi-line bodies', () => {
  const split = splitAgentMessage(message('[message from agent:p_abc_1f] Say hello.\nThen report.'));
  assert.equal(split?.from, 'agent:p_abc_1f');
  assert.deepEqual(split?.message.blocks, [{ type: 'text', text: 'Say hello.\nThen report.' }]);
});

test('leaves ordinary text and replies alone', () => {
  for (const text of ['hello', 'see [message from agent:p_a] above', '[message from Bob] hi']) {
    assert.equal(splitAgentMessage(message(text)), null, text);
  }
  assert.equal(splitAgentMessage(message('[message from agent:p_a] hi', 'assistant')), null);
});

test('names the sender', () => {
  assert.equal(agentSenderLabel(sender({ role: 'coordinator' })), 'the coordinator');
  assert.equal(agentSenderLabel(sender({ name: 'backend' })), '“backend”');
  assert.equal(agentSenderLabel(undefined), 'another agent');
});

test('the header still says it came from an agent when the run is unknown', () => {
  const html = renderToStaticMarkup(
    React.createElement(AgentMessageHeader, { from: 'agent:p_a', sessionId: 'ses_child' }),
  );
  assert.match(html, /From another agent/);
});
