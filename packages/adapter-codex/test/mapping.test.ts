/**
 * The Codex app-server mapping, offline: each notification and approval is pure, so
 * every rule is checked without a process. The live run is in `app-server-live.test.ts`.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { replayMapLine } from '@dirijen/exec';
import { approvalDraft, decisionFor, eventsFromNotification } from '../src/app-server.ts';
import { backgroundTerminalEvents, backgroundTerminalsFromList } from '../src/app-server-events.ts';
import { codexSpec } from '../src/codex.ts';
import { messagesFromCodexThread } from '../src/codex-history.ts';

test('turns — a turn ends with a stop reason the protocol can compare', () => {
  assert.deepEqual(eventsFromNotification('turn/completed', { turn: { id: 't', status: 'completed' } }), [
    { type: 'turn.completed', stopReason: 'end_turn' },
  ]);
  assert.deepEqual(eventsFromNotification('turn/completed', { turn: { id: 't', status: 'interrupted' } }), [
    { type: 'turn.completed', stopReason: 'cancelled' },
  ]);
  assert.deepEqual(eventsFromNotification('turn/completed', { turn: { id: 't', status: 'failed' } }), [
    { type: 'turn.completed', stopReason: 'error' },
  ]);
});

test('text — deltas stream; reasoning streams as thinking', () => {
  assert.deepEqual(eventsFromNotification('item/agentMessage/delta', { delta: 'hi' }), [
    { type: 'text.delta', text: 'hi' },
  ]);
  assert.deepEqual(eventsFromNotification('item/reasoning/summaryTextDelta', { delta: 'plan' }), [
    { type: 'thinking.delta', text: 'plan' },
  ]);
});

test('commands — a shell item is a call, its output streams, and it closes with its exit status', () => {
  const started = eventsFromNotification('item/started', {
    item: { type: 'commandExecution', id: 'c1', command: 'ls', status: 'inProgress' },
  });
  assert.deepEqual(started, [
    {
      type: 'tool.call',
      id: 'c1',
      name: 'shell',
      input: { command: 'ls' },
      title: 'ls',
      kind: 'execute',
      activity: {
        operation: 'shell',
        label: 'Shell',
        nativeName: 'shell',
        input: { command: 'ls' },
        subject: { type: 'command', command: 'ls' },
      },
    },
  ]);
  assert.deepEqual(
    eventsFromNotification('item/commandExecution/outputDelta', { itemId: 'c1', delta: 'a\n' }),
    [{ type: 'tool.progress', id: 'c1', output: 'a\n' }],
  );

  const ok = eventsFromNotification('item/completed', {
    item: { type: 'commandExecution', id: 'c1', status: 'completed', exitCode: 0, aggregatedOutput: 'a\n' },
  });
  assert.equal(ok[0]?.type, 'tool.result');
  assert.equal(ok[0]?.type === 'tool.result' && ok[0].status, 'ok');

  const failed = eventsFromNotification('item/completed', {
    item: { type: 'commandExecution', id: 'c2', status: 'completed', exitCode: 2 },
  });
  assert.equal(failed[0]?.type === 'tool.result' && failed[0].status, 'failed');

  const declined = eventsFromNotification('item/completed', {
    item: { type: 'commandExecution', id: 'c3', status: 'declined' },
  });
  assert.equal(declined[0]?.type === 'tool.result' && declined[0].status, 'declined');
});

test('files — a patch is an edit with locations, and each change is a diff linked to it', () => {
  const started = eventsFromNotification('item/started', {
    item: { type: 'fileChange', id: 'f1', changes: [{ path: '/w/a.ts' }] },
  });
  assert.deepEqual(started, [
    {
      type: 'tool.call',
      id: 'f1',
      name: 'apply_patch',
      kind: 'edit',
      locations: [{ path: '/w/a.ts' }],
      activity: {
        operation: 'edit',
        label: 'Patch',
        nativeName: 'apply_patch',
        subject: { type: 'file', path: '/w/a.ts' },
      },
    },
  ]);

  const done = eventsFromNotification('item/completed', {
    item: {
      type: 'fileChange',
      id: 'f1',
      status: 'completed',
      changes: [
        { path: '/w/a.ts', kind: { type: 'update' }, diff: '@@ -1 +1 @@' },
        { path: '/w/b.ts', kind: { type: 'add' }, diff: '+x' },
      ],
    },
  });
  assert.deepEqual(done, [
    { type: 'diff', toolId: 'f1', path: '/w/a.ts', change: 'edit', unified: '@@ -1 +1 @@' },
    { type: 'diff', toolId: 'f1', path: '/w/b.ts', change: 'create', unified: '+x' },
    {
      type: 'tool.result',
      id: 'f1',
      status: 'ok',
      activity: {
        operation: 'edit',
        changes: [
          { path: '/w/a.ts', change: 'edit', unified: '@@ -1 +1 @@' },
          { path: '/w/b.ts', change: 'create', unified: '+x' },
        ],
      },
    },
  ]);
});

test('errors — a retry is a retry; a failure is reported once, with its message unwrapped', () => {
  assert.deepEqual(eventsFromNotification('error', { error: { message: 'busy' }, willRetry: true }), [
    { type: 'retry', attempt: 1, reason: 'busy', willRetry: true },
  ]);
  const wrapped = JSON.stringify({ type: 'error', error: { message: 'The model is not supported.' } });
  assert.deepEqual(eventsFromNotification('error', { error: { message: wrapped }, willRetry: false }), [
    { type: 'error', message: 'The model is not supported.', failureClass: 'provider_error' },
  ]);
  assert.deepEqual(eventsFromNotification('error', { error: { message: 'usage limit reached' } }), [
    { type: 'error', message: 'usage limit reached', failureClass: 'usage_limit' },
  ]);
});

test('usage — context occupancy is THIS request, not the session accumulator', () => {
  // `total` is the session accumulator (every request, every turn). `last` is the
  // request that just ran, which is what the window held. Reading `total` made a
  // one-word turn late in a long session report a nearly full window.
  assert.deepEqual(
    eventsFromNotification('thread/tokenUsage/updated', {
      tokenUsage: {
        total: { totalTokens: 900_000 },
        last: {
          inputTokens: 120,
          outputTokens: 30,
          cachedInputTokens: 10,
          reasoningOutputTokens: 12,
          totalTokens: 150,
        },
        modelContextWindow: 200_000,
      },
    }),
    [
      {
        type: 'usage',
        inputTokens: 120,
        outputTokens: 30,
        cachedInputTokens: 10,
        reasoningTokens: 12,
        contextTokens: 150,
        contextWindow: 200_000,
      },
    ],
  );
});

test('usage limits — both account windows port as quota events', () => {
  // Billing/quota windows, NOT context tokens: durations arrive in minutes and
  // reset times in epoch seconds; both windows must survive (the weekly cap
  // says nothing about the short window, and vice versa).
  assert.deepEqual(
    eventsFromNotification('account/rateLimits/updated', {
      rateLimits: {
        primary: { usedPercent: 42, windowDurationMins: 300, resetsAt: 1_800_000_000 },
        secondary: { usedPercent: 97, windowDurationMins: 10_080, resetsAt: 1_800_400_000 },
      },
    }),
    [
      {
        type: 'quota',
        status: 'allowed',
        limitType: 'primary',
        windowSeconds: 18_000,
        usedPercent: 42,
        resetsAt: 1_800_000_000_000,
      },
      {
        type: 'quota',
        status: 'warning',
        limitType: 'secondary',
        windowSeconds: 604_800,
        usedPercent: 97,
        resetsAt: 1_800_400_000_000,
      },
    ],
  );

  // A named window keeps the provider's label, and an exhausted one is rejected.
  assert.deepEqual(
    eventsFromNotification('account/rateLimits/updated', {
      rateLimits: {
        primary: {
          usedPercent: 100,
          windowDurationMins: 43_200,
          resetsAt: 1_900_000_000_000,
          limitName: 'monthly',
        },
      },
    }),
    [
      {
        type: 'quota',
        status: 'rejected',
        limitType: 'monthly',
        windowSeconds: 2_592_000,
        usedPercent: 100,
        resetsAt: 1_900_000_000_000,
      },
    ],
    'an already-milliseconds reset passes through untouched',
  );

  assert.deepEqual(eventsFromNotification('account/rateLimits/updated', { rateLimits: {} }), []);
});

test('usage — a request without its own total is not read as zero, and missing fields are omitted', () => {
  assert.deepEqual(
    eventsFromNotification('thread/tokenUsage/updated', {
      tokenUsage: {
        total: { totalTokens: 900_000 },
        last: { inputTokens: 120, outputTokens: 30 },
        modelContextWindow: 200_000,
      },
    }),
    [{ type: 'usage', inputTokens: 120, outputTokens: 30, contextTokens: 150, contextWindow: 200_000 }],
  );

  // Nothing readable: no key at all, so a partial report cannot erase the
  // reading an earlier notification established.
  assert.deepEqual(eventsFromNotification('thread/tokenUsage/updated', { tokenUsage: { last: {} } }), [
    { type: 'usage' },
  ]);
});

test('notices and compaction — warnings are notices; compaction completes', () => {
  assert.deepEqual(eventsFromNotification('warning', { message: 'slow model' }), [
    { type: 'notice', level: 'warning', message: 'slow model' },
  ]);
  assert.deepEqual(eventsFromNotification('thread/compacted', { threadId: 't' }), [
    { type: 'compaction', status: 'completed' },
  ]);
  assert.deepEqual(eventsFromNotification('thread/name/updated', { threadName: 'Plan' }), [
    { type: 'session.info', title: 'Plan' },
  ]);
});

test('approvals — a command approval is a permission with session scope; decisions map back exactly', () => {
  const draft = approvalDraft({
    id: 7,
    method: 'item/commandExecution/requestApproval',
    params: { command: 'rm -rf /tmp/x' },
  });
  assert.ok(draft);
  assert.equal(draft.kind, 'permission');
  assert.equal(draft.meta?.command, 'rm -rf /tmp/x');
  const kinds = draft.options?.map((option) => `${option.id}:${option.kind}`);
  assert.deepEqual(kinds, [
    'accept:allow_once',
    'acceptForSession:allow_session',
    'decline:reject_once',
    'cancel:other',
  ]);

  assert.equal(decisionFor({ type: 'selected', optionId: 'acceptForSession' }), 'acceptForSession');
  assert.equal(
    decisionFor({ type: 'selected', optionId: 'nonsense' }),
    'decline',
    'an unknown option is a refusal',
  );
  assert.equal(decisionFor({ type: 'approved' }), 'accept');
  assert.equal(decisionFor({ type: 'timed_out' }), 'cancel');
  assert.equal(decisionFor({ type: 'answers', values: {} }), 'decline');
});

test('approvals — a request we do not model is refused, not guessed at', () => {
  assert.equal(approvalDraft({ id: 1, method: 'item/tool/requestUserInput', params: {} }), null);
});

test('unknown — a notification with no mapping yields nothing here (the session keeps it as raw)', () => {
  assert.deepEqual(eventsFromNotification('something/new', { threadId: 't' }), []);
});

test('mcp and array commands — mcp failures keep error body and array commands join cleanly', () => {
  assert.deepEqual(
    eventsFromNotification('item/started', {
      item: { type: 'commandExecution', id: 'c_arr', command: ['/bin/bash', '-lc', 'pwd'] },
    }),
    [
      {
        type: 'tool.call',
        id: 'c_arr',
        name: 'shell',
        input: { command: '/bin/bash -lc pwd' },
        title: '/bin/bash -lc pwd',
        kind: 'execute',
        activity: {
          operation: 'shell',
          label: 'Shell',
          nativeName: 'shell',
          input: { command: '/bin/bash -lc pwd' },
          subject: { type: 'command', command: '/bin/bash -lc pwd' },
        },
      },
    ],
  );

  assert.deepEqual(
    eventsFromNotification('item/completed', {
      item: { type: 'mcpToolCall', id: 'm1', error: { message: 'not found' } },
    }),
    [
      {
        type: 'tool.result',
        id: 'm1',
        status: 'failed',
        activity: {
          operation: 'mcp',
          content: [{ type: 'text', text: 'not found' }],
          error: 'not found',
        },
        result: { message: 'not found' },
      },
    ],
  );
});

test('codex exec — command_execution emits both tool.call and tool.result', async () => {
  const mapLine = replayMapLine(codexSpec, { cwd: '/tmp/work' });
  const started = await mapLine(
    JSON.stringify({
      type: 'item.started',
      item: { id: 'cmd_1', type: 'command_execution', command: 'ls -la', status: 'in_progress' },
    }),
  );
  assert.deepEqual(started, [
    {
      type: 'tool.call',
      id: 'cmd_1',
      name: 'shell',
      input: { command: 'ls -la' },
      title: 'ls -la',
      kind: 'execute',
      activity: {
        operation: 'shell',
        label: 'Shell',
        nativeName: 'shell',
        input: { command: 'ls -la' },
        subject: { type: 'command', command: 'ls -la' },
      },
    },
  ]);

  const completed = await mapLine(
    JSON.stringify({
      type: 'item.completed',
      item: {
        id: 'cmd_1',
        type: 'command_execution',
        command: 'ls -la',
        status: 'completed',
        exit_code: 2,
        aggregated_output: 'err\n',
      },
    }),
  );
  assert.deepEqual(completed, [
    {
      type: 'tool.result',
      id: 'cmd_1',
      status: 'failed',
      name: 'shell',
      kind: 'execute',
      input: { command: 'ls -la' },
      title: 'ls -la',
      result: { exitCode: 2, output: 'err\n' },
      activity: {
        operation: 'shell',
        label: 'Shell',
        nativeName: 'shell',
        input: { command: 'ls -la' },
        subject: { type: 'command', command: 'ls -la' },
        facts: [{ label: 'Exit code', value: '2', mono: true }],
        content: [{ type: 'text', text: 'err\n\n[exit code 2]' }],
        error: 'err\n\n[exit code 2]',
      },
    },
  ]);
});

test('codex history — messagesFromCodexThread maps user, assistant, reasoning, and tool items', () => {
  const thread = {
    id: 'thr_1',
    turns: [
      {
        id: 't_1',
        startedAt: 1795924690,
        items: [
          { type: 'userMessage', id: 'u1', content: [{ type: 'text', text: 'check repo' }] },
          { type: 'reasoning', id: 'r1', summary: ['reading status'] },
          {
            type: 'commandExecution',
            id: 'c1',
            command: 'git status',
            status: 'completed',
            exitCode: 0,
            aggregatedOutput: 'clean',
          },
          { type: 'agentMessage', id: 'a1', text: 'Everything is clean.' },
        ],
      },
    ],
  };
  const messages = messagesFromCodexThread(thread, 'thr_1');
  assert.equal(messages.length, 2);
  assert.equal(messages[0]?.role, 'user');
  assert.deepEqual(messages[0]?.blocks, [{ type: 'text', text: 'check repo' }]);
  assert.equal(messages[1]?.role, 'assistant');
  assert.equal(messages[1]?.blocks[0]?.type, 'thinking');
  assert.equal(messages[1]?.blocks[1]?.type, 'tool_call');
  assert.equal(messages[1]?.blocks[2]?.type, 'text');
});

test('codex app-server declares bypass, accept-edits, and ask permission modes', async () => {
  const { createCodexAppServer } = await import('../src/index.ts');
  const adapter = createCodexAppServer();
  assert.equal(adapter.capabilities.modes, true);
  assert.deepEqual(
    adapter.permissionModes?.().map((mode) => mode.id),
    ['ask', 'accept-edits', 'bypass'],
  );
});

test('subagents — collab spawn opens receiver threads, other collab calls stay tools, activity closes them', () => {
  const started = eventsFromNotification('item/started', {
    item: {
      type: 'collabAgentToolCall',
      id: 'col1',
      tool: 'spawnAgent',
      status: 'inProgress',
      receiverThreadIds: ['th1', 'th2'],
      prompt: 'Explore the repository\nMore detail',
      agentsStates: { th1: { status: 'running' }, th2: { status: 'pendingInit' } },
    },
  });
  assert.deepEqual(started, [
    { type: 'subagent.started', agentId: 'th1', parentToolId: 'col1', title: 'Explore the repository' },
    { type: 'subagent.started', agentId: 'th2', parentToolId: 'col1', title: 'Explore the repository' },
  ]);

  // wait/send/interrupt are not spawns: they are ordinary tool calls, never phantom subagents.
  const waitStart = eventsFromNotification('item/started', {
    item: {
      type: 'collabAgentToolCall',
      id: 'wait1',
      tool: 'wait',
      status: 'inProgress',
      receiverThreadIds: ['th1'],
      prompt: null,
      agentsStates: { th1: { status: 'running' } },
    },
  });
  assert.deepEqual(waitStart, [
    {
      type: 'tool.call',
      id: 'wait1',
      name: 'collabAgentToolCall',
      title: 'Agent wait',
      input: { tool: 'wait', receiverThreadIds: ['th1'] },
      kind: 'other',
      activity: {
        operation: 'agent',
        label: 'Agent',
        nativeName: 'collabAgentToolCall',
        input: { tool: 'wait', receiverThreadIds: ['th1'] },
      },
    },
  ]);

  const waitDone = eventsFromNotification('item/completed', {
    item: {
      type: 'collabAgentToolCall',
      id: 'wait1',
      tool: 'wait',
      status: 'completed',
      receiverThreadIds: ['th1'],
      agentsStates: { th1: { status: 'completed' } },
    },
  });
  assert.deepEqual(waitDone, [
    { type: 'subagent.finished', agentId: 'th1', status: 'ok' },
    {
      type: 'tool.result',
      id: 'wait1',
      status: 'ok',
      result: { agentsStates: { th1: { status: 'completed' } } },
      activity: {
        operation: 'other',
        content: [
          {
            type: 'text',
            text: '{\n  "agentsStates": {\n    "th1": {\n      "status": "completed"\n    }\n  }\n}',
          },
        ],
      },
    },
  ]);

  const interrupted = eventsFromNotification('item/completed', {
    item: {
      type: 'collabAgentToolCall',
      id: 'stop1',
      tool: 'interruptAgent',
      status: 'completed',
      agentsStates: { th2: { status: 'interrupted' } },
    },
  });
  assert.deepEqual(interrupted[0], {
    type: 'subagent.finished',
    agentId: 'th2',
    status: 'cancelled',
  });

  assert.deepEqual(
    eventsFromNotification('item/started', {
      item: {
        type: 'subAgentActivity',
        id: 'sa1',
        kind: 'started',
        agentThreadId: 'th9',
        agentPath: 'root/general',
      },
    }),
    [{ type: 'subagent.started', agentId: 'th9', title: 'general' }],
  );
  assert.deepEqual(
    eventsFromNotification('item/completed', {
      item: {
        type: 'subAgentActivity',
        id: 'sa2',
        kind: 'completed',
        agentThreadId: 'th9',
        agentPath: 'root/general',
      },
    }),
    [{ type: 'subagent.finished', agentId: 'th9', status: 'ok' }],
  );
  assert.deepEqual(
    eventsFromNotification('item/started', {
      item: {
        type: 'subAgentActivity',
        id: 'sa3',
        kind: 'interacted',
        agentThreadId: 'th9',
        agentPath: 'root/general',
      },
    }),
    [],
  );
});

test('background terminals — parse the list and diff live tasks', () => {
  const parsed = backgroundTerminalsFromList({
    data: [
      { processId: 'proc-1', itemId: 'it-1', command: 'npm run dev', cwd: '/workspace' },
      { processId: null, command: 'bad' },
    ],
    nextCursor: null,
  });
  assert.deepEqual(parsed, [{ processId: 'proc-1', command: 'npm run dev' }]);

  const first = backgroundTerminalEvents(new Set(), parsed);
  assert.deepEqual(first.events, [
    { type: 'task.started', taskId: 'proc-1', kind: 'shell', title: 'npm run dev' },
  ]);
  assert.deepEqual([...first.next], ['proc-1']);

  assert.deepEqual(backgroundTerminalEvents(first.next, parsed).events, []);
  assert.deepEqual(backgroundTerminalEvents(first.next, []).events, [
    { type: 'task.finished', taskId: 'proc-1', status: 'ok' },
  ]);
});
