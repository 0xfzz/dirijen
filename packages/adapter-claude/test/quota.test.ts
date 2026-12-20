/**
 * The no-turn quota read: `GET /api/oauth/usage` parsing and fetching.
 *
 * Utilization on this endpoint is a PERCENT (0–100) — unlike a turn's
 * `rate_limit_event`, where it is a 0–1 fraction. Both endpoint shapes the
 * CLI has carried (top-level window keys, `limits[]` rows) must land as the
 * same neutral windows.
 */

import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { claudeSpec } from '../src/claude.ts';
import { fetchClaudeQuota, quotaWindowsFromUsage } from '../src/claude-quota.ts';

const RESET = '2026-12-13T10:00:00.000Z';

test('classic shape: window keys become quota windows, percent as-is', () => {
  const windows = quotaWindowsFromUsage({
    five_hour: { utilization: 12.4, resets_at: RESET },
    seven_day: { utilization: 32, resets_at: RESET },
    seven_day_opus: { utilization: null, resets_at: null },
    extra_usage: { is_enabled: true, utilization: 50 },
  });
  assert.deepEqual(windows, [
    {
      status: 'allowed',
      limitType: 'five_hour',
      windowSeconds: 18_000,
      usedPercent: 12,
      resetsAt: Date.parse(RESET),
    },
    {
      status: 'allowed',
      limitType: 'seven_day',
      windowSeconds: 604_800,
      usedPercent: 32,
      resetsAt: Date.parse(RESET),
    },
  ]);
});

test('limits[] shape: labelled rows become quota windows', () => {
  const windows = quotaWindowsFromUsage({
    limits: [
      { kind: 'session', percent: 2, resets_at: RESET, is_active: true },
      { kind: 'weekly_all', percent: 35, resetsAt: 1_800_000_000 },
    ],
  });
  assert.deepEqual(windows, [
    {
      status: 'allowed',
      limitType: 'session',
      windowSeconds: 18_000,
      usedPercent: 2,
      resetsAt: Date.parse(RESET),
    },
    {
      status: 'allowed',
      limitType: 'weekly_all',
      windowSeconds: 604_800,
      usedPercent: 35,
      resetsAt: 1_800_000_000_000,
    },
  ]);
});

test('a rate-limit line without unified windows still reports its headline window', () => {
  // The wire spells the label `rateLimitType`; a payload with no percent is a
  // status-only reading, never a fabricated zero.
  const windows = claudeSpec.quota?.({
    type: 'rate_limit_event',
    rate_limit_info: { status: 'warning', rateLimitType: 'five_hour', resetsAt: 1_795_869_600 },
  });
  assert.deepEqual(windows, [
    { status: 'warning', limitType: 'five_hour', windowSeconds: 18_000, resetsAt: 1_795_869_600_000 },
  ]);

  // An entry carrying nothing at all is skipped, not reported as "allowed".
  const empty = claudeSpec.quota?.({
    type: 'rate_limit_event',
    rate_limit_info: { unifiedWindows: { five_hour: {} } },
  });
  assert.equal(empty, undefined);
});

test('fetchClaudeQuota sends the bearer token and maps the windows', async () => {
  const calls: Array<{ url: string; authorization?: string }> = [];
  const originalFetch = globalThis.fetch;
  const originalEnv = process.env['CLAUDE_CODE_OAUTH_TOKEN'];
  const fetchStub = Object.assign(
    async (url: string | URL | Request, init?: RequestInit) => {
      const authorization = new Headers(init?.headers).get('authorization');
      calls.push({
        url: String(url),
        ...(authorization === null ? {} : { authorization }),
      });
      return new Response(JSON.stringify({ five_hour: { utilization: 97, resets_at: RESET } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    },
    { preconnect: () => {} },
  );
  globalThis.fetch = fetchStub;
  process.env['CLAUDE_CODE_OAUTH_TOKEN'] = 'test-token';
  try {
    const windows = await fetchClaudeQuota({});
    assert.deepEqual(calls, [
      { url: 'https://api.anthropic.com/api/oauth/usage', authorization: 'Bearer test-token' },
    ]);
    assert.deepEqual(windows, [
      {
        status: 'warning',
        limitType: 'five_hour',
        windowSeconds: 18_000,
        usedPercent: 97,
        resetsAt: Date.parse(RESET),
      },
    ]);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalEnv === undefined) delete process.env['CLAUDE_CODE_OAUTH_TOKEN'];
    else process.env['CLAUDE_CODE_OAUTH_TOKEN'] = originalEnv;
  }
});

test('fetchClaudeQuota without a token reports nothing and never calls out', async () => {
  const originalFetch = globalThis.fetch;
  const originalEnv = process.env['CLAUDE_CODE_OAUTH_TOKEN'];
  const originalDir = process.env['CLAUDE_CONFIG_DIR'];
  let called = false;
  const refusingFetch = Object.assign(
    async () => {
      called = true;
      throw new Error('must not be called');
    },
    { preconnect: () => {} },
  );
  globalThis.fetch = refusingFetch;
  delete process.env['CLAUDE_CODE_OAUTH_TOKEN'];
  process.env['CLAUDE_CONFIG_DIR'] = '/nonexistent-dirijen-test-config';
  try {
    assert.deepEqual(await fetchClaudeQuota({}), []);
    assert.equal(called, false);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalEnv !== undefined) process.env['CLAUDE_CODE_OAUTH_TOKEN'] = originalEnv;
    if (originalDir === undefined) delete process.env['CLAUDE_CONFIG_DIR'];
    else process.env['CLAUDE_CONFIG_DIR'] = originalDir;
  }
});

test('an isolated config dir reads ITS credential file, not the shell token', async () => {
  // Multi-profile: the caller pinned CLAUDE_CONFIG_DIR to profile B while
  // the shell exports profile A's token. Profile B's file must win —
  // otherwise the panel silently reports the wrong account's allowance.
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-claude-quota-'));
  await writeFile(
    join(dir, '.credentials.json'),
    JSON.stringify({ claudeAiOauth: { accessToken: 'profile-token' } }),
  );
  const authorizations: Array<string | undefined> = [];
  const originalFetch = globalThis.fetch;
  const originalEnv = process.env['CLAUDE_CODE_OAUTH_TOKEN'];
  const fetchStub = Object.assign(
    async (_url: string | URL | Request, init?: RequestInit) => {
      authorizations.push(new Headers(init?.headers).get('authorization') ?? undefined);
      return new Response(JSON.stringify({ five_hour: { utilization: 10, resets_at: RESET } }), {
        status: 200,
      });
    },
    { preconnect: () => {} },
  );
  globalThis.fetch = fetchStub;
  process.env['CLAUDE_CODE_OAUTH_TOKEN'] = 'shell-token';
  try {
    const windows = await fetchClaudeQuota({ CLAUDE_CONFIG_DIR: dir });
    assert.deepEqual(authorizations, ['Bearer profile-token']);
    assert.equal(windows[0]?.usedPercent, 10);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalEnv === undefined) delete process.env['CLAUDE_CODE_OAUTH_TOKEN'];
    else process.env['CLAUDE_CODE_OAUTH_TOKEN'] = originalEnv;
    await rm(dir, { recursive: true, force: true });
  }
});

test('fetchClaudeQuota surfaces a non-OK endpoint answer as a thrown read', async () => {
  const originalFetch = globalThis.fetch;
  const unauthorizedFetch = Object.assign(async () => new Response('nope', { status: 401 }), {
    preconnect: () => {},
  });
  globalThis.fetch = unauthorizedFetch;
  try {
    await assert.rejects(fetchClaudeQuota({ CLAUDE_CODE_OAUTH_TOKEN: 'test-token' }), /answered 401/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
