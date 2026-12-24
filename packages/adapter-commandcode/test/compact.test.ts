/** Command Code `/compact` synthesis and ACP session integration. */
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { defineAcpAdapter } from '@dirijen/acp';
import { createDirijen } from '@dirijen/runtime';
import { commandCodeAcpSpec, commandCodeCompactFromTurn } from '../src/commandcode.ts';

const AGENT = new URL('./harness/acp-replay-agent.mjs', import.meta.url).pathname;

test('commandCodeCompactFromTurn handles failures and clean results', () => {
  assert.deepEqual(commandCodeCompactFromTurn({ stopReason: 'cancelled', hadError: false, text: '' }), [
    { type: 'compaction', status: 'failed' },
  ]);
  assert.deepEqual(commandCodeCompactFromTurn({ stopReason: 'end_turn', hadError: true, text: '' }), [
    { type: 'compaction', status: 'failed' },
  ]);
  assert.deepEqual(
    commandCodeCompactFromTurn({
      stopReason: 'end_turn',
      hadError: false,
      text: 'Compacted 2 messages to 1, freeing about 8,000 tokens.',
      usageUpdate: { contextTokens: 2_000, contextWindow: 200_000 },
    }),
    [
      { type: 'compaction', status: 'completed', tokensAfter: 2_000 },
      { type: 'usage', contextTokens: 2_000, contextWindow: 200_000 },
    ],
  );
});

function compactFixture(): string {
  const frames = [
    { dir: 'c2a', frame: { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} } },
    {
      dir: 'a2c',
      frame: {
        jsonrpc: '2.0',
        id: 1,
        result: {
          protocolVersion: 1,
          agentCapabilities: {
            loadSession: true,
            sessionCapabilities: { list: {}, resume: {}, close: {} },
          },
          agentInfo: { name: 'Command Code', version: '1.100.1' },
        },
      },
    },
    {
      dir: 'c2a',
      frame: { jsonrpc: '2.0', id: 2, method: 'session/new', params: { cwd: '/workspace', mcpServers: [] } },
    },
    {
      dir: 'a2c',
      frame: { jsonrpc: '2.0', id: 2, result: { sessionId: 'ses-cc-compact-1' } },
    },
    {
      dir: 'c2a',
      frame: { jsonrpc: '2.0', id: 3, method: 'session/prompt', params: { sessionId: 'ses-cc-compact-1' } },
    },
    {
      dir: 'a2c',
      frame: {
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: 'ses-cc-compact-1',
          update: { sessionUpdate: 'usage_update', used: 10_000, size: 200_000 },
        },
      },
    },
    {
      dir: 'a2c',
      frame: {
        jsonrpc: '2.0',
        id: 3,
        result: { stopReason: 'end_turn', usage: { inputTokens: 9_000, outputTokens: 1_000 } },
      },
    },
    {
      dir: 'c2a',
      frame: { jsonrpc: '2.0', id: 4, method: 'session/prompt', params: { sessionId: 'ses-cc-compact-1' } },
    },
    {
      dir: 'a2c',
      frame: {
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: 'ses-cc-compact-1',
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: 'Compacted 2 messages to 1, freeing about 8,000 tokens.' },
          },
        },
      },
    },
    {
      dir: 'a2c',
      frame: {
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: 'ses-cc-compact-1',
          update: { sessionUpdate: 'usage_update', used: 2_000, size: 200_000 },
        },
      },
    },
    {
      dir: 'a2c',
      frame: { jsonrpc: '2.0', id: 4, result: { stopReason: 'end_turn' } },
    },
  ];
  return `${frames.map((frame) => JSON.stringify(frame)).join('\n')}\n`;
}

test('sessions.compact() synthesizes a completed block from Command Code /compact', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-commandcode-compact-'));
  const fixturePath = join(dir, 'compact.ndjson');
  await writeFile(fixturePath, compactFixture(), 'utf8');
  const d = await createDirijen({
    stateDir: join(dir, 'state'),
    adapters: [defineAcpAdapter({ ...commandCodeAcpSpec, id: 'commandcodecompact', argv: ['node', AGENT] })],
    env: { ACP_FIXTURE: fixturePath },
  });
  try {
    const session = await d.sessions.create({ adapterId: 'commandcodecompact', cwd: dir });
    await d.sessions.prompt(session.id, 'start');
    assert.equal((await d.sessions.get(session.id)).usage?.contextTokens, 10_000);

    const outcome = await d.sessions.compact(session.id);
    assert.equal(outcome.status, 'completed');
    assert.equal((await d.sessions.get(session.id)).usage?.contextTokens, 2_000);
  } finally {
    await d.close?.();
    await rm(dir, { recursive: true, force: true });
  }
});
