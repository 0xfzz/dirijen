/**
 * Characterization tests for the Phase 4 web-server refactors:
 * shared HTTP/query helpers, recall-config ownership/migration, persisted-row
 * validation, and typed hook helpers for coordination/plugin events.
 */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { DirijenAdapterManifest } from '@dirijen/web-sdk';
import type { HookPayloadFor } from '@dirijen/web-sdk/server';
import * as v from 'valibot';
import { AuthStatePersistence } from '../src/server/auth/store.ts';
import { createClientState } from '../src/server/client-state.ts';
import { createAttachmentStore } from '../src/server/files/attachments.ts';
import { fileFailureToHttpError } from '../src/server/files/file-errors.ts';
import {
  adapterToggleResponse,
  toggleResult,
  validateHarnessSettings,
} from '../src/server/harnesses/manager/shared.ts';
import { createSqliteHarnessStore } from '../src/server/harnesses/store.ts';
import { HttpError } from '../src/server/http.ts';
import {
  API_COMPRESS_MIN_BYTES,
  binaryResponseHeaders,
  negotiateEncoding,
  STATIC_COMPRESS_MIN_BYTES,
  selectAcceptedEncoding,
  withVaryToken,
} from '../src/server/http-response.ts';
import { parseBoolQuery, parseBoolQueryDefault, parseOptionalBoolQuery } from '../src/server/query.ts';
import { recallConfigSchema as sessionRecallConfigSchema } from '../src/server/routes/session-schemas.ts';
import {
  compactRecallConfig,
  decodeStoredRecallConfigJson,
  normalizeRecallConfig,
  type RecallConfigInput,
  recallConfigSchema,
  recallTuningFromUnknown,
  sanitizeStoredRecallConfig,
} from '../src/server/state/recall-config.ts';
import { openWebDatabase } from '../src/server/state/sqlite-db.ts';
import { boot, post } from './helpers.ts';

test('shared HTTP response helpers cover negotiation, vary, binary headers, and file errors', () => {
  assert.equal(STATIC_COMPRESS_MIN_BYTES, 512);
  assert.equal(API_COMPRESS_MIN_BYTES, 1024);
  assert.equal(selectAcceptedEncoding(undefined), 'identity');
  assert.equal(selectAcceptedEncoding('gzip, br'), 'br');
  assert.equal(selectAcceptedEncoding('gzip'), 'gzip');

  assert.equal(
    negotiateEncoding('br, gzip', {
      size: 511,
      minBytes: STATIC_COMPRESS_MIN_BYTES,
      mime: 'text/css',
      requireCompressibleMime: true,
    }),
    'identity',
  );
  assert.equal(
    negotiateEncoding('br, gzip', {
      size: 512,
      minBytes: STATIC_COMPRESS_MIN_BYTES,
      mime: 'text/css',
      requireCompressibleMime: true,
    }),
    'br',
  );
  assert.equal(
    negotiateEncoding('br, gzip', {
      size: 2048,
      minBytes: STATIC_COMPRESS_MIN_BYTES,
      mime: 'image/png',
      requireCompressibleMime: true,
    }),
    'identity',
  );
  assert.equal(
    negotiateEncoding('gzip', { size: API_COMPRESS_MIN_BYTES, minBytes: API_COMPRESS_MIN_BYTES }),
    'gzip',
  );

  assert.equal(withVaryToken(null, 'Accept-Encoding'), 'Accept-Encoding');
  assert.equal(withVaryToken('Origin', 'Accept-Encoding'), 'Origin, Accept-Encoding');
  assert.equal(withVaryToken('Accept-Encoding', 'Accept-Encoding'), 'Accept-Encoding');
  assert.equal(withVaryToken('*', 'Accept-Encoding'), '*');

  assert.deepEqual(
    binaryResponseHeaders({
      contentType: 'image/webp',
      contentLength: 12,
      disposition: { type: 'inline', filename: 'a.webp' },
      cacheControl: 'private, max-age=31536000, immutable',
    }),
    {
      'content-type': 'image/webp',
      'content-length': '12',
      'x-content-type-options': 'nosniff',
      'content-disposition': 'inline; filename="a.webp"',
      'cache-control': 'private, max-age=31536000, immutable',
    },
  );

  const notFound = fileFailureToHttpError({ ok: false, code: 'not_found', message: 'missing' });
  assert.equal(notFound.status, 404);
  assert.equal(notFound.code, 'NOT_FOUND');
  assert.equal(notFound.message, 'missing');
  const tooLarge = fileFailureToHttpError({ ok: false, code: 'too_large', message: 'too big' });
  assert.equal(tooLarge.status, 413);
  assert.equal(tooLarge.code, 'TOO_LARGE');
});

test('shared query boolean parser accepts 0/1/true/false and rejects other spellings', () => {
  assert.equal(parseOptionalBoolQuery(undefined, 'flag'), undefined);
  assert.equal(parseOptionalBoolQuery('', 'flag'), undefined);
  assert.equal(parseOptionalBoolQuery('1', 'flag'), true);
  assert.equal(parseOptionalBoolQuery('true', 'flag'), true);
  assert.equal(parseOptionalBoolQuery('0', 'flag'), false);
  assert.equal(parseOptionalBoolQuery('false', 'flag'), false);
  assert.equal(parseBoolQuery(undefined, 'flag'), false);
  assert.equal(parseBoolQueryDefault(undefined, 'flag', true), true);
  assert.throws(
    () => parseOptionalBoolQuery('maybe', 'flag'),
    (error: unknown) =>
      error instanceof HttpError &&
      error.status === 400 &&
      error.code === 'INVALID_QUERY' &&
      error.message.includes("'flag'"),
  );
});

test('recall config has one schema/normalizer for HTTP, sidecar, and prompt overrides', () => {
  const routeBody: RecallConfigInput = {
    scope: 'repo',
    maxSessions: 20,
    maxTokens: 50,
    minScore: 0.25,
    timeoutMs: 1500,
    redact: true,
    include: { adapterIds: ['demo'], sessionIds: ['s1'] },
    exclude: { sessionIds: ['s2'] },
  };
  const parsed = v.safeParse(recallConfigSchema, routeBody);
  assert.equal(parsed.success, true);
  assert.equal(sessionRecallConfigSchema, recallConfigSchema, 'route schema re-exports the single owner');

  const normalized = normalizeRecallConfig(compactRecallConfig(routeBody));
  assert.deepEqual(normalized, {
    scope: 'repo',
    maxSessions: 10,
    maxTokens: 120,
    minScore: 0.25,
    timeoutMs: 1500,
    redact: true,
    include: { adapterIds: ['demo'], sessionIds: ['s1'] },
    exclude: { sessionIds: ['s2'] },
  });

  assert.deepEqual(
    sanitizeStoredRecallConfig({ scope: 'bad', maxSessions: 0, maxTokens: 50, redact: 'yes' }),
    {
      maxSessions: 1,
      maxTokens: 120,
    },
  );
  assert.deepEqual(sanitizeStoredRecallConfig(routeBody), {
    scope: 'repo',
    maxSessions: 20,
    maxTokens: 120,
    minScore: 0.25,
    timeoutMs: 1500,
    redact: true,
    include: { adapterIds: ['demo'], sessionIds: ['s1'] },
    exclude: { sessionIds: ['s2'] },
  });

  const decoded = decodeStoredRecallConfigJson('{"scope":"all","maxTokens":900}');
  assert.equal(decoded.ok, true);
  assert.deepEqual(decoded.ok ? decoded.value : undefined, { scope: 'all', maxTokens: 900 });
  assert.equal(decodeStoredRecallConfigJson('{').ok, false);

  assert.equal(recallTuningFromUnknown('off'), undefined);
  assert.deepEqual(recallTuningFromUnknown({ scope: 'all', maxSessions: 0, maxTokens: 50, extra: 1 }), {
    scope: 'all',
    maxTokens: 50,
  });
});

test('recall config migrates from the legacy sidecar into web_settings and survives restart', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-web-recall-config-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(
    join(dir, 'recall-config.json'),
    JSON.stringify({
      scope: 'repo',
      maxSessions: 3,
      maxTokens: 500,
      minScore: 0.3,
      timeoutMs: 2500,
      redact: true,
      include: { adapterIds: ['demo'] },
    }),
  );

  const first = await createClientState(dir);
  assert.deepEqual(first.getRecallConfig(), {
    scope: 'repo',
    maxSessions: 3,
    maxTokens: 500,
    minScore: 0.3,
    timeoutMs: 2500,
    redact: true,
    include: { adapterIds: ['demo'] },
  });

  await first.setRecallConfig({ scope: 'all', maxSessions: 20, maxTokens: 60 });
  await first.close();

  const db = await openWebDatabase(dir);
  try {
    const row = db.db.prepare("SELECT value_json FROM web_settings WHERE key = 'recall_config'").get() as
      | { value_json: string }
      | undefined;
    assert.ok(row, 'migration persisted recall config into web_settings');
    assert.deepEqual(JSON.parse(row.value_json), { scope: 'all', maxSessions: 10, maxTokens: 120 });
  } finally {
    await db.close();
  }

  const reopened = await createClientState(dir);
  try {
    assert.deepEqual(reopened.getRecallConfig(), { scope: 'all', maxSessions: 10, maxTokens: 120 });
  } finally {
    await reopened.close();
  }

  // Corrupt DB JSON is rejected and falls back to the legacy sidecar (migrating again).
  const corruptDb = await openWebDatabase(dir);
  try {
    corruptDb.db.prepare("UPDATE web_settings SET value_json = '{' WHERE key = 'recall_config'").run();
  } finally {
    await corruptDb.close();
  }
  const recovered = await createClientState(dir);
  try {
    assert.equal(recovered.getRecallConfig().scope, 'repo');
  } finally {
    await recovered.close();
  }
});

test('persisted web rows reject malformed harness, auth, plugin, and attachment rows without crashing', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-web-rows-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const webDb = await openWebDatabase(dir);
  try {
    webDb.db.exec(`
      INSERT INTO adapter_harnesses (id, enabled, priority, settings_json, package_spec, last_error, updated_at)
      VALUES
        ('good', 1, 2, '{"a":1}', NULL, NULL, 5),
        ('bad-json', 1, 3, '{bad', NULL, NULL, 6),
        ('bad-row', 2, 4, '{}', NULL, NULL, 7);
    `);
    const harnessStore = createSqliteHarnessStore(webDb.db);
    assert.equal(harnessStore.load('good')?.settings['a'], 1);
    assert.equal(harnessStore.load('bad-json')?.enabled, true);
    assert.deepEqual(harnessStore.load('bad-json')?.settings, {});
    assert.equal(harnessStore.load('bad-row'), undefined, 'malformed harness row skipped');
    assert.deepEqual(
      harnessStore.all().map((row) => row.id),
      ['bad-json', 'good'],
    );

    const secret = 's'.repeat(32);
    webDb.db.prepare('INSERT INTO auth_config (id, jwt_secret, updated_at) VALUES (1, ?, ?)').run(secret, 1);
    webDb.db
      .prepare(
        `INSERT INTO auth_families (
          id, transport, current_token_hash, previous_token_hashes_json,
          created_at, absolute_expires_at, expires_at, last_used_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run('fam_good', 'cookie', 'hash-current', '["hash-old", 42]', 1, 10, 5, 2);
    webDb.db
      .prepare(
        `INSERT INTO auth_families (
          id, transport, current_token_hash, previous_token_hashes_json,
          created_at, absolute_expires_at, expires_at, last_used_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run('fam_bad_transport', 'carrier-pigeon', 'hash', '[]', 1, 10, 5, 2);
    webDb.db
      .prepare(
        `INSERT INTO auth_families (
          id, transport, current_token_hash, previous_token_hashes_json,
          created_at, absolute_expires_at, expires_at, last_used_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run('fam_bad_json', 'json', 'hash', '{', 1, 10, 5, 2);
    const auth = new AuthStatePersistence(undefined, webDb);
    const loaded = await auth.loadOrInit();
    assert.equal(loaded.jwtSecret, secret);
    assert.deepEqual(
      loaded.families.map((family) => family.id),
      ['fam_good', 'fam_bad_json'],
    );
    assert.deepEqual(loaded.families[0]?.previousTokenHashes, ['hash-old']);
    assert.deepEqual(loaded.families[1]?.previousTokenHashes, []);

    webDb.db
      .prepare(
        `INSERT INTO attachments (id, name, media_type, size, file_path, created_at)
         VALUES ('att_bad', 'x', 'text/plain', 'not-a-number', '/workspace/x', 1)`,
      )
      .run();
  } finally {
    await webDb.close();
  }

  const webDb2 = await openWebDatabase(dir);
  try {
    const attachments = await createAttachmentStore(dir, webDb2);
    await assert.rejects(
      () => attachments.read('att_bad'),
      (error: unknown) => error instanceof HttpError && error.status === 404,
    );
    await attachments.dispose();
  } finally {
    await webDb2.close();
  }
});

test('harness manager shared validation and toggle envelope keep one contract', () => {
  const manifest: DirijenAdapterManifest = {
    id: 'h1',
    displayName: 'H1',
    contractVersion: 2,
    entry: './index.mjs',
    settingsSchema: {
      type: 'object',
      required: ['name'],
      properties: { name: { type: 'string' }, count: { type: 'number' } },
    },
  };
  assert.deepEqual(validateHarnessSettings(manifest, { name: 'ok' }), { name: 'ok' });
  assert.throws(
    () => validateHarnessSettings(manifest, {}),
    (error: unknown) => error instanceof HttpError && error.status === 400 && error.code === 'INVALID_BODY',
  );
  assert.deepEqual(validateHarnessSettings(null, { sanity: true }), { sanity: true });

  const snapshot = { id: 'h1' } as never;
  assert.deepEqual(toggleResult(snapshot), {
    result: snapshot,
    afterPayload: { adapter: snapshot, restartRequired: false },
  });
  assert.deepEqual(adapterToggleResponse(toggleResult(snapshot).afterPayload), {
    adapter: snapshot,
    restartRequired: false,
  });
});

test('residual coordination hooks use typed helpers and preserve veto reasons', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-web-coord-hooks-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const b = await boot();
  t.after(() => b.dispose());

  const offReason = b.server.plugins.hooks.use<HookPayloadFor<'coord.beforeRunCreate'>>(
    'coord.beforeRunCreate',
    async (payload) => ({
      ...payload,
      cancel: true,
      reason: 'blocked run',
    }),
  );
  const vetoWithReason = await b.call('/api/coordination/runs', post({ cwd: dir }));
  assert.equal(vetoWithReason.status, 403);
  assert.equal(vetoWithReason.body.error.message, 'blocked run');
  offReason();

  const offNoReason = b.server.plugins.hooks.use<HookPayloadFor<'coord.beforeRunCreate'>>(
    'coord.beforeRunCreate',
    async (payload) => ({
      ...payload,
      cancel: true,
    }),
  );
  const vetoWithoutReason = await b.call('/api/coordination/runs', post({ cwd: dir }));
  assert.equal(vetoWithoutReason.status, 403);
  assert.equal(
    vetoWithoutReason.body.error.message,
    'run creation rejected by hook',
    'omitted hook reason falls through to the coordination fallback',
  );
  offNoReason();
});

test('plugin events.onPublish uses typed before helper for rewrite/veto and logs throws', async (t) => {
  const pluginsRoot = await mkdtemp(join(tmpdir(), 'dirijen-web-plugin-events-'));
  const stateDir = await mkdtemp(join(tmpdir(), 'dirijen-web-plugin-events-state-'));
  t.after(async () => {
    await rm(pluginsRoot, { recursive: true, force: true });
    await rm(stateDir, { recursive: true, force: true });
  });
  const pluginDir = join(pluginsRoot, 'events-hook');
  await mkdir(join(pluginDir, 'dist'), { recursive: true });
  await writeFile(
    join(pluginDir, 'dirijen.plugin.json'),
    JSON.stringify({
      id: 'events-hook',
      displayName: 'Events Hook',
      apiVersion: '*',
      layer: 'user',
      server: './dist/server.mjs',
      capabilities: ['hooks:core', 'events:publish'],
    }),
  );
  await writeFile(
    join(pluginDir, 'dist', 'server.mjs'),
    `export function onStart(ctx) {
  ctx.hooks.use('events.onPublish', async (payload) => {
    const event = payload.event ?? {};
    if (event.type === 'veto.me') return { ...payload, cancel: true, reason: 'nope' };
    if (event.type === 'boom.me') throw new Error('event hook boom');
    return { ...payload, event: { ...event, type: 'rewritten.me', data: { ...(event.data ?? {}), hooked: true } } };
  });
  setTimeout(() => {
    ctx.events.publish('veto.me', { n: 0 });
    ctx.events.publish('rewrite.me', { n: 1 });
    ctx.events.publish('boom.me', { n: 2 });
  }, 200);
}
`,
  );

  const b = await boot({
    stateDir,
    pluginSources: [{ type: 'workspace', dir: pluginsRoot }],
  });
  t.after(() => b.dispose());

  const received: Array<{ type: string; pluginId: string; data: unknown }> = [];
  const unsubscribe = b.server.plugins.events.subscribe((event) =>
    received.push({ type: event.type, pluginId: event.pluginId, data: event.data }),
  );
  t.after(() => unsubscribe());

  for (let i = 0; i < 100 && received.length === 0; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  await new Promise((resolve) => setTimeout(resolve, 60));

  assert.deepEqual(received, [
    { type: 'rewritten.me', pluginId: 'events-hook', data: { n: 1, hooked: true } },
  ]);

  const logs = await b.call<{ entries: Array<{ message: string }> }>('/api/logs?limit=100');
  assert.ok(
    logs.body.entries.some((entry) =>
      entry.message.includes("plugin 'events-hook' events.onPublish hook threw"),
    ),
    'non-veto hook errors are still logged',
  );
});

test('routes use the shared query boolean parser with consistent INVALID_QUERY errors', async (t) => {
  const b = await boot();
  t.after(() => b.dispose());

  const badRefresh = await b.call<{ error: { code: string } }>('/api/adapters/demo/models?refresh=maybe');
  assert.equal(badRefresh.status, 400);
  assert.equal(badRefresh.body.error.code, 'INVALID_QUERY');

  const badSafeMode = await b.call<{ error: { code: string } }>('/api/plugins/bootstrap?safeMode=maybe');
  assert.equal(badSafeMode.status, 400);
  assert.equal(badSafeMode.body.error.code, 'INVALID_QUERY');

  const badPending = await b.call<{ error: { code: string } }>('/api/attention?pending=maybe');
  assert.equal(badPending.status, 400);
  assert.equal(badPending.body.error.code, 'INVALID_QUERY');

  const recallPut = await b.call<{ maxSessions: number; maxTokens: number; scope: string }>(
    '/api/recall/config',
    {
      method: 'PUT',
      body: JSON.stringify({ scope: 'all', maxSessions: 20, maxTokens: 50 }),
    },
  );
  assert.equal(recallPut.status, 200);
  assert.deepEqual(recallPut.body, { scope: 'all', maxSessions: 10, maxTokens: 120 });
});
