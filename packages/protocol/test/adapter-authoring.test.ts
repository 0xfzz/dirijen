import assert from 'node:assert/strict';
import { test } from 'node:test';
import { defineAdapter, withLaunchEnv } from '../src/adapter.ts';

test('withLaunchEnv — forwards merged env to all 8 env-accepting methods with adapter env winning', async () => {
  const seen: Record<string, Record<string, string> | undefined> = {};

  const base = defineAdapter({
    id: 'env-test',
    name: 'Env Test',
    auth: {
      allowed: ['none'],
      orchestratorConsumerOAuth: 'allowed',
      requiresUnmodifiedBinary: false,
    },
    probe: async (env) => {
      seen['probe'] = env;
      return { installed: true, binary: 'env-test', version: '1', auth: { state: 'unknown' } };
    },
    async *run(opts) {
      seen['run'] = opts.env;
      yield { type: 'turn.completed', stopReason: 'end_turn' };
    },
    openSession: async (launch) => {
      seen['openSession'] = launch.env;
      return {
        nativeId: null,
        async *send() {
          yield { type: 'turn.completed', stopReason: 'end_turn' };
        },
        async close() {},
      };
    },
    models: async (env) => {
      seen['models'] = env;
      return [];
    },
    login: async (opts) => {
      seen['login'] = opts?.env;
      return { ok: true, detail: 'ok' };
    },
    listNativeSessions: async (opts) => {
      seen['listNativeSessions'] = opts.env;
      return [];
    },
    readNativeHistory: async (opts) => {
      seen['readNativeHistory'] = opts.env;
      return { messages: [] };
    },
    listMcpServers: async (opts) => {
      seen['listMcpServers'] = opts.env;
      return [];
    },
  });

  const wrapped = withLaunchEnv(base, { SHARED: 'from-adapter', ADAPTER_ONLY: 'yes' });
  const callerEnv = { SHARED: 'from-runtime', RUNTIME_ONLY: 'yes' };
  const expected = { SHARED: 'from-adapter', RUNTIME_ONLY: 'yes', ADAPTER_ONLY: 'yes' };

  await wrapped.probe(callerEnv);
  for await (const _ of wrapped.run({
    sessionId: 's1',
    cwd: '/workspace',
    prompt: 'hi',
    env: callerEnv,
    attention: { canAsk: false, interactive: false, onNoAnswer: 'deny' },
  })) {
    /* consume */
  }
  await wrapped.openSession?.({ sessionId: 's1', cwd: '/workspace', env: callerEnv });
  await wrapped.models?.(callerEnv);
  await wrapped.login?.({ env: callerEnv });
  await wrapped.listNativeSessions?.({ cwd: '/workspace', env: callerEnv });
  await wrapped.readNativeHistory?.({ nativeId: 'n1', cwd: '/workspace', env: callerEnv });
  await wrapped.listMcpServers?.({ cwd: '/workspace', env: callerEnv });

  for (const method of [
    'probe',
    'run',
    'openSession',
    'models',
    'login',
    'listNativeSessions',
    'readNativeHistory',
    'listMcpServers',
  ]) {
    assert.deepEqual(seen[method], expected, `${method} must receive callerEnv overridden by adapter env`);
  }
});
