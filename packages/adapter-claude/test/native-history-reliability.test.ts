/** Native-history absence and unreadability must remain distinguishable. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createCtx } from '@dirijen/platform';
import type { AdapterCtx } from '@dirijen/protocol/adapter';
import { readClaudeHistory } from '../src/claude-history.ts';

function historyContext(code: string): AdapterCtx {
  const base = createCtx({ quiet: true, env: { HOME: '/home/user', USERPROFILE: '/home/user' } });
  return {
    ...base,
    fs: {
      ...base.fs,
      readdir: async () => {
        throw Object.assign(new Error(`synthetic ${code}`), { code });
      },
    },
  };
}

test('native history preserves a discovery permission failure', async () => {
  await assert.rejects(readClaudeHistory({ nativeId: 'native-session', ctx: historyContext('EACCES') }), {
    code: 'ADAPTER_FAILED',
    message: /EACCES/,
  });
});

test('an absent transcript root still reads as an empty history', async () => {
  assert.deepEqual(await readClaudeHistory({ nativeId: 'native-session', ctx: historyContext('ENOENT') }), {
    messages: [],
  });
});
