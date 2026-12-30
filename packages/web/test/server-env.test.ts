import assert from 'node:assert/strict';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { EnvError } from '@dirijen/platform/config';
import { resolveCliStartOptions, startServer } from '../server.ts';
import { parseWebEnv, WEB_ENV_KEYS } from '../src/server/state/server-env.ts';
import { demoSpec } from './fixtures/spec.ts';

const fixtureArgs = {
  wrappers: { adapters: [], adapterSpecs: [] },
  adapterSpecs: [demoSpec({ fast: true, noPermission: true })],
  pluginSources: [],
};

test('parseWebEnv parses supported vars and defaults', () => {
  assert.deepEqual(parseWebEnv({}), {
    noAuth: false,
    trustProxy: false,
    safeMode: false,
    pluginDirs: [],
    adapters: [],
    adapterDirs: [],
    noDefaultAdapters: false,
    auth: {},
  });

  const parsed = parseWebEnv({
    [WEB_ENV_KEYS.host]: ' 0.0.0.0 ',
    [WEB_ENV_KEYS.port]: ' 9123 ',
    [WEB_ENV_KEYS.stateDir]: ' relative/state ',
    [WEB_ENV_KEYS.noAuth]: 'yes',
    [WEB_ENV_KEYS.trustProxy]: '1',
    [WEB_ENV_KEYS.safeMode]: 'on',
    [WEB_ENV_KEYS.pluginDirs]: ' ./plugins, /abs/plugins , ./plugins ',
    [WEB_ENV_KEYS.adapters]: ' adapter-a, adapter-b ',
    [WEB_ENV_KEYS.adapterDirs]: './adapters',
    [WEB_ENV_KEYS.noDefaultAdapters]: 'true',
    [WEB_ENV_KEYS.turnTimeoutMs]: '45s',
    [WEB_ENV_KEYS.pluginHookTimeoutMs]: '2500ms',
    [WEB_ENV_KEYS.auth.accessTtlSeconds]: '600',
    [WEB_ENV_KEYS.auth.refreshTtlSeconds]: '3600',
    [WEB_ENV_KEYS.auth.maxSessionSeconds]: '7200',
    [WEB_ENV_KEYS.auth.maxFailedAttemptsPerIp]: '5',
    [WEB_ENV_KEYS.auth.maxFailedAttemptsGlobal]: '50',
    [WEB_ENV_KEYS.auth.rateLimitWindowMs]: '1000',
    [WEB_ENV_KEYS.auth.lockoutMs]: '2000',
  });
  assert.equal(parsed.host, '0.0.0.0');
  assert.equal(parsed.port, 9123);
  assert.equal(parsed.stateDir, 'relative/state');
  assert.equal(parsed.noAuth, true);
  assert.equal(parsed.trustProxy, true);
  assert.equal(parsed.safeMode, true);
  assert.deepEqual(parsed.pluginDirs, ['./plugins', '/abs/plugins']);
  assert.deepEqual(parsed.adapters, ['adapter-a', 'adapter-b']);
  assert.deepEqual(parsed.adapterDirs, ['./adapters']);
  assert.equal(parsed.noDefaultAdapters, true);
  assert.equal(parsed.attentionTimeoutMs, 45_000);
  assert.equal(parsed.pluginHookTimeoutMs, 2500);
  assert.deepEqual(parsed.auth, {
    accessTtlSeconds: 600,
    refreshTtlSeconds: 3600,
    maxSessionSeconds: 7200,
    maxFailedAttemptsPerIp: 5,
    maxFailedAttemptsGlobal: 50,
    rateLimitWindowMs: 1000,
    lockoutMs: 2000,
  });
});

test('parseWebEnv rejects invalid startup values with keyed EnvError', () => {
  const invalid: ReadonlyArray<readonly [string, string]> = [
    [WEB_ENV_KEYS.port, '0'],
    [WEB_ENV_KEYS.port, 'abc'],
    [WEB_ENV_KEYS.port, '70000'],
    [WEB_ENV_KEYS.noAuth, 'maybe'],
    [WEB_ENV_KEYS.turnTimeoutMs, 'soon'],
    [WEB_ENV_KEYS.pluginHookTimeoutMs, '-1'],
    [WEB_ENV_KEYS.auth.accessTtlSeconds, '0'],
    [WEB_ENV_KEYS.auth.maxFailedAttemptsGlobal, '1.5'],
  ];
  for (const [key, value] of invalid) {
    assert.throws(
      () => parseWebEnv({ [key]: value }),
      (error: unknown) =>
        error instanceof EnvError &&
        error.key === key &&
        error.rawValue === value &&
        error.message.includes(key),
    );
  }
});

test('resolveCliStartOptions applies flag > env > default precedence', () => {
  const env = {
    [WEB_ENV_KEYS.host]: '0.0.0.0',
    [WEB_ENV_KEYS.port]: '9123',
    [WEB_ENV_KEYS.password]: 'env-secret',
    [WEB_ENV_KEYS.trustProxy]: 'yes',
    [WEB_ENV_KEYS.stateDir]: 'env-state',
    [WEB_ENV_KEYS.pluginDirs]: './plugins, /abs/plugins',
    [WEB_ENV_KEYS.adapters]: 'adapter-a, adapter-b',
    [WEB_ENV_KEYS.adapterDirs]: './adapters',
    [WEB_ENV_KEYS.noDefaultAdapters]: 'on',
    [WEB_ENV_KEYS.turnTimeoutMs]: '40s',
    [WEB_ENV_KEYS.auth.accessTtlSeconds]: '600',
    [WEB_ENV_KEYS.auth.maxFailedAttemptsPerIp]: '5',
  };

  const withFlags = resolveCliStartOptions(
    ['--port', '7777', '--password', 'cli-secret', '--state-dir', 'flag-state', '--turn-timeout', '9000'],
    env,
    '/workspace',
  );
  assert.equal(withFlags.host, '0.0.0.0');
  assert.equal(withFlags.port, 7777);
  assert.equal(withFlags.password, 'cli-secret');
  assert.equal(withFlags.trustProxy, true);
  assert.equal(withFlags.stateDir, '/workspace/flag-state');
  assert.equal(withFlags.attentionTimeoutMs, 9000);
  assert.deepEqual(withFlags.pluginDirs, ['/workspace/plugins', '/abs/plugins']);
  assert.deepEqual(withFlags.adapters, ['adapter-a', 'adapter-b']);
  assert.deepEqual(withFlags.adapterDirs, ['/workspace/adapters']);
  assert.equal(withFlags.noDefaultAdapters, true);
  assert.deepEqual(withFlags.auth, { accessTtlSeconds: 600, maxFailedAttemptsPerIp: 5 });

  const fromEnv = resolveCliStartOptions(['--no-auth'], env, '/workspace');
  assert.equal(fromEnv.host, '0.0.0.0');
  assert.equal(fromEnv.port, 9123);
  assert.equal(fromEnv.password, 'env-secret');
  assert.equal(fromEnv.stateDir, '/workspace/env-state');
  assert.equal(fromEnv.attentionTimeoutMs, 40_000);
  assert.equal(fromEnv.noAuth, true);

  assert.throws(
    () => resolveCliStartOptions([], { [WEB_ENV_KEYS.port]: 'bad' }, '/workspace'),
    (error: unknown) => error instanceof EnvError && error.key === WEB_ENV_KEYS.port,
  );
  assert.throws(() => resolveCliStartOptions(['--port', 'bad'], {}, '/workspace'), /invalid --port='bad'/);
});

test('startServer resolves relative DIRIJEN_STATE_DIR against cwd and validates env early', async (t) => {
  const fakeHome = await mkdtemp(join(tmpdir(), 'dirijen-web-env-home-'));
  const callerCwd = await mkdtemp(join(tmpdir(), 'dirijen-web-env-cwd-'));
  t.after(async () => {
    await rm(fakeHome, { recursive: true, force: true });
    await rm(callerCwd, { recursive: true, force: true });
  });

  await assert.rejects(
    () =>
      startServer({
        port: 0,
        noAuth: true,
        quiet: true,
        env: { [WEB_ENV_KEYS.port]: 'not-a-port' },
        ...fixtureArgs,
      }),
    (error: unknown) => error instanceof EnvError && error.key === WEB_ENV_KEYS.port,
  );

  const server = await startServer({
    port: 0,
    cwd: callerCwd,
    noAuth: true,
    quiet: true,
    env: { HOME: fakeHome, [WEB_ENV_KEYS.stateDir]: 'relative-state' },
    ...fixtureArgs,
  });
  try {
    assert.ok((await stat(join(callerCwd, 'relative-state', 'dirijen.db'))).isFile());
    await assert.rejects(() => stat(join(fakeHome, '.dirijen')), { code: 'ENOENT' });
  } finally {
    await server.close();
  }
});

test('the attention timeout names win over the deprecated turn timeout ones', () => {
  const env = {
    [WEB_ENV_KEYS.attentionTimeoutMs]: '2m',
    [WEB_ENV_KEYS.turnTimeoutMs]: '40s',
  };
  assert.equal(parseWebEnv(env).attentionTimeoutMs, 120_000);
  const flags = ['--turn-timeout', '9000', '--attention-timeout', '0'];
  assert.equal(resolveCliStartOptions(flags, env, '/workspace').attentionTimeoutMs, 0);
});
