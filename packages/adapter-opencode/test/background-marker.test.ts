/**
 * opencode's backgrounded shell frames -> typed task events: the completed
 * tool call whose metadata still says "running" opens the task, and the
 * unsolicited completion chunk closes it (id-less; the transport resolves
 * the oldest open task).
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  backgroundFromMarker,
  bindOpencodeAcpSpec,
  isProcessAlive,
  opencodeAcpSpec,
  opencodeTaskPid,
} from '../src/opencode-acp.ts';
import { createFakeCtx } from './fake-ctx.ts';

test('a shell moved to the background opens its task from the running metadata', () => {
  const events = backgroundFromMarker({
    sessionUpdate: 'tool_call_update',
    status: 'completed',
    title: 'sleep 10 && echo DONE',
    rawOutput: { metadata: { status: 'running', shellID: 'sh_abc123', pid: 4242 } },
    content: [
      {
        type: 'content',
        content: {
          type: 'text',
          text: 'Command moved to the background (shell ID: sh_abc123).\nPID: 4242\nOutput is streaming to: /tmp/out.log',
        },
      },
    ],
  });
  assert.deepEqual(events, [
    { type: 'task.started', taskId: 'sh_abc123', kind: 'shell', title: 'sleep 10 && echo DONE' },
  ]);
});

test('the shell id is also read from the moved-to-background text', () => {
  const events = backgroundFromMarker({
    sessionUpdate: 'tool_call_update',
    status: 'completed',
    content: [
      {
        type: 'content',
        content: { type: 'text', text: 'Command moved to the background (shell ID: sh_xyz789).' },
      },
    ],
  });
  assert.deepEqual(events, [{ type: 'task.started', taskId: 'sh_xyz789', kind: 'shell' }]);
});

test('a completed wake chunk finishes id-less so the transport can resolve it', () => {
  const events = backgroundFromMarker({
    sessionUpdate: 'agent_message_chunk',
    content: { type: 'text', text: 'Background command completed: `DONE`' },
  });
  assert.deepEqual(events, [{ type: 'task.finished', taskId: '', status: 'ok' }]);
});

test('a failed wake chunk finishes failed', () => {
  const events = backgroundFromMarker({
    sessionUpdate: 'agent_message_chunk',
    content: { type: 'text', text: 'Background command failed: `boom`' },
  });
  assert.deepEqual(events, [{ type: 'task.finished', taskId: '', status: 'failed' }]);
});

test('ordinary frames are not background events', () => {
  assert.equal(
    backgroundFromMarker({
      sessionUpdate: 'tool_call_update',
      status: 'completed',
      rawOutput: { metadata: { status: 'completed', exit: 0 } },
      content: [{ type: 'content', content: { type: 'text', text: 'done fast' } }],
    }),
    null,
  );
  assert.equal(
    backgroundFromMarker({
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'Started background command; ending turn without polling.' },
    }),
    null,
  );
  assert.equal(
    backgroundFromMarker({
      sessionUpdate: 'tool_call_update',
      status: 'completed',
      kind: 'read',
      content: [
        {
          type: 'content',
          content: { type: 'text', text: 'Command moved to the background (shell ID: sh_xyz789).' },
        },
      ],
    }),
    null,
    'non-execute read tool result must not start a background task',
  );
  assert.equal(
    backgroundFromMarker({
      sessionUpdate: 'tool_call_update',
      status: 'completed',
      kind: 'execute',
      rawOutput: { metadata: { status: 'completed', exit: 0 } },
      content: [
        {
          type: 'content',
          content: { type: 'text', text: 'Command moved to the background (shell ID: sh_xyz789).' },
        },
      ],
    }),
    null,
    'completed command with exit metadata must not start a background task from stdout text',
  );
});

test('opencodeTaskPid extracts shellID and pid only from running execute tool results', () => {
  assert.deepEqual(
    opencodeTaskPid({
      sessionUpdate: 'tool_call_update',
      status: 'completed',
      kind: 'execute',
      rawOutput: { metadata: { status: 'running', shellID: 'sh_abc123', pid: 4242 } },
    }),
    { taskId: 'sh_abc123', pid: 4242 },
  );
  assert.equal(
    opencodeTaskPid({
      sessionUpdate: 'tool_call_update',
      status: 'completed',
      kind: 'read',
      rawOutput: { metadata: { status: 'running', shellID: 'sh_abc123', pid: 4242 } },
    }),
    null,
  );
  assert.equal(
    opencodeTaskPid({
      sessionUpdate: 'tool_call_update',
      status: 'completed',
      rawOutput: { metadata: { status: 'completed', shellID: 'sh_abc123', pid: 4242, exit: 0 } },
    }),
    null,
  );
  assert.equal(
    opencodeTaskPid({
      sessionUpdate: 'tool_call_update',
      status: 'completed',
      rawOutput: { metadata: { status: 'running', shellID: 'sh_abc123', pid: -1 } },
    }),
    null,
  );
  assert.equal(
    opencodeTaskPid({
      sessionUpdate: 'tool_call_update',
      status: 'completed',
      rawOutput: { metadata: { status: 'running', shellID: 'sh_abc123' } },
    }),
    null,
  );
  assert.ok(opencodeAcpSpec.taskLiveness, 'opencodeAcpSpec wires taskLiveness');
});

test('isProcessAlive detects current process as alive and bogus/exited PIDs as dead', () => {
  assert.equal(isProcessAlive(process.pid), true);
  assert.equal(isProcessAlive(0), false);
  assert.equal(isProcessAlive(-5), false);
  assert.equal(isProcessAlive(Number.NaN), false);
  assert.equal(isProcessAlive(999_999_999), false);
});

test('isProcessAlive and bindOpencodeAcpSpec delegate to injected ctx.process.isAlive', () => {
  const seen: number[] = [];
  const base = createFakeCtx({ homeDir: '/fake/home', env: { HOME: '/fake/home' } });
  const ctx = {
    ...base,
    process: {
      ...base.process,
      isAlive: (pid: number) => {
        seen.push(pid);
        return pid === 4242;
      },
    },
  };
  assert.equal(isProcessAlive(4242, ctx), true);
  assert.equal(isProcessAlive(9999, ctx), false);
  const bound = bindOpencodeAcpSpec(opencodeAcpSpec, ctx);
  assert.equal(bound.taskLiveness?.isAlive(4242), true);
  assert.equal(bound.taskLiveness?.isAlive(7777), false);
  assert.deepEqual(seen, [4242, 9999, 4242, 7777]);
});
