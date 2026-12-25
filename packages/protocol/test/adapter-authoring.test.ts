import assert from 'node:assert/strict';
import { test } from 'node:test';
import { defineAdapter, withLaunchEnv } from '../src/adapter.ts';
import type { AgentAdapter } from '../src/contract/adapter.ts';
import { withSyncedPwd } from '../src/contract/ctx.ts';

test('withLaunchEnv — forwards merged env to all env-accepting methods with adapter env winning and preserves this', async () => {
  const seen: Record<string, Record<string, string> | undefined> = {};
  const receiverMatches: Record<string, boolean> = {};
  let base: AgentAdapter;

  const record = (method: string, self: unknown, env: Record<string, string> | undefined): void => {
    seen[method] = env;
    receiverMatches[method] = self === base;
  };

  base = defineAdapter({
    id: 'env-test',
    name: 'Env Test',
    auth: {
      allowed: ['none'],
      orchestratorConsumerOAuth: 'allowed',
      requiresUnmodifiedBinary: false,
    },
    probe: async function (this: AgentAdapter, env) {
      record('probe', this, env);
      return { installed: true, binary: 'env-test', version: '1', auth: { state: 'unknown' } };
    },
    async *run(this: AgentAdapter, opts) {
      record('run', this, opts.env);
      yield { type: 'turn.completed', stopReason: 'end_turn' };
    },
    openSession: async function (this: AgentAdapter, launch) {
      record('openSession', this, launch.env);
      return {
        nativeId: null,
        async *send() {
          yield { type: 'turn.completed', stopReason: 'end_turn' };
        },
        async close() {},
      };
    },
    models: async function (this: AgentAdapter, env) {
      record('models', this, env);
      return [];
    },
    quota: async function (this: AgentAdapter, env) {
      record('quota', this, env);
      return [];
    },
    login: async function (this: AgentAdapter, opts) {
      record('login', this, opts?.env);
      return { ok: true, detail: 'ok' };
    },
    listNativeSessions: async function (this: AgentAdapter, opts) {
      record('listNativeSessions', this, opts.env);
      return [];
    },
    readNativeHistory: async function (this: AgentAdapter, opts) {
      record('readNativeHistory', this, opts.env);
      return { messages: [] };
    },
    listMcpServers: async function (this: AgentAdapter, opts) {
      record('listMcpServers', this, opts.env);
      return [];
    },
    listCommands: async function (this: AgentAdapter, opts) {
      record('listCommands', this, opts.env);
      return [];
    },
    inspectIntegrations: async function (this: AgentAdapter, opts) {
      record('inspectIntegrations', this, opts.env);
      return [];
    },
    installIntegration: async function (this: AgentAdapter, opts) {
      record('installIntegration', this, opts.env);
      return { id: opts.target.id, kind: opts.target.kind, installed: true, supported: true };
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
  await wrapped.quota?.(callerEnv);
  await wrapped.login?.({ env: callerEnv });
  await wrapped.listNativeSessions?.({ cwd: '/workspace', env: callerEnv });
  await wrapped.readNativeHistory?.({ nativeId: 'n1', cwd: '/workspace', env: callerEnv });
  await wrapped.listMcpServers?.({ cwd: '/workspace', env: callerEnv });
  await wrapped.listCommands?.({ cwd: '/workspace', env: callerEnv });
  const target = { id: 'skill-1', kind: 'skill' as const, name: 'demo', skill: { content: '# Demo' } };
  await wrapped.inspectIntegrations?.({ targets: [target], cwd: '/workspace', env: callerEnv });
  await wrapped.installIntegration?.({ target, cwd: '/workspace', env: callerEnv });

  const methods = [
    'probe',
    'run',
    'openSession',
    'models',
    'quota',
    'login',
    'listNativeSessions',
    'readNativeHistory',
    'listMcpServers',
    'listCommands',
    'inspectIntegrations',
    'installIntegration',
  ];
  for (const method of methods) {
    assert.deepEqual(seen[method], expected, `${method} must receive callerEnv overridden by adapter env`);
    assert.equal(receiverMatches[method], true, `${method} must preserve the adapter receiver`);
  }
});

test('withSyncedPwd — non-empty cwd sets PWD, absent/empty cwd leaves env untouched', () => {
  assert.equal(withSyncedPwd(undefined, undefined), undefined);
  assert.equal(withSyncedPwd(undefined, ''), undefined);
  const env = { KEEP: '1', PWD: '/old' };
  assert.equal(withSyncedPwd(env, ''), env);
  assert.equal(withSyncedPwd(env, undefined), env);
  assert.deepEqual(withSyncedPwd(env, '/workspace'), { KEEP: '1', PWD: '/workspace' });
  assert.deepEqual(withSyncedPwd(undefined, '/workspace'), { PWD: '/workspace' });
  assert.deepEqual(withSyncedPwd({ KEEP: '1' }, '/workspace'), { KEEP: '1', PWD: '/workspace' });
});
