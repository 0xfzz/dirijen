import assert from 'node:assert/strict';
import { test } from 'node:test';
import { eventsFromUpdate } from '@dirijen/acp';
import { createCommandCodeSubagentMarker } from '../src/commandcode-subagents.ts';
import { createCommandCodeTaskMarker } from '../src/commandcode-tasks.ts';

const textContent = (text: string) => [{ type: 'content', content: { type: 'text', text } }];
const taskLaunch = (taskId: string) =>
  [`Started shell command in the background.`, `Task: ${taskId}`, 'Status: running', 'PID: 4242'].join('\n');
const agentLaunch = (agentId: string) => [`Background agent launched.`, `agent_id: ${agentId}`].join('\n');

test('a replacement tool_call owns its id instead of a stale background-task spawn', () => {
  const marker = createCommandCodeTaskMarker();
  eventsFromUpdate(
    {
      sessionUpdate: 'tool_call',
      toolCallId: 'reused-call',
      title: 'Shell: old',
      rawInput: { command: 'old', run_in_background: true },
    },
    marker,
  );
  eventsFromUpdate(
    { sessionUpdate: 'tool_call', toolCallId: 'reused-call', title: 'shell_tasks', rawInput: {} },
    marker,
  );
  const settled = eventsFromUpdate(
    {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'reused-call',
      status: 'completed',
      content: textContent(taskLaunch('stale-task')),
    },
    marker,
  );
  assert.equal(
    settled.some((event) => event.type === 'task.started'),
    false,
  );
});

test('a replacement agent_output owns its id instead of a stale subagent spawn', () => {
  const marker = createCommandCodeSubagentMarker();
  eventsFromUpdate(
    {
      sessionUpdate: 'tool_call',
      toolCallId: 'reused-call',
      title: 'agent',
      rawInput: { description: 'old', prompt: 'old', run_in_background: true },
    },
    marker,
  );
  eventsFromUpdate(
    {
      sessionUpdate: 'tool_call',
      toolCallId: 'reused-call',
      title: 'agent_output',
      rawInput: { agent_id: 'healthy-other', action: 'status' },
    },
    marker,
  );
  const settled = eventsFromUpdate(
    {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'reused-call',
      status: 'completed',
      content: textContent(agentLaunch('stale-agent')),
    },
    marker,
  );
  assert.equal(
    settled.some((event) => event.type === 'subagent.started'),
    false,
  );
});

test('same-id cleanup does not terminate healthy detached tasks on unrelated calls', () => {
  const marker = createCommandCodeTaskMarker();
  eventsFromUpdate(
    {
      sessionUpdate: 'tool_call',
      toolCallId: 'spawn',
      title: 'Shell: healthy',
      rawInput: { command: 'server', run_in_background: true },
    },
    marker,
  );
  const launched = eventsFromUpdate(
    {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'spawn',
      status: 'completed',
      content: textContent(taskLaunch('healthy-task')),
    },
    marker,
  );
  assert.equal(
    launched.some((event) => event.type === 'task.started'),
    true,
  );

  eventsFromUpdate(
    {
      sessionUpdate: 'tool_call',
      toolCallId: 'reader',
      title: 'shell_output',
      rawInput: { taskId: 'healthy-task' },
    },
    marker,
  );
  const running = eventsFromUpdate(
    {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'reader',
      status: 'completed',
      content: textContent('Task: healthy-task\nStatus: running\nPID: 4242'),
    },
    marker,
  );
  assert.equal(
    running.some((event) => event.type === 'task.finished'),
    false,
  );
});
