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
import { createDirijen } from '@dirijen/core';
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
      const update = (parsed.frame.params as { update?: Record<string, unknown> } | undefined)?.update;
      if (update?.sessionUpdate === 'compaction_update' && update.status === 'in_progress') {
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
      if (update?.sessionUpdate === 'compaction_update' && update.status === 'completed') {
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
