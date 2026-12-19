/**
 * C9 — fixture replay (ch. 8 §8.8).
 *
 * The contract's anti-drift mechanism: recorded output of the real CLI is
 * replayed through the real adapter mapping, and the normalized events are
 * asserted. `replayMapLine` is the same `compileRules` path the live adapter runs,
 * so this test cannot pass while a live run breaks.
 *
 * The fixture `test/fixtures/opencode-run.ndjson` is genuine output captured from
 * `opencode 1.18.35`:
 *
 *   opencode run --format json --model opencode/deepseek-v4.1-flash-free \
 *     "Read a.txt then reply with its exact contents"
 *
 * Re-record it after an OpenCode upgrade; this test then tells you whether the
 * adapter still holds. No network, no credentials, no harness installed.
 */

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { replayMapLine } from '@dirijen/exec';
import type { AgentEvent, StreamItem } from '@dirijen/protocol/adapter';
import { project } from '@dirijen/runtime';
import { opencodeSpec } from '../src/opencode.ts';

const FIXTURE = new URL('./fixtures/opencode-run.ndjson', import.meta.url).pathname;
const MULTISTEP = new URL('./fixtures/opencode-multistep.ndjson', import.meta.url).pathname;

/** Replay an NDJSON fixture through this wrapper's real mapping. */
async function replay(
  adapterId: string,
  cwd = '/tmp/dj-oc',
  fixture = FIXTURE,
): Promise<{ events: AgentEvent[]; items: StreamItem[] }> {
  // The SAME mapper the live adapter runs, from the wrapper's spec itself.
  void adapterId;
  const mapLine = replayMapLine(opencodeSpec, { cwd });

  const lines = (await readFile(fixture, 'utf8')).trim().split('\n');
  const events: AgentEvent[] = [];
  const items: StreamItem[] = [];
  let seq = 0;
  let at = 1795857723047;

  for (const line of lines) {
    for (const event of await mapLine(line)) {
      events.push(event);
      seq += 1;
      at += 1;
      items.push({
        adapterId: 'opencode',
        parentSessionId: null,
        sessionId: 'ses_fixture',
        seq,
        at,
        stream: 'agent',
        event,
      } as StreamItem);
    }
  }
  return { events, items };
}

test('C9 — the opencode fixture normalizes to the expected event sequence', async () => {
  const { events } = await replay('opencode');

  assert.deepEqual(
    events.map((e) => e.type),
    ['session.started', 'tool.result', 'usage', 'text.delta', 'turn.completed'],
    'the mapped sequence is stable',
  );

  // The bug this fixture caught: a `has(".sessionID")` rule matched EVERY line
  // and — being first-match-wins — swallowed all text and tools.
  assert.ok(
    events.some((e) => e.type === 'text.delta' && e.text === 'hello from a.txt'),
    'assistant text survives (it lives at part.text)',
  );

  const tool = events.find((e) => e.type === 'tool.result');
  assert.ok(tool && tool.type === 'tool.result');
  assert.equal(tool.name, 'read', 'the tool name travels with the result');
  assert.equal(tool.status, 'ok', 'a completed tool is classified ok, not failed');
  assert.match(String(tool.result), /hello from a\.txt/);

  const usage = events.filter((e) => e.type === 'usage');
  assert.ok(usage.length >= 1, 'intermediate steps report usage');
  assert.ok(
    usage.some((e) => e.type === 'usage' && typeof e.inputTokens === 'number'),
    'tokens are read from part.tokens.*',
  );

  const done = events.find((e) => e.type === 'turn.completed');
  assert.ok(done && done.type === 'turn.completed');
  assert.equal(done.stopReason, 'end_turn', 'step_finish reason=stop ends the turn');
  // One line yields one event, so the FINAL step's tokens ride on the turn end
  // instead of being dropped (a broad `usage` rule earlier would swallow it).
  assert.deepEqual(
    done.usage,
    {
      inputTokens: 113,
      outputTokens: 6,
      cachedInputTokens: 89_216,
      cacheWriteTokens: 0,
      reasoningTokens: 0,
      costUsd: 0,
      contextTokens: 89_329,
    },
    'final step usage is preserved whole, not just input/output',
  );

  const started = events.find((e) => e.type === 'session.started');
  assert.ok(started && started.type === 'session.started');
  assert.match(started.sessionId, /^ses_/, 'the session id is threaded for resume');

  // Nothing fell through the mapping — every line was understood.
  assert.equal(events.filter((e) => e.type === 'raw').length, 0, 'no line fell through to raw');
});

test('C9 — the opencode fixture projects into a readable transcript', async () => {
  const { items } = await replay('opencode');
  const messages = project(items);

  const assistant = messages.find((m) => m.role === 'assistant');
  assert.ok(assistant, 'an assistant message was produced');

  const toolBlock = assistant.blocks.find((b) => b.type === 'tool_call');
  assert.ok(toolBlock && toolBlock.type === 'tool_call');
  assert.equal(toolBlock.name, 'read', 'the tool card is named, not an opaque callID');
  assert.equal(toolBlock.status, 'ok');
  assert.deepEqual(toolBlock.input, { filePath: '/tmp/dj-oc/a.txt' });

  const textBlock = assistant.blocks.find((b) => b.type === 'text');
  assert.ok(textBlock && textBlock.type === 'text');
  assert.equal(textBlock.text, 'hello from a.txt');
});

test('C9 — a multi-step turn keeps every tool and ends exactly once', async () => {
  const { events } = await replay('opencode', '/tmp/dj-live2', MULTISTEP);

  // Two tool calls, one intermediate `tool-calls` step, one terminating `stop`.
  const tools = events.filter((e) => e.type === 'tool.result');
  assert.equal(tools.length, 2, 'both tool calls survive');
  for (const tool of tools) {
    assert.ok(tool.type === 'tool.result');
    assert.equal(tool.status, 'ok');
    assert.equal(tool.name, 'read');
  }

  // `reason: "tool-calls"` must NOT end the turn — only `stop` does.
  const ends = events.filter((e) => e.type === 'turn.completed');
  assert.equal(ends.length, 1, 'exactly one turn.completed');

  // The intermediate step still reports usage without ending the turn.
  const usage = events.filter((e) => e.type === 'usage');
  assert.equal(usage.length, 1, 'the intermediate step reports usage');
});

test('C9 — the two recorded fixtures agree on shape (stability)', async () => {
  const a = await replay('opencode');
  const b = await replay(
    'opencode',
    '/tmp/dj-oc',
    new URL('./fixtures/opencode-read.ndjson', import.meta.url).pathname,
  );
  // Two independently recorded runs of the same one-tool-a-then-answer shape.
  assert.deepEqual(
    a.events.map((e) => e.type),
    b.events.map((e) => e.type),
    'independent recordings of the same shape normalize identically',
  );
});

test('a multi-step turn announces its session once, not once per step', async () => {
  const { events } = await replay('opencode', '/tmp/dj-oc', MULTISTEP);
  const started = events.filter((event) => event.type === 'session.started');
  assert.equal(started.length, 1, 'step_start repeats; the session does not');
  assert.equal(events.filter((event) => event.type === 'turn.completed').length, 1);
});

test('opencode v2 run frames keep part.id, part.state.title, and error.message', async () => {
  const mapLine = replayMapLine(opencodeSpec, { cwd: '/tmp/dj-v2' });
  const v2Lines = [
    JSON.stringify({
      type: 'tool_use',
      timestamp: 1796041626120,
      sessionID: 'ses_v2',
      part: {
        partID: 'prt_1',
        type: 'tool',
        id: 'call_v2_1',
        tool: 'read',
        state: {
          status: 'completed',
          input: { path: 'a.txt' },
          output: 'hello run v2',
          title: 'read a.txt',
        },
      },
    }),
    JSON.stringify({
      type: 'error',
      timestamp: 1796040979508,
      sessionID: 'ses_v2',
      error: {
        type: 'provider.free-limit',
        message: 'Free usage limit reached.',
      },
    }),
  ];

  const events: AgentEvent[] = [];
  for (const line of v2Lines) {
    events.push(...(await mapLine(line)));
  }

  assert.equal(events.length, 2);
  assert.equal(events[0]?.type, 'tool.result');
  if (events[0]?.type === 'tool.result') {
    assert.equal(events[0].id, 'call_v2_1');
    assert.equal(events[0].title, 'read a.txt');
    assert.equal(events[0].status, 'ok');
  }
  assert.equal(events[1]?.type, 'error');
  if (events[1]?.type === 'error') {
    assert.equal(events[1].message, 'Free usage limit reached.');
  }
});

test('opencode tool_use preserves error details and metadata.filediff', async () => {
  const mapLine = replayMapLine(opencodeSpec, { cwd: '/tmp/dj-v2' });
  const errEvents = await mapLine(
    JSON.stringify({
      type: 'tool_use',
      sessionID: 'ses_v2',
      part: {
        type: 'tool',
        id: 'call_err',
        tool: 'bash',
        state: {
          status: 'error',
          input: { command: 'false' },
          error: 'Command failed with exit code 1',
          title: 'false',
        },
      },
    }),
  );
  assert.equal(errEvents[0]?.type, 'tool.result');
  if (errEvents[0]?.type === 'tool.result') {
    assert.equal(errEvents[0].status, 'failed');
    assert.equal(errEvents[0].result, 'Command failed with exit code 1');
  }

  const editEvents = await mapLine(
    JSON.stringify({
      type: 'tool_use',
      sessionID: 'ses_v2',
      part: {
        type: 'tool',
        id: 'call_edit',
        tool: 'edit',
        state: {
          status: 'completed',
          input: { filePath: '/tmp/dj-v2/a.ts' },
          output: 'Edit applied successfully.',
          title: 'a.ts',
          metadata: {
            filediff: { file: '/tmp/dj-v2/a.ts', before: 'const a = 1;', after: 'const a = 2;' },
          },
        },
      },
    }),
  );
  assert.equal(editEvents[0]?.type, 'tool.result');
  if (editEvents[0]?.type === 'tool.result') {
    assert.deepEqual(editEvents[0].result, {
      output: 'Edit applied successfully.',
      metadata: {
        filediff: { file: '/tmp/dj-v2/a.ts', before: 'const a = 1;', after: 'const a = 2;' },
      },
    });
  }
});
