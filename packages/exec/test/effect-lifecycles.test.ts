/**
 * Effect-scoped exec session lifecycles: staged MCP secret files and the live
 * child process share one scope, so startup failures and control timeouts
 * cannot leak either resource.
 */

import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createCtx } from '@dirijen/platform';
import type { AdapterCtx, SessionLaunch } from '@dirijen/protocol/adapter';
import { openExecSession } from '../src/adapters/exec-session.ts';
import type { ExecAdapterSpec } from '../src/spec.ts';

const SPEC: ExecAdapterSpec = {
  id: 'staged-session',
  name: 'Staged Session Harness',
  probe: { binary: 'node' },
  capabilities: { streaming: true, resume: true },
  launch: {
    argv: ['node', '-e', 'process.stdin.resume()'],
    prompt: { via: 'stdin' },
    mcpConfig: { flag: '--mcp-config', file: 'json' },
  },
  attention: { structured: false, kinds: ['permission'], onNoAnswer: 'deny' },
  rules: [],
  auth: { allowed: ['none'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
  session: {
    turnFrame: (prompt) => ({ type: 'turn', prompt }),
    setModelFrame: (requestId, model) => ({ type: 'set_model', request_id: requestId, model }),
    response: () => true,
  },
};

const LAUNCH: SessionLaunch = {
  sessionId: 'sess-1',
  cwd: process.cwd(),
  mcpServers: [
    {
      name: 'secret-server',
      transport: 'stdio',
      command: 'node',
      env: [{ name: 'API_TOKEN', value: 'do-not-leak' }],
    },
  ],
};

test('openExecSession removes its staged MCP config when spawning fails', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-exec-scope-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const base = createCtx({ quiet: true });
  const failing: AdapterCtx = {
    ...base,
    tmpDir: () => dir,
    spawn: () => {
      throw new Error('spawn exploded');
    },
  };

  await assert.rejects(openExecSession(failing, SPEC, { ...LAUNCH, cwd: dir }), /spawn exploded/);
  assert.deepEqual(await readdir(dir), [], 'staged secret file must be cleaned on startup failure');
});

test('openExecSession cleans staged MCP config after a control timeout and close', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-exec-control-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const base = createCtx({ quiet: true });
  const ctx: AdapterCtx = { ...base, tmpDir: () => dir };

  const session = await openExecSession(ctx, SPEC, { ...LAUNCH, cwd: dir }, { controlTimeoutMs: 25 });
  try {
    assert.equal((await readdir(dir)).length, 1, 'staged config exists while the session runs');
    await assert.rejects(session.setModel?.('swift-2') ?? Promise.resolve(), {
      code: 'INVALID_STATE',
      message: /did not answer the model 'swift-2' in time/,
    });
  } finally {
    await session.close();
  }
  assert.deepEqual(await readdir(dir), [], 'staged secret file must be cleaned on close');
});
