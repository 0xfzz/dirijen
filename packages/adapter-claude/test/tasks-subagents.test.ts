/** Claude stream-json subagent and background-task mappings. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { capabilitiesFor, replayMapLine } from '@dirijen/exec';
import { claudeSpec } from '../src/claude.ts';

const map = replayMapLine(claudeSpec);
const line = (value: unknown) => JSON.stringify(value);

test('task_started/notification map a subagent lifetime and progress onto the spawn call', async () => {
  const started = await map(
    line({
      type: 'system',
      subtype: 'task_started',
      task_id: 'a1234567890abcdef',
      tool_use_id: 'toolu_1',
      description: 'Explore the codebase',
      subagent_type: 'general-purpose',
      task_type: 'local_agent',
      is_backgrounded: true,
    }),
  );
  assert.deepEqual(started, [
    {
      type: 'subagent.started',
      agentId: 'toolu_1',
      parentToolId: 'toolu_1',
      title: 'Explore the codebase',
    },
  ]);

  const progress = await map(
    line({
      type: 'system',
      subtype: 'task_progress',
      task_id: 'a1234567890abcdef',
      tool_use_id: 'toolu_1',
      subagent_type: 'general-purpose',
      description: 'Explore the codebase',
      summary: 'reading the runtime module',
      last_tool_name: 'Read',
      usage: { total_tokens: 12, tool_uses: 2, duration_ms: 10 },
    }),
  );
  assert.deepEqual(progress, [
    { type: 'tool.progress', id: 'toolu_1', output: 'reading the runtime module' },
  ]);

  const done = await map(
    line({
      type: 'system',
      subtype: 'task_notification',
      task_id: 'a1234567890abcdef',
      tool_use_id: 'toolu_1',
      status: 'completed',
      summary: 'done',
    }),
  );
  assert.deepEqual(done, [{ type: 'subagent.finished', agentId: 'toolu_1', status: 'ok' }]);

  const stopped = await map(
    line({
      type: 'system',
      subtype: 'task_notification',
      task_id: 'a555555555555555',
      tool_use_id: 'toolu_2',
      status: 'stopped',
    }),
  );
  assert.deepEqual(stopped, [{ type: 'subagent.finished', agentId: 'toolu_2', status: 'cancelled' }]);

  const failed = await map(
    line({
      type: 'system',
      subtype: 'task_notification',
      task_id: 'a999999999999999',
      tool_use_id: 'toolu_3',
      status: 'failed',
    }),
  );
  assert.deepEqual(failed, [{ type: 'subagent.finished', agentId: 'toolu_3', status: 'failed' }]);

  // An agent task_updated has no tool_use_id to address the subagent block; it
  // is dropped until the notification (or turn end) closes the lifetime.
  assert.deepEqual(
    await map(
      line({
        type: 'system',
        subtype: 'task_updated',
        task_id: 'a1234567890abcdef',
        patch: { status: 'failed', error: 'boom' },
      }),
    ),
    [],
  );
});

test('forwarded subagent messages carry parent_tool_use_id as agentId, without stealing usage', async () => {
  const text = await map(
    line({
      type: 'assistant',
      parent_tool_use_id: 'toolu_child',
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: 'child says hi' }],
        usage: { input_tokens: 500, output_tokens: 20 },
      },
    }),
  );
  assert.deepEqual(text, [{ type: 'text.delta', text: 'child says hi', agentId: 'toolu_child' }]);

  const thought = await map(
    line({
      type: 'assistant',
      parent_tool_use_id: 'toolu_child',
      message: {
        role: 'assistant',
        content: [{ type: 'thinking', thinking: 'child thinks' }],
      },
    }),
  );
  assert.deepEqual(thought, [{ type: 'thinking.delta', text: 'child thinks', agentId: 'toolu_child' }]);

  const toolCall = await map(
    line({
      type: 'assistant',
      parent_tool_use_id: 'toolu_child',
      message: {
        role: 'assistant',
        content: [{ type: 'tool_use', id: 'toolu_nested', name: 'Read', input: { file_path: 'a.ts' } }],
      },
    }),
  );
  assert.deepEqual(toolCall, [
    {
      type: 'tool.call',
      id: 'toolu_nested',
      name: 'Read',
      input: { file_path: 'a.ts' },
      agentId: 'toolu_child',
      activity: {
        operation: 'read',
        label: 'Read',
        nativeName: 'Read',
        input: { file_path: 'a.ts' },
        subject: { type: 'file', path: 'a.ts' },
      },
    },
  ]);

  const toolResult = await map(
    line({
      type: 'user',
      parent_tool_use_id: 'toolu_child',
      message: {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 'toolu_nested', content: 'ok' }],
      },
    }),
  );
  assert.deepEqual(toolResult, [
    {
      type: 'tool.result',
      id: 'toolu_nested',
      status: 'ok',
      result: 'ok',
      agentId: 'toolu_child',
      activity: { operation: 'other', content: [{ type: 'text', text: 'ok' }] },
    },
  ]);

  const main = await map(
    line({
      type: 'assistant',
      parent_tool_use_id: null,
      message: { role: 'assistant', content: [{ type: 'text', text: 'main' }] },
    }),
  );
  assert.deepEqual(main, [{ type: 'text.delta', text: 'main' }]);
});

test('background shell/monitor tasks open, update and close from task frames', async () => {
  assert.deepEqual(
    await map(
      line({
        type: 'system',
        subtype: 'task_started',
        task_id: 'b12345678',
        tool_use_id: 'toolu_bash',
        description: 'Run dev server',
        task_type: 'local_bash',
        is_backgrounded: true,
      }),
    ),
    [{ type: 'task.started', taskId: 'b12345678', kind: 'shell', title: 'Run dev server' }],
  );

  // A foreground shell is represented by its tool card, not a task block.
  assert.deepEqual(
    await map(
      line({
        type: 'system',
        subtype: 'task_started',
        task_id: 'b77777777',
        tool_use_id: 'toolu_fg',
        description: 'ls',
        task_type: 'local_bash',
        is_backgrounded: false,
      }),
    ),
    [],
  );

  // Moving a foreground shell to the background opens the task then.
  assert.deepEqual(
    await map(
      line({
        type: 'system',
        subtype: 'task_updated',
        task_id: 'b77777777',
        patch: { is_backgrounded: true, description: 'ls' },
      }),
    ),
    [{ type: 'task.started', taskId: 'b77777777', kind: 'shell', title: 'ls' }],
  );

  assert.deepEqual(
    await map(
      line({
        type: 'system',
        subtype: 'task_progress',
        task_id: 'b12345678',
        description: 'Run dev server',
        summary: 'server listening on 3000',
      }),
    ),
    [
      {
        type: 'task.updated',
        taskId: 'b12345678',
        title: 'Run dev server',
        output: 'server listening on 3000',
      },
    ],
  );

  assert.deepEqual(
    await map(
      line({
        type: 'system',
        subtype: 'task_updated',
        task_id: 'b12345678',
        patch: { status: 'failed', error: 'exit 1' },
      }),
    ),
    [{ type: 'task.finished', taskId: 'b12345678', status: 'failed' }],
  );

  assert.deepEqual(
    await map(
      line({
        type: 'system',
        subtype: 'task_notification',
        task_id: 'b12345678',
        status: 'stopped',
      }),
    ),
    [{ type: 'task.finished', taskId: 'b12345678', status: 'cancelled' }],
  );

  assert.deepEqual(
    await map(
      line({
        type: 'system',
        subtype: 'task_started',
        task_id: 's12345678',
        description: 'Watch logs',
        task_type: 'monitor_ws',
      }),
    ),
    [{ type: 'task.started', taskId: 's12345678', kind: 'monitor', title: 'Watch logs' }],
  );

  // Ambient housekeeping tasks and the level-set change frame are dropped.
  assert.deepEqual(
    await map(
      line({
        type: 'system',
        subtype: 'task_started',
        task_id: 'e12345678',
        description: 'auto-mode scan',
        task_type: 'auto_mode_scan',
        ambient: true,
      }),
    ),
    [],
  );
  assert.deepEqual(await map(line({ type: 'system', subtype: 'background_tasks_changed', tasks: [] })), []);
});

test('Claude declares and frames task stop; subagent forwarding flag is on', () => {
  assert.equal(capabilitiesFor(claudeSpec, { selectModel: true }).tasks, true);
  assert.deepEqual(claudeSpec.session?.stopTaskFrame?.('req-1', 'b123'), {
    type: 'control_request',
    request_id: 'req-1',
    request: { subtype: 'stop_task', task_id: 'b123' },
  });
  assert.ok(claudeSpec.launch.argv.includes('--forward-subagent-text'));
});
