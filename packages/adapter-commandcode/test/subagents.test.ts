/** Command Code subagent lifetime reconstruction over ACP frames. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { eventsFromUpdate } from '@dirijen/acp';
import type { AgentEvent } from '@dirijen/protocol/adapter';
import { createCommandCodeSubagentMarker } from '../src/commandcode-subagents.ts';
import { commandCodeTools } from '../src/commandcode-tools.ts';

const textContent = (text: string) => [{ type: 'content', content: { type: 'text', text } }];

const launchText = (agentId: string) =>
  [
    'Background agent launched.',
    `agent_id: ${agentId}`,
    'The agent is working in the background — do not duplicate its work. Use the agent_output tool with this agent_id to wait for or check its result.',
  ].join('\n');

const describeText = (agentId: string, status: string) =>
  [
    `agent_id: ${agentId}`,
    'agent: general',
    'description: Expand runtime formal models',
    `status: ${status}`,
  ].join('\n');

const backgroundSpawn = {
  sessionUpdate: 'tool_call',
  toolCallId: 'call_agent_1',
  title: 'agent',
  kind: 'other',
  status: 'pending',
  rawInput: {
    description: 'Expand runtime formal models',
    prompt: 'Expand the runtime formal models.',
    subagent_type: 'general',
    run_in_background: true,
  },
};

function types(events: readonly AgentEvent[]): string[] {
  return events.map((event) => event.type);
}

test('a background launch opens the child with the native agent_id and its description', () => {
  const marker = createCommandCodeSubagentMarker();
  assert.deepEqual(types(eventsFromUpdate(backgroundSpawn, marker)), ['tool.call']);

  const launched = eventsFromUpdate(
    {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_agent_1',
      status: 'completed',
      content: textContent(launchText('bg-1-abcdef12')),
    },
    marker,
  );
  assert.deepEqual(types(launched), ['tool.result', 'subagent.started']);
  const started = launched[1] as Extract<AgentEvent, { type: 'subagent.started' }>;
  assert.equal(started.agentId, 'bg-1-abcdef12');
  assert.equal(started.parentToolId, 'call_agent_1');
  assert.equal(started.title, 'Expand runtime formal models');
});

test('agent_output wait closes the child and reports the native outcome', () => {
  const marker = createCommandCodeSubagentMarker();
  eventsFromUpdate(backgroundSpawn, marker);
  eventsFromUpdate(
    {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_agent_1',
      status: 'completed',
      content: textContent(launchText('bg-1-abcdef12')),
    },
    marker,
  );

  const outputCall = eventsFromUpdate(
    {
      sessionUpdate: 'tool_call',
      toolCallId: 'call_out_1',
      title: 'agent_output',
      rawInput: { agent_id: 'bg-1-abcdef12' },
    },
    marker,
    undefined,
    commandCodeTools,
  );
  assert.deepEqual(types(outputCall), ['tool.call', 'tool.call']);
  assert.deepEqual(outputCall[1], {
    type: 'tool.call',
    id: 'call_out_1',
    name: 'agent_output',
    title: 'Wait for subagent: Expand runtime formal models',
    input: { agent_id: 'bg-1-abcdef12' },
    kind: 'other',
    activity: {
      operation: 'agent',
      label: 'Subagent output',
      nativeName: 'agent_output',
      input: { agent_id: 'bg-1-abcdef12' },
      subject: { type: 'agent', agentId: 'bg-1-abcdef12' },
    },
  });

  // A status peek while the child is still running does not finish it.
  const peek = eventsFromUpdate(
    {
      sessionUpdate: 'tool_call',
      toolCallId: 'call_peek',
      title: 'agent_output',
      rawInput: { agent_id: 'bg-1-abcdef12', action: 'status' },
    },
    marker,
  );
  assert.equal(
    (peek[1] as Extract<AgentEvent, { type: 'tool.call' }>).title,
    'Check subagent: Expand runtime formal models',
  );
  const peekDone = eventsFromUpdate(
    {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_peek',
      status: 'completed',
      content: textContent(describeText('bg-1-abcdef12', 'running')),
    },
    marker,
  );
  assert.deepEqual(types(peekDone), ['tool.result']);

  const outputDone = eventsFromUpdate(
    {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_out_1',
      status: 'completed',
      content: textContent(`${describeText('bg-1-abcdef12', 'completed')}\n\nDone`),
    },
    marker,
  );
  assert.deepEqual(outputDone, [
    {
      type: 'tool.result',
      id: 'call_out_1',
      status: 'ok',
      result: [
        {
          type: 'content',
          content: { type: 'text', text: `${describeText('bg-1-abcdef12', 'completed')}\n\nDone` },
        },
      ],
      activity: {
        operation: 'other',
        content: [{ type: 'text', text: `${describeText('bg-1-abcdef12', 'completed')}\n\nDone` }],
      },
    },
    { type: 'subagent.finished', agentId: 'bg-1-abcdef12', status: 'ok' },
  ]);

  // The lifetime is closed: a later peek cannot emit a second finish.
  eventsFromUpdate(
    {
      sessionUpdate: 'tool_call',
      toolCallId: 'call_peek_2',
      title: 'agent_output',
      rawInput: { agent_id: 'bg-1-abcdef12', action: 'status' },
    },
    marker,
  );
  const late = eventsFromUpdate(
    {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_peek_2',
      status: 'completed',
      content: textContent(describeText('bg-1-abcdef12', 'completed')),
    },
    marker,
  );
  assert.deepEqual(types(late), ['tool.result']);
});

test('failed and killed background children close with their native status', () => {
  const marker = createCommandCodeSubagentMarker();
  for (const [callId, agentId] of [
    ['call_agent_fail', 'bg-2-fail0000'],
    ['call_agent_kill', 'bg-3-kill0000'],
  ] as const) {
    eventsFromUpdate({ ...backgroundSpawn, toolCallId: callId }, marker);
    eventsFromUpdate(
      {
        sessionUpdate: 'tool_call_update',
        toolCallId: callId,
        status: 'completed',
        content: textContent(launchText(agentId)),
      },
      marker,
    );
  }

  eventsFromUpdate(
    {
      sessionUpdate: 'tool_call',
      toolCallId: 'call_out_fail',
      title: 'agent_output',
      rawInput: { agent_id: 'bg-2-fail0000' },
    },
    marker,
  );
  const failed = eventsFromUpdate(
    {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_out_fail',
      status: 'completed',
      content: textContent(describeText('bg-2-fail0000', 'failed')),
    },
    marker,
  );
  assert.deepEqual(failed[1], {
    type: 'subagent.finished',
    agentId: 'bg-2-fail0000',
    status: 'failed',
  });

  const killCall = eventsFromUpdate(
    {
      sessionUpdate: 'tool_call',
      toolCallId: 'call_out_kill',
      title: 'agent_output',
      rawInput: { agent_id: 'bg-3-kill0000', action: 'kill' },
    },
    marker,
  );
  assert.equal(
    (killCall[1] as Extract<AgentEvent, { type: 'tool.call' }>).title,
    'Stop subagent: Expand runtime formal models',
  );
  const killed = eventsFromUpdate(
    {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_out_kill',
      status: 'completed',
      content: textContent('Kill signal sent to bg-3-kill0000.'),
    },
    marker,
  );
  assert.deepEqual(killed[1], {
    type: 'subagent.finished',
    agentId: 'bg-3-kill0000',
    status: 'cancelled',
  });
});

test('foreground agent opens and closes on the spawn call, even when its text mentions agent_id', () => {
  const marker = createCommandCodeSubagentMarker();
  const spawn = {
    sessionUpdate: 'tool_call',
    toolCallId: 'call_fg',
    title: 'agent',
    rawInput: { description: 'Inspect the tree', prompt: 'Inspect.', subagent_type: 'general' },
  };
  const started = eventsFromUpdate(spawn, marker);
  assert.deepEqual(started[1], {
    type: 'subagent.started',
    agentId: 'call_fg',
    parentToolId: 'call_fg',
    title: 'Inspect the tree',
  });

  const done = eventsFromUpdate(
    {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_fg',
      status: 'completed',
      content: textContent('Final answer.\nagent_id: mentioned-in-prose'),
    },
    marker,
  );
  assert.deepEqual(done[1], { type: 'subagent.finished', agentId: 'call_fg', status: 'ok' });

  const failedSpawn = { ...spawn, toolCallId: 'call_fg_fail' };
  eventsFromUpdate(failedSpawn, marker);
  const failed = eventsFromUpdate(
    {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_fg_fail',
      status: 'failed',
      content: textContent('boom'),
    },
    marker,
  );
  assert.deepEqual(failed[1], {
    type: 'subagent.finished',
    agentId: 'call_fg_fail',
    status: 'failed',
  });
});

test('a foreground agent moved to the background keeps one lifetime and closes on agent_output', () => {
  const marker = createCommandCodeSubagentMarker();
  eventsFromUpdate(
    {
      sessionUpdate: 'tool_call',
      toolCallId: 'call_detached',
      title: 'agent',
      rawInput: { description: 'Long task', prompt: 'Work.' },
    },
    marker,
  );

  const detachText = [
    'The user moved this agent to the background. It is still running.',
    'agent_id: bg-9-detect00',
    'The agent is working in the background — do not duplicate its work. Use the agent_output tool with this agent_id to wait for or check its result.',
  ].join('\n');
  const detached = eventsFromUpdate(
    {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_detached',
      status: 'completed',
      content: textContent(detachText),
    },
    marker,
  );
  assert.deepEqual(types(detached), ['tool.result']);

  eventsFromUpdate(
    {
      sessionUpdate: 'tool_call',
      toolCallId: 'call_out_detached',
      title: 'agent_output',
      rawInput: { agent_id: 'bg-9-detect00' },
    },
    marker,
  );
  const settled = eventsFromUpdate(
    {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_out_detached',
      status: 'completed',
      content: textContent(describeText('bg-9-detect00', 'completed')),
    },
    marker,
  );
  assert.deepEqual(settled[1], {
    type: 'subagent.finished',
    agentId: 'call_detached',
    status: 'ok',
  });
});

test('session/load replay reconstructs a completed background child and closes it', () => {
  const marker = createCommandCodeSubagentMarker();
  const launch = eventsFromUpdate(
    {
      sessionUpdate: 'tool_call',
      toolCallId: 'replay_agent',
      title: 'agent',
      status: 'completed',
      rawInput: backgroundSpawn.rawInput,
      content: textContent(launchText('bg-8-replay00')),
    },
    marker,
  );
  assert.deepEqual(types(launch), ['tool.result', 'subagent.started']);
  assert.equal((launch[1] as Extract<AgentEvent, { type: 'subagent.started' }>).agentId, 'bg-8-replay00');

  const output = eventsFromUpdate(
    {
      sessionUpdate: 'tool_call',
      toolCallId: 'replay_output',
      title: 'agent_output',
      status: 'completed',
      rawInput: { agent_id: 'bg-8-replay00' },
      content: textContent(describeText('bg-8-replay00', 'completed')),
    },
    marker,
  );
  assert.deepEqual(types(output), ['tool.result', 'tool.call', 'subagent.finished']);
  assert.deepEqual(output[2], {
    type: 'subagent.finished',
    agentId: 'bg-8-replay00',
    status: 'ok',
  });

  const foreground = eventsFromUpdate(
    {
      sessionUpdate: 'tool_call',
      toolCallId: 'replay_fg',
      title: 'agent',
      status: 'completed',
      rawInput: { description: 'Replay foreground', prompt: 'Work.', subagent_type: 'general' },
      content: textContent('Finished.'),
    },
    marker,
  );
  assert.deepEqual(types(foreground), ['tool.result', 'subagent.started', 'subagent.finished']);
  assert.deepEqual(foreground[2], {
    type: 'subagent.finished',
    agentId: 'replay_fg',
    status: 'ok',
  });
});

test('subagent progress content surfaces as tool.progress on the spawn call', () => {
  const marker = createCommandCodeSubagentMarker();
  eventsFromUpdate(backgroundSpawn, marker);
  const progress = eventsFromUpdate(
    {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_agent_1',
      content: textContent('read_file(/workspace/README.md)'),
    },
    marker,
  );
  assert.deepEqual(progress, [
    { type: 'tool.progress', id: 'call_agent_1', output: 'read_file(/workspace/README.md)' },
  ]);
});
