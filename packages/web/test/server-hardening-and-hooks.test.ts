import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import type { Message } from '@dirijen/protocol';
import * as v from 'valibot';
import { readGitBlob } from '../src/server/git/git-panel.ts';
import type { PluginSource } from '../src/server/plugins/discovery.ts';
import { createPluginEventBus } from '../src/server/plugins/events.ts';
import { createPaneEventBus } from '../src/server/state/pane-events.ts';
import { toMarkdown } from '../src/server/transcript-markdown.ts';
import { demoSpec } from './fixtures/spec.ts';
import { boot, createTestSession, post } from './helpers.ts';

const execFileAsync = promisify(execFile);

test('expanded ServerHookPipeline hooks fire and enforce cancellation on sessions, drafts, attachments, policy, fs, worktrees, and plugins', async (t) => {
  const pluginsRoot = await mkdtemp(join(tmpdir(), 'dirijen-hooks2-root-'));
  const workDir = await mkdtemp(join(tmpdir(), 'dirijen-hooks2-work-'));
  const observed: string[] = [];

  t.after(async () => {
    await rm(pluginsRoot, { recursive: true, force: true });
    await rm(workDir, { recursive: true, force: true });
  });

  const pluginDir = join(pluginsRoot, 'audit-hooks');
  await mkdir(join(pluginDir, 'dist'), { recursive: true });
  await writeFile(
    join(pluginDir, 'dirijen.plugin.json'),
    JSON.stringify({
      id: 'audit-hooks',
      displayName: 'Audit Hooks',
      apiVersion: '*',
      layer: 'user',
      server: './dist/server.mjs',
      capabilities: ['hooks:core', 'db:own-tables'],
    }),
  );
  await writeFile(
    join(pluginDir, 'dist/server.mjs'),
    `
export function onStart(ctx) {
  const record = (name, extra) => {
    const list = ctx.scopedDb.get('events') ?? [];
    list.push({ name, ...(extra ?? {}) });
    ctx.scopedDb.set('events', list);
  };
  ctx.hooks.use('session.beforeUpdate', async (p, next) => {
    record('session.beforeUpdate:' + p.action);
    if (p.action === 'rename' && p.title === 'ForbiddenTitle') return { cancel: true, reason: 'blocked title' };
    return next(p);
  });
  ctx.hooks.use('session.afterUpdate', async (p, next) => {
    record('session.afterUpdate:' + p.action);
    return next(p);
  });
  ctx.hooks.use('session.beforeAction', async (p, next) => {
    record('session.beforeAction:' + p.action);
    if (p.action === 'shell' && p.command.includes('rm -rf')) return { cancel: true, reason: 'dangerous shell' };
    return next(p);
  });
  ctx.hooks.use('session.afterAction', async (p, next) => {
    record('session.afterAction:' + p.action);
    return next(p);
  });
  ctx.hooks.use('session.beforeDraftSave', async (p, next) => {
    record('session.beforeDraftSave');
    return next({ ...p, text: p.text + '!' });
  });
  ctx.hooks.use('session.afterDraftSave', async (p, next) => {
    record('session.afterDraftSave');
    return next(p);
  });
  ctx.hooks.use('session.beforeDraftDelete', async (p, next) => {
    record('session.beforeDraftDelete');
    return next(p);
  });
  ctx.hooks.use('session.afterDraftDelete', async (p, next) => {
    record('session.afterDraftDelete');
    return next(p);
  });
  ctx.hooks.use('attachment.beforeUpload', async (p, next) => {
    record('attachment.beforeUpload');
    return next(p);
  });
  ctx.hooks.use('attachment.afterUpload', async (p, next) => {
    record('attachment.afterUpload');
    return next(p);
  });
  ctx.hooks.use('attachment.beforeDelete', async (p, next) => {
    record('attachment.beforeDelete');
    return next(p);
  });
  ctx.hooks.use('attachment.afterDelete', async (p, next) => {
    record('attachment.afterDelete');
    return next(p);
  });
  ctx.hooks.use('policy.beforeUpdate', async (p, next) => {
    record('policy.beforeUpdate');
    return next(p);
  });
  ctx.hooks.use('policy.afterUpdate', async (p, next) => {
    record('policy.afterUpdate');
    return next(p);
  });
  ctx.hooks.use('fs.beforeCreateDir', async (p, next) => {
    record('fs.beforeCreateDir');
    return next(p);
  });
  ctx.hooks.use('fs.afterCreateDir', async (p, next) => {
    record('fs.afterCreateDir');
    return next(p);
  });
  ctx.hooks.use('plugin.beforeReorder', async (p, next) => {
    record('plugin.beforeReorder');
    return next(p);
  });
  ctx.hooks.use('plugin.afterReorder', async (p, next) => {
    record('plugin.afterReorder');
    return next(p);
  });
}
`,
  );

  const booted = await boot({
    wrappers: { adapters: [], adapterSpecs: [] },
    spec: demoSpec({ fast: true, noPermission: true }),
    pluginSources: [{ type: 'workspace', dir: pluginsRoot } satisfies PluginSource],
  });
  t.after(() => booted.dispose());

  const ses = await createTestSession(booted, { adapterId: 'demo', cwd: workDir });
  const sid = ses.body.id;

  // Rename veto & success
  const blockedRename = await booted.call(`/api/sessions/${sid}/rename`, post({ title: 'ForbiddenTitle' }));
  assert.equal(blockedRename.status, 400);
  const okRename = await booted.call(`/api/sessions/${sid}/rename`, post({ title: 'Allowed' }));
  assert.equal(okRename.status, 200);

  // Shell veto
  const blockedShell = await booted.call(`/api/sessions/${sid}/shell`, post({ command: 'rm -rf /' }));
  assert.equal(blockedShell.status, 403);

  // Draft save/delete hooks
  const savedDraft = await booted.call<{ text: string }>(`/api/sessions/${sid}/draft`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text: 'hello' }),
  });
  assert.equal(savedDraft.status, 200);
  assert.equal(savedDraft.body.text, 'hello!');
  const delDraft = await booted.fetch(`/api/sessions/${sid}/draft`, { method: 'DELETE' });
  assert.equal(delDraft.status, 204);

  // Attachment upload/delete hooks
  const uploaded = await booted.call<{ id: string }>('/api/attachments?name=note.txt', {
    method: 'POST',
    headers: { 'content-type': 'text/plain' },
    body: 'abc',
  });
  assert.equal(uploaded.status, 201);
  const delAtt = await booted.fetch(`/api/attachments/${uploaded.body.id}`, { method: 'DELETE' });
  assert.equal(delAtt.status, 204);

  // Policy update hooks
  const pol = await booted.call('/api/policy', post([{ match: { tool: 'Read' }, action: 'allow_once' }]));
  assert.equal(pol.status, 204);

  // fs.beforeCreateDir / afterCreateDir
  const mkdirRes = await booted.call('/api/fs/dirs', post({ parent: workDir, name: 'sub' }));
  assert.equal(mkdirRes.status, 201);

  // plugin.beforeReorder / afterReorder
  const reordered = await booted.call('/api/plugins/reorder', post({ order: ['audit-hooks'] }));
  assert.equal(reordered.status, 200);

  const { createPluginScopedDb } = await import('../src/server/plugins/scoped-db.ts');
  const { openWebDatabase } = await import('../src/server/state/sqlite-db.ts');
  const webDb = await openWebDatabase(booted.stateDir);
  t.after(() => webDb.close());
  const events =
    createPluginScopedDb(webDb.db, 'audit-hooks').get(
      'events',
      undefined,
      v.array(v.object({ name: v.string() })),
    ) ?? [];
  observed.push(...events.map((e) => e.name));

  for (const expected of [
    'session.beforeUpdate:rename',
    'session.afterUpdate:rename',
    'session.beforeAction:shell',
    'session.beforeDraftSave',
    'session.afterDraftSave',
    'session.beforeDraftDelete',
    'session.afterDraftDelete',
    'attachment.beforeUpload',
    'attachment.afterUpload',
    'attachment.beforeDelete',
    'attachment.afterDelete',
    'policy.beforeUpdate',
    'policy.afterUpdate',
    'fs.beforeCreateDir',
    'fs.afterCreateDir',
    'plugin.beforeReorder',
    'plugin.afterReorder',
  ]) {
    assert.ok(observed.includes(expected), `expected hook '${expected}' in ${JSON.stringify(observed)}`);
  }
});

test('INVALID_QUERY, PANE_NOT_FOUND, and plugin:<id> LogSource filtering behave consistently', async (t) => {
  const b = await boot();
  t.after(() => b.dispose());

  // LogSource accepts plugin:<id> and rejects bad sources with INVALID_QUERY
  const pluginLogs = await b.call<{ entries: unknown[]; lastId: number }>(
    '/api/logs?source=plugin:my-plugin',
  );
  assert.equal(pluginLogs.status, 200);
  assert.deepEqual(pluginLogs.body.entries, []);

  const badLogSource = await b.call<{ error: { code: string } }>('/api/logs?source=bogus');
  assert.equal(badLogSource.status, 400);
  assert.equal(badLogSource.body.error.code, 'INVALID_QUERY');

  const badLogLevel = await b.call<{ error: { code: string } }>('/api/logs?level=bogus');
  assert.equal(badLogLevel.status, 400);
  assert.equal(badLogLevel.body.error.code, 'INVALID_QUERY');

  const badAttentionKind = await b.call<{ error: { code: string } }>('/api/attention?kind=bogus');
  assert.equal(badAttentionKind.status, 400);
  assert.equal(badAttentionKind.body.error.code, 'INVALID_QUERY');

  const missingCwd = await b.call<{ error: { code: string } }>('/api/fs/files');
  assert.equal(missingCwd.status, 400);
  assert.equal(missingCwd.body.error.code, 'INVALID_QUERY');

  const badSessionsBool = await b.call<{ error: { code: string } }>('/api/sessions?archived=maybe');
  assert.equal(badSessionsBool.status, 400);
  assert.equal(badSessionsBool.body.error.code, 'INVALID_QUERY');

  // Missing panes emit PANE_NOT_FOUND
  const missingPane = await b.call<{ error: { code: string } }>('/api/panes/pane_missing');
  assert.equal(missingPane.status, 404);
  assert.equal(missingPane.body.error.code, 'PANE_NOT_FOUND');

  const deleteMissingPane = await b.call<{ error: { code: string } }>('/api/panes/pane_missing', {
    method: 'DELETE',
  });
  assert.equal(deleteMissingPane.status, 404);
  assert.equal(deleteMissingPane.body.error.code, 'PANE_NOT_FOUND');
});

test('readGitBlob rejects symlinks inside repo via O_NOFOLLOW', async (t) => {
  const repoDir = await mkdtemp(join(tmpdir(), 'dirijen-git-symlink-'));
  const secretFile = join(tmpdir(), `dirijen-git-secret-${Date.now()}.txt`);
  t.after(async () => {
    await rm(repoDir, { recursive: true, force: true });
    await rm(secretFile, { force: true });
  });

  await execFileAsync('git', ['init', repoDir]);
  await writeFile(secretFile, 'secret-content', 'utf8');
  // Create a symlink inside repo pointing outside, plus a symlink pointing inside
  await symlink(secretFile, join(repoDir, 'outside-link.txt'));
  await writeFile(join(repoDir, 'real.txt'), 'real-content', 'utf8');
  await symlink(join(repoDir, 'real.txt'), join(repoDir, 'inside-link.txt'));

  const outOutside = await readGitBlob(repoDir, 'new', 'outside-link.txt', {
    sessionId: 's1',
    mode: 'uncommitted',
  });
  assert.equal(outOutside.state, 'error');
  if (outOutside.state === 'error') {
    assert.equal(outOutside.code, 'unsafe-path');
  }

  // Even an in-repo symlink leaf is rejected by O_NOFOLLOW
  const outInside = await readGitBlob(repoDir, 'new', 'inside-link.txt', {
    sessionId: 's1',
    mode: 'uncommitted',
  });
  assert.equal(outInside.state, 'error');
  if (outInside.state === 'error') {
    assert.equal(outInside.code, 'unsafe-path');
  }
});

test('createPaneEventBus and createPluginEventBus are isolated per instance', () => {
  const paneBusA = createPaneEventBus();
  const paneBusB = createPaneEventBus();
  const seenA: string[] = [];
  const seenB: string[] = [];
  paneBusA.subscribe((e) => seenA.push(e.paneId));
  paneBusB.subscribe((e) => seenB.push(e.paneId));
  paneBusA.publish({ type: 'pane.deleted', paneId: 'pane_1' });
  assert.deepEqual(seenA, ['pane_1']);
  assert.deepEqual(seenB, []);

  const pluginBusA = createPluginEventBus();
  const pluginBusB = createPluginEventBus();
  const pSeenA: string[] = [];
  const pSeenB: string[] = [];
  pluginBusA.subscribe((e) => pSeenA.push(e.type));
  pluginBusB.subscribe((e) => pSeenB.push(e.type));
  pluginBusA.publishSettingsUpdated('p1', { ok: true });
  assert.deepEqual(pSeenA, ['plugin.settingsUpdated']);
  assert.deepEqual(pSeenB, []);
});

test('toMarkdown renders usage blocks as key: value pairs, undefined fields omitted', () => {
  const messages = [
    {
      role: 'assistant',
      blocks: [
        { type: 'text', text: 'hi' },
        { type: 'usage', inputTokens: 120, outputTokens: 30, cachedInputTokens: undefined },
      ],
    },
  ] as unknown as readonly Message[];
  const md = toMarkdown(messages);
  assert.match(md, /_usage: inputTokens: 120 · outputTokens: 30_/);
  assert.doesNotMatch(md, /cachedInputTokens/);
  assert.doesNotMatch(md, /"usage"/, 'not a raw JSON dump of the block shape');
});

test('toMarkdown falls back safely on unknown block types without throwing', () => {
  const messages = [
    {
      role: 'assistant',
      blocks: [{ type: 'custom_plugin_block', value: 123 } as unknown as Message['blocks'][number]],
    },
  ] as unknown as readonly Message[];
  const md = toMarkdown(messages);
  assert.match(md, /## assistant/);
  assert.match(md, /custom_plugin_block/);
});

test('build.mjs uses BundlerPort without importing esbuild directly', async () => {
  const source = await readFile(new URL('../build.mjs', import.meta.url), 'utf8');
  assert.equal(source.includes("import('esbuild')"), false);
  assert.equal(source.includes('createDefaultBundler'), true);
});
