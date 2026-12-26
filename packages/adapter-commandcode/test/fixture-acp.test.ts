/** C9 — synthetic Command Code ACP frame replay checks. */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import {
  configOptionsFromAcp,
  draftFromPermissionRequest,
  eventsFromUpdate,
  modelsFromHandshakeSpec,
  thoughtConfigOption,
} from '@dirijen/acp';
import type { AgentEvent, StreamItem } from '@dirijen/protocol/adapter';
import { project } from '@dirijen/runtime';
import { commandCodeAcpSpec } from '../src/commandcode.ts';

interface Frame {
  jsonrpc?: string;
  id?: string | number;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
}

interface Step {
  dir: string;
  frame: Frame;
}

const FIXTURE = new URL('./fixtures/acp-commandcode.ndjson', import.meta.url).pathname;

async function steps(): Promise<Step[]> {
  const text = await readFile(FIXTURE, 'utf8');
  return text
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as Step);
}

test('fixture initialize advertises Command Code ACP capabilities truthfully', async () => {
  const init = (await steps()).find(
    (step) => step.dir === 'a2c' && step.frame.id === 1 && typeof step.frame.result === 'object',
  )?.frame.result as
    | {
        agentCapabilities?: {
          loadSession?: boolean;
          mcpCapabilities?: { http?: boolean; sse?: boolean };
          sessionCapabilities?: { resume?: unknown; close?: unknown; list?: unknown };
          promptCapabilities?: { image?: boolean; embeddedContext?: boolean };
        };
        agentInfo?: { name?: string };
      }
    | undefined;
  assert.ok(init);
  assert.equal(init.agentCapabilities?.loadSession, true);
  assert.equal(init.agentCapabilities?.mcpCapabilities?.http, true);
  assert.equal(init.agentCapabilities?.mcpCapabilities?.sse, false);
  assert.ok(init.agentCapabilities?.sessionCapabilities?.resume !== undefined);
  assert.ok(init.agentCapabilities?.sessionCapabilities?.close !== undefined);
  assert.equal(init.agentCapabilities?.promptCapabilities?.image, true);
  assert.equal(init.agentCapabilities?.promptCapabilities?.embeddedContext, true);
  assert.equal(init.agentInfo?.name, 'Command Code');
});

test('fixture session/new yields model, effort and mode state', async () => {
  const result = (await steps()).find(
    (step) => step.dir === 'a2c' && step.frame.id === 2 && typeof step.frame.result === 'object',
  )?.frame.result;
  const models = modelsFromHandshakeSpec(commandCodeAcpSpec.models?.session, result);
  assert.equal(models.current, 'acme/model-one');
  assert.equal(models.available.length, 2);
  assert.equal(models.available.find((model) => model.default)?.id, 'acme/model-one');

  const options = configOptionsFromAcp(result, { excludeModel: true, excludeMode: true });
  assert.deepEqual(
    options.map((option) => option.id),
    ['effort'],
  );
  const thought = thoughtConfigOption(options);
  assert.equal(thought?.id, 'effort');
  assert.equal(thought?.category, 'thought');
  assert.equal(thought?.current, 'high');
  assert.deepEqual(
    thought?.choices?.map((choice) => choice.value),
    ['default', 'low', 'medium', 'high'],
  );

  const modes = (result as { modes?: { availableModes?: Array<{ id: string }> } }).modes;
  assert.deepEqual(
    modes?.availableModes?.map((mode) => mode.id),
    ['default', 'auto-accept', 'plan', 'dont-ask', 'bypass'],
  );
});

test('fixture session/update frames normalize into events and a readable transcript', async () => {
  const all = await steps();
  const events: AgentEvent[] = [];
  const items: StreamItem[] = [];
  let seq = 0;
  const marker = (update: Record<string, unknown>) => {
    for (const candidate of commandCodeAcpSpec.markers ?? []) {
      const mapped = candidate(update);
      if (mapped !== null) return mapped;
    }
    return null;
  };
  for (const step of all) {
    if (step.dir !== 'a2c' || step.frame.method !== 'session/update') continue;
    const update = step.frame.params?.['update'];
    if (typeof update !== 'object' || update === null || Array.isArray(update)) continue;
    const mapped = eventsFromUpdate(update, marker);
    for (const event of mapped) {
      events.push(event);
      seq += 1;
      items.push({
        adapterId: 'commandcode',
        parentSessionId: null,
        sessionId: 'ses-cc-1',
        seq,
        at: 1_790_000_000_000 + seq,
        stream: 'agent',
        event,
      } as StreamItem);
    }
  }
  assert.ok(events.some((event) => event.type === 'text.delta' && event.text === 'Running'));
  assert.ok(events.some((event) => event.type === 'thinking.delta' && event.text === 'thinking'));
  assert.ok(
    events.some((event) => event.type === 'tool.call' && event.id === 'call_1' && event.kind === 'execute'),
  );
  assert.ok(
    events.some((event) => event.type === 'tool.result' && event.id === 'call_1' && event.status === 'ok'),
  );
  assert.ok(events.some((event) => event.type === 'plan'));
  assert.ok(
    events.some(
      (event) => event.type === 'usage' && event.contextTokens === 12345 && event.contextWindow === 200000,
    ),
  );
  assert.ok(events.some((event) => event.type === 'config'));
  assert.ok(
    events.some(
      (event) =>
        event.type === 'commands' &&
        event.commands.some((command) => command.name === 'compact') &&
        event.commands.some((command) => command.name === 'review'),
    ),
  );

  const blocks = project(items).flatMap((message) => message.blocks);
  const tool = blocks.find((block) => block.type === 'tool_call');
  assert.ok(tool && tool.type === 'tool_call');
  assert.equal(tool.status, 'ok');
  assert.ok(blocks.some((block) => block.type === 'text' && /Running/.test(block.text)));
});

test('fixture request_permission maps Command Code toolCall fields', async () => {
  const request = (await steps()).find(
    (step) => step.dir === 'a2c' && step.frame.method === 'session/request_permission',
  );
  assert.ok(request);
  const { draft, nativeOptions } = draftFromPermissionRequest(
    request.frame.params,
    commandCodeAcpSpec.attention?.permission,
  );
  assert.equal(draft.kind, 'permission');
  assert.equal(draft.title, 'Edit /workspace/src/app.ts');
  assert.equal(draft.detail, 'Edit /workspace/src/app.ts');
  assert.equal(draft.meta?.['path'], '/workspace/src/app.ts');
  assert.deepEqual(
    nativeOptions.map((option) => option.kind),
    ['allow_once', 'allow_always', 'reject_once', 'reject_always'],
  );
});

test('path-bearing tool_call titles stay native edit activity through ACP normalization', () => {
  const events = eventsFromUpdate(
    {
      sessionUpdate: 'tool_call',
      toolCallId: 'call_edit',
      title: 'Edit /workspace/src/app.ts',
      kind: 'edit',
      status: 'pending',
      rawInput: { file_path: '/workspace/src/app.ts' },
      locations: [{ path: '/workspace/src/app.ts' }],
    },
    undefined,
    undefined,
    commandCodeAcpSpec.tools,
  );
  const call = events.find((event) => event.type === 'tool.call');
  assert.ok(call && call.type === 'tool.call');
  assert.equal(call.activity?.operation, 'edit');
  assert.equal(call.activity?.label, 'Edit');
  assert.equal(call.activity?.subject?.type, 'file');
});

test('every fixture frame is parseable JSON-RPC', async () => {
  const all = await steps();
  assert.ok(all.length >= 15);
  for (const step of all) {
    const frame = step.frame;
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
