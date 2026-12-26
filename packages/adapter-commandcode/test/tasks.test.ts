/** Command Code background shell/monitor task reconstruction over ACP frames. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { eventsFromUpdate } from '@dirijen/acp';
import type { AgentEvent } from '@dirijen/protocol/adapter';
import { commandCodeTaskPid, createCommandCodeTaskMarker } from '../src/commandcode-tasks.ts';
import { commandCodeTools } from '../src/commandcode-tools.ts';

const textContent = (text: string) => [{ type: 'content', content: { type: 'text', text } }];

const shellLaunch = (taskId: string, pid = 4242) =>
  [
    'Started shell command in the background.',
    `Task: ${taskId}`,
    'Status: running',
    `PID: ${pid}`,
    'CWD: /workspace',
    'Output: /tmp/commandcode/task.log',
    'Use shell_tasks to inspect active background commands.',
    `Stop: kill_shell({ taskId: "${taskId}" })`,
  ].join('\n');

const monitorLaunch = (taskId: string) =>
  [
    'Monitor started.',
    `Task: ${taskId}`,
    'Status: running',
    'Description: Watch logs',
    'Command: tail -f app.log',
    'CWD: /workspace',
    'Output: /tmp/commandcode/monitor.log',
    `Stop: kill_shell({ taskId: "${taskId}" })`,
    'PID: 5151',
  ].join('\n');

function types(events: readonly AgentEvent[]): string[] {
  return events.map((event) => event.type);
}

test('a background shell_command launch opens a shell task with its description', () => {
  const marker = createCommandCodeTaskMarker();
  const spawn = {
    sessionUpdate: 'tool_call',
    toolCallId: 'call_shell',
    title: 'Shell: sleep 60',
    status: 'pending',
    rawInput: { command: 'sleep 60', description: 'Run dev server', run_in_background: true },
  };
  assert.deepEqual(eventsFromUpdate(spawn, marker, undefined, commandCodeTools), [
    {
      type: 'tool.call',
      id: 'call_shell',
      name: 'Shell: sleep 60',
      input: { command: 'sleep 60', description: 'Run dev server', run_in_background: true },
      title: 'Shell: sleep 60',
      activity: {
        operation: 'shell',
        label: 'Shell',
        nativeName: 'Shell: sleep 60',
        input: { command: 'sleep 60', description: 'Run dev server', run_in_background: true },
        subject: { type: 'command', command: 'sleep 60' },
      },
    },
  ]);

  const launched = eventsFromUpdate(
    {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_shell',
      status: 'completed',
      content: textContent(shellLaunch('s0abc123')),
    },
    marker,
  );
  assert.deepEqual(types(launched), ['tool.result', 'task.started']);
  assert.deepEqual(launched[1], {
    type: 'task.started',
    taskId: 's0abc123',
    kind: 'shell',
    title: 'Run dev server',
  });
});

test('shell_output reports completion and keeps a still-running task open', () => {
  const marker = createCommandCodeTaskMarker();
  for (const [callId, taskId] of [
    ['call_s1', 's1done'],
    ['call_s2', 's2run'],
  ] as const) {
    eventsFromUpdate(
      {
        sessionUpdate: 'tool_call',
        toolCallId: callId,
        title: 'Shell: long-task',
        rawInput: { command: 'long-task', run_in_background: true },
      },
      marker,
    );
    eventsFromUpdate(
      {
        sessionUpdate: 'tool_call_update',
        toolCallId: callId,
        status: 'completed',
        content: textContent(shellLaunch(taskId)),
      },
      marker,
    );
  }

  eventsFromUpdate(
    {
      sessionUpdate: 'tool_call',
      toolCallId: 'call_out_s2',
      title: 'shell_output',
      rawInput: { id: 's2run', wait: 'output' },
    },
    marker,
  );
  const running = eventsFromUpdate(
    {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_out_s2',
      status: 'completed',
      content: textContent('Task: s2run (shell, running)\nLog: /tmp/x.log\n[still running]\n<<<out'),
    },
    marker,
  );
  assert.deepEqual(types(running), ['tool.result']);

  eventsFromUpdate(
    {
      sessionUpdate: 'tool_call',
      toolCallId: 'call_out_s1',
      title: 'shell_output',
      rawInput: { id: 's1done', wait: 'exit' },
    },
    marker,
  );
  const done = eventsFromUpdate(
    {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_out_s1',
      status: 'completed',
      content: textContent(
        'Task: s1done (shell, completed)\nExit code: 0\nLog: /tmp/x.log\n[finished]\n<<<ok',
      ),
    },
    marker,
  );
  assert.deepEqual(done[1], { type: 'task.finished', taskId: 's1done', status: 'ok' });

  // A from_offset window has only the [finished] marker; it still closes the task.
  eventsFromUpdate(
    {
      sessionUpdate: 'tool_call',
      toolCallId: 'call_win',
      title: 'shell_output',
      rawInput: { id: 's2run', from_offset: 5 },
    },
    marker,
  );
  const window = eventsFromUpdate(
    {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_win',
      status: 'completed',
      content: textContent('[read chars 5-10; next from_offset=10]\n<<<more\n[finished]'),
    },
    marker,
  );
  assert.deepEqual(window[1], { type: 'task.finished', taskId: 's2run', status: 'ok' });
});

test('monitor_command opens a monitor task and monitor_events closes it as cancelled', () => {
  const marker = createCommandCodeTaskMarker();
  eventsFromUpdate(
    {
      sessionUpdate: 'tool_call',
      toolCallId: 'call_mon',
      title: 'Monitor: tail -f app.log',
      rawInput: { command: 'tail -f app.log', description: 'Watch logs' },
    },
    marker,
  );
  const started = eventsFromUpdate(
    {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_mon',
      status: 'completed',
      content: textContent(monitorLaunch('m0abc123')),
    },
    marker,
  );
  assert.deepEqual(started[1], {
    type: 'task.started',
    taskId: 'm0abc123',
    kind: 'monitor',
    title: 'Watch logs',
  });

  eventsFromUpdate(
    {
      sessionUpdate: 'tool_call',
      toolCallId: 'call_events',
      title: 'monitor_events',
      rawInput: { taskId: 'm0abc123' },
    },
    marker,
  );
  const stopped = eventsFromUpdate(
    {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_events',
      status: 'completed',
      content: textContent('Task: m0abc123\nStatus: stopped\nOffset: 5 -> 10\nNo new output.'),
    },
    marker,
  );
  assert.deepEqual(stopped[1], { type: 'task.finished', taskId: 'm0abc123', status: 'cancelled' });
});

test('kill_shell / task_stop closes the tracked task as cancelled', () => {
  const marker = createCommandCodeTaskMarker();
  eventsFromUpdate(
    {
      sessionUpdate: 'tool_call',
      toolCallId: 'call_bg',
      title: 'Shell: server',
      rawInput: { command: 'server', run_in_background: true },
    },
    marker,
  );
  eventsFromUpdate(
    {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_bg',
      status: 'completed',
      content: textContent(shellLaunch('s3kill')),
    },
    marker,
  );

  eventsFromUpdate(
    {
      sessionUpdate: 'tool_call',
      toolCallId: 'call_kill',
      title: 'Kill: s3kill',
      rawInput: { taskId: 's3kill' },
    },
    marker,
  );
  const killed = eventsFromUpdate(
    {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_kill',
      status: 'completed',
      content: textContent('✔ Successfully stopped task s3kill\nPID: 4242\nTask: s3kill'),
    },
    marker,
  );
  assert.deepEqual(killed[1], { type: 'task.finished', taskId: 's3kill', status: 'cancelled' });
});

test('shell_tasks reconciles tracked tasks and terminal tool_call replay opens a task', () => {
  const marker = createCommandCodeTaskMarker();
  eventsFromUpdate(
    {
      sessionUpdate: 'tool_call',
      toolCallId: 'call_bg',
      title: 'Shell: failing',
      rawInput: { command: 'failing', run_in_background: true },
    },
    marker,
  );
  eventsFromUpdate(
    {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_bg',
      status: 'completed',
      content: textContent(shellLaunch('s4fail')),
    },
    marker,
  );
  eventsFromUpdate(
    { sessionUpdate: 'tool_call', toolCallId: 'call_list', title: 'shell_tasks', rawInput: {} },
    marker,
  );
  const listed = eventsFromUpdate(
    {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_list',
      status: 'completed',
      content: textContent(
        'Shells (1)\n- failing\n  Task: s4fail\n  Status: failed, exit 2\n  PID: 42\n  Command: failing',
      ),
    },
    marker,
  );
  assert.deepEqual(listed[1], { type: 'task.finished', taskId: 's4fail', status: 'failed' });

  const replay = eventsFromUpdate(
    {
      sessionUpdate: 'tool_call',
      toolCallId: 'call_replay',
      title: 'Shell: replay',
      status: 'completed',
      rawInput: { command: 'replay', run_in_background: true },
      content: textContent(shellLaunch('s5replay', 777)),
    },
    marker,
  );
  assert.deepEqual(types(replay), ['tool.result', 'task.started']);
  assert.deepEqual(
    {
      ...(replay[1] as Extract<AgentEvent, { type: 'task.started' }>),
    },
    { type: 'task.started', taskId: 's5replay', kind: 'shell', title: 'replay' },
  );
});

test('commandCodeTaskPid parses PID only from background launch results', () => {
  assert.deepEqual(
    commandCodeTaskPid({
      sessionUpdate: 'tool_call_update',
      status: 'completed',
      content: textContent(shellLaunch('s9pid', 9090)),
    }),
    { taskId: 's9pid', pid: 9090 },
  );
  assert.deepEqual(
    commandCodeTaskPid({
      sessionUpdate: 'tool_call_update',
      status: 'completed',
      content: textContent(monitorLaunch('m9pid')),
    }),
    { taskId: 'm9pid', pid: 5151 },
  );
  assert.equal(
    commandCodeTaskPid({
      sessionUpdate: 'tool_call_update',
      status: 'completed',
      content: textContent('Task: s9xml\nPID: 1\njust prose'),
    }),
    null,
  );
});
