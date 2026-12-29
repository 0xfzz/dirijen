/** Native-history absence and unreadability must remain distinguishable. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createCtx } from '@dirijen/platform';
import type { AdapterCtx } from '@dirijen/protocol/adapter';
import { readCommandCodeHistory } from '../src/commandcode-history.ts';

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
  await assert.rejects(
    readCommandCodeHistory({ nativeId: 'native-session', ctx: historyContext('EACCES') }),
    {
      code: 'EACCES',
    },
  );
});

test('an absent transcript root still reads as an empty history', async () => {
  assert.deepEqual(
    await readCommandCodeHistory({ nativeId: 'native-session', ctx: historyContext('ENOENT') }),
    {
      messages: [],
    },
  );
});
