/**
 * H1 regression: `compact()` must not hang when the app server exits.
 *
 * Compaction runs BETWEEN turns, so `activeTurn` is `undefined` and the turn-scoped
 * exit guard never fires. A stand-in server answers the handshake and
 * `thread/compact/start`, then exits WITHOUT emitting `thread/compacted` — the exact
 * wedge the audit describes. `compact()` must settle (throw) instead of waiting
 * forever for a notification that can never arrive.
 */
import assert from 'node:assert/strict';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createCodexAppServer } from '../src/app-server.ts';

// Replies to the handshake and the compact request, then dies without compacting.
const STUB = `#!/usr/bin/env node
import { createInterface } from 'node:readline';
const send = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
createInterface({ input: process.stdin }).on('line', (line) => {
  if (!line.trim()) return;
  const m = JSON.parse(line);
  if (m.id === undefined) return;
  if (m.method === 'initialize') return send({ id: m.id, result: { userAgent: 'stub' } });
  if (m.method === 'thread/start' || m.method === 'thread/resume' || m.method === 'thread/fork') {
    return send({ id: m.id, result: { thread: { id: 'thread_stub' } } });
  }
  if (m.method === 'thread/compact/start') {
    send({ id: m.id, result: {} });
    // The server dies mid-compaction, before emitting thread/compacted.
    setTimeout(() => process.exit(0), 20);
    return;
  }
  send({ id: m.id, result: {} });
});
`;

test('compact() settles when the app server exits mid-compaction (never hangs)', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-codex-compact-'));
  const bin = join(dir, 'stub-app-server.mjs');
  await writeFile(bin, STUB);
  await chmod(bin, 0o755);
  try {
    const adapter = createCodexAppServer({ argv: [process.execPath, bin] });
    const session = await adapter.openSession?.({ sessionId: 'compact-test', cwd: dir });
    assert.ok(session, 'a session opens against the stand-in server');

    const WEDGE_MS = 5_000;
    let wedge: NodeJS.Timeout | undefined;
    const hung = new Promise<'hung'>((resolve) => {
      wedge = setTimeout(() => resolve('hung'), WEDGE_MS);
    });
    const outcome = await Promise.race([
      (async () => {
        try {
          for await (const event of session?.compact?.() ?? []) {
            void event;
          }
          return 'completed' as const;
        } catch {
          return 'rejected' as const;
        }
      })(),
      hung,
    ]);
    if (wedge) clearTimeout(wedge);

    // Either outcome is fine as long as it is not the hang: the server may die before
    // the compact request is answered (rejected) or after (rejected via next()).
    assert.notEqual(outcome, 'hung', 'compact() hung after the app server exited');
    await session?.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
