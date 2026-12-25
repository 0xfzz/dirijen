/**
 * The no-turn quota read: `GET /api/oauth/usage` parsing and fetching.
 *
 * Utilization on this endpoint is a PERCENT (0–100) — unlike a turn's
 * `rate_limit_event`, where it is a 0–1 fraction. Both endpoint shapes the
 * CLI has carried (top-level window keys, `limits[]` rows) must land as the
 * same neutral windows.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createCtx } from '@dirijen/platform';
import type { AdapterCtx, FetchInit, FetchLike, FetchResponse } from '@dirijen/protocol/adapter';
import { claudeSpec } from '../src/claude.ts';
import { fetchClaudeQuota, quotaWindowsFromUsage } from '../src/claude-quota.ts';

const RESET = '2026-12-13T10:00:00.000Z';

function jsonResponse(payload: unknown, status = 200): FetchResponse {
  const body = JSON.stringify(payload);
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? 'OK' : 'Error',
    text: async () => body,
    json: async () => payload,
    arrayBuffer: async () => new TextEncoder().encode(body).buffer,
  };
}

function fakeCtx(
  opts: {
    env?: Record<string, string>;
    homeDir?: string;
    files?: Record<string, string>;
    fetchImpl?: FetchLike;
  } = {},
): AdapterCtx {
  const { fetch: _hostFetch, ...base } = createCtx({ quiet: true, env: opts.env ?? {} });
  const files = opts.files ?? {};
  return {
    ...base,
    env: () => opts.env ?? {},
    homeDir: () => opts.homeDir ?? '/fake/home',
    fs: {
      ...base.fs,
      readFile: async (path: string, encoding?: string) => {
        const raw = files[path];
        if (raw === undefined) {
          throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' });
        }
        return encoding === undefined ? new TextEncoder().encode(raw) : raw;
      },
    } as AdapterCtx['fs'],
    ...(opts.fetchImpl === undefined ? {} : { fetch: opts.fetchImpl }),
  };
}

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

test('fetchClaudeQuota sends the ctx bearer token through injected fetch and maps the windows', async () => {
  const calls: Array<{ url: string; authorization?: string; signal?: AbortSignal }> = [];
  const ctx = fakeCtx({
    env: { CLAUDE_CODE_OAUTH_TOKEN: 'test-token' },
    fetchImpl: async (url: string | URL, init?: FetchInit) => {
      const authorization = new Headers(init?.headers).get('authorization');
      calls.push({
        url: String(url),
        ...(authorization === null ? {} : { authorization }),
        ...(init?.signal === undefined ? {} : { signal: init.signal }),
      });
      return jsonResponse({ five_hour: { utilization: 97, resets_at: RESET } });
    },
  });

  const windows = await fetchClaudeQuota({}, ctx);
  assert.deepEqual(
    calls.map(({ url, authorization }) => ({ url, authorization })),
    [{ url: 'https://api.anthropic.com/api/oauth/usage', authorization: 'Bearer test-token' }],
  );
  assert.ok(calls[0]?.signal, 'default request carries an abort timeout signal');
  assert.deepEqual(windows, [
    {
      status: 'warning',
      limitType: 'five_hour',
      windowSeconds: 18_000,
      usedPercent: 97,
      resetsAt: Date.parse(RESET),
    },
  ]);
});

test('fetchClaudeQuota supports a configurable endpoint, timeout, and fetchImpl option', async () => {
  const calls: Array<{ url: string; signal?: AbortSignal }> = [];
  const ctx = fakeCtx({ env: { CLAUDE_CODE_OAUTH_TOKEN: 'test-token' } });
  const windows = await fetchClaudeQuota({}, ctx, {
    endpoint: 'https://proxy.example.com/usage',
    timeoutMs: 0,
    fetchImpl: async (url: string | URL, init?: FetchInit) => {
      calls.push({ url: String(url), ...(init?.signal === undefined ? {} : { signal: init.signal }) });
      return jsonResponse({ limits: [{ kind: 'session', percent: 10, resets_at: RESET }] });
    },
  });
  assert.deepEqual(calls, [{ url: 'https://proxy.example.com/usage' }]);
  assert.equal(windows[0]?.usedPercent, 10);

  const controller = new AbortController();
  const signalCalls: Array<AbortSignal | undefined> = [];
  await fetchClaudeQuota({}, ctx, {
    signal: controller.signal,
    fetchImpl: async (_url: string | URL, init?: FetchInit) => {
      signalCalls.push(init?.signal);
      return jsonResponse({ limits: [{ kind: 'session', percent: 15, resets_at: RESET }] });
    },
  });
  assert.deepEqual(signalCalls, [controller.signal]);
});

test('fetchClaudeQuota without a token reports nothing and never calls out', async () => {
  let called = false;
  const ctx = fakeCtx({
    env: {},
    fetchImpl: async () => {
      called = true;
      throw new Error('must not be called');
    },
  });
  assert.deepEqual(await fetchClaudeQuota({}, ctx), []);
  assert.equal(called, false);
});

test('an isolated config dir reads ITS credential file through ctx.fs, not the ctx token', async () => {
  // Multi-profile: the caller pinned CLAUDE_CONFIG_DIR to profile B while
  // the ctx exports profile A's token. Profile B's file must win —
  // otherwise the panel silently reports the wrong account's allowance.
  const authorizations: Array<string | undefined> = [];
  const ctx = fakeCtx({
    env: { CLAUDE_CODE_OAUTH_TOKEN: 'shell-token' },
    files: {
      '/isolated/.credentials.json': JSON.stringify({
        claudeAiOauth: { accessToken: 'profile-token' },
      }),
    },
    fetchImpl: async (_url: string | URL, init?: FetchInit) => {
      authorizations.push(new Headers(init?.headers).get('authorization') ?? undefined);
      return jsonResponse({ five_hour: { utilization: 10, resets_at: RESET } });
    },
  });

  const windows = await fetchClaudeQuota({ CLAUDE_CONFIG_DIR: '/isolated' }, ctx);
  assert.deepEqual(authorizations, ['Bearer profile-token']);
  assert.equal(windows[0]?.usedPercent, 10);
});

test('default home config dir credential lookup uses ctx.homeDir and ctx.fs', async () => {
  const authorizations: Array<string | undefined> = [];
  const ctx = fakeCtx({
    homeDir: '/home/u',
    env: {},
    files: {
      '/home/u/.claude/.credentials.json': JSON.stringify({
        claudeAiOauth: { accessToken: 'home-token' },
      }),
    },
    fetchImpl: async (_url: string | URL, init?: FetchInit) => {
      authorizations.push(new Headers(init?.headers).get('authorization') ?? undefined);
      return jsonResponse({ five_hour: { utilization: 20, resets_at: RESET } });
    },
  });

  const windows = await fetchClaudeQuota({}, ctx);
  assert.deepEqual(authorizations, ['Bearer home-token']);
  assert.equal(windows[0]?.usedPercent, 20);
});

test('fetchClaudeQuota surfaces a non-OK endpoint answer as a thrown read', async () => {
  const ctx = fakeCtx({
    env: { CLAUDE_CODE_OAUTH_TOKEN: 'test-token' },
    fetchImpl: async () => jsonResponse({ error: 'nope' }, 401),
  });
  await assert.rejects(fetchClaudeQuota({}, ctx), /answered 401/);
});

test('fetchClaudeQuota requires an injected fetch instead of using the global one', async () => {
  const ctx = fakeCtx({ env: { CLAUDE_CODE_OAUTH_TOKEN: 'test-token' } });
  await assert.rejects(fetchClaudeQuota({}, ctx), /requires an injected fetch/);
});
