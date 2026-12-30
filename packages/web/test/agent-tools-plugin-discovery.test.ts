import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { isRecord } from '@dirijen/protocol';
import { createServerHookPipeline } from '@dirijen/web-sdk/server';
import { createDisabledAuthService } from '../src/server/auth.ts';
import { LogBuffer } from '../src/server/log-buffer.ts';
import { createPluginManager, type PluginManager } from '../src/server/plugins/manager.ts';
import { openWebDatabase } from '../src/server/state/sqlite-db.ts';

const FIXTURE_DIR = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'agent-tools-device-plugin');

async function createFixtureManager(t: {
  after(fn: () => Promise<void> | void): void;
}): Promise<PluginManager> {
  const root = await mkdtemp(join(tmpdir(), 'dirijen-agent-tools-discovery-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const db = await openWebDatabase(join(root, 'state'));
  const logBuffer = new LogBuffer();
  const hooks = createServerHookPipeline();
  const manager = await createPluginManager({
    db: db.db,
    dirijen: {} as never,
    clientState: {} as never,
    auth: createDisabledAuthService(),
    logBuffer,
    version: '0.1.0',
    startedAt: Date.now(),
    cwd: '/workspace',
    defaultAttentionTimeoutMs: 5000,
    sources: [{ type: 'workspace', dir: FIXTURE_DIR }],
    hooks,
  });
  t.after(async () => {
    await manager.manager.shutdown();
    await db.close();
  });
  return manager;
}

function grantPluginTools(
  manager: PluginManager,
  sessionId: string,
  pluginId: string,
  tools: readonly string[] | undefined,
  mode: 'read-write' | 'read-only' = 'read-write',
): void {
  const all = manager.agentTools.snapshotPlugin(pluginId)?.tools.map((tool) => tool.name) ?? [];
  manager.agentToolDispatcher.grantStore.stageTurn(sessionId, [{ pluginId, tools: tools ?? all, mode }]);
}

test('guides list active plugins with tools and expose per-plugin guide/schemas without naming the plugin', async (t) => {
  const manager = await createFixtureManager(t);
  const dispatcher = manager.agentToolDispatcher;

  const listed = await dispatcher.guide({});
  assert.equal(listed.ok, true);
  assert.ok('plugins' in listed);
  if (!listed.ok || !('plugins' in listed)) return;
  const summary = listed.plugins.find((plugin) => plugin.id === 'example-home-camera');
  assert.ok(summary, 'fixture plugin is discoverable from the guide index');
  assert.equal(summary.displayName, 'Example Home Camera');
  assert.match(summary.description ?? '', /Synthetic home-camera/);
  assert.match(summary.summary ?? '', /status\/pause\/resume/);
  assert.deepEqual(summary.toolNames, ['pause', 'resume', 'status']);
  assert.deepEqual(summary.stateScopes, ['global', 'workspace', 'session']);
  assert.equal(summary.readOnly, false);
  assert.equal(summary.destructive, true);
  assert.equal(summary.hasGuide, true);

  const detail = await dispatcher.guide({ plugin: 'example-home-camera' });
  assert.equal(detail.ok, true);
  assert.ok('plugin' in detail);
  if (!detail.ok || !('plugin' in detail)) return;
  const plugin = detail.plugin;
  assert.match(plugin.guide ?? '', /# Example Home Camera/);
  assert.equal(plugin.guideMetadata?.title, 'Example Home Camera Guide');
  assert.deepEqual(
    plugin.tools.map((tool) => tool.name),
    ['pause', 'resume', 'status'],
  );
  const status = plugin.tools.find((tool) => tool.name === 'status');
  assert.equal(status?.readOnly, true);
  assert.equal(status?.id, 'example-home-camera.status');
  const pause = plugin.tools.find((tool) => tool.name === 'pause');
  assert.equal(pause?.readOnly, false);
  assert.equal(pause?.timeoutMs, 5000);
  const minutes = pause?.inputSchema.properties?.['minutes'];
  assert.ok(minutes);
  assert.equal(minutes.type, 'integer');
  assert.equal(minutes.minimum, 1);
  assert.equal(minutes.maximum, 1440);
  assert.deepEqual(
    plugin.settings.map((setting) => setting.name),
    ['deviceName'],
    'guide lists settings metadata, never values',
  );
  assert.equal(plugin.settings[0]?.title, 'Device name');
});

test('an agent selects example-home-camera from guides and executes status/pause/resume over scoped state', async (t) => {
  const manager = await createFixtureManager(t);
  const dispatcher = manager.agentToolDispatcher;
  grantPluginTools(manager, 'ses_demo_1', 'example-home-camera', undefined);
  grantPluginTools(manager, 'ses_demo_2', 'example-home-camera', undefined);

  // Self-discovery: no plugin hint in the request; pick the plugin from guide({}).
  const listed = await dispatcher.guide({});
  if (!listed.ok || !('plugins' in listed)) {
    assert.fail('guide list should succeed');
  }
  const discovered = listed.plugins.find((plugin) => plugin.toolNames.includes('pause'));
  assert.ok(discovered, 'agent can find a plugin by desired tool capability');
  assert.equal(discovered.id, 'example-home-camera');

  const paused = await dispatcher.execute({
    plugin: discovered.id,
    tool: 'pause',
    args: { minutes: 60 },
    sessionId: 'ses_demo_1',
    workspaceId: 'ws_demo',
    cwd: '/workspace',
  });
  assert.equal(paused.ok, true, paused.ok ? '' : paused.error.message);
  if (!paused.ok) return;
  assert.ok(isRecord(paused.result));
  assert.equal(paused.result['state'], 'paused');
  assert.equal(paused.result['minutes'], 60);
  assert.equal(paused.result['sessionActionCount'], 1);
  const pausedUntil = paused.result['pausedUntil'];
  assert.equal(typeof pausedUntil, 'number');
  assert.ok(typeof pausedUntil === 'number' && pausedUntil > Date.now());
  assert.equal(paused.canonicalId, 'example-home-camera.pause');
  assert.match(paused.callId, /^atool_/);

  // plugin_kv holds the global pausedUntil and session-scoped action metadata.
  const scopedDb = manager.scopedDb('example-home-camera');
  assert.equal(scopedDb.get('pausedUntil', 'global'), pausedUntil);
  assert.equal(scopedDb.get('actionCount', 'session:ses_demo_1'), 1);
  assert.equal(scopedDb.get('lastTool', 'session:ses_demo_1'), 'pause');
  assert.equal(scopedDb.get('actionCount', 'session:ses_demo_2'), undefined);

  // Bare unique tool name resolves without naming the plugin explicitly.
  const status = await dispatcher.execute({
    tool: 'status',
    sessionId: 'ses_demo_1',
    workspaceId: 'ws_demo',
    cwd: '/workspace',
  });
  assert.equal(status.ok, true, status.ok ? '' : status.error.message);
  if (!status.ok) return;
  assert.ok(isRecord(status.result));
  assert.equal(status.result['state'], 'paused');
  assert.equal(status.result['pausedUntil'], pausedUntil);
  const statusSession = status.result['session'];
  assert.ok(isRecord(statusSession));
  assert.equal(statusSession['actionCount'], 1);
  assert.equal(statusSession['lastTool'], 'pause');
  assert.equal(status.canonicalId, 'example-home-camera.status');

  // Session state is isolated per session while the global scope is shared.
  const otherSession = await dispatcher.execute({
    plugin: 'example-home-camera',
    tool: 'status',
    sessionId: 'ses_demo_2',
    cwd: '/workspace',
  });
  assert.equal(otherSession.ok, true);
  if (!otherSession.ok) return;
  assert.ok(isRecord(otherSession.result));
  assert.equal(otherSession.result['state'], 'paused');
  const otherSessionInfo = otherSession.result['session'];
  assert.ok(isRecord(otherSessionInfo));
  assert.equal(otherSessionInfo['actionCount'], 0);
  assert.equal(otherSessionInfo['lastTool'], null);

  // Schema validation rejects out-of-range / wrong-typed args before the handler runs.
  const invalid = await dispatcher.execute({
    plugin: 'example-home-camera',
    tool: 'pause',
    args: { minutes: 2000 },
    sessionId: 'ses_demo_1',
    cwd: '/workspace',
  });
  assert.equal(invalid.ok, false);
  if (invalid.ok) return;
  assert.equal(invalid.error.code, 'INVALID_ARGS');
  assert.match(invalid.error.message, /at most 1440/);
  assert.equal(scopedDb.get('pausedUntil', 'global'), pausedUntil, 'invalid call did not mutate state');

  const wrongType = await dispatcher.execute({
    plugin: 'example-home-camera',
    tool: 'pause',
    args: { minutes: 'soon' },
    sessionId: 'ses_demo_1',
    cwd: '/workspace',
  });
  assert.equal(wrongType.ok, false);
  if (wrongType.ok) return;
  assert.equal(wrongType.error.code, 'INVALID_ARGS');

  // Canonical shorthand invokes resume and persists the cleared state.
  const resumed = await dispatcher.execute({
    tool: 'example-home-camera.resume',
    sessionId: 'ses_demo_1',
    workspaceId: 'ws_demo',
    cwd: '/workspace',
  });
  assert.equal(resumed.ok, true, resumed.ok ? '' : resumed.error.message);
  if (!resumed.ok) return;
  assert.ok(isRecord(resumed.result));
  assert.equal(resumed.result['state'], 'active');
  assert.equal(resumed.result['previouslyPausedUntil'], pausedUntil);
  assert.equal(resumed.result['sessionActionCount'], 2);
  assert.equal(scopedDb.get('pausedUntil', 'global'), undefined);
  assert.equal(scopedDb.get('lastTool', 'session:ses_demo_1'), 'resume');
});

test('guide and execute reject unknown, inactive, and non-capability plugins with structured errors', async (t) => {
  const manager = await createFixtureManager(t);
  const dispatcher = manager.agentToolDispatcher;
  grantPluginTools(manager, 'ses_demo', 'example-home-camera', undefined);

  const unknownGuide = await dispatcher.guide({ plugin: 'missing-plugin' });
  assert.equal(unknownGuide.ok, false);
  if (unknownGuide.ok) return;
  assert.equal(unknownGuide.error.code, 'PLUGIN_NOT_FOUND');

  const unknownExecute = await dispatcher.execute({
    plugin: 'missing-plugin',
    tool: 'status',
    sessionId: 'ses_demo',
  });
  assert.equal(unknownExecute.ok, false);
  if (unknownExecute.ok) return;
  assert.equal(unknownExecute.error.code, 'PLUGIN_NOT_FOUND');

  const mismatch = await dispatcher.execute({
    plugin: 'example-home-camera',
    tool: 'other-plugin.status',
    sessionId: 'ses_demo',
  });
  assert.equal(mismatch.ok, false);
  if (mismatch.ok) return;
  assert.equal(mismatch.error.code, 'AMBIGUOUS_TOOL');

  await manager.manager.disable('example-home-camera');

  const inactiveGuide = await dispatcher.guide({ plugin: 'example-home-camera' });
  assert.equal(inactiveGuide.ok, false);
  if (inactiveGuide.ok) return;
  assert.equal(inactiveGuide.error.code, 'PLUGIN_INACTIVE');

  const listWhileDisabled = await dispatcher.guide({});
  assert.equal(listWhileDisabled.ok, true);
  assert.ok('plugins' in listWhileDisabled);
  if (listWhileDisabled.ok && 'plugins' in listWhileDisabled) {
    assert.equal(
      listWhileDisabled.plugins.some((plugin) => plugin.id === 'example-home-camera'),
      false,
    );
  }

  const inactiveExecute = await dispatcher.execute({
    plugin: 'example-home-camera',
    tool: 'status',
    sessionId: 'ses_demo',
  });
  assert.equal(inactiveExecute.ok, false);
  if (inactiveExecute.ok) return;
  assert.equal(inactiveExecute.error.code, 'PLUGIN_INACTIVE');

  await manager.manager.enable('example-home-camera');
  const evicted = await dispatcher.execute({
    plugin: 'example-home-camera',
    tool: 'status',
    sessionId: 'ses_demo',
    cwd: '/workspace',
  });
  assert.equal(evicted.ok, false);
  if (!evicted.ok) assert.equal(evicted.error.code, 'PLUGIN_NOT_MENTIONED');
  grantPluginTools(manager, 'ses_demo', 'example-home-camera', undefined);
  const activeAgain = await dispatcher.execute({
    plugin: 'example-home-camera',
    tool: 'status',
    sessionId: 'ses_demo',
    cwd: '/workspace',
  });
  assert.equal(activeAgain.ok, true, activeAgain.ok ? '' : activeAgain.error.message);
});

test('session-scoped plugin_guide and plugin_execute fail closed without a mention grant and honor narrowed grants', async (t) => {
  const manager = await createFixtureManager(t);
  const dispatcher = manager.agentToolDispatcher;

  const unmentionedGuide = await dispatcher.guide({
    plugin: 'example-home-camera',
    sessionId: 'ses_unmentioned',
  });
  assert.equal(unmentionedGuide.ok, false);
  if (!unmentionedGuide.ok) {
    assert.equal(unmentionedGuide.error.code, 'PLUGIN_NOT_MENTIONED');
    assert.match(unmentionedGuide.error.nextStep ?? '', /plugin/i);
  }
  const unmentionedList = await dispatcher.guide({ sessionId: 'ses_unmentioned' });
  assert.equal(unmentionedList.ok, true);
  if (unmentionedList.ok && 'plugins' in unmentionedList) {
    assert.deepEqual(unmentionedList.plugins, []);
  }
  const unmentionedExec = await dispatcher.execute({
    plugin: 'example-home-camera',
    tool: 'status',
    sessionId: 'ses_unmentioned',
    cwd: '/workspace',
  });
  assert.equal(unmentionedExec.ok, false);
  if (!unmentionedExec.ok) {
    assert.equal(unmentionedExec.error.code, 'PLUGIN_NOT_MENTIONED');
    assert.match(unmentionedExec.error.nextStep ?? '', /Do not call unmentioned plugin tools/);
  }

  // Narrowed tool grant: only `status` mentioned.
  grantPluginTools(manager, 'ses_narrow', 'example-home-camera', ['status']);
  const guideList = await dispatcher.guide({ sessionId: 'ses_narrow' });
  assert.equal(guideList.ok, true);
  if (guideList.ok && 'plugins' in guideList) {
    assert.deepEqual(
      guideList.plugins.map((plugin) => plugin.id),
      ['example-home-camera'],
    );
    assert.deepEqual(guideList.plugins[0]?.toolNames, ['status']);
  }
  const detail = await dispatcher.guide({ plugin: 'example-home-camera', sessionId: 'ses_narrow' });
  assert.equal(detail.ok, true);
  if (detail.ok && 'plugin' in detail) {
    assert.deepEqual(
      detail.plugin.tools.map((tool) => tool.name),
      ['status'],
    );
  }
  const blockedPause = await dispatcher.execute({
    plugin: 'example-home-camera',
    tool: 'pause',
    args: { minutes: 5 },
    sessionId: 'ses_narrow',
    cwd: '/workspace',
  });
  assert.equal(blockedPause.ok, false);
  if (!blockedPause.ok) {
    assert.equal(blockedPause.error.code, 'PLUGIN_TOOL_NOT_AUTHORIZED');
    assert.match(blockedPause.error.nextStep ?? '', /Only call tools explicitly granted/);
  }
  const allowedStatus = await dispatcher.execute({
    plugin: 'example-home-camera',
    tool: 'status',
    sessionId: 'ses_narrow',
    cwd: '/workspace',
  });
  assert.equal(allowedStatus.ok, true, allowedStatus.ok ? '' : allowedStatus.error.message);

  // Read-only mention mode blocks mutating tools even when granted.
  grantPluginTools(manager, 'ses_readonly', 'example-home-camera', ['pause', 'status'], 'read-only');
  const readonlyPause = await dispatcher.execute({
    plugin: 'example-home-camera',
    tool: 'pause',
    args: { minutes: 5 },
    sessionId: 'ses_readonly',
    cwd: '/workspace',
  });
  assert.equal(readonlyPause.ok, false);
  if (!readonlyPause.ok) assert.equal(readonlyPause.error.code, 'PLUGIN_TOOL_NOT_AUTHORIZED');
  const readonlyStatus = await dispatcher.execute({
    plugin: 'example-home-camera',
    tool: 'status',
    sessionId: 'ses_readonly',
    cwd: '/workspace',
  });
  assert.equal(readonlyStatus.ok, true, readonlyStatus.ok ? '' : readonlyStatus.error.message);
});
