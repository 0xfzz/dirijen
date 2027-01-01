import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { createCtx } from '@dirijen/platform';
import {
  classifyFailure,
  createPiEventState,
  describePiSessionHead,
  encodePiSessionDir,
  eventsFromPiRecord,
  foldPiTranscript,
  toolKindFor,
  uiNoticeEvents,
  uiRequestDraft,
  uiResponseFor,
} from '../src/index.ts';
import { detectPiAuth } from '../src/pi-probe.ts';
import { readLfLines } from '../src/rpc.ts';

test('eventsFromPiRecord — streams text, thinking, tools, usage, and settles turn', () => {
  const state = createPiEventState({ contextWindow: 200_000, thinkingLevel: 'medium' });

  assert.deepEqual(eventsFromPiRecord({ type: 'agent_start' }, state), [{ type: 'turn.started' }]);
  assert.deepEqual(
    eventsFromPiRecord({ type: 'agent_start' }, state),
    [],
    'retries do not repeat turn.started',
  );

  assert.deepEqual(
    eventsFromPiRecord(
      {
        type: 'message_update',
        assistantMessageEvent: { type: 'thinking_delta', contentIndex: 0, delta: 'plan...' },
      },
      state,
    ),
    [{ type: 'thinking.delta', text: 'plan...' }],
  );

  assert.deepEqual(
    eventsFromPiRecord(
      {
        type: 'message_update',
        assistantMessageEvent: { type: 'text_delta', contentIndex: 1, delta: 'hello ' },
      },
      state,
    ),
    [{ type: 'text.delta', text: 'hello ' }],
  );

  assert.deepEqual(
    eventsFromPiRecord(
      {
        type: 'tool_execution_start',
        toolCallId: 'call_1',
        toolName: 'read',
        args: { path: 'src/index.ts', offset: 10 },
      },
      state,
    ),
    [
      {
        type: 'tool.call',
        id: 'call_1',
        name: 'read',
        input: { path: 'src/index.ts', offset: 10 },
        kind: 'read',
        locations: [{ path: 'src/index.ts', line: 10 }],
        activity: {
          operation: 'read',
          label: 'Read',
          nativeName: 'read',
          input: { path: 'src/index.ts', offset: 10 },
          subject: { type: 'file', path: 'src/index.ts', line: 10 },
        },
      },
    ],
  );

  assert.deepEqual(
    eventsFromPiRecord(
      {
        type: 'tool_execution_end',
        toolCallId: 'call_1',
        toolName: 'read',
        result: { content: [{ type: 'text', text: 'line 10' }] },
        isError: false,
      },
      state,
    ),
    [
      {
        type: 'tool.result',
        id: 'call_1',
        name: 'read',
        kind: 'read',
        input: { path: 'src/index.ts', offset: 10 },
        status: 'ok',
        result: 'line 10',
        activity: {
          operation: 'read',
          label: 'Read',
          nativeName: 'read',
          input: { path: 'src/index.ts', offset: 10 },
          subject: { type: 'file', path: 'src/index.ts', line: 10 },
          content: [{ type: 'text', text: 'line 10' }],
        },
      },
    ],
  );

  assert.deepEqual(
    eventsFromPiRecord(
      {
        type: 'message_end',
        message: {
          role: 'assistant',
          stopReason: 'stop',
          usage: {
            input: 100,
            output: 25,
            cacheRead: 40,
            cacheWrite: 10,
            cost: { total: 0.012 },
          },
        },
      },
      state,
    ),
    [
      {
        type: 'usage',
        inputTokens: 100,
        outputTokens: 25,
        cachedInputTokens: 40,
        cacheWriteTokens: 10,
        costUsd: 0.012,
        contextTokens: 150,
        contextWindow: 200_000,
      },
    ],
  );

  const settled = eventsFromPiRecord({ type: 'agent_settled', aborted: false }, state);
  assert.equal(settled[0]?.type, 'turn.completed');
  if (settled[0]?.type === 'turn.completed') {
    assert.equal(settled[0].stopReason, 'end_turn');
    assert.equal(settled[0].usage?.outputTokens, 25);
  }
});

test('eventsFromPiRecord — normalizes MCP tool names dynamically', () => {
  const state = createPiEventState();
  const events = eventsFromPiRecord(
    {
      type: 'tool_execution_start',
      toolCallId: 'call_mcp_1',
      toolName: 'mcp__acme_inventory__reserve_item',
      args: { sku: 'W-1' },
    },
    state,
  );
  assert.deepEqual(events, [
    {
      type: 'tool.call',
      id: 'call_mcp_1',
      name: 'mcp__acme_inventory__reserve_item',
      input: { sku: 'W-1' },
      kind: 'other',
      activity: {
        operation: 'mcp',
        label: 'acme_inventory / reserve_item',
        nativeName: 'mcp__acme_inventory__reserve_item',
        input: { sku: 'W-1' },
      },
    },
  ]);

  const malformed = eventsFromPiRecord(
    {
      type: 'tool_execution_start',
      toolCallId: 'call_mcp_2',
      toolName: 'mcp__single_segment',
      args: {},
    },
    state,
  );
  assert.equal(malformed[0]?.type === 'tool.call' ? malformed[0].activity?.operation : undefined, 'mcp');
});

test('eventsFromPiRecord — maps abort, provider error, retries, compaction, and unknown raw', () => {
  const abortedState = createPiEventState();
  assert.deepEqual(eventsFromPiRecord({ type: 'agent_settled', aborted: true }, abortedState), [
    { type: 'turn.completed', stopReason: 'cancelled' },
  ]);

  const errState = createPiEventState();
  eventsFromPiRecord(
    {
      type: 'message_end',
      message: { role: 'assistant', stopReason: 'error', errorMessage: '429 rate limit exceeded' },
    },
    errState,
  );
  assert.deepEqual(eventsFromPiRecord({ type: 'agent_settled', aborted: false }, errState), [
    { type: 'error', message: '429 rate limit exceeded', failureClass: 'rate_limit' },
    { type: 'turn.completed', stopReason: 'error' },
  ]);

  assert.deepEqual(
    eventsFromPiRecord(
      { type: 'auto_retry_start', attempt: 1, maxAttempts: 3, delayMs: 1000, errorMessage: '529 overloaded' },
      errState,
    ),
    [{ type: 'retry', attempt: 1, maxAttempts: 3, delayMs: 1000, reason: '529 overloaded', willRetry: true }],
  );

  assert.deepEqual(
    eventsFromPiRecord(
      {
        type: 'compaction_end',
        reason: 'manual',
        result: { tokensBefore: 5000, estimatedTokensAfter: 1200 },
        aborted: false,
        willRetry: false,
      },
      errState,
    ),
    [{ type: 'compaction', status: 'completed', tokensBefore: 5000, tokensAfter: 1200 }],
  );

  assert.deepEqual(eventsFromPiRecord({ type: 'future_event', x: 1 }, errState), [
    { type: 'raw', transport: 'pi-rpc', payload: { type: 'future_event', x: 1 } },
  ]);
  assert.deepEqual(eventsFromPiRecord({ type: 'turn_start' }, errState), []);
});

test('toolKindFor and classifyFailure cover built-in tools and error classes', () => {
  assert.equal(toolKindFor('bash'), 'execute');
  assert.equal(toolKindFor('edit'), 'edit');
  assert.equal(toolKindFor('grep'), 'search');
  assert.equal(toolKindFor('read'), 'read');
  assert.equal(toolKindFor('custom'), 'other');
  assert.equal(classifyFailure('invalid API key'), 'auth');
  assert.equal(classifyFailure('quota exhausted'), 'usage_limit');
});

test('extension UI mapping — confirm, select, input, notify, setTitle', () => {
  const confirmReq = {
    type: 'extension_ui_request',
    id: 'ui-1',
    method: 'confirm',
    title: 'Allow?',
    message: 'Run migration',
  };
  const confirmDraft = uiRequestDraft(confirmReq);
  assert.ok(confirmDraft);
  assert.equal(confirmDraft.kind, 'permission');
  assert.deepEqual(uiResponseFor(confirmReq, { type: 'approved' }), {
    type: 'extension_ui_response',
    id: 'ui-1',
    confirmed: true,
  });
  assert.deepEqual(uiResponseFor(confirmReq, { type: 'rejected' }), {
    type: 'extension_ui_response',
    id: 'ui-1',
    confirmed: false,
  });

  const selectReq = {
    type: 'extension_ui_request',
    id: 'ui-2',
    method: 'select',
    title: 'Pick mode',
    options: ['fast', 'thorough'],
  };
  const selectDraft = uiRequestDraft(selectReq);
  assert.ok(selectDraft);
  assert.equal(selectDraft.kind, 'question');
  assert.deepEqual(uiResponseFor(selectReq, { type: 'answers', values: { choice: 'fast' } }), {
    type: 'extension_ui_response',
    id: 'ui-2',
    value: 'fast',
  });

  const inputReq = { type: 'extension_ui_request', id: 'ui-3', method: 'input', title: 'Branch?' };
  assert.deepEqual(uiResponseFor(inputReq, { type: 'answers', values: { text: 'main' } }), {
    type: 'extension_ui_response',
    id: 'ui-3',
    value: 'main',
  });

  assert.deepEqual(
    uiNoticeEvents({
      type: 'extension_ui_request',
      id: 'n1',
      method: 'notify',
      message: 'Heads up',
      notifyType: 'warning',
    }),
    [{ type: 'notice', level: 'warning', message: 'Heads up' }],
  );
  assert.deepEqual(
    uiNoticeEvents({ type: 'extension_ui_request', id: 'n2', method: 'setTitle', title: 'Pi Task' }),
    [{ type: 'session.info', title: 'Pi Task' }],
  );
});

test('readLfLines does not split on U+2028 or U+2029 inside JSON strings', async () => {
  const payload = JSON.stringify({ type: 'text', text: 'a\u2028b\u2029c' });
  const stream = Readable.from([`${payload}\n{"ok":true}\r\n`]);
  const lines: string[] = [];
  for await (const line of readLfLines(stream)) lines.push(line);
  assert.equal(lines.length, 2);
  assert.deepEqual(JSON.parse(lines[0]!), { type: 'text', text: 'a\u2028b\u2029c' });
  assert.deepEqual(JSON.parse(lines[1]!), { ok: true });
});

test('pi-sessions and pi-history — encode dirs, describe head, fold transcript', () => {
  assert.equal(encodePiSessionDir('/home/user/projects'), '--home-user-projects--');

  const jsonl = [
    JSON.stringify({
      type: 'session',
      version: 3,
      id: 'ses-1',
      timestamp: '2026-11-01T00:00:00Z',
      cwd: '/tmp/app',
    }),
    JSON.stringify({
      type: 'message',
      id: 'm0',
      parentId: null,
      timestamp: '2026-11-01T00:00:01Z',
      message: { role: 'system', content: '', sections: { preamble: 'system' }, timestamp: 1000 },
    }),
    JSON.stringify({
      type: 'message',
      id: 'm1',
      parentId: 'm0',
      timestamp: '2026-11-01T00:00:02Z',
      message: { role: 'user', content: 'Inspect main.ts', timestamp: 2000 },
    }),
    JSON.stringify({
      type: 'message',
      id: 'm2',
      parentId: 'm1',
      timestamp: '2026-11-01T00:00:03Z',
      message: {
        role: 'assistant',
        provider: 'openai-codex',
        model: 'gpt-6.1-sol',
        content: [
          { type: 'thinking', thinking: 'Checking file' },
          { type: 'toolCall', id: 'tc1', name: 'read', arguments: { path: 'main.ts' } },
        ],
        timestamp: 3000,
      },
    }),
    JSON.stringify({
      type: 'message',
      id: 'm3',
      parentId: 'm2',
      timestamp: '2026-11-01T00:00:04Z',
      message: {
        role: 'toolResult',
        toolCallId: 'tc1',
        toolName: 'read',
        content: [{ type: 'text', text: 'console.log(1)' }],
        isError: false,
        timestamp: 4000,
      },
    }),
  ].join('\n');

  assert.deepEqual(describePiSessionHead(jsonl), {
    nativeId: 'ses-1',
    cwd: '/tmp/app',
    title: 'Inspect main.ts',
  });

  const msgs = foldPiTranscript(jsonl, 'ses-1');
  assert.equal(msgs.length, 2);
  assert.equal(msgs[0]?.role, 'user');
  assert.equal(msgs[1]?.role, 'assistant');
  assert.equal(msgs[1]?.model, 'openai-codex/gpt-6.1-sol');
  const tool = msgs[1]?.blocks.find((b) => b.type === 'tool_call');
  assert.equal(tool?.type === 'tool_call' && tool.status, 'ok');
  assert.equal(tool?.type === 'tool_call' && tool.output, 'console.log(1)');
});

test('detectPiAuth isolates explicit env from host process.env', async () => {
  const ctx = createCtx({ quiet: true });
  const prevKey = process.env['OPENAI_API_KEY'];
  process.env['OPENAI_API_KEY'] = 'sk-host-leak-check';
  try {
    // Explicit empty env must not fall back to host process.env.
    const isolated = await detectPiAuth(ctx, { HOME: '/nonexistent-dirijen-test-home' });
    assert.equal(isolated.state, 'unauthenticated');

    const withKey = await detectPiAuth(ctx, {
      HOME: '/nonexistent-dirijen-test-home',
      OPENAI_API_KEY: 'sk-injected',
    });
    assert.deepEqual(withKey, {
      state: 'authenticated',
      mode: 'api-key',
      provider: 'env:OPENAI_API_KEY',
    });
  } finally {
    if (prevKey === undefined) delete process.env['OPENAI_API_KEY'];
    else process.env['OPENAI_API_KEY'] = prevKey;
  }
});

test('extension UI mapping — editor and unknown method fallback', () => {
  const editorReq = {
    type: 'extension_ui_request',
    id: 'ui-ed',
    method: 'editor',
    title: 'Edit notes',
    prefill: 'draft',
  };
  const draft = uiRequestDraft(editorReq);
  assert.ok(draft);
  assert.equal(draft.questions?.[0]?.header, 'draft');
  assert.deepEqual(uiResponseFor(editorReq, { type: 'selected', optionId: 'saved' }), {
    type: 'extension_ui_response',
    id: 'ui-ed',
    value: 'saved',
  });
  assert.deepEqual(uiResponseFor({ id: 'u1', method: 'unknown_method' }, { type: 'approved' }), {
    type: 'extension_ui_response',
    id: 'u1',
    cancelled: true,
  });
});

test('thinking_level_changed before levels are fetched records silently, never an empty config', () => {
  // Empty catalogue means UNKNOWN (the setup re-read has not landed), not
  // "offers nothing": emitting `config: []` would be read by the session
  // fold as a replacement list that wipes the picker.
  const early = createPiEventState({ thinkingLevel: 'medium' });
  assert.deepEqual(eventsFromPiRecord({ type: 'thinking_level_changed', level: 'low' }, early), []);
  assert.equal(early.thinkingLevel, 'low', 'the level is still recorded for the setup announce');

  // A KNOWN multi-level catalogue announces the replacement option...
  const known = createPiEventState({
    thinkingLevel: 'medium',
    availableThinkingLevels: ['low', 'medium', 'high'],
  });
  const announced = eventsFromPiRecord({ type: 'thinking_level_changed', level: 'high' }, known);
  assert.equal(announced[0]?.type, 'config');
  assert.equal(announced[0]?.type === 'config' ? announced[0].options[0]?.current : undefined, 'high');

  // ...and a KNOWN single-level catalogue (`off` only) still announces the
  // deliberate clear for a model with no adjustable level.
  const single = createPiEventState({ thinkingLevel: 'off', availableThinkingLevels: ['off'] });
  assert.deepEqual(eventsFromPiRecord({ type: 'thinking_level_changed', level: 'off' }, single), [
    { type: 'config', options: [] },
  ]);
});

test('a failed request reporting zero tokens leaves the context reading alone', () => {
  const state = createPiEventState({ contextWindow: 200_000 });
  const usage = (input: number) => ({ input, output: 0, cacheRead: 0, cacheWrite: 0 });
  const end = (stopReason: string, input: number) =>
    eventsFromPiRecord(
      { type: 'message_end', message: { role: 'assistant', stopReason, usage: usage(input) } },
      state,
    );
  assert.deepEqual(end('error', 0), []);
  assert.equal(end('error', 500)[0]?.type, 'usage');
});
