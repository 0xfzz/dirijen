/**
 * agy's background task texts -> typed task events: the still-running result
 * opens the task, the injected "finished with result" system message closes
 * it, and a "stabilized" wake (command awaiting input) closes nothing.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { backgroundFromUpdate } from '../src/agy.ts';

const chunk = (text: string) => ({
  sessionUpdate: 'agent_message_chunk',
  content: { type: 'text', text },
});

test('a still-running result opens the task under its task id', () => {
  const events = backgroundFromUpdate({
    sessionUpdate: 'tool_call_update',
    status: 'completed',
    content: [
      {
        type: 'content',
        content: {
          type: 'text',
          text: 'Created At: 2026-07-27T11:21:10Z\nTool is running as a background task with task id: conv-1/task-22\nTask Description: go mod init webhook-alike && go get example.com/x\nTask logs are available at: file:///tmp/task-22.log',
        },
      },
    ],
  });
  assert.deepEqual(events, [
    {
      type: 'task.started',
      taskId: 'conv-1/task-22',
      kind: 'shell',
      title: 'go mod init webhook-alike && go get example.com/x',
    },
  ]);
});

test('the injected finished message closes the task ok', () => {
  const events = backgroundFromUpdate(
    chunk(
      '<SYSTEM_MESSAGE>\n[Message] timestamp=2026-07-27T11:27:37Z sender=conv-1/task-38 priority=MESSAGE_PRIORITY_HIGH content=Task id "conv-1/task-38" finished with result:\n\n\t\t\tThe command completed successfully.\nOutput: built\n</SYSTEM_MESSAGE>',
    ),
  );
  assert.deepEqual(events, [{ type: 'task.finished', taskId: 'conv-1/task-38', status: 'ok' }]);
});

test('a failed finished message closes the task failed', () => {
  const events = backgroundFromUpdate(
    chunk(
      'sender=conv-1/task-133 priority=MESSAGE_PRIORITY_HIGH content=Task id "conv-1/task-133" finished with result:\n\nThe command failed with exit code 1.',
    ),
  );
  assert.deepEqual(events, [{ type: 'task.finished', taskId: 'conv-1/task-133', status: 'failed' }]);
});

test('a canceled task message closes the task cancelled', () => {
  const events = backgroundFromUpdate(
    chunk(
      'sender=conv-1/task-22 priority=MESSAGE_PRIORITY_LOW content=Task id "conv-1/task-22" was canceled with result:\nStep was canceled: context canceled by user',
    ),
  );
  assert.deepEqual(events, [{ type: 'task.finished', taskId: 'conv-1/task-22', status: 'cancelled' }]);
});

test('a stabilized-output wake is not a finish', () => {
  const events = backgroundFromUpdate(
    chunk(
      'sender=conv-1/task-22 priority=MESSAGE_PRIORITY_HIGH content=The command output has stabilized for 5s. The command appears to be waiting for input.',
    ),
  );
  assert.equal(events, null);
});

test('quoted lifecycle text in the wrong frame kind opens and closes nothing', () => {
  // Ordinary agent prose discussing the harness quotes these very sentences;
  // only a tool result can start a task and only a message chunk can finish
  // one, so the swapped kinds must stay inert.
  assert.equal(
    backgroundFromUpdate(
      chunk('Funny thing: Tool is running as a background task with task id: conv-9/task-1'),
    ),
    null,
    'agent text quoting the start sentence is not a start',
  );
  assert.equal(
    backgroundFromUpdate({
      sessionUpdate: 'tool_call_update',
      status: 'completed',
      content: [
        {
          type: 'content',
          content: {
            type: 'text',
            text: 'Task id "conv-9/task-1" finished with result: The command completed successfully.',
          },
        },
      ],
    }),
    null,
    'a tool result quoting the finish sentence is not a finish',
  );
});

test('ordinary text is not a background event', () => {
  assert.equal(backgroundFromUpdate(chunk('just a normal reply')), null);
  assert.equal(backgroundFromUpdate({ sessionUpdate: 'usage_update', used: 3, size: 10 }), null);
});

test('reading or diffing source code containing the marker regexes does not open a phantom task', () => {
  const agySourceSnippet = [
    'const started =',
    "  kind === 'tool_call_update'",
    '    ? /Tool is running as a background task with task id:\\s*(\\S+)/.exec(joined)',
    '    : null;',
    'const title = /Task Description:\\s*([^\\n]+)/.exec(joined)?.[1]?.trim();',
  ].join('\n');

  assert.equal(
    backgroundFromUpdate({
      sessionUpdate: 'tool_call_update',
      status: 'completed',
      name: 'read_file',
      kind: 'read',
      content: [{ type: 'content', content: { type: 'text', text: agySourceSnippet } }],
    }),
    null,
    'non-execute read_file result must never start a shell task',
  );

  assert.equal(
    backgroundFromUpdate({
      sessionUpdate: 'tool_call_update',
      status: 'completed',
      name: 'run_command',
      kind: 'execute',
      rawOutput: {
        output: `Command exited with code 0.\n\nCommand output:\ndiff --git a/src/agy.ts b/src/agy.ts\n+${agySourceSnippet}`,
        exit_code: 0,
      },
    }),
    null,
    'completed run_command (exit_code present / Command exited header) must never start a phantom task',
  );

  assert.equal(
    backgroundFromUpdate({
      sessionUpdate: 'tool_call_update',
      status: 'completed',
      name: 'run_command',
      kind: 'execute',
      rawOutput: {
        output:
          'Command exited with code 0.\n\nCommand output:\nTool is running as a background task with task id: conv-1/task-99\n',
        exit_code: 0,
      },
    }),
    null,
    'echoing a real-shaped task id in an exited run_command must not start a task',
  );

  assert.equal(
    backgroundFromUpdate(
      chunk('const finished = /Task id "([^"]+)" (finished with result|was canceled)/.exec(joined);'),
    ),
    null,
    'quoting the finish regex in a message chunk must not close a task',
  );
});
