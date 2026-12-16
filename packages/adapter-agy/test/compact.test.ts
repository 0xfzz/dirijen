/**
 * agy `/compact` behaviour: `agy acp` emits `usage_update` for the
 * summarization call (`inputTokens + outputTokens`) and omits `compaction_update`.
 * Verify both `sessions.compact()` and typing `/compact` sync `session.usage` and
 * the transcript compaction block to the post-compaction summary size.
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { defineAcpAdapter } from '@dirijen/acp';
import { createDirijen } from '@dirijen/runtime';
import { agyCompactFromTurn, agySpec } from '../src/agy.ts';

const AGENT = new URL('./harness/acp-replay-agent.mjs', import.meta.url).pathname;

function agyCompactFixture(mode: 'compact-twice' | 'prompt-then-compact') {
  const frames = [
    {
      dir: 'c2a',
      frame: { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
    },
    {
      dir: 'a2c',
      frame: {
        jsonrpc: '2.0',
        id: 1,
        result: {
          protocolVersion: 1,
          agentCapabilities: { loadSession: true },
          agentInfo: { name: 'Antigravity ACP Server', version: '1.5.27' },
        },
      },
    },
    {
      dir: 'c2a',
      frame: { jsonrpc: '2.0', id: 2, method: 'session/new', params: { cwd: '/workspace', mcpServers: [] } },
    },
    {
      dir: 'a2c',
      frame: {
        jsonrpc: '2.0',
        id: 2,
        result: { sessionId: 'ses-agy-compact-1' },
      },
    },
    // Turn 1: initial turn leaves contextTokens at 417,307 (~40%).
    {
      dir: 'c2a',
      frame: { jsonrpc: '2.0', id: 3, method: 'session/prompt', params: {} },
    },
    {
      dir: 'a2c',
      frame: {
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: 'ses-agy-compact-1',
          update: { sessionUpdate: 'usage_update', used: 417_307, size: 1_048_576 },
        },
      },
    },
    {
      dir: 'a2c',
      frame: {
        jsonrpc: '2.0',
        id: 3,
        result: { stopReason: 'end_turn', usage: { inputTokens: 413_000, outputTokens: 4_307 } },
      },
    },
    // Turn 2 (/compact): agy emits summarization usage (422,883) and no compaction_update.
    {
      dir: 'c2a',
      frame: { jsonrpc: '2.0', id: 4, method: 'session/prompt', params: {} },
    },
    {
      dir: 'a2c',
      frame: {
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: 'ses-agy-compact-1',
          update: { sessionUpdate: 'usage_update', used: 422_883, size: 1_048_576 },
        },
      },
    },
    {
      dir: 'a2c',
      frame: {
        jsonrpc: '2.0',
        id: 4,
        result: { stopReason: 'end_turn', usage: { inputTokens: 418_845, outputTokens: 4_038 } },
      },
    },
  ];

  if (mode === 'compact-twice') {
    frames.push(
      {
        dir: 'c2a',
        frame: { jsonrpc: '2.0', id: 5, method: 'session/prompt', params: {} },
      },
      {
        dir: 'a2c',
        frame: {
          jsonrpc: '2.0',
          method: 'session/update',
          params: {
            sessionId: 'ses-agy-compact-1',
            update: { sessionUpdate: 'usage_update', used: 50_000, size: 1_048_576 },
          },
        },
      },
      {
        dir: 'a2c',
        frame: {
          jsonrpc: '2.0',
          id: 5,
          result: { stopReason: 'end_turn', usage: { inputTokens: 47_500, outputTokens: 2_500 } },
        },
      },
    );
  }

  return `${frames.map((entry) => JSON.stringify(entry)).join('\n')}\n`;
}

test('agyCompactFromTurn handles failures and plain-text refusals cleanly', () => {
  assert.deepEqual(agyCompactFromTurn({ stopReason: 'cancelled', hadError: false, text: '' }), [
    { type: 'compaction', status: 'failed' },
  ]);
  assert.deepEqual(
    agyCompactFromTurn({ stopReason: 'end_turn', hadError: false, text: 'Nothing to compact' }),
    [
      { type: 'compaction', status: 'failed' },
      { type: 'error', message: 'Nothing to compact' },
    ],
  );
});

test('A-C1 — sessions.compact() on agy drops stale 40% meter to summary size', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-agy-compact-'));
  const fixturePath = join(dir, 'agy-compact.ndjson');
  await writeFile(fixturePath, agyCompactFixture('prompt-then-compact'), 'utf8');

  const d = await createDirijen({
    stateDir: join(dir, 'state'),
    adapters: [defineAcpAdapter({ ...agySpec, id: 'agycompact', argv: ['node', AGENT] })],
    env: { ACP_FIXTURE: fixturePath },
  });
  try {
    const s = await d.sessions.create({ adapterId: 'agycompact', cwd: dir });
    await d.sessions.prompt(s.id, 'build something');
    assert.equal((await d.sessions.get(s.id)).usage?.contextTokens, 417_307);

    const outcome = await d.sessions.compact(s.id);
    assert.deepEqual(outcome, { status: 'completed', tokensBefore: 418_845, tokensAfter: 4_038 });

    const after = await d.sessions.get(s.id);
    assert.equal(after.usage?.contextTokens, 4_038, 'context meter resets to summary output tokens');
    assert.equal(after.usage?.contextWindow, 1_048_576, 'context window denominator is preserved');

    const compactions = (await d.sessions.messages(s.id))
      .flatMap((m) => m.blocks)
      .filter((b) => b.type === 'compaction');
    assert.deepEqual(compactions, [
      { type: 'compaction', status: 'completed', tokensBefore: 418_845, tokensAfter: 4_038 },
    ]);
  } finally {
    await d.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('A-C2 — typing /compact in agy prompt drops stale 40% meter to summary size', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-agy-slash-compact-'));
  const fixturePath = join(dir, 'agy-slash-compact.ndjson');
  await writeFile(fixturePath, agyCompactFixture('compact-twice'), 'utf8');

  const d = await createDirijen({
    stateDir: join(dir, 'state'),
    adapters: [defineAcpAdapter({ ...agySpec, id: 'agyslash', argv: ['node', AGENT] })],
    env: { ACP_FIXTURE: fixturePath },
  });
  try {
    const s = await d.sessions.create({ adapterId: 'agyslash', cwd: dir });
    await d.sessions.prompt(s.id, 'build something');
    assert.equal((await d.sessions.get(s.id)).usage?.contextTokens, 417_307);

    const turn = await d.sessions.prompt(s.id, '/compact');
    assert.equal(turn.stopReason, 'end_turn');

    const after = await d.sessions.get(s.id);
    assert.equal(after.usage?.contextTokens, 4_038, 'slash /compact resets contextTokens immediately');
    assert.equal(after.usage?.contextWindow, 1_048_576);

    const blocks = (await d.sessions.messages(s.id)).flatMap((m) => m.blocks);
    const compactions = blocks.filter((b) => b.type === 'compaction');
    assert.deepEqual(compactions, [
      { type: 'compaction', status: 'completed', tokensBefore: 418_845, tokensAfter: 4_038 },
    ]);
    const usages = blocks.filter((b) => b.type === 'usage');
    assert.equal(usages.at(-1)?.contextTokens, 4_038, 'transcript usage reflects compacted context');

    // Also verify a subsequent /compact with custom args uses the live session cleanly.
    const second = await d.sessions.prompt(s.id, '/compact focus on tests');
    assert.equal(second.stopReason, 'end_turn');
    assert.equal((await d.sessions.get(s.id)).usage?.contextTokens, 2_500);
  } finally {
    await d.close();
    await rm(dir, { recursive: true, force: true });
  }
});
