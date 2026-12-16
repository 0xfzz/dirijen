/**
 * opencode's ACP extensions: child (subagent) sessions and provider retries.
 *
 * The child frames are a real capture (`fixtures/acp-opencode-child-session.ndjson`,
 * `opencode 2.4.3`, one prompt that delegates to the `subagent` tool): the parent
 * prompt was answered while the child was still working, which is exactly why a
 * turn must not end on that reply alone.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { AgentEvent } from '@dirijen/protocol/adapter';
import { opencodeAcpSpec } from '../src/opencode-acp.ts';

const FIXTURE = new URL('./fixtures/acp-opencode-child-session.ndjson', import.meta.url).pathname;

interface Captured {
  dir: 'c2a' | 'a2c';
  frame: {
    id?: number;
    method?: string;
    params?: unknown;
    result?: Record<string, unknown>;
  };
}

const captured: Captured[] = readFileSync(FIXTURE, 'utf8')
  .split('\n')
  .filter((line) => line.trim() !== '')
  .map((line) => JSON.parse(line) as Captured);

const childFrames = captured.filter((entry) => entry.frame.method === 'opencode/session/child_update');

function frameOf(params: unknown): AgentEvent[] {
  const channel = opencodeAcpSpec.subagents;
  assert.ok(channel, 'the spec declares a child-session channel');
  return channel.frame(params)?.events ?? [];
}

const retryOf = (update: Record<string, unknown>): AgentEvent[] =>
  opencodeAcpSpec.markers?.flatMap((marker) => marker(update) ?? []) ?? [];

test('the child-session channel is announced, so opencode sends child frames', () => {
  assert.equal(opencodeAcpSpec.clientMeta?.['opencode/child-session-updates'], true);
  assert.equal(opencodeAcpSpec.subagents?.method, 'opencode/session/child_update');

  // The agent advertises the same key, which is what makes the opt-in a negotiation.
  const init = captured.find((entry) => entry.frame.id === 1)?.frame.result;
  const advertised = init?.['agentCapabilities'] as Record<string, unknown> | undefined;
  assert.equal(
    (advertised?.['_meta'] as Record<string, unknown> | undefined)?.['opencode/child-session-updates'],
    true,
  );
});

test('the captured child frames map onto one subagent’s lifetime', () => {
  assert.ok(childFrames.length > 0, 'the fixture carries child frames');
  const events = childFrames.flatMap((entry) => frameOf(entry.frame.params));
  const types = events.map((event) => event.type);

  // `created` opens the lifetime; the following `running` frame is progress.
  assert.equal(types.filter((type) => type === 'subagent.started').length, 1, JSON.stringify(types));
  assert.equal(types.filter((type) => type === 'subagent.finished').length, 1);
  // Everything the child did lands between its start and its finish.
  assert.ok(types.lastIndexOf('subagent.started') < types.indexOf('subagent.finished'));

  const agentIds = new Set(
    events.flatMap((event) => ('agentId' in event && event.agentId ? [event.agentId] : [])),
  );
  assert.equal(agentIds.size, 1, 'one child, one agentId');

  // The child's own tool call is attributable to it rather than to the main thread.
  const childCall = events.find((event) => event.type === 'tool.call');
  assert.ok(childCall, 'the child called a tool');
  assert.match(
    childCall.type === 'tool.call' ? childCall.id : '',
    /^(ses_[A-Za-z0-9]+):call_[A-Za-z0-9]+$/,
    'the harness prefixes a child tool id with its session, and it survives intact',
  );
});

test('a status this wrapper does not know is not read as a finish — nor as another start', () => {
  assert.deepEqual(frameOf({ childSessionId: 'ses_child', type: 'status', status: 'running' }), []);
  assert.deepEqual(frameOf({ childSessionId: 'ses_child', type: 'status', status: 'paused' }), []);
  const created = frameOf({ childSessionId: 'ses_child', type: 'status', status: 'created' });
  assert.equal(created[0]?.type, 'subagent.started');
});

test('a frame that is not a child frame is ignored', () => {
  assert.deepEqual(frameOf({ type: 'status', status: 'running' }), []);
  assert.deepEqual(frameOf(null), []);
});

test('a retry notice becomes a retry event instead of being dropped', () => {
  const retry = retryOf({
    sessionUpdate: 'session_info_update',
    _meta: { 'opencode/retry': { attempt: 2, error: { message: 'rate limited' } } },
  });
  assert.deepEqual(retry, [{ type: 'retry', attempt: 2, reason: 'rate limited', willRetry: true }]);

  // Cleared: the retry succeeded and the step carried on.
  assert.deepEqual(retryOf({ sessionUpdate: 'session_info_update', _meta: { 'opencode/retry': null } }), []);
  // Not ours: another vendor's info frame stays unrecognised.
  assert.deepEqual(retryOf({ sessionUpdate: 'session_info_update', title: 'renamed' }), []);
});
