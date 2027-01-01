/** Claude runs `/compact` itself; these are the lines it prints while doing so. */
import assert from 'node:assert/strict';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { AgentEvent } from '@dirijen/protocol/adapter';
import { createAdapter } from '../src/index.ts';

const STUB = `#!/usr/bin/env node
import { createInterface } from 'node:readline';
const send = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
const system = (subtype, rest) => send({ type: 'system', subtype, ...rest });
createInterface({ input: process.stdin }).on('line', (line) => {
  const frame = JSON.parse(line);
  if (frame.type !== 'user') return;
  system('status', { status: 'compacting' });
  if (process.env.FAIL_COMPACT) {
    system('status', { status: null, compact_result: 'failed' });
  } else {
    system('status', { status: null, compact_result: 'success' });
    system('compact_boundary', { compact_metadata: { trigger: 'manual', pre_tokens: 29194, post_tokens: 9396 } });
  }
  send({ type: 'result', subtype: 'success', result: '', usage: { input_tokens: 0, cache_read_input_tokens: 0 } });
});
`;

async function compact(env: Record<string, string>): Promise<AgentEvent[]> {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-claude-compaction-'));
  const binary = join(dir, 'claude-stub.mjs');
  await writeFile(binary, STUB);
  await chmod(binary, 0o755);
  try {
    const adapter = createAdapter({ binary });
    assert.equal(adapter.capabilities.compact, true);
    const session = await adapter.openSession?.({ sessionId: 's', cwd: dir, env });
    assert.ok(session);
    const events: AgentEvent[] = [];
    for await (const event of session.compact?.() ?? []) events.push(event);
    await session.close();
    return events.filter((event) => event.type !== 'raw');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('compact() reports the boundary with both sizes and no zero reading', { timeout: 20_000 }, async () => {
  assert.deepEqual(await compact({}), [
    { type: 'compaction', status: 'started' },
    { type: 'compaction', status: 'completed', tokensBefore: 29194, tokensAfter: 9396 },
  ]);
});

test('compact() reports a failure', { timeout: 20_000 }, async () => {
  assert.deepEqual(await compact({ FAIL_COMPACT: '1' }), [
    { type: 'compaction', status: 'started' },
    { type: 'compaction', status: 'failed' },
  ]);
});
