/**
 * C9 — fixture replay for ACP (ch. 8 §8.6, §8.8).
 *
 * The fixture is the complete, genuine frame log of `agy acp` 1.5.19 running
 * "Run the shell command: ls -la" — including a real `session/request_permission`
 * agent→client request. This is the only captured example of a harness ASKING.
 */

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import {
  configOptionsFromAcp,
  defineAcpAdapter,
  draftFromPermissionRequest,
  eventsFromUpdate,
  mcpServersToAcp,
  optionForOutcome,
  promptContentFrom,
  thoughtConfigOption,
} from '@dirijen/acp';
import type { AgentEvent, StreamItem } from '@dirijen/protocol/adapter';
import { project } from '@dirijen/runtime';
import { agySpec } from '../src/agy.ts';

const FRAMES = new URL('./fixtures/acp-agy-permission.ndjson', import.meta.url).pathname;

interface Frame {
  jsonrpc?: string;
  id?: string | number;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: unknown;
}

async function frames(): Promise<Frame[]> {
  const text = await readFile(FRAMES, 'utf8');
  return text
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as Frame);
}

test('C9/ACP — the fixture contains a genuine permission request', async () => {
  const all = await frames();
  const request = all.find((f) => f.method === 'session/request_permission');
  assert.ok(request, 'a real session/request_permission was captured');
  assert.ok(request.id !== undefined, 'the request has an id, so it can be answered');

  const { draft, nativeOptions } = draftFromPermissionRequest(request.params);
  assert.equal(draft.kind, 'permission');
  assert.equal(draft.title, 'ls -la', 'the command is the title a human reads');
  assert.deepEqual(
    nativeOptions,
    [
      { optionId: 'allow', kind: 'allow_once' },
      { optionId: 'deny', kind: 'reject_once' },
    ],
    'the native option ids are preserved so the answer can be bound back',
  );
});

test('C9/ACP — our outcomes bind back onto the native option ids', async () => {
  const all = await frames();
  const request = all.find((f) => f.method === 'session/request_permission');
  const { nativeOptions } = draftFromPermissionRequest(request?.params);

  assert.deepEqual(optionForOutcome({ type: 'approved' }, nativeOptions), { optionId: 'allow' });
  assert.deepEqual(optionForOutcome({ type: 'rejected' }, nativeOptions), { optionId: 'deny' });
  assert.deepEqual(optionForOutcome({ type: 'cancelled' }, nativeOptions), { optionId: 'deny' });
  // An explicit selection passes through untouched — the UI already chose natively.
  assert.deepEqual(optionForOutcome({ type: 'selected', optionId: 'deny' }, nativeOptions), {
    optionId: 'deny',
  });
});

test('C9/ACP — session/update frames normalize into a readable transcript', async () => {
  const all = await frames();
  const events: AgentEvent[] = [];
  const items: StreamItem[] = [];
  let seq = 0;

  for (const frame of all) {
    if (frame.method !== 'session/update') continue;
    for (const event of eventsFromUpdate(frame.params?.['update'])) {
      events.push(event);
      seq += 1;
      items.push({
        adapterId: 'agy',
        parentSessionId: null,
        sessionId: 'ses_acp',
        seq,
        at: 1795860072888 + seq,
        stream: 'agent',
        event,
      } as StreamItem);
    }
  }

  // The turn ends with the command having run and text having streamed.
  assert.ok(events.some((e) => e.type === 'tool.call' && e.name === 'run_command'));
  assert.ok(events.some((e) => e.type === 'tool.result' && e.status === 'ok'));
  assert.ok(
    events.some((e) => e.type === 'text.delta' && /ls -la/.test(e.text)),
    'the assistant echoed what it did',
  );
  // This particular capture has no agent_thought_chunk (that run did not think
  // out loud); the mapping for it is covered by the eventsFromUpdate unit test.
  assert.ok(
    events.every((e) => e.type !== 'thinking.delta' || e.text.length > 0),
    'any thinking that does arrive is non-empty',
  );

  // No update in a real capture may normalize to an error, and none may be
  // invented into a type the protocol does not describe.
  for (const event of events) {
    assert.notEqual(event.type, 'error', 'no update normalized to an error');
  }

  const blocks = project(items).flatMap((m) => m.blocks);
  const tool = blocks.find((b) => b.type === 'tool_call');
  assert.ok(tool && tool.type === 'tool_call');
  assert.equal(tool.name, 'run_command');
  assert.equal(tool.status, 'ok', 'the tool card is closed');
});

test('C9/ACP — every frame in the fixture is parseable JSON-RPC', async () => {
  const all = await frames();
  assert.ok(all.length >= 15, 'the capture is complete, not truncated');
  for (const frame of all) {
    assert.equal(frame.jsonrpc, '2.0');
    const isRequest = frame.method !== undefined && frame.id !== undefined;
    const isNotification = frame.method !== undefined && frame.id === undefined;
    const isResponse = frame.method === undefined && frame.id !== undefined;
    assert.ok(
      isRequest || isNotification || isResponse,
      `unclassifiable frame: ${JSON.stringify(frame).slice(0, 80)}`,
    );
  }
});

test('agy effort — the captured handshake thought_level maps to a thought option the adapter can set', async () => {
  // The genuine capture advertises model + thought_level + mode config options.
  const all = await frames();
  const created = all.find(
    (f) =>
      f.result !== undefined &&
      typeof f.result === 'object' &&
      f.result !== null &&
      'configOptions' in f.result,
  );
  assert.ok(created, 'the capture contains the session/new configOptions');

  const options = configOptionsFromAcp(created.result, { excludeModel: true, excludeMode: true });
  assert.deepEqual(
    options.map((o) => o.id),
    ['thought_level'],
    'model and mode are driven by their own spec handling, not generic config',
  );
  const thought = thoughtConfigOption(options);
  assert.equal(thought?.category, 'thought');
  assert.equal(thought?.current, 'high');
  assert.deepEqual(
    thought?.choices?.map((c) => c.value),
    ['low', 'medium', 'high', 'xhigh'],
  );

  // And the adapter built from this spec claims what the transport delivers.
  const adapter = defineAcpAdapter(agySpec);
  assert.equal(adapter.capabilities.effort, true);
  assert.equal(adapter.capabilities.config, true);
});

test('ACP mapping — each sessionUpdate kind maps to the right event', async () => {
  // Unit-level, so the mapping is pinned even when a capture happens not to
  // exercise every branch.
  assert.deepEqual(
    eventsFromUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'hi' } }),
    [{ type: 'text.delta', text: 'hi' }],
  );
  assert.deepEqual(
    eventsFromUpdate({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'hmm' } }),
    [{ type: 'thinking.delta', text: 'hmm' }],
  );

  const call = eventsFromUpdate({
    sessionUpdate: 'tool_call',
    toolCallId: 'c1',
    name: 'run_command',
    rawInput: { CommandLine: 'ls' },
    title: 'ls',
  });
  assert.equal(call.length, 1);
  assert.equal(call[0]?.type, 'tool.call');

  // An in-progress update is NOT a result; only completed/failed are.
  assert.deepEqual(
    eventsFromUpdate({ sessionUpdate: 'tool_call_update', toolCallId: 'c1', status: 'in_progress' }),
    [],
    'in-progress is not a result',
  );
  const done = eventsFromUpdate({
    sessionUpdate: 'tool_call_update',
    toolCallId: 'c1',
    status: 'completed',
    rawOutput: 'ok',
  });
  assert.equal(done[0]?.type, 'tool.result');
  assert.equal(done[0]?.status, 'ok');

  const failed = eventsFromUpdate({ sessionUpdate: 'tool_call_update', toolCallId: 'c1', status: 'failed' });
  assert.equal(failed[0]?.type, 'tool.result');
  assert.equal(failed[0]?.status, 'failed');

  // `usage_update` is ACP's context-window reading: `used` tokens inside a `size`
  // window, sent while the turn runs. It used to be dumped as `raw`, which is why
  // an ACP session reported no context at all.
  assert.deepEqual(eventsFromUpdate({ sessionUpdate: 'usage_update', used: 12385, size: 1048576 }), [
    { type: 'usage', contextTokens: 12385, contextWindow: 1048576 },
  ]);
  // A partial update keeps what it has instead of inventing the other half.
  assert.deepEqual(eventsFromUpdate({ sessionUpdate: 'usage_update', used: 7 }), [
    { type: 'usage', contextTokens: 7 },
  ]);
  // With neither field there is nothing honest to say, so it stays raw.
  assert.deepEqual(eventsFromUpdate({ sessionUpdate: 'usage_update' }), [
    { type: 'raw', transport: 'acp', payload: { sessionUpdate: 'usage_update' } },
  ]);

  // Unknown updates become raw, never a crash and never a wrong type.
  assert.equal(eventsFromUpdate({ sessionUpdate: 'something_new' })[0]?.type, 'raw');
});

test('ACP mapping — commands, plan and session info are modelled, not dropped', () => {
  // The catalogue arrives as a REPLACEMENT list, so the mapping must preserve
  // order and must drop entries that could never be invoked.
  const commands = eventsFromUpdate({
    sessionUpdate: 'available_commands_update',
    availableCommands: [
      { type: 'command', name: 'web', description: 'Search', input: { type: 'text', hint: 'query' } },
      { type: 'command', name: 'test', description: 'Run tests' },
      // A nameless entry can never be invoked; a spaced one can never be parsed
      // out of `/name rest`.
      { type: 'command', description: 'no name' },
      { type: 'command', name: 'two words', description: 'unparseable' },
      // ACP reserves non-`command` types for future variants, and a client MUST
      // NOT present them as slash commands.
      { type: '_custom', name: 'hidden', description: 'not a slash command' },
    ],
  });
  assert.equal(commands.length, 1);
  assert.equal(commands[0]?.type, 'commands');
  assert.deepEqual(commands[0]?.type === 'commands' ? commands[0].commands : null, [
    { name: 'web', description: 'Search', input: { hint: 'query' } },
    { name: 'test', description: 'Run tests' },
  ]);
  // An empty list is a real statement: "this harness has no commands now".
  assert.deepEqual(eventsFromUpdate({ sessionUpdate: 'available_commands_update' }), [
    { type: 'commands', commands: [] },
  ]);

  const plan = eventsFromUpdate({
    sessionUpdate: 'plan_update',
    planId: 'p1',
    title: 'Ship it',
    entries: [
      { content: 'write the code', status: 'completed' },
      { content: 'test it', status: 'in_progress' },
    ],
  });
  assert.equal(plan[0]?.type, 'plan');
  assert.deepEqual(plan[0]?.type === 'plan' ? plan[0].steps : null, [
    { title: 'write the code', status: 'completed' },
    { title: 'test it', status: 'in_progress' },
  ]);
  assert.equal(plan[0]?.type === 'plan' ? plan[0].id : null, 'p1', 'the plan id is kept');

  // Our `plan` event cannot say "there is no plan any more" as distinct from
  // "the plan is empty", so removal stays honest as a raw frame.
  assert.equal(eventsFromUpdate({ sessionUpdate: 'plan_removed', planId: 'p1' })[0]?.type, 'raw');

  assert.deepEqual(eventsFromUpdate({ sessionUpdate: 'session_info_update', title: 'Renamed thread' }), [
    { type: 'session.info', title: 'Renamed thread' },
  ]);
  // A frame carrying only a timestamp says nothing a consumer can show.
  assert.deepEqual(eventsFromUpdate({ sessionUpdate: 'session_info_update', updatedAt: 1 }), []);
});

test('ACP prompt — text is first, an attachment becomes a resource link', () => {
  // A harness that only reads the first block must still see the prompt.
  assert.deepEqual(promptContentFrom('hello', undefined), [{ type: 'text', text: 'hello' }]);

  const withFile = promptContentFrom('look', [
    { uri: 'file:///tmp/shot.png', name: 'shot.png', mediaType: 'image/png' },
  ]);
  assert.deepEqual(withFile[1], {
    type: 'resource_link',
    uri: 'file:///tmp/shot.png',
    name: 'shot.png',
    mimeType: 'image/png',
  });

  // A data: URL that really does carry an image inline is the one case we can
  // hand over as an image block instead of a link.
  const inline = promptContentFrom('look', [{ uri: 'data:image/png;base64,AAAA', name: 'inline.png' }]);
  assert.deepEqual(inline[1], { type: 'image', data: 'AAAA', mimeType: 'image/png' });
});

test('ACP setup — MCP servers are delivered, not hardcoded to none', () => {
  assert.deepEqual(mcpServersToAcp(undefined), []);
  assert.deepEqual(
    mcpServersToAcp([
      { name: 'tools', transport: 'stdio', command: '/bin/mcp', args: ['--stdio'] },
      { name: 'remote', transport: 'http', url: 'https://example.test/mcp' },
    ]),
    [
      { type: 'stdio', name: 'tools', command: '/bin/mcp', args: ['--stdio'], env: [] },
      { type: 'http', name: 'remote', url: 'https://example.test/mcp', headers: [] },
    ],
  );
});

test('agy call_mcp_tool normalizes to mcp with unwrapped Arguments, Server/Tool facts, and subject', () => {
  const callEvents = eventsFromUpdate(
    {
      sessionUpdate: 'tool_call',
      toolCallId: 'call_mcp_1',
      name: 'call_mcp_tool',
      kind: 'execute',
      title: 'MCP Tool recall_view',
      rawInput: {
        ServerName: 'dirijen-recall',
        ToolName: 'recall_view',
        Arguments: { sessionId: 'ses_demo', view: 'full', lines: '1-120' },
      },
    },
    undefined,
    undefined,
    agySpec.tools,
  );
  assert.equal(callEvents.length, 1);
  const call = callEvents[0];
  assert.equal(call?.type, 'tool.call');
  if (call?.type === 'tool.call') {
    assert.equal(call.activity?.operation, 'mcp');
    assert.equal(call.activity?.label, 'dirijen-recall / recall_view');
    assert.equal(call.activity?.nativeName, 'call_mcp_tool');
    assert.deepEqual(call.activity?.subject, { type: 'text', text: 'ses_demo (full, 1-120)' });
    assert.deepEqual(call.activity?.input, { sessionId: 'ses_demo', view: 'full', lines: '1-120' });
    assert.deepEqual(call.activity?.facts, [
      { label: 'Server', value: 'dirijen-recall', mono: true },
      { label: 'Tool', value: 'recall_view', mono: true },
    ]);
  }

  // Standalone completed tool_call frame preserves full input normalization symmetrically.
  const resultEvents = eventsFromUpdate(
    {
      sessionUpdate: 'tool_call',
      toolCallId: 'call_mcp_2',
      name: 'call_mcp_tool',
      kind: 'execute',
      status: 'completed',
      title: 'MCP Tool recall_view',
      rawInput: {
        ServerName: 'dirijen-recall',
        ToolName: 'recall_view',
        Arguments: { sessionId: 'ses_demo', view: 'full' },
      },
      rawOutput: 'file:///home/user/.example/steps/8/output.txt',
    },
    undefined,
    undefined,
    agySpec.tools,
  );
  const res = resultEvents[0];
  assert.equal(res?.type, 'tool.result');
  if (res?.type === 'tool.result') {
    assert.equal(res.activity?.operation, 'mcp');
    assert.equal(res.activity?.label, 'dirijen-recall / recall_view');
    assert.deepEqual(res.activity?.input, { sessionId: 'ses_demo', view: 'full' });
    assert.deepEqual(res.activity?.content, [
      { type: 'text', text: 'file:///home/user/.example/steps/8/output.txt' },
    ]);
  }
});

test('agy update_steps emits a declarative checklist content block', () => {
  const events = eventsFromUpdate(
    {
      sessionUpdate: 'tool_call',
      toolCallId: 'steps_1',
      name: 'update_steps',
      rawInput: {
        steps: [
          { title: 'Unify contract', status: 'done' },
          { title: 'Update UI', status: 'in_progress' },
          { title: 'Verify', status: 'pending' },
        ],
      },
    },
    undefined,
    undefined,
    agySpec.tools,
  );
  const call = events[0];
  assert.equal(call?.type, 'tool.call');
  if (call?.type === 'tool.call') {
    assert.equal(call.activity?.operation, 'plan');
    assert.deepEqual(call.activity?.subject, { type: 'text', text: '1/3 done' });
    assert.deepEqual(call.activity?.content, [
      {
        type: 'checklist',
        label: 'Steps',
        items: [
          { label: 'Unify contract', status: 'done' },
          { label: 'Update UI', status: 'in_progress' },
          { label: 'Verify', status: 'pending' },
        ],
      },
    ]);
  }
});
