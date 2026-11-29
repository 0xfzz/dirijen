/** agy's real model list, read from a recorded `agy acp` handshake. */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { modelsFromHandshakeSpec } from '@dirijen/acp';
import { agySpec } from '../src/agy.ts';

test('M11 — the recorded agy handshake yields its real model list through its spec', async () => {
  const fixture = new URL('./fixtures/acp-agy-question.ndjson', import.meta.url).pathname;
  const newResult = (await readFile(fixture, 'utf8'))
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l) as { dir: string; frame: { id?: string; result?: unknown } })
    .find((s) => s.dir === 'a2c' && s.frame.id === '2')!.frame.result;

  const { available, current } = modelsFromHandshakeSpec(agySpec.models?.session, newResult);
  assert.equal(current, 'gemini-4-hydrogen-high');
  assert.ok(available.length >= 5);
  assert.ok(available.every((m) => m.id && m.name));
  assert.equal(available.find((m) => m.default)?.id, current);
  assert.equal(agySpec.models?.set?.method, 'session/set_model');
});
