import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { EnvError } from '@dirijen/platform/config';
import { parseArgs } from '../src/cli/args.ts';
import {
  CLI_DEFAULTS,
  CLI_ENV_KEYS,
  parseTimeoutMsRaw,
  resolveCliConfig,
  resolveCliTimeoutMs,
} from '../src/cli/config.ts';

const BASE = { cwd: '/workspace', homeDir: '/home/user' } as const;
const CLI_ENTRY = new URL('../src/cli.ts', import.meta.url).pathname;

test('CLI config resolves state dir flags > env > home default against injected cwd', () => {
  const defaults = resolveCliConfig({ ...BASE, env: {} });
  assert.equal(defaults.stateDir, '/home/user/.dirijen');
  assert.deepEqual(defaults.stateDirs.candidates, ['/home/user/.dirijen', '/home/user/.ansambel']);
  assert.deepEqual(defaults.legacyStateDirs, ['/home/user/.ansambel']);

  const fromEnv = resolveCliConfig({
    ...BASE,
    env: { [CLI_ENV_KEYS.stateDir]: 'env-state' },
  });
  assert.equal(fromEnv.stateDir, '/workspace/env-state');
  assert.deepEqual(fromEnv.legacyStateDirs, ['/workspace/.ansambel']);

  const flagWins = resolveCliConfig({
    ...BASE,
    env: { [CLI_ENV_KEYS.stateDir]: 'env-state' },
    args: parseArgs(['agent', '--state-dir', 'flag/state', 'events']),
  });
  assert.equal(flagWins.stateDir, '/workspace/flag/state');

  const fromHomeEnv = resolveCliConfig({
    ...BASE,
    homeDir: undefined,
    env: { USERPROFILE: '/win/home' },
  });
  assert.equal(fromHomeEnv.homeDir, '/win/home');
  assert.equal(fromHomeEnv.stateDir, '/win/home/.dirijen');
});

test('CLI config resolves adapters and timeouts with flag > env > default precedence', () => {
  const adapters = resolveCliConfig({
    ...BASE,
    env: { [CLI_ENV_KEYS.adapters]: ' c , ,d ' },
    args: parseArgs(['adapters', '--adapter', './a', '--adapter', 'b']),
  });
  assert.deepEqual(adapters.adapters, ['./a', 'b', 'c', 'd']);

  const defaults = resolveCliConfig({ ...BASE, env: {} });
  assert.deepEqual(defaults.timeouts, {
    waitMs: CLI_DEFAULTS.waitTimeoutSeconds * 1000,
    askMs: CLI_DEFAULTS.askTimeoutSeconds * 1000,
  });

  const fromEnv = resolveCliConfig({
    ...BASE,
    env: {
      [CLI_ENV_KEYS.waitTimeoutSeconds]: '45',
      [CLI_ENV_KEYS.askTimeoutSeconds]: '10',
    },
  });
  assert.deepEqual(fromEnv.timeouts, { waitMs: 45_000, askMs: 10_000 });

  const waitFlag = resolveCliConfig({
    ...BASE,
    env: {
      [CLI_ENV_KEYS.waitTimeoutSeconds]: '45',
      [CLI_ENV_KEYS.askTimeoutSeconds]: '10',
    },
    args: parseArgs(['agent', 'wait', '--timeout', '5']),
  });
  assert.deepEqual(waitFlag.timeouts, { waitMs: 5_000, askMs: 10_000 });

  const askFlag = resolveCliConfig({
    ...BASE,
    env: { [CLI_ENV_KEYS.waitTimeoutSeconds]: '45' },
    args: parseArgs(['agent', 'ask', 'why?', '--timeout', '7']),
  });
  assert.deepEqual(askFlag.timeouts, { waitMs: 45_000, askMs: 7_000 });

  assert.equal(resolveCliTimeoutMs({ env: {}, kind: 'wait' }), 300_000);
  assert.equal(parseTimeoutMsRaw('1.5', 10), 1500);
});

test('CLI config resolves daemon TTL and polling defaults from flags/env', () => {
  const defaults = resolveCliConfig({ ...BASE, env: {} });
  assert.deepEqual(defaults.daemon, {
    idleTtlSeconds: CLI_DEFAULTS.daemonIdleTtlSeconds,
    readyTimeoutMs: CLI_DEFAULTS.daemonReadyTimeoutMs,
    pollTimeoutMs: CLI_DEFAULTS.daemonPollTimeoutMs,
    startAttempts: CLI_DEFAULTS.daemonStartAttempts,
    pollIntervalMs: CLI_DEFAULTS.daemonPollIntervalMs,
  });

  const fromEnv = resolveCliConfig({
    ...BASE,
    env: {
      [CLI_ENV_KEYS.daemonIdleTtlSeconds]: '12',
      [CLI_ENV_KEYS.daemonReadyTimeoutMs]: '1000',
      [CLI_ENV_KEYS.daemonPollTimeoutMs]: '250',
      [CLI_ENV_KEYS.daemonStartAttempts]: '4',
      [CLI_ENV_KEYS.daemonPollIntervalMs]: '5',
    },
  });
  assert.deepEqual(fromEnv.daemon, {
    idleTtlSeconds: 12,
    readyTimeoutMs: 1000,
    pollTimeoutMs: 250,
    startAttempts: 4,
    pollIntervalMs: 5,
  });

  const idleFlag = resolveCliConfig({
    ...BASE,
    env: { [CLI_ENV_KEYS.daemonIdleTtlSeconds]: '12' },
    args: parseArgs(['agent', '--state-dir', '/state', 'daemon', '--idle-ttl', '5']),
  });
  assert.equal(idleFlag.daemon.idleTtlSeconds, 5);
});

test('CLI config rejects invalid env values with typed keyed errors', () => {
  for (const [key, value] of [
    [CLI_ENV_KEYS.waitTimeoutSeconds, 'abc'],
    [CLI_ENV_KEYS.askTimeoutSeconds, '-1'],
    [CLI_ENV_KEYS.daemonIdleTtlSeconds, '-2'],
    [CLI_ENV_KEYS.daemonStartAttempts, '0'],
    [CLI_ENV_KEYS.daemonPollIntervalMs, '1.5'],
  ] as const) {
    assert.throws(
      () => resolveCliConfig({ ...BASE, env: { [key]: value } }),
      (error: unknown) =>
        error instanceof EnvError &&
        error.key === key &&
        error.rawValue === value &&
        error.message.includes(key) &&
        error.message.startsWith('invalid '),
    );
  }
  assert.throws(
    () => resolveCliConfig({ ...BASE, env: { [CLI_ENV_KEYS.daemonPollTimeoutMs]: 'soon' } }),
    (error: unknown) => error instanceof EnvError && error.key === CLI_ENV_KEYS.daemonPollTimeoutMs,
  );
});

test('top-level CLI honors relative DIRIJEN_STATE_DIR against cwd', async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), 'dirijen-cli-config-cwd-'));
  const home = await mkdtemp(join(tmpdir(), 'dirijen-cli-config-home-'));
  t.after(async () => {
    await rm(cwd, { recursive: true, force: true });
    await rm(home, { recursive: true, force: true });
  });

  const result = await new Promise<{ code: number; stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn(process.execPath, [CLI_ENTRY, 'recall', 'rebuild', '--json'], {
      cwd,
      env: {
        ...process.env,
        HOME: home,
        DIRIJEN_STATE_DIR: 'relative-state',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk;
    });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code: code ?? 1, stdout, stderr }));
  });
  assert.equal(result.code, 0, result.stderr);
  assert.ok((await stat(join(cwd, 'relative-state', 'dirijen.db'))).isFile());
  await assert.rejects(() => stat(join(home, '.dirijen')), { code: 'ENOENT' });
});
