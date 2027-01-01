/**
 * Compaction as current app servers report it: a turn of its own carrying a
 * `contextCompaction` item, with no `thread/compacted`.
 */
import assert from 'node:assert/strict';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { AgentEvent, AgentSession } from '@dirijen/protocol/adapter';
import { createCodexAppServer } from '../src/app-server.ts';

// `FAIL_COMPACT=1` ends the compaction turn without ever completing the item.
const STUB = `#!/usr/bin/env node
import { createInterface } from 'node:readline';
const send = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
const note = (method, params) => send({ method, params: { threadId: 'thread_stub', ...params } });
let turns = 0;
const turn = (body) => {
  const id = 'turn_' + ++turns;
  note('turn/started', { turn: { id, status: 'inProgress' } });
  const status = body(id) ?? 'completed';
  note('turn/completed', { turn: { id, status, error: { message: 'compact broke' } } });
  return id;
};
createInterface({ input: process.stdin }).on('line', (line) => {
  if (!line.trim()) return;
  const m = JSON.parse(line);
  if (m.id === undefined) return;
  if (m.method === 'thread/start') return send({ id: m.id, result: { thread: { id: 'thread_stub' } } });
  if (m.method === 'thread/compact/start') {
    send({ id: m.id, result: {} });
    turn((turnId) => {
      const item = { id: 'c', type: 'contextCompaction' };
      note('item/started', { turnId, item });
      if (process.env.FAIL_COMPACT) return 'failed';
      note('item/completed', { turnId, item });
      note('thread/compacted', { turnId });
    });
    return;
  }
  if (m.method === 'turn/start') {
    send({ id: m.id, result: { turn: { id: 'turn_' + (turns + 1) } } });
    turn(() => {
      note('item/agentMessage/delta', { delta: 'reply:' + m.params.input[0].text });
    });
    return;
  }
  send({ id: m.id, result: {} });
});
`;

async function withSession(env: Record<string, string>, use: (session: AgentSession) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-codex-compaction-'));
  const bin = join(dir, 'stub-app-server.mjs');
  await writeFile(bin, STUB);
  await chmod(bin, 0o755);
  try {
    const adapter = createCodexAppServer({ argv: [process.execPath, bin] });
    const session = await adapter.openSession?.({ sessionId: 's', cwd: dir, env });
    assert.ok(session);
    await session.bootstrap?.();
    await use(session);
    await session.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const collect = async (events: AsyncIterable<AgentEvent> | undefined): Promise<AgentEvent[]> => {
  const all: AgentEvent[] = [];
  for await (const event of events ?? []) all.push(event);
  return all;
};

const summary = (events: AgentEvent[]): string[] =>
  events.flatMap((event) => {
    if (event.type === 'compaction') return [`compaction:${event.status}`];
    if (event.type === 'turn.completed') return [`turn:${event.stopReason}`];
    if (event.type === 'text.delta') return [event.text];
    return event.type === 'error' ? ['error'] : [];
  });

const attention = { canAsk: false, interactive: false, onNoAnswer: 'deny' as const };
const prompt = (session: AgentSession, text: string) =>
  collect(session.send({ sessionId: 's', cwd: '.', prompt: text, attention }));

test('compact() finishes, reports once, and leaves nothing for the next turn', { timeout: 20_000 }, () =>
  withSession({}, async (session) => {
    assert.deepEqual(summary(await collect(session.compact?.())), [
      'compaction:started',
      'compaction:completed',
    ]);
    assert.deepEqual(summary(await prompt(session, 'hi')), ['reply:hi', 'turn:end_turn']);
  }),
);

test('/compact typed as a prompt compacts instead of reaching the model', { timeout: 20_000 }, () =>
  withSession({}, async (session) => {
    assert.deepEqual(summary(await prompt(session, '/compact')), [
      'compaction:started',
      'compaction:completed',
      'turn:end_turn',
    ]);
  }),
);

test('a failed compaction ends with a failure', { timeout: 20_000 }, () =>
  withSession({ FAIL_COMPACT: '1' }, async (session) => {
    assert.deepEqual(summary(await prompt(session, '/compact')), [
      'compaction:started',
      'error',
      'compaction:failed',
      'turn:error',
    ]);
  }),
);
