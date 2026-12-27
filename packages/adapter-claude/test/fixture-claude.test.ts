/**
 * C9 — fixture replay for Claude Code (ch. 8 §8.8).
 *
 * Fixtures are genuine output from `claude 2.1.332`:
 *
 *   claude -p --output-format stream-json --verbose \
 *     "Read k.txt and reply with only its contents"
 *
 * The mapping bugs these fixtures caught (both real, both previously invisible):
 *   1. `usage` and `turn.completed` shared the predicate `.type == "result"`, so
 *      first-match-wins made `turn.completed` DEAD and the turn never ended.
 *   2. `tool.result` was never mapped, so every tool card stayed `in_progress`
 *      forever and the tool's output was discarded.
 */

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { replayMapLine } from '@dirijen/exec';
import type { AgentEvent, StreamItem } from '@dirijen/protocol/adapter';
import { project } from '@dirijen/runtime';
import { claudeSpec } from '../src/claude.ts';

const fixture = (name: string): string => new URL(`./fixtures/${name}.ndjson`, import.meta.url).pathname;

async function replay(name: string): Promise<{ events: AgentEvent[]; items: StreamItem[] }> {
  // The SAME mapper the live adapter runs — `defineExecAdapter` calls exactly
  // this — with no process, no credentials and no harness installed.
  const mapLine = replayMapLine(claudeSpec, { cwd: '/tmp/dj-claude' });

  const lines = (await readFile(fixture(name), 'utf8')).trim().split('\n');
  const events: AgentEvent[] = [];
  const items: StreamItem[] = [];
  let seq = 0;
  let at = 1795857723047;
  const tick = (): number => {
    at += 1;
    return at;
  };

  for (const line of lines) {
    for (const event of await mapLine(line)) {
      events.push(event);
      seq += 1;
      items.push({
        adapterId: 'claude',
        parentSessionId: null,
        sessionId: 'ses_fixture',
        seq,
        at: tick(),
        stream: 'agent',
        event,
      } as StreamItem);
    }
  }
  return { events, items };
}

test('C9 — the claude fixture ends its turn (the bug that shadowed turn.completed)', async () => {
  const { events } = await replay('claude-run');

  const ends = events.filter((e) => e.type === 'turn.completed');
  assert.equal(ends.length, 1, 'exactly one turn.completed — it must not be shadowed');
  const done = ends[0]!;
  assert.ok(done.type === 'turn.completed');
  assert.equal(done.stopReason, 'end_turn');
  // The final `result` line carries the turn end AND the totals in one line.
  assert.equal(done.usage?.inputTokens, 4);
  assert.equal(done.usage?.outputTokens, 76);
  assert.equal(done.usage?.cachedInputTokens, 31889);
  // `result.usage` sums both steps of the turn (22,447 + 22,531 = 44,978),
  // but `usage.iterations` lists each request — its last entry is the context
  // occupancy at the end of the turn (2 + 84 + 22445 = 22,531). Reading the sum
  // made a multi-tool turn look twice as full as it was.
  assert.equal(done.usage?.contextTokens, 22_531, 'the last iteration is the context this turn');
  assert.equal(done.usage?.contextWindow, 1_000_000, 'window reported by the harness');
  assert.ok((done.usage?.costUsd ?? 0) > 0, 'cost is carried through');
});

test('C9 — context telemetry streams DURING the turn, not only at its end', async () => {
  const { events } = await replay('claude-run');

  // Every `assistant` frame reports `message.usage` for the request that produced
  // it. Mapping usage only on the final `result` line left the composer's context
  // meter frozen for the whole turn — the reading was real, it just arrived once.
  const usageEvents = events.filter((e) => e.type === 'usage');
  const live = usageEvents.filter((e) => e.type === 'usage' && e.contextTokens !== undefined);
  assert.equal(live.length, 2, 'one live reading per assistant frame');
  assert.deepEqual(
    live.map((e) => e.type === 'usage' && e.contextTokens),
    [22_447, 22_531],
    'input + cache creation + cache read of THAT request (2+13001+9444, 2+84+22445)',
  );

  // They land before the turn ends, which is what "live" means.
  const endIndex = events.findIndex((e) => e.type === 'turn.completed');
  for (const event of live) {
    assert.ok(events.indexOf(event) < endIndex, 'a live reading precedes turn.completed');
  }

  // The window size rides on the final line and is reported on its own, so core
  // can pair it with every later live reading.
  assert.deepEqual(
    usageEvents.filter((e) => e.type === 'usage' && e.contextTokens === undefined),
    [{ type: 'usage', contextWindow: 1_000_000 }],
    'the result line contributes the denominator only',
  );
});

test('C9 — the window size arrives on the result line as its own reading', async () => {
  const mapLine = replayMapLine(claudeSpec, { cwd: '/tmp/dj-claude' });
  const events = await mapLine(
    JSON.stringify({
      type: 'result',
      subtype: 'success',
      stop_reason: 'end_turn',
      usage: { input_tokens: 2, output_tokens: 5 },
      modelUsage: { 'claude-opus-5-5': { inputTokens: 2, contextWindow: 200_000 } },
    }),
  );

  assert.deepEqual(
    events.filter((e) => e.type === 'usage'),
    [{ type: 'usage', contextWindow: 200_000 }],
    'the size alone: the token count belongs to the request, not the model',
  );
});

test('C9 — context tokens come from this turn, not the session running total', async () => {
  const mapLine = replayMapLine(claudeSpec, { cwd: '/tmp/dj-claude' });
  // A LATER turn. `usage` is this request's prompt; `modelUsage` is the session
  // accumulator — the CLI sends `model_usage_since_last_result` beside it exactly
  // because that one accumulates. Summing the accumulator reported a two-word
  // prompt as 14% of a 1M window, because the total climbs every turn while the
  // turn's own prompt does not.
  const line = JSON.stringify({
    type: 'result',
    subtype: 'success',
    stop_reason: 'end_turn',
    usage: {
      input_tokens: 2,
      output_tokens: 53,
      cache_creation_input_tokens: 12_000,
      cache_read_input_tokens: 17_967,
    },
    modelUsage: {
      'claude-opus-5-5': {
        inputTokens: 900,
        outputTokens: 4_000,
        cacheReadInputTokens: 300_000,
        cacheCreationInputTokens: 118_102,
        contextWindow: 1_000_000,
      },
    },
  });

  const done = (await mapLine(line)).find((event) => event.type === 'turn.completed');
  assert.ok(done !== undefined && done.type === 'turn.completed');
  assert.equal(done.usage?.contextTokens, 29_969, 'per-turn prompt: 2 + 12000 + 17967');
  assert.equal(done.usage?.contextWindow, 1_000_000, 'the window is a property of the model');
});

test('C9 — the window comes from this turn, not the session modelUsage total', async () => {
  const mapLine = replayMapLine(claudeSpec, { cwd: '/tmp/dj-claude' });
  // A session that switched from a 200k model to a 1M model. `modelUsage` is
  // the running total and still lets the old model — with far more accumulated
  // tokens — win the "busiest" pick; `model_usage_since_last_result` holds
  // only THIS turn's model, so it reports the 1M window the user switched to.
  const line = JSON.stringify({
    type: 'result',
    subtype: 'success',
    stop_reason: 'end_turn',
    usage: { input_tokens: 2, output_tokens: 9, cache_read_input_tokens: 1_000 },
    modelUsage: {
      'claude-opus-4-8': {
        inputTokens: 900,
        cacheCreationInputTokens: 118_102,
        cacheReadInputTokens: 300_000,
        contextWindow: 200_000,
      },
      'claude-opus-5-5': {
        inputTokens: 2,
        cacheReadInputTokens: 1_000,
        contextWindow: 1_000_000,
      },
    },
    model_usage_since_last_result: {
      'claude-opus-5-5': {
        inputTokens: 2,
        cacheReadInputTokens: 1_000,
        contextWindow: 1_000_000,
      },
    },
  });

  const done = (await mapLine(line)).find((event) => event.type === 'turn.completed');
  assert.ok(done !== undefined && done.type === 'turn.completed');
  assert.equal(done.usage?.contextWindow, 1_000_000, 'the switched-to model reports its own window');
});

test('C9 — a [1m] model id still implies a 1M window when the record omits it', async () => {
  const mapLine = replayMapLine(claudeSpec, { cwd: '/tmp/dj-claude' });
  const line = JSON.stringify({
    type: 'result',
    subtype: 'success',
    stop_reason: 'end_turn',
    usage: { input_tokens: 2, output_tokens: 9, cache_read_input_tokens: 1_000 },
    model_usage_since_last_result: { 'claude-opus-4-6[1m]': { inputTokens: 2, cacheReadInputTokens: 1_000 } },
  });

  const done = (await mapLine(line)).find((event) => event.type === 'turn.completed');
  assert.ok(done !== undefined && done.type === 'turn.completed');
  assert.equal(done.usage?.contextWindow, 1_000_000, 'the suffix names the window size');
});

test('C9 — without iterations the result falls back to the summed usage', async () => {
  const mapLine = replayMapLine(claudeSpec, { cwd: '/tmp/dj-claude' });
  const line = JSON.stringify({
    type: 'result',
    subtype: 'success',
    stop_reason: 'end_turn',
    usage: { input_tokens: 2, cache_creation_input_tokens: 12_000, cache_read_input_tokens: 17_967 },
  });

  const done = (await mapLine(line)).find((event) => event.type === 'turn.completed');
  assert.ok(done !== undefined && done.type === 'turn.completed');
  assert.equal(done.usage?.contextTokens, 29_969, 'the summed object when no iterations are reported');
});

test('C9 — the claude fixture pairs tool call and result, so cards close', async () => {
  const { events, items } = await replay('claude-run');

  const call = events.find((e) => e.type === 'tool.call');
  assert.ok(call && call.type === 'tool.call');
  assert.equal(call.name, 'Read');
  assert.deepEqual(call.input, { file_path: '/tmp/dj-claude/k.txt' });

  const result = events.find((e) => e.type === 'tool.result');
  assert.ok(result && result.type === 'tool.result');
  assert.equal(result.id, call.id, 'the result carries the SAME id as the call');
  assert.equal(result.status, 'ok');
  assert.match(String(result.result), /claude secret: ZEPHYR/);

  const messages = project(items);
  const assistant = messages.find((m) => m.role === 'assistant');
  assert.ok(assistant);
  const block = assistant.blocks.find((b) => b.type === 'tool_call');
  assert.ok(block && block.type === 'tool_call');
  assert.equal(block.status, 'ok', 'the tool card is closed, not stuck in_progress');
  assert.equal(block.name, 'Read');
});

test('C9 — known noise drops, so `raw` stays meaningful', async () => {
  const { events } = await replay('claude-run');

  // Hooks, rate-limit notices and thinking-token estimates are bookkeeping.
  assert.equal(
    events.filter((e) => e.type === 'raw').length,
    0,
    'recognised noise is dropped rather than surfacing as raw',
  );
  assert.deepEqual(
    events.map((e) => e.type),
    // `commands` rides on the SAME init line as `session.started` (claude
    // advertises `slash_commands` there), so it is emitted right after it.
    [
      'session.started',
      'commands',
      // The same init line carries the MCP status snapshot (`spec.mcp`), which
      // replay now forwards exactly as the live adapter does.
      'mcp.servers',
      'tool.call',
      // A live context reading rides on each assistant frame, and the window
      // size on the closing result line.
      'usage',
      // The rate_limit_event line drops as conversation, but its usage-limit
      // windows are emitted as their own events (one per window).
      'quota',
      'quota',
      'tool.result',
      'text.delta',
      'usage',
      'turn.completed',
      'usage',
    ],
    'the normalized shape of a one-tool turn is exact',
  );
});

test('C9 — usage LIMITS port as quota windows, separate from context tokens', async () => {
  const { events } = await replay('claude-run');

  const limits = events.filter((e) => e.type === 'quota');
  assert.deepEqual(limits, [
    {
      type: 'quota',
      status: 'allowed',
      limitType: 'five_hour',
      windowSeconds: 18_000,
      usedPercent: 2,
      resetsAt: 1_795_869_600_000,
    },
    {
      type: 'quota',
      status: 'allowed',
      limitType: 'seven_day',
      windowSeconds: 604_800,
      usedPercent: 32,
      resetsAt: 1_796_090_400_000,
    },
  ]);
  assert.equal(
    events.some((e) => e.type === 'raw' && JSON.stringify(e).includes('rate_limit_event')),
    false,
    'the notice is ported, not left as raw payload',
  );
});

test('C9 — thinking arrives as its own message, and empties are masked', async () => {
  const { events } = await replay('claude-thinking');
  // Extended thinking is a separate `thinking` message, not a block on the text
  // message. An EMPTY thinking block is dropped rather than rendered as a blank.
  for (const event of events) {
    if (event.type === 'thinking.delta') assert.notEqual(event.text, '', 'no empty thinking card');
  }
  assert.ok(
    events.some((e) => e.type === 'text.delta'),
    'text still arrives',
  );
  assert.equal(events.filter((e) => e.type === 'turn.completed').length, 1);
});

test('C9 — a multi-tool turn keeps both tools and ends once', async () => {
  const { events, items } = await replay('claude-multitool');

  const calls = events.filter((e) => e.type === 'tool.call');
  const results = events.filter((e) => e.type === 'tool.result');
  assert.equal(calls.length, 2, 'both tool calls survive');
  assert.equal(results.length, 2, 'both results map back');

  // Each result pairs with the call that has the same id.
  const callIds = new Set(calls.map((c) => (c.type === 'tool.call' ? c.id : '')));
  for (const result of results) {
    assert.ok(result.type === 'tool.result');
    assert.ok(callIds.has(result.id), 'every result has a matching call id');
  }

  assert.equal(events.filter((e) => e.type === 'turn.completed').length, 1);

  // Both tool cards close in the transcript.
  const blocks = project(items)
    .flatMap((m) => m.blocks)
    .filter((b) => b.type === 'tool_call');
  assert.equal(blocks.length, 2);
  for (const block of blocks) {
    assert.ok(block.type === 'tool_call');
    assert.equal(block.status, 'ok');
  }
});

test('C9 — the session id is capturable from init, enabling resume', async () => {
  const { events } = await replay('claude-run');
  const started = events.find((e) => e.type === 'session.started');
  assert.ok(started && started.type === 'session.started');
  assert.match(started.sessionId, /^[0-9a-f-]{36}$/, 'a uuid, usable with --resume');
  assert.equal(started.model, 'claude-opus-5-5');
});
