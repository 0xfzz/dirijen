import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { createCtx } from '@dirijen/platform';
import {
  classifyFailureMessage,
  createCoreCliRunner,
  epochMillis,
  extractTextBlocks,
  formatQuestionsDetail,
  probeWith,
  quotaStatus,
  quotaStatusForPercent,
  readJsonConfig,
  resolveHomeDir,
  stageJsonFile,
  truncateSessionTitle,
} from '../src/index.ts';

test('resolveHomeDir prefers env HOME / USERPROFILE then injected homeDir', () => {
  assert.equal(resolveHomeDir({ HOME: '/env/home' }, '/fallback/home'), '/env/home');
  assert.equal(resolveHomeDir({ HOME: '  ', USERPROFILE: '/win/home' }, '/fallback'), '/win/home');
  assert.equal(resolveHomeDir({}, '/injected/home'), '/injected/home');
  assert.ok(resolveHomeDir({}) !== '');
});

test('extractTextBlocks extracts plain strings and text content block arrays', () => {
  assert.equal(extractTextBlocks('plain text'), 'plain text');
  assert.equal(extractTextBlocks(''), undefined);
  assert.equal(
    extractTextBlocks([
      { type: 'tool_result', content: 'ignored' },
      { type: 'text', text: 'first' },
      { type: 'text', text: 'second' },
    ]),
    'first\nsecond',
  );
  assert.equal(extractTextBlocks([{ type: 'image', data: 'abc' }]), undefined);
});

test('truncateSessionTitle collapses whitespace and adds ellipsis past maxLen', () => {
  assert.equal(truncateSessionTitle('  hello \n  world  '), 'hello world');
  assert.equal(truncateSessionTitle('   '), undefined);
  assert.equal(truncateSessionTitle('a'.repeat(85)), `${'a'.repeat(77)}...`);
  assert.equal(truncateSessionTitle('abcdef', 5), 'ab...');
});

test('classifyFailureMessage categorizes rate limits, usage limits, auth, and transport errors', () => {
  assert.equal(classifyFailureMessage('429 too many requests'), 'rate_limit');
  assert.equal(classifyFailureMessage('usage limit reached'), 'usage_limit');
  assert.equal(classifyFailureMessage('401 unauthorized API key'), 'auth');
  assert.equal(classifyFailureMessage('ECONNRESET transport error'), 'transport_error');
  assert.equal(classifyFailureMessage('unexpected model error'), 'provider_error');
  assert.equal(classifyFailureMessage(undefined), 'provider_error');
});

test('formatQuestionsDetail formats questions and indented options', () => {
  const detail = formatQuestionsDetail([
    {
      id: 'q1',
      prompt: 'Pick DB?',
      options: [
        { id: 'pg', label: 'PostgreSQL' },
        { id: 'sqlite', label: 'SQLite' },
      ],
    },
    { id: 'q2', prompt: 'Reason?' },
  ]);
  assert.equal(detail, 'Pick DB?\n  - PostgreSQL\n  - SQLite\nReason?');
});

test('probeWith and stageJsonFile route env, homeDir, tmpDir, pid, and randomId through AdapterCtx', async () => {
  const written: Array<{ path: string; data: string }> = [];
  const base = createCtx({ quiet: true, env: { TEST_TOKEN: 'secret-1' } });
  const ctx = {
    ...base,
    homeDir: () => '/fake/home',
    tmpDir: () => '/fake/tmp',
    randomId: () => 'uuid-1234',
    process: { ...base.process, pid: 777 },
    which: async () => '/usr/bin/node',
    fs: {
      ...base.fs,
      exists: async (p: string) => p === join('/fake/home', '.tool', 'auth.json'),
      write: async (path: string, data: string) => {
        written.push({ path, data });
      },
    },
  };

  const envProbe = probeWith(
    ctx,
    { binary: 'node', auth: { kind: 'env', name: 'TEST_TOKEN' } },
    { allowed: ['api-key'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
  );
  const envResult = await envProbe();
  assert.equal(envResult.installed, true);
  if (envResult.installed) {
    assert.deepEqual(envResult.auth, {
      state: 'authenticated',
      mode: 'api-key',
      provider: 'env:TEST_TOKEN',
    });
  }

  const fileProbe = probeWith(
    ctx,
    { binary: 'node', auth: { kind: 'file', path: '~/.tool/auth.json' } },
    { allowed: ['oauth-personal'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
  );
  const fileResult = await fileProbe();
  assert.equal(fileResult.installed, true);
  if (fileResult.installed) {
    assert.deepEqual(fileResult.auth, { state: 'authenticated', mode: 'oauth-personal' });
  }

  const stagedPath = await stageJsonFile(ctx, { ok: true }, 'mcp');
  assert.equal(stagedPath, join('/fake/tmp', 'dirijen-mcp-777-uuid-1234.json'));
  assert.deepEqual(written, [{ path: stagedPath, data: '{"ok":true}' }]);
});

test('readJsonConfig reads through injected AdapterCtx fs without touching host disk', async () => {
  const base = createCtx({ quiet: true });
  const ctx = {
    ...base,
    fs: {
      ...base.fs,
      read: async (path: string) =>
        path === '/virtual/config.jsonc'
          ? '{\n // comment\n "a": 1,\n}'
          : Promise.reject(new Error('ENOENT')),
    },
  };
  assert.deepEqual(await readJsonConfig('/virtual/config.jsonc', { allowJsonc: true, ctx }), { a: 1 });
  assert.equal(await readJsonConfig('/virtual/missing.json', { ctx }), undefined);
});

test('epochMillis reads ISO strings and epoch seconds or milliseconds alike', () => {
  assert.equal(epochMillis('2026-12-13T10:00:00.000Z'), Date.parse('2026-12-13T10:00:00.000Z'));
  assert.equal(epochMillis(1_800_000_000), 1_800_000_000_000);
  assert.equal(epochMillis(1_800_000_000_000), 1_800_000_000_000);
  assert.equal(epochMillis(0), undefined);
  assert.equal(epochMillis(-5), undefined);
  assert.equal(epochMillis('not a date'), undefined);
  assert.equal(epochMillis(undefined), undefined);
});

test('quota status helpers validate provider statuses and imply one from a percent', () => {
  assert.equal(quotaStatus('warning'), 'warning');
  assert.equal(quotaStatus('rejected'), 'rejected');
  assert.equal(quotaStatus('paused'), undefined);
  assert.equal(quotaStatus(undefined), undefined);
  assert.equal(quotaStatusForPercent(undefined), 'allowed');
  assert.equal(quotaStatusForPercent(89), 'allowed');
  assert.equal(quotaStatusForPercent(90), 'warning');
  assert.equal(quotaStatusForPercent(99), 'warning');
  assert.equal(quotaStatusForPercent(100), 'rejected');
});

test('createCoreCliRunner honours AbortSignal cancellation', async () => {
  const runner = createCoreCliRunner(createCtx({ quiet: true }));
  const ac = new AbortController();
  const pending = runner('node', ['-e', 'setTimeout(() => {}, 5000)'], {
    signal: ac.signal,
    timeoutMs: 5000,
  });
  setTimeout(() => ac.abort(new Error('cancelled-by-test')), 30);
  await assert.rejects(pending, /cancelled-by-test/);
});
