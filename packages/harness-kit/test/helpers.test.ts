import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createCtx } from '@dirijen/platform';
import { AdapterInvalidError } from '@dirijen/protocol/adapter';
import {
  attentionFor,
  capabilitiesFor,
  classifyFailureMessage,
  classifyResumeError,
  createCoreCliRunner,
  discoverCommandsFromSources,
  epochMillis,
  extractTextBlocks,
  formatQuestionsDetail,
  get,
  isRecord,
  mcpStatusesFromRecord,
  normalizeMcpStatus,
  num,
  obj,
  pageNewestFirst,
  probeWith,
  quotaStatus,
  quotaStatusForPercent,
  readJsonConfig,
  resolveHomeDir,
  sanitizeMcpTarget,
  str,
  stripJsonc,
  truncateSessionTitle,
  uniqueModels,
  validateSpec,
} from '../src/index.ts';

test('get, str, num, obj, isRecord read nested JSON safely', () => {
  const sample = { a: [{ b: 'hi', n: 3 }], empty: '', badNum: Number.NaN };
  assert.equal(str(get(sample, 'a', 0, 'b')), 'hi');
  assert.equal(str(get(sample, 'empty')), undefined);
  assert.equal(num(get(sample, 'a', 0, 'n')), 3);
  assert.equal(num(get(sample, 'badNum')), undefined);
  assert.equal(get(sample, 'missing', 0), undefined);
  assert.equal(isRecord(sample), true);
  assert.equal(isRecord([]), false);
  assert.deepEqual(obj({ x: 1 }), { x: 1 });
  assert.equal(obj(null), undefined);
});

test('helpers handle home dir, text blocks, titles, failure classes, quotas, and questions', () => {
  assert.equal(resolveHomeDir({ HOME: '/env/home' }, '/fallback/home'), '/env/home');
  assert.equal(resolveHomeDir({}, '/injected/home'), '/injected/home');
  assert.equal(
    extractTextBlocks([
      { type: 'tool_result', content: 'ignored' },
      { type: 'text', text: 'first' },
      { type: 'text', text: 'second' },
    ]),
    'first\nsecond',
  );
  assert.equal(truncateSessionTitle('  hello \n  world  '), 'hello world');
  assert.equal(truncateSessionTitle('abcdef', 5), 'ab...');
  assert.equal(classifyFailureMessage('429 too many requests'), 'rate_limit');
  assert.equal(classifyResumeError('session not found')?.code, 'ADAPTER_FAILED');
  assert.equal(classifyResumeError('unrelated timeout'), null);
  assert.equal(epochMillis('2026-12-13T10:00:00.000Z'), Date.parse('2026-12-13T10:00:00.000Z'));
  assert.equal(epochMillis(1_800_000_000), 1_800_000_000_000);
  assert.equal(quotaStatus('warning'), 'warning');
  assert.equal(quotaStatusForPercent(90), 'warning');
  assert.equal(
    formatQuestionsDetail([{ id: 'q1', prompt: 'Pick?', options: [{ id: 'a', label: 'A' }] }]),
    'Pick?\n  - A',
  );
});

test('uniqueModels and pageNewestFirst normalize models and transcript pages', () => {
  assert.deepEqual(uniqueModels([{ id: 'a' }, { id: 'a', name: 'dup' }, { id: 'b' }]), [
    { id: 'a' },
    { id: 'b' },
  ]);
  const msgs = Array.from({ length: 5 }, (_, i) => ({
    id: `m${i}`,
    sessionId: 's',
    seq: i,
    at: i,
    role: 'user' as const,
    blocks: [{ type: 'text' as const, text: String(i) }],
  }));
  const page = pageNewestFirst(msgs, undefined, 2);
  assert.equal(page.messages.length, 2);
  assert.equal(page.nextCursor, '3');
});

test('capabilitiesFor, attentionFor, and validateSpec enforce adapter rules', () => {
  const caps = capabilitiesFor({ capabilities: { mcp: true, fork: true } }, { selectModel: false });
  assert.equal(caps.mcp, false);
  assert.equal(caps.fork, false);
  assert.equal(attentionFor(undefined).structured, false);
  assert.throws(() => validateSpec({ id: 'BadId' }), AdapterInvalidError);
});

test('mcp helpers normalize statuses, strip JSONC, sanitize targets, and discover commands', async () => {
  assert.equal(normalizeMcpStatus('ready'), 'connected');
  assert.equal(
    sanitizeMcpTarget({ url: 'https://user:pass@mcp.example.com:8443/sse?token=secret#frag' }),
    'https://mcp.example.com:8443',
  );
  const statuses = mcpStatusesFromRecord(
    { gdrive: { command: 'npx', args: ['-y', '@example/mcp'], env: { SECRET: '1' } } },
    { source: 'config', scope: 'user' },
  );
  assert.equal(statuses[0]?.target, 'npx @example/mcp');
  const parsed = JSON.parse(stripJsonc('{"a": 1, /* c */ }'));
  assert.equal(parsed.a, 1);

  const dir = await mkdtemp(join(tmpdir(), 'dirijen-utils-'));
  try {
    await mkdir(join(dir, 'skills', 'demo'), { recursive: true });
    await writeFile(join(dir, 'skills', 'demo', 'SKILL.md'), '---\ndescription: Demo skill\n---\n');
    const cmds = await discoverCommandsFromSources([{ dir: join(dir, 'skills'), kind: 'skills' }]);
    assert.deepEqual(cmds, [{ name: 'demo', description: 'Demo skill' }]);
    await writeFile(join(dir, 'cfg.jsonc'), '{"ok": true,}');
    assert.deepEqual(await readJsonConfig(join(dir, 'cfg.jsonc'), { allowJsonc: true }), { ok: true });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('probeWith and createCoreCliRunner honour injected AdapterCtx', async () => {
  const base = createCtx({ quiet: true, env: { TEST_TOKEN: 'secret-1' } });
  const ctx = { ...base, which: async () => '/usr/bin/node' };
  const result = await probeWith(
    ctx,
    { binary: 'node', auth: { kind: 'env', name: 'TEST_TOKEN' } },
    { allowed: ['api-key'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
  )();
  assert.equal(result.installed, true);

  const runner = createCoreCliRunner(createCtx({ quiet: true }));
  const ac = new AbortController();
  const pending = runner('node', ['-e', 'setTimeout(() => {}, 5000)'], {
    signal: ac.signal,
    timeoutMs: 5000,
  });
  setTimeout(() => ac.abort(new Error('cancelled-by-test')), 30);
  await assert.rejects(pending, /cancelled-by-test/);
});
