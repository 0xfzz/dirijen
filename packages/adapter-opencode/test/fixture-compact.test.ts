/**
 * `/compact` must be a real compaction in opencode, not a chat prompt that
 * quietly leaves the meter climbing. Replay of an ACP exchange: the compaction
 * updates and the usage reading that follows them are the whole contract.
 */
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { defineAcpAdapter } from '@dirijen/acp';
import { createDirijen } from '@dirijen/runtime';
import { opencodeAcpSpec } from '../src/opencode-acp.ts';

const here = (p: string) => new URL(p, import.meta.url).pathname;
const FIXTURE = here('./fixtures/acp-opencode-compact.ndjson');
const AGENT = here('./harness/acp-replay-agent.mjs');
const replaySpec = { ...opencodeAcpSpec, id: 'occompact', argv: ['node', AGENT] };

test('O-C1 — /compact yields one completed block, a real outcome, and the new reading', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-opencode-compact-'));
  const d = await createDirijen({
    stateDir: join(dir, 'state'),
    adapters: [defineAcpAdapter(replaySpec)],
    env: { ACP_FIXTURE: FIXTURE },
  });
  try {
    const s = await d.sessions.create({ adapterId: 'occompact', cwd: dir });
    const outcome = await d.sessions.compact(s.id);
    assert.deepEqual(outcome, { status: 'completed' });

    const blocks = (await d.sessions.messages(s.id)).flatMap((message) => message.blocks);
    const compactions = blocks.filter((block) => block.type === 'compaction');
    assert.equal(compactions.length, 1, 'one divider, not a start plus an outcome');
    assert.equal(compactions[0]?.status, 'completed');

    const usage = (await d.sessions.get(s.id)).usage;
    assert.equal(usage?.contextTokens, 18_000, 'the meter moves to the post-compaction reading');
    assert.equal(usage?.contextWindow, 200_000);
  } finally {
    await d.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('O-C2 — a vendor compaction marker maps when ACP updates are unavailable', () => {
  const marker = opencodeAcpSpec.compact?.marker;
  assert.ok(marker, 'the spec declares its own marker');
  assert.deepEqual(marker({ _meta: { 'opencode/compaction': { status: 'completed', reason: 'manual' } } }), [
    { type: 'compaction', status: 'completed' },
  ]);
});

test('O-C3 — defineAcpAdapter wires compact.marker end-to-end across long-lived compaction', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-opencode-marker-'));
  const rawFixture = await readFile(FIXTURE, 'utf8');
  // Replace ACP compaction_update frames with a vendor _meta['opencode/compaction'] frame.
  const markerFixturePath = join(dir, 'marker-compact.ndjson');
  const rewrittenLines = rawFixture
    .trim()
    .split('\n')
    .map((line) => {
      const parsed = JSON.parse(line) as { dir: string; frame: Record<string, unknown> };
      const update = (parsed.frame['params'] as { update?: Record<string, unknown> } | undefined)?.update;
      if (update?.['sessionUpdate'] === 'compaction_update' && update['status'] === 'in_progress') {
        return JSON.stringify({
          dir: parsed.dir,
          frame: {
            jsonrpc: '2.0',
            method: 'session/update',
            params: {
              sessionId: 'ses_compact_1',
              update: {
                sessionUpdate: 'session_info_update',
                _meta: { 'opencode/compaction': { status: 'started' } },
              },
            },
          },
        });
      }
      if (update?.['sessionUpdate'] === 'compaction_update' && update['status'] === 'completed') {
        return JSON.stringify({
          dir: parsed.dir,
          frame: {
            jsonrpc: '2.0',
            method: 'session/update',
            params: {
              sessionId: 'ses_compact_1',
              update: {
                sessionUpdate: 'session_info_update',
                _meta: { 'opencode/compaction': { status: 'completed', reason: 'manual' } },
              },
            },
          },
        });
      }
      return line;
    });
  await writeFile(markerFixturePath, `${rewrittenLines.join('\n')}\n`, 'utf8');

  const d = await createDirijen({
    stateDir: join(dir, 'state'),
    adapters: [defineAcpAdapter(replaySpec)],
    env: { ACP_FIXTURE: markerFixturePath },
  });
  try {
    const s = await d.sessions.create({ adapterId: 'occompact', cwd: dir });
    const outcome = await d.sessions.compact(s.id);
    assert.deepEqual(outcome, { status: 'completed' });
  } finally {
    await d.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('O-C4 — real-shape replay: no usage frame around compaction clears the stale meter', async () => {
  // The live harness sends NO usage_update during or after a /compact prompt —
  // the post-compaction frame in the O-C1 fixture does not exist in real life.
  // The pre-compaction reading must therefore be cleared, not kept (and then
  // seen climbing again as the conversation continues), while the window size
  // survives until the next turn measures the compacted context.
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-opencode-compact-real-'));
  const line = (recorded: unknown): string => JSON.stringify(recorded);
  const update = (recorded: Record<string, unknown>): string =>
    line({
      dir: 'a2c',
      frame: {
        jsonrpc: '2.0',
        method: 'session/update',
        params: { sessionId: 'ses_compact_2', update: recorded },
      },
    });
  const lines = [
    line({
      dir: 'c2a',
      frame: {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: 1,
          clientCapabilities: {
            fs: { readTextFile: true, writeTextFile: true },
            session: { compaction: {} },
          },
        },
      },
    }),
    line({
      dir: 'a2c',
      frame: {
        jsonrpc: '2.0',
        id: 1,
        result: {
          protocolVersion: 1,
          agentCapabilities: { promptCapabilities: { image: false } },
          agentInfo: { name: 'OpenCode', version: '2.4.3' },
        },
      },
    }),
    line({
      dir: 'c2a',
      frame: { jsonrpc: '2.0', id: 2, method: 'session/new', params: { cwd: '/workspace', mcpServers: [] } },
    }),
    line({
      dir: 'a2c',
      frame: {
        jsonrpc: '2.0',
        id: 2,
        result: {
          sessionId: 'ses_compact_2',
          configOptions: [
            {
              id: 'model',
              name: 'Model',
              category: 'model',
              type: 'select',
              currentValue: 'hy4-flash',
              options: [{ value: 'hy4-flash', name: 'hy4-flash' }],
            },
          ],
        },
      },
    }),
    // A normal turn whose end-of-turn usage establishes the pre-compaction meter.
    line({
      dir: 'c2a',
      frame: {
        jsonrpc: '2.0',
        id: 3,
        method: 'session/prompt',
        params: { sessionId: 'ses_compact_2', prompt: [{ type: 'text', text: 'hello' }] },
      },
    }),
    update({ sessionUpdate: 'usage_update', used: 90_000, size: 200_000 }),
    update({
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'hi' },
    }),
    line({ dir: 'a2c', frame: { jsonrpc: '2.0', id: 3, result: { stopReason: 'end_turn' } } }),
    // The compaction prompt: lifecycle frames only — no usage_update anywhere.
    line({
      dir: 'c2a',
      frame: {
        jsonrpc: '2.0',
        id: 4,
        method: 'session/prompt',
        params: { sessionId: 'ses_compact_2', prompt: [{ type: 'text', text: '/compact' }] },
      },
    }),
    update({ sessionUpdate: 'compaction_update', compactionId: 'cmp_2', status: 'in_progress' }),
    update({ sessionUpdate: 'compaction_update', compactionId: 'cmp_2', status: 'completed' }),
    line({ dir: 'a2c', frame: { jsonrpc: '2.0', id: 4, result: { stopReason: 'end_turn' } } }),
  ];
  const fixturePath = join(dir, 'real-compact.ndjson');
  await writeFile(fixturePath, `${lines.join('\n')}\n`, 'utf8');

  const d = await createDirijen({
    stateDir: join(dir, 'state'),
    adapters: [defineAcpAdapter(replaySpec)],
    env: { ACP_FIXTURE: fixturePath },
  });
  try {
    const s = await d.sessions.create({ adapterId: 'occompact', cwd: dir });
    await d.sessions.prompt(s.id, 'hello');
    assert.equal(
      (await d.sessions.get(s.id)).usage?.contextTokens,
      90_000,
      'pre-compaction meter established',
    );

    const outcome = await d.sessions.compact(s.id);
    assert.deepEqual(outcome, { status: 'completed' });

    const usage = (await d.sessions.get(s.id)).usage;
    assert.equal(usage?.contextTokens, undefined, 'the stale pre-compaction reading is cleared');
    assert.equal(usage?.contextWindow, 200_000, 'the window size survives (same model)');
  } finally {
    await d.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('O-C5 — real opencode shape: mid-compaction usage_update does not resurrect the stale meter', async () => {
  // Live opencode sends usage_update while compaction is in flight, carrying the
  // PRE-compaction context size (verified against a recorded session: started ->
  // usage 698951/1000000 -> completed). Hold it during the prompt and keep any
  // record ordered before the outcome divider.
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-opencode-compact-mid-'));
  const line = (recorded: unknown): string => JSON.stringify(recorded);
  const update = (recorded: Record<string, unknown>): string =>
    line({
      dir: 'a2c',
      frame: {
        jsonrpc: '2.0',
        method: 'session/update',
        params: { sessionId: 'ses_compact_3', update: recorded },
      },
    });
  const lines = [
    line({
      dir: 'c2a',
      frame: {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: 1,
          clientCapabilities: {
            fs: { readTextFile: true, writeTextFile: true },
            session: { compaction: {} },
          },
        },
      },
    }),
    line({
      dir: 'a2c',
      frame: {
        jsonrpc: '2.0',
        id: 1,
        result: {
          protocolVersion: 1,
          agentCapabilities: { promptCapabilities: { image: false } },
          agentInfo: { name: 'OpenCode', version: '2.4.3' },
        },
      },
    }),
    line({
      dir: 'c2a',
      frame: { jsonrpc: '2.0', id: 2, method: 'session/new', params: { cwd: '/workspace', mcpServers: [] } },
    }),
    line({
      dir: 'a2c',
      frame: {
        jsonrpc: '2.0',
        id: 2,
        result: {
          sessionId: 'ses_compact_3',
          configOptions: [
            {
              id: 'model',
              name: 'Model',
              category: 'model',
              type: 'select',
              currentValue: 'hy4-flash',
              options: [{ value: 'hy4-flash', name: 'hy4-flash' }],
            },
          ],
        },
      },
    }),
    line({
      dir: 'c2a',
      frame: {
        jsonrpc: '2.0',
        id: 3,
        method: 'session/prompt',
        params: { sessionId: 'ses_compact_3', prompt: [{ type: 'text', text: 'hello' }] },
      },
    }),
    update({ sessionUpdate: 'usage_update', used: 90_000, size: 200_000 }),
    update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'hi' } }),
    line({ dir: 'a2c', frame: { jsonrpc: '2.0', id: 3, result: { stopReason: 'end_turn' } } }),
    line({
      dir: 'c2a',
      frame: {
        jsonrpc: '2.0',
        id: 4,
        method: 'session/prompt',
        params: { sessionId: 'ses_compact_3', prompt: [{ type: 'text', text: '/compact' }] },
      },
    }),
    update({ sessionUpdate: 'compaction_update', compactionId: 'cmp_3', status: 'in_progress' }),
    update({ sessionUpdate: 'usage_update', used: 191_000, size: 200_000 }),
    update({ sessionUpdate: 'compaction_update', compactionId: 'cmp_3', status: 'completed' }),
    line({ dir: 'a2c', frame: { jsonrpc: '2.0', id: 4, result: { stopReason: 'end_turn' } } }),
  ];
  const fixturePath = join(dir, 'mid-compact.ndjson');
  await writeFile(fixturePath, `${lines.join('\n')}\n`, 'utf8');

  const d = await createDirijen({
    stateDir: join(dir, 'state'),
    adapters: [defineAcpAdapter(replaySpec)],
    env: { ACP_FIXTURE: fixturePath },
  });
  try {
    const s = await d.sessions.create({ adapterId: 'occompact', cwd: dir });
    await d.sessions.prompt(s.id, 'hello');
    assert.equal(
      (await d.sessions.get(s.id)).usage?.contextTokens,
      90_000,
      'pre-compaction meter established',
    );

    const outcome = await d.sessions.compact(s.id);
    assert.deepEqual(outcome, { status: 'completed' });

    const usage = (await d.sessions.get(s.id)).usage;
    assert.equal(usage?.contextTokens, undefined, 'mid-compaction usage did not overwrite the clear');
    assert.equal(usage?.contextWindow, 200_000, 'the window size survives');

    const blocks = (await d.sessions.messages(s.id)).flatMap((message) => message.blocks);
    const divider = blocks.at(-1);
    assert.equal(divider?.type, 'compaction', 'the outcome divider is the newest block');
    assert.equal(divider?.type === 'compaction' && divider.status, 'completed');
    assert.equal(
      blocks.some((block) => block.type === 'usage' && block.contextTokens === 191_000),
      false,
      'the held pre-compaction reading is never emitted as a fresh reading',
    );
  } finally {
    await d.close();
    await rm(dir, { recursive: true, force: true });
  }
});
