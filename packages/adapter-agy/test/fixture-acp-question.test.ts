/**
 * Replay of a REAL `agy acp` 1.5.19 session in which the model called its
 * `ask_question` tool (captured 2026-11-28, cwd rewritten to /workspace).
 *
 * Unlike the unit tests, this drives the whole path: agy's spec (with only argv
 * swapped for the replay agent) -> `@dirijen/acp` -> core's sessions -> the
 * attention router. If agy changes its frame
 * shapes, re-record this fixture and the diff shows exactly what moved.
 */

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { defineAcpAdapter } from '@dirijen/acp';
import { createDirijen } from '@dirijen/runtime';
import { agySpec } from '../src/agy.ts';

const here = (p: string) => new URL(p, import.meta.url).pathname;
const FIXTURE = here('./fixtures/acp-agy-question.ndjson');
const AGENT = here('./harness/acp-replay-agent.mjs');

test('R1 — a recorded agy ask_question becomes a pending turn-ending question', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-replay-'));

  // The REAL agy spec, with only argv swapped for the replay agent: same question
  // vocabulary, same permission fields, same model handshake.
  const replaySpec = { ...agySpec, id: 'agyreplay', argv: ['node', AGENT] };

  const d = await createDirijen({
    stateDir: join(dir, 'state'),
    interactive: true,
    adapters: [defineAcpAdapter(replaySpec)],
    env: { ACP_FIXTURE: FIXTURE },
  });
  try {
    const s = await d.sessions.create({ adapterId: 'agyreplay', cwd: dir });
    const turn = await d.sessions.prompt(
      s.id,
      'Use your ask_question tool to ask me to choose between Postgres and SQLite.',
    );

    assert.equal(turn.stopReason, 'end_turn', 'the turn finished, it did not hang');
    assert.equal((await d.sessions.get(s.id)).state, 'blocked', 'a question is owed');

    const pending = await d.attention.list({ sessionId: s.id });
    assert.equal(pending.length, 1);
    const [q] = pending;
    assert.equal(q!.kind, 'question');
    assert.equal(q!.behaviour, 'turn-ending');
    assert.equal(q!.questions?.[0]?.prompt, 'Which database would you like to use?');
    const labels = q!.questions?.[0]?.options?.map((o) => o.label) ?? [];
    assert.equal(labels.length, 2);
    assert.ok(
      labels.some((l) => /Postgres/.test(l)) && labels.some((l) => /SQLite/.test(l)),
      labels.join(' | '),
    );
  } finally {
    await d.close();
    await rm(dir, { recursive: true, force: true });
  }
});
