import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { test } from 'node:test';
import {
  APP_VERSION,
  CONTRACT_VERSION,
  DEFAULT_DEV_FIXTURE_PORT,
  DEFAULT_WEB_PORT,
  EnvError,
  envValue,
  homeDirFromEnv,
  LEGACY_STATE_DIR_NAME,
  PLATFORM_ENV_KEYS,
  STATE_DIR_ENV_KEY,
  STATE_DIR_NAME,
} from '../src/config.ts';
import {
  createEnvReader,
  legacyStateDirFor,
  legacyStateDirs,
  parseBoolEnv,
  parseIntEnv,
  resolveHomeDir,
  resolveStateDir,
  resolveStateDirs,
  splitListEnv,
  splitListValues,
} from '../src/env.ts';
import { stderrAppendBytes } from '../src/git.ts';
import {
  GIT_DEFAULT_MAX_BYTES as INDEX_GIT_MAX_BYTES,
  GIT_DEFAULT_TIMEOUT_MS as INDEX_GIT_TIMEOUT_MS,
  resolveStateDir as INDEX_RESOLVE_STATE_DIR,
} from '../src/index.ts';
import {
  DEFAULT_COORDINATION_WORKSPACE_GIT_MAX_BYTES,
  DEFAULT_COORDINATION_WORKSPACE_GIT_TIMEOUT_MS,
  DEFAULT_GIT_MAX_BYTES,
  DEFAULT_GIT_STDERR_MAX_BYTES,
  DEFAULT_GIT_TIMEOUT_MS,
  DEFAULT_PROCESS_KILL_GRACE_MS,
  DEFAULT_RECIPE_TIMEOUTS,
  DEFAULT_WEB_ATTENTION_TIMEOUT_MS,
  DEFAULT_WEB_AUTH_ACCESS_TTL_SECONDS,
  DEFAULT_WEB_AUTH_LOCKOUT_MS,
  DEFAULT_WEB_AUTH_MAX_FAILED_ATTEMPTS_GLOBAL,
  DEFAULT_WEB_AUTH_MAX_FAILED_ATTEMPTS_PER_IP,
  DEFAULT_WEB_AUTH_MAX_SESSION_SECONDS,
  DEFAULT_WEB_AUTH_RATE_LIMIT_WINDOW_MS,
  DEFAULT_WEB_AUTH_REFRESH_TTL_SECONDS,
  DEFAULT_WEB_PLUGIN_HOOK_TIMEOUT_MS,
  DEFAULT_WEB_TURN_TIMEOUT_MS,
  GIT_DEFAULT_MAX_BYTES,
  GIT_DEFAULT_TIMEOUT_MS,
  parseDurationMs,
  parseTimeoutMsEnv,
  resolveTimeoutMs,
  TIMEOUT_POLICY,
  timeoutFromEnv,
} from '../src/timeouts.ts';

test('config constants expose one canonical state root, app version, and ports', () => {
  assert.equal(STATE_DIR_NAME, '.dirijen');
  assert.equal(LEGACY_STATE_DIR_NAME, '.ansambel');
  assert.equal(APP_VERSION, '0.1.0');
  assert.equal(DEFAULT_WEB_PORT, 8788);
  assert.equal(DEFAULT_DEV_FIXTURE_PORT, 8792);
  assert.equal(CONTRACT_VERSION, 2);
  assert.equal(STATE_DIR_ENV_KEY, 'DIRIJEN_STATE_DIR');
  assert.deepEqual(PLATFORM_ENV_KEYS, {
    stateDir: 'DIRIJEN_STATE_DIR',
    home: 'HOME',
    userProfile: 'USERPROFILE',
  });
  // Index re-exports keep existing imports compatible.
  assert.equal(INDEX_GIT_TIMEOUT_MS, 4000);
  assert.equal(INDEX_GIT_MAX_BYTES, 2 * 1024 * 1024);
});

test('envValue trims and treats blank values as missing', () => {
  assert.equal(envValue({ A: '  value  ' }, 'A'), 'value');
  assert.equal(envValue({ A: '   ' }, 'A'), undefined);
  assert.equal(envValue({}, 'A'), undefined);
});

test('splitListEnv/splitListValues trim, filter blanks, preserve order, and dedupe by default', () => {
  assert.deepEqual(splitListEnv(' a, b ,, a '), ['a', 'b']);
  assert.deepEqual(splitListEnv('a,b,a', { dedupe: false }), ['a', 'b', 'a']);
  assert.deepEqual(splitListValues(['a,b', ' b , c,,']), ['a', 'b', 'c']);
  assert.deepEqual(splitListValues([' a ', 'b'], { dedupe: false }), ['a', 'b']);
  assert.deepEqual(splitListEnv(undefined), []);
  assert.deepEqual(splitListEnv('   '), []);
  assert.deepEqual(splitListValues([]), []);
});

test('parseBoolEnv accepts common tokens, uses fallback, and throws typed errors', () => {
  for (const raw of ['1', 'true', 'TRUE', ' yes ', 'on']) {
    assert.equal(parseBoolEnv(raw), true);
  }
  for (const raw of ['0', 'false', 'FALSE', ' no ', 'off']) {
    assert.equal(parseBoolEnv(raw), false);
  }
  assert.equal(parseBoolEnv(undefined), undefined);
  assert.equal(parseBoolEnv('  '), undefined);
  assert.equal(parseBoolEnv(undefined, { fallback: true }), true);
  assert.equal(parseBoolEnv('  ', { fallback: false }), false);

  assert.throws(
    () => parseBoolEnv('maybe', { key: 'DIRIJEN_FLAG' }),
    (error: unknown) =>
      error instanceof EnvError &&
      error.key === 'DIRIJEN_FLAG' &&
      error.rawValue === 'maybe' &&
      /expected a boolean/.test(error.message),
  );
});

test('parseIntEnv validates integers, bounds, and fallbacks', () => {
  assert.equal(parseIntEnv('42'), 42);
  assert.equal(parseIntEnv('  -7 '), -7);
  assert.equal(parseIntEnv('+3'), 3);
  assert.equal(parseIntEnv(undefined), undefined);
  assert.equal(parseIntEnv('   '), undefined);
  assert.equal(parseIntEnv(undefined, { fallback: 9 }), 9);
  assert.equal(parseIntEnv('5', { min: 1, max: 10 }), 5);

  for (const raw of ['1.5', 'abc', '0x10', '1e3', '']) {
    if (raw === '') {
      assert.equal(parseIntEnv(raw), undefined);
      continue;
    }
    assert.throws(() => parseIntEnv(raw, { key: 'COUNT' }), EnvError);
  }
  assert.throws(
    () => parseIntEnv('0', { key: 'COUNT', min: 1 }),
    (error: unknown) => error instanceof EnvError && /must be >= 1/.test(error.message),
  );
  assert.throws(
    () => parseIntEnv('11', { key: 'COUNT', max: 10 }),
    (error: unknown) => error instanceof EnvError && /must be <= 10/.test(error.message),
  );
  assert.throws(
    () => parseIntEnv('9007199254740992', { key: 'COUNT' }),
    (error: unknown) => error instanceof EnvError && /safe integer/.test(error.message),
  );
});

test('duration parsers support units, bounds, fallbacks, and typed errors', () => {
  assert.equal(parseDurationMs('5000'), 5000);
  assert.equal(parseDurationMs('500ms'), 500);
  assert.equal(parseDurationMs('30s'), 30_000);
  assert.equal(parseDurationMs('1.5s'), 1500);
  assert.equal(parseDurationMs('5m'), 300_000);
  assert.equal(parseDurationMs('1h'), 3_600_000);
  assert.equal(parseDurationMs('2d'), 172_800_000);
  assert.equal(parseDurationMs('30', { unit: 's' }), 30_000);
  assert.equal(parseDurationMs('30ms', { unit: 's' }), 30);
  assert.equal(parseDurationMs(undefined, { fallback: 250 }), 250);
  assert.equal(parseDurationMs('', { fallback: 250 }), 250);
  assert.equal(parseTimeoutMsEnv('45s'), 45_000);
  assert.equal(parseTimeoutMsEnv('45s', { minMs: 1, maxMs: 60_000 }), 45_000);

  assert.throws(
    () => parseDurationMs('-5s', { key: 'TIMEOUT' }),
    (error: unknown) =>
      error instanceof EnvError &&
      error.key === 'TIMEOUT' &&
      error.rawValue === '-5s' &&
      /must be >= 0ms/.test(error.message),
  );
  assert.throws(
    () => parseDurationMs('2s', { key: 'TIMEOUT', maxMs: 1000 }),
    (error: unknown) => error instanceof EnvError && /must be <= 1000ms/.test(error.message),
  );
  assert.throws(() => parseDurationMs('soon', { key: 'TIMEOUT' }), EnvError);
  assert.throws(() => parseDurationMs('10w', { key: 'TIMEOUT' }), EnvError);
});

test('resolveTimeoutMs/timeoutFromEnv validate and read ms durations', () => {
  assert.equal(resolveTimeoutMs(undefined, 4000), 4000);
  assert.equal(resolveTimeoutMs(0, 4000), 0);
  assert.equal(resolveTimeoutMs(12.9, 4000), 12);
  assert.throws(() => resolveTimeoutMs(-1, 4000), RangeError);
  assert.throws(() => resolveTimeoutMs(Number.NaN, 4000), RangeError);
  assert.throws(() => resolveTimeoutMs(Number.POSITIVE_INFINITY, 4000), RangeError);
  assert.throws(() => resolveTimeoutMs(undefined, -5), RangeError);

  assert.equal(timeoutFromEnv({ TURN_TIMEOUT: ' 45s ' }, 'TURN_TIMEOUT', 1000), 45_000);
  assert.equal(timeoutFromEnv({}, 'TURN_TIMEOUT', 1000), 1000);
  assert.equal(timeoutFromEnv({ TURN_TIMEOUT: '30' }, 'TURN_TIMEOUT', 1000, { unit: 's' }), 30_000);
  assert.throws(
    () => timeoutFromEnv({ TURN_TIMEOUT: 'nope' }, 'TURN_TIMEOUT', 1000),
    (error: unknown) =>
      error instanceof EnvError && error.key === 'TURN_TIMEOUT' && error.rawValue === 'nope',
  );
});

test('createEnvReader reads, validates, and names keys in errors', () => {
  const env = {
    DIRIJEN_STATE_DIR: ' /tmp/state ',
    FLAG: 'yes',
    COUNT: ' 7 ',
    TTL: '15s',
    LIST: ' a, b, a ',
  };
  const reader = createEnvReader(env);
  assert.equal(reader.value('DIRIJEN_STATE_DIR'), '/tmp/state');
  assert.equal(reader.value('MISSING'), undefined);
  assert.equal(reader.required('DIRIJEN_STATE_DIR'), '/tmp/state');
  assert.throws(
    () => reader.required('MISSING'),
    (error: unknown) =>
      error instanceof EnvError && error.key === 'MISSING' && /is required/.test(error.message),
  );
  assert.equal(reader.bool('FLAG'), true);
  assert.equal(reader.bool('MISSING'), false);
  assert.equal(reader.bool('MISSING', true), true);
  assert.equal(reader.int('COUNT'), 7);
  assert.equal(reader.int('COUNT', { min: 1, max: 10 }), 7);
  assert.equal(reader.int('MISSING'), undefined);
  assert.equal(reader.int('MISSING', { fallback: 3 }), 3);
  assert.equal(reader.durationMs('TTL'), 15_000);
  assert.equal(reader.durationMs('MISSING'), undefined);
  assert.equal(reader.durationMs('MISSING', { fallback: 500 }), 500);
  assert.equal(reader.timeoutMs('TTL', 1000), 15_000);
  assert.equal(reader.timeoutMs('MISSING', 1000), 1000);
  assert.deepEqual(reader.list('LIST'), ['a', 'b']);
  assert.deepEqual(reader.list('LIST', { dedupe: false }), ['a', 'b', 'a']);
  assert.deepEqual(reader.list('MISSING'), []);
  assert.throws(
    () => createEnvReader({ COUNT: 'bad' }).int('COUNT'),
    (error: unknown) => error instanceof EnvError && error.key === 'COUNT',
  );
});

test('homeDirFromEnv/resolveHomeDir honor HOME then USERPROFILE with fallback', () => {
  assert.equal(homeDirFromEnv({ HOME: ' /home/user ' }), '/home/user');
  assert.equal(homeDirFromEnv({ USERPROFILE: 'C:\\Users\\user' }), 'C:\\Users\\user');
  assert.equal(homeDirFromEnv({ HOME: '/home/user', USERPROFILE: '/win/user' }), '/home/user');
  assert.equal(homeDirFromEnv({ HOME: '  ', USERPROFILE: '/win/user' }), '/win/user');
  assert.equal(homeDirFromEnv({}, ' /fallback/home '), '/fallback/home');
  assert.throws(
    () => homeDirFromEnv({}),
    (error: unknown) => error instanceof EnvError && /home directory is not set/.test(error.message),
  );
  assert.throws(() => homeDirFromEnv({}, '   '), EnvError);

  assert.equal(resolveHomeDir({ HOME: ' /home/user ' }), '/home/user');
  assert.equal(resolveHomeDir({ HOME: '   ', USERPROFILE: '/win/user' }, '/fallback'), '/win/user');
  assert.equal(resolveHomeDir({}, '/fallback/home'), '/fallback/home');
  assert.ok(resolveHomeDir({}).length > 0);
});

test('resolveStateDir precedence matches CLI/runtime/web semantics', () => {
  const cwd = '/workspace';
  const homeEnv = { HOME: '/home/user' };

  // Explicit flag wins over env/home and resolves relative to cwd.
  assert.equal(
    resolveStateDir({
      flag: 'rel/flag',
      env: { ...homeEnv, DIRIJEN_STATE_DIR: '/env-state' },
      homeDir: '/home/explicit',
      cwd,
    }),
    resolve('/workspace/rel/flag'),
  );
  // Blank flag falls through to env, which resolves relative to cwd.
  assert.equal(
    resolveStateDir({
      flag: '   ',
      env: { ...homeEnv, DIRIJEN_STATE_DIR: 'env-state' },
      homeDir: '/home/explicit',
      cwd,
    }),
    resolve('/workspace/env-state'),
  );
  // Absolute env path ignores cwd.
  assert.equal(
    resolveStateDir({ env: { DIRIJEN_STATE_DIR: '/var/lib/dirijen' }, cwd }),
    resolve('/var/lib/dirijen'),
  );
  // Blank env falls back to <home>/.dirijen; explicit homeDir wins over env home.
  assert.equal(
    resolveStateDir({ env: { HOME: '/home/user', DIRIJEN_STATE_DIR: '   ' }, cwd }),
    resolve('/home/user/.dirijen'),
  );
  assert.equal(
    resolveStateDir({ env: homeEnv, homeDir: '/home/explicit', cwd }),
    resolve('/home/explicit/.dirijen'),
  );
  assert.equal(resolveStateDir({ env: { USERPROFILE: '/win/home' }, cwd }), resolve('/win/home/.dirijen'));
  // No cwd still resolves absolute home paths.
  assert.equal(resolveStateDir({ env: homeEnv }), resolve('/home/user/.dirijen'));
  // Missing home and env throws a typed error instead of guessing.
  assert.throws(() => resolveStateDir({ cwd }), EnvError);
  assert.equal(INDEX_RESOLVE_STATE_DIR({ env: homeEnv, cwd }), resolve('/home/user/.dirijen'));
});

test('legacy state-dir helpers return canonical plus read-only .ansambel candidates', () => {
  const resolution = resolveStateDirs({ env: { HOME: '/home/user' } });
  assert.deepEqual(resolution, {
    canonical: resolve('/home/user/.dirijen'),
    legacy: resolve('/home/user/.ansambel'),
    candidates: [resolve('/home/user/.dirijen'), resolve('/home/user/.ansambel')],
  });
  assert.deepEqual(legacyStateDirs({ flag: '/workspace/.dirijen' }), [
    resolve('/workspace/.dirijen'),
    resolve('/workspace/.ansambel'),
  ]);
  assert.deepEqual(legacyStateDirs({ flag: '/workspace/custom-state' }), [
    resolve('/workspace/custom-state'),
    resolve('/workspace/.ansambel'),
  ]);
  assert.equal(legacyStateDirFor('/home/user/.dirijen'), resolve('/home/user/.ansambel'));
  assert.equal(legacyStateDirFor('/home/user/.ansambel'), resolve('/home/user/.ansambel'));

  // When the canonical root is already the legacy name, candidates are deduped.
  assert.deepEqual(resolveStateDirs({ flag: '/workspace/.ansambel' }), {
    canonical: resolve('/workspace/.ansambel'),
    legacy: resolve('/workspace/.ansambel'),
    candidates: [resolve('/workspace/.ansambel')],
  });
});

test('shared timeout policy preserves existing defaults and git exports', () => {
  assert.equal(DEFAULT_GIT_TIMEOUT_MS, 4000);
  assert.equal(DEFAULT_GIT_MAX_BYTES, 2 * 1024 * 1024);
  assert.equal(DEFAULT_GIT_STDERR_MAX_BYTES, 64 * 1024);
  assert.equal(GIT_DEFAULT_TIMEOUT_MS, DEFAULT_GIT_TIMEOUT_MS);
  assert.equal(GIT_DEFAULT_MAX_BYTES, DEFAULT_GIT_MAX_BYTES);
  assert.equal(DEFAULT_COORDINATION_WORKSPACE_GIT_TIMEOUT_MS, 30_000);
  assert.equal(DEFAULT_COORDINATION_WORKSPACE_GIT_MAX_BYTES, 16 * 1024 * 1024);
  assert.deepEqual(DEFAULT_RECIPE_TIMEOUTS, {
    council: 10_000,
    mapReduce: 10_000,
    pairReview: 5_000,
    workflow: 15_000,
  });
  // Attention asks wait for an answer; the old turn-timeout name is an alias.
  assert.equal(DEFAULT_WEB_ATTENTION_TIMEOUT_MS, 0);
  assert.equal(DEFAULT_WEB_TURN_TIMEOUT_MS, DEFAULT_WEB_ATTENTION_TIMEOUT_MS);
  assert.equal(DEFAULT_WEB_PLUGIN_HOOK_TIMEOUT_MS, 15_000);
  assert.equal(DEFAULT_WEB_AUTH_ACCESS_TTL_SECONDS, 900);
  assert.equal(DEFAULT_WEB_AUTH_REFRESH_TTL_SECONDS, 604_800);
  assert.equal(DEFAULT_WEB_AUTH_MAX_SESSION_SECONDS, 2_592_000);
  assert.equal(DEFAULT_WEB_AUTH_MAX_FAILED_ATTEMPTS_PER_IP, 10);
  assert.equal(DEFAULT_WEB_AUTH_MAX_FAILED_ATTEMPTS_GLOBAL, 30);
  assert.equal(DEFAULT_WEB_AUTH_RATE_LIMIT_WINDOW_MS, 60_000);
  assert.equal(DEFAULT_WEB_AUTH_LOCKOUT_MS, 60_000);
  assert.equal(DEFAULT_PROCESS_KILL_GRACE_MS, 2000);
  assert.deepEqual(TIMEOUT_POLICY.git, {
    timeoutMs: 4000,
    maxBytes: 2 * 1024 * 1024,
    stderrMaxBytes: 64 * 1024,
  });
  assert.equal(TIMEOUT_POLICY.coordination.recipes, DEFAULT_RECIPE_TIMEOUTS);
});

test('git stderr cap default and override stay compatible', () => {
  assert.equal(stderrAppendBytes(0, 70_000), 65_536);
  assert.equal(stderrAppendBytes(65_536, 1), 0);
  assert.equal(stderrAppendBytes(0, 70_000, 1024), 1024);
  assert.equal(stderrAppendBytes(1024, 1, 1024), 0);
});
