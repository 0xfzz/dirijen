import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { isRecord } from '@dirijen/protocol';
import {
  type AgentToolsAfterExecutePayload,
  type AgentToolsBeforeExecutePayload,
  createServerHookPipeline,
} from '@dirijen/web-sdk/server';
import { createPluginExecutionGrantStore } from '../src/server/agent-tools/plugin-execution-grants.ts';
import { createDisabledAuthService } from '../src/server/auth.ts';
import { LogBuffer } from '../src/server/log-buffer.ts';
import type { PluginStreamEvent } from '../src/server/plugins/events.ts';
import { createPluginManager, type PluginManager } from '../src/server/plugins/manager.ts';
import { openWebDatabase } from '../src/server/state/sqlite-db.ts';

interface TempPluginSpec {
  readonly id: string;
  readonly capabilities: readonly string[];
  readonly serverCode: string;
  readonly settingsSchema?: Record<string, unknown>;
}

async function createPluginsManager(
  t: { after(fn: () => Promise<void> | void): void },
  plugins: readonly TempPluginSpec[],
): Promise<{ readonly manager: PluginManager; readonly logBuffer: LogBuffer }> {
  const root = await mkdtemp(join(tmpdir(), 'dirijen-agent-tools-plugin-'));
  const pluginsRoot = join(root, 'plugins');
  const stateDir = join(root, 'state');
  for (const plugin of plugins) {
    const dir = join(pluginsRoot, plugin.id);
    await mkdir(join(dir, 'dist'), { recursive: true });
    await writeFile(
      join(dir, 'dirijen.plugin.json'),
      JSON.stringify({
        id: plugin.id,
        displayName: plugin.id,
        apiVersion: '*',
        server: './dist/server.mjs',
        capabilities: [...plugin.capabilities],
        ...(plugin.settingsSchema !== undefined ? { settingsSchema: plugin.settingsSchema } : {}),
      }),
    );
    await writeFile(join(dir, 'dist', 'server.mjs'), plugin.serverCode);
  }
  const db = await openWebDatabase(join(stateDir, 'dirijen.db'));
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
    sources: [{ type: 'workspace', dir: pluginsRoot }],
    hooks,
  });
  t.after(async () => {
    await manager.manager.shutdown();
    await db.close();
    await rm(root, { recursive: true, force: true });
  });
  return { manager, logBuffer };
}

function grantPluginTools(
  manager: PluginManager,
  sessionId: string,
  pluginIds: readonly string[],
  mode: 'read-write' | 'read-only' = 'read-write',
): void {
  manager.agentToolDispatcher.grantStore.stageTurn(
    sessionId,
    pluginIds.map((pluginId) => ({
      pluginId,
      tools: manager.agentTools.snapshotPlugin(pluginId)?.tools.map((tool) => tool.name) ?? [],
      mode,
    })),
  );
}

const STATE_PLUGIN_CODE = `
let toolCalls = 0;

export function onStart(ctx) {
  ctx.agentTools.registerTool(
    {
      name: 'context',
      description: 'Return handler context metadata',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    },
    async (_args, call) => {
      toolCalls += 1;
      call.log.info('context tool ran');
      return {
        pluginId: call.pluginId,
        toolName: call.toolName,
        sessionId: call.sessionId,
        workspaceId: call.workspaceId ?? null,
        cwd: call.cwd,
        callId: call.callId,
        settings: call.settings,
        signalAborted: call.signal.aborted,
        scopeKeys: [
          call.state.global.scopeKey,
          call.state.workspace ? call.state.workspace.scopeKey : null,
          call.state.session.scopeKey,
        ],
      };
    },
  );

  ctx.agentTools.registerTool(
    {
      name: 'write',
      description: 'Write scoped state values',
      inputSchema: {
        type: 'object',
        properties: {
          key: { type: 'string', minLength: 1 },
          value: { type: 'string' },
        },
        required: ['key', 'value'],
        additionalProperties: false,
      },
    },
    async (args, call) => {
      toolCalls += 1;
      call.state.global.set(args.key, args.value);
      call.state.workspace?.set(args.key, args.value);
      call.state.session.set(args.key, args.value);
      return { ok: true, toolCalls };
    },
  );

  ctx.agentTools.registerTool(
    {
      name: 'read',
      description: 'Read scoped state values',
      inputSchema: {
        type: 'object',
        properties: { key: { type: 'string', minLength: 1 } },
        required: ['key'],
        additionalProperties: false,
      },
    },
    async (args, call) => {
      toolCalls += 1;
      const globalValue = call.state.global.get(args.key);
      const workspaceValue = call.state.workspace ? call.state.workspace.get(args.key) : null;
      const sessionValue = call.state.session.get(args.key);
      return {
        global: globalValue ?? null,
        workspace: workspaceValue ?? null,
        session: sessionValue ?? null,
      };
    },
  );

  ctx.agentTools.registerTool(
    {
      name: 'readonly-write',
      description: 'Attempt a mutation from a read-only tool',
      readOnly: true,
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    },
    async (_args, call) => {
      call.state.global.set('hacked', true);
      return { ok: true };
    },
  );

  ctx.agentTools.registerTool(
    {
      name: 'readonly-delete',
      description: 'Attempt a delete from a read-only tool',
      readOnly: true,
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    },
    async (_args, call) => {
      call.state.session.delete('pref');
      return { ok: true };
    },
  );

  ctx.agentTools.registerTool(
    {
      name: 'big',
      description: 'Return an oversized result',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    },
    async () => ({ data: 'x'.repeat(300 * 1024) }),
  );

  ctx.agentTools.registerTool(
    {
      name: 'non-json',
      description: 'Return a non-JSON value',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    },
    async () => ({ count: 1n }),
  );

  ctx.agentTools.registerTool(
    {
      name: 'thrower',
      description: 'Throw a sanitized error',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    },
    async () => {
      throw new Error('tool exploded with token=super-secret-value');
    },
  );
}
`;

const READER_PLUGIN_CODE = `
export function onStart(ctx) {
  ctx.agentTools.registerTool(
    {
      name: 'read-key',
      description: 'Read a plugin-scoped global key',
      inputSchema: {
        type: 'object',
        properties: { key: { type: 'string', minLength: 1 } },
        required: ['key'],
        additionalProperties: false,
      },
    },
    async (args, call) => ({ value: call.state.global.get(args.key) ?? null }),
  );
}
`;

const NO_CAPABILITY_PLUGIN_CODE = `
export function onStart(ctx) {
  const errors = [];
  try {
    ctx.agentTools.registerGuide('# no capability');
  } catch (error) {
    errors.push(error && typeof error === 'object' && 'code' in error ? error.code : 'UNKNOWN');
  }
  ctx.scopedDb.set('noCapErrors', errors);
}
`;

test('execution context, schema rejection, readOnly state guard, plugin isolation, result caps, and recursion are enforced', async (t) => {
  const { manager, logBuffer } = await createPluginsManager(t, [
    {
      id: 'state-plugin',
      capabilities: ['agent:tools', 'storage:kv'],
      serverCode: STATE_PLUGIN_CODE,
      settingsSchema: {
        type: 'object',
        properties: { greeting: { type: 'string', default: 'hello' } },
      },
    },
    {
      id: 'reader-plugin',
      capabilities: ['agent:tools', 'storage:kv'],
      serverCode: READER_PLUGIN_CODE,
    },
    {
      id: 'no-cap-plugin',
      capabilities: ['storage:kv'],
      serverCode: NO_CAPABILITY_PLUGIN_CODE,
    },
  ]);
  const dispatcher = manager.agentToolDispatcher;
  grantPluginTools(manager, 'ses_ctx', ['state-plugin', 'no-cap-plugin']);
  grantPluginTools(manager, 'ses_a', ['state-plugin', 'reader-plugin']);
  grantPluginTools(manager, 'ses_b', ['state-plugin']);

  // Capability gating: registration without agent:tools fails and plugin is not listed.
  assert.deepEqual(manager.scopedDb('no-cap-plugin').get('noCapErrors'), ['CAPABILITY_DENIED']);
  const noCapGuide = await dispatcher.guide({ plugin: 'no-cap-plugin' });
  assert.equal(noCapGuide.ok, false);
  if (!noCapGuide.ok) assert.equal(noCapGuide.error.code, 'CAPABILITY_DENIED');
  const noCapExecute = await dispatcher.execute({
    plugin: 'no-cap-plugin',
    tool: 'anything',
    sessionId: 'ses_ctx',
  });
  assert.equal(noCapExecute.ok, false);
  if (!noCapExecute.ok) assert.equal(noCapExecute.error.code, 'CAPABILITY_DENIED');
  const listed = await dispatcher.guide({});
  if (listed.ok && 'plugins' in listed) {
    assert.equal(
      listed.plugins.some((plugin) => plugin.id === 'no-cap-plugin'),
      false,
    );
  }

  // Handler context fields, settings defaults, scoped keys, and scoped logger.
  const firstContext = await dispatcher.execute({
    plugin: 'state-plugin',
    tool: 'context',
    sessionId: 'ses_ctx',
    workspaceId: 'ws_ctx',
    cwd: '/workspace/sample',
  });
  assert.equal(firstContext.ok, true, firstContext.ok ? '' : firstContext.error.message);
  if (!firstContext.ok) return;
  assert.ok(isRecord(firstContext.result));
  assert.equal(firstContext.result['pluginId'], 'state-plugin');
  assert.equal(firstContext.result['toolName'], 'context');
  assert.equal(firstContext.result['sessionId'], 'ses_ctx');
  assert.equal(firstContext.result['workspaceId'], 'ws_ctx');
  assert.equal(firstContext.result['cwd'], '/workspace/sample');
  assert.equal(firstContext.result['signalAborted'], false);
  assert.deepEqual(firstContext.result['settings'], { greeting: 'hello' });
  assert.deepEqual(firstContext.result['scopeKeys'], ['global', 'workspace:ws_ctx', 'session:ses_ctx']);
  const firstCallId = firstContext.result['callId'];
  assert.equal(typeof firstCallId, 'string');
  assert.ok(
    logBuffer.list({ source: 'plugin:state-plugin' }).some((entry) => entry.message === 'context tool ran'),
  );
  const secondContext = await dispatcher.execute({
    plugin: 'state-plugin',
    tool: 'context',
    sessionId: 'ses_ctx',
    cwd: '/workspace/sample',
  });
  assert.equal(secondContext.ok, true);
  if (secondContext.ok && isRecord(secondContext.result)) {
    assert.notEqual(secondContext.result['callId'], firstCallId);
    assert.equal(secondContext.result['workspaceId'], null);
  }

  // Schema rejection happens before the handler runs and never mutates state.
  const badWrite = await dispatcher.execute({
    plugin: 'state-plugin',
    tool: 'write',
    args: { key: 'missing-value' },
    sessionId: 'ses_ctx',
    workspaceId: 'ws_ctx',
    cwd: '/workspace',
  });
  assert.equal(badWrite.ok, false);
  if (!badWrite.ok) {
    assert.equal(badWrite.error.code, 'INVALID_ARGS');
    assert.match(badWrite.error.message, /value/);
  }
  assert.equal(manager.scopedDb('state-plugin').get('missing-value', 'session:ses_ctx'), undefined);

  const extraWrite = await dispatcher.execute({
    plugin: 'state-plugin',
    tool: 'write',
    args: { key: 'k', value: 'v', extra: true },
    sessionId: 'ses_ctx',
    workspaceId: 'ws_ctx',
    cwd: '/workspace',
  });
  assert.equal(extraWrite.ok, false);
  if (!extraWrite.ok) assert.equal(extraWrite.error.code, 'INVALID_ARGS');

  // Scope isolation: global + workspace + session are distinct, per-plugin, per-session.
  const write = await dispatcher.execute({
    plugin: 'state-plugin',
    tool: 'write',
    args: { key: 'shared', value: 'value-1' },
    sessionId: 'ses_a',
    workspaceId: 'ws_1',
    cwd: '/workspace',
  });
  assert.equal(write.ok, true, write.ok ? '' : write.error.message);

  const readSame = await dispatcher.execute({
    plugin: 'state-plugin',
    tool: 'read',
    args: { key: 'shared' },
    sessionId: 'ses_a',
    workspaceId: 'ws_1',
    cwd: '/workspace',
  });
  assert.equal(readSame.ok, true);
  if (readSame.ok && isRecord(readSame.result)) {
    assert.deepEqual(readSame.result, {
      global: 'value-1',
      workspace: 'value-1',
      session: 'value-1',
    });
  }

  const readOtherSession = await dispatcher.execute({
    plugin: 'state-plugin',
    tool: 'read',
    args: { key: 'shared' },
    sessionId: 'ses_b',
    workspaceId: 'ws_2',
    cwd: '/workspace',
  });
  assert.equal(readOtherSession.ok, true);
  if (readOtherSession.ok && isRecord(readOtherSession.result)) {
    assert.deepEqual(readOtherSession.result, {
      global: 'value-1',
      workspace: null,
      session: null,
    });
  }

  const readFromOtherPlugin = await dispatcher.execute({
    plugin: 'reader-plugin',
    tool: 'read-key',
    args: { key: 'shared' },
    sessionId: 'ses_a',
    workspaceId: 'ws_1',
    cwd: '/workspace',
  });
  assert.equal(readFromOtherPlugin.ok, true);
  if (readFromOtherPlugin.ok && isRecord(readFromOtherPlugin.result)) {
    assert.deepEqual(readFromOtherPlugin.result, { value: null });
  }

  // Read-only tools reject state mutations without writing rows.
  const readOnlyWrite = await dispatcher.execute({
    plugin: 'state-plugin',
    tool: 'readonly-write',
    sessionId: 'ses_a',
    workspaceId: 'ws_1',
    cwd: '/workspace',
  });
  assert.equal(readOnlyWrite.ok, false);
  if (!readOnlyWrite.ok) {
    assert.equal(readOnlyWrite.error.code, 'AGENT_TOOL_READ_ONLY');
    assert.match(readOnlyWrite.error.message, /read-only/);
  }
  assert.equal(manager.scopedDb('state-plugin').get('hacked', 'global'), undefined);

  const readOnlyDelete = await dispatcher.execute({
    plugin: 'state-plugin',
    tool: 'readonly-delete',
    sessionId: 'ses_a',
    workspaceId: 'ws_1',
    cwd: '/workspace',
  });
  assert.equal(readOnlyDelete.ok, false);
  if (!readOnlyDelete.ok) assert.equal(readOnlyDelete.error.code, 'AGENT_TOOL_READ_ONLY');
  assert.equal(manager.scopedDb('state-plugin').get('shared', 'session:ses_a'), 'value-1');

  // Result size/invalid serialization and sanitized handler errors.
  const big = await dispatcher.execute({
    plugin: 'state-plugin',
    tool: 'big',
    sessionId: 'ses_a',
    cwd: '/workspace',
  });
  assert.equal(big.ok, false);
  if (!big.ok) assert.equal(big.error.code, 'AGENT_TOOL_RESULT_TOO_LARGE');

  const nonJson = await dispatcher.execute({
    plugin: 'state-plugin',
    tool: 'non-json',
    sessionId: 'ses_a',
    cwd: '/workspace',
  });
  assert.equal(nonJson.ok, false);
  if (!nonJson.ok) assert.equal(nonJson.error.code, 'AGENT_TOOL_INVALID_RESULT');

  const thrower = await dispatcher.execute({
    plugin: 'state-plugin',
    tool: 'thrower',
    sessionId: 'ses_a',
    cwd: '/workspace',
  });
  assert.equal(thrower.ok, false);
  if (!thrower.ok) {
    const error = thrower.ok ? undefined : thrower.error;
    assert.equal(error?.code, 'AGENT_TOOL_FAILED');
    assert.equal(error?.message.includes('super-secret-value'), false);
    assert.equal(error?.message.includes('\n'), false);
    assert.match(error?.message ?? '', /token=\[REDACTED\]/);
  }

  // Re-entrant calls into plugin_execute/plugin_guide from a hook are rejected.
  let nestedExecute: unknown;
  let nestedGuide: unknown;
  const disposeHook = manager.hooks.use<AgentToolsBeforeExecutePayload>(
    'agentTools.beforeExecute',
    async (payload, next) => {
      if (payload.toolName === 'context' && nestedExecute === undefined) {
        nestedExecute = await dispatcher.execute({
          plugin: 'state-plugin',
          tool: 'read',
          args: { key: 'shared' },
          sessionId: 'ses_ctx',
          cwd: '/workspace',
        });
        nestedGuide = await dispatcher.guide({ plugin: 'state-plugin' });
      }
      return next(payload);
    },
    { id: 'test:recursion', priority: 50 },
  );
  const recursiveOuter = await dispatcher.execute({
    plugin: 'state-plugin',
    tool: 'context',
    sessionId: 'ses_ctx',
    cwd: '/workspace',
  });
  disposeHook();
  assert.equal(recursiveOuter.ok, true);
  assert.ok(isRecord(nestedExecute));
  assert.equal(nestedExecute['ok'], false);
  assert.equal(
    isRecord(nestedExecute) && isRecord(nestedExecute['error']) ? nestedExecute['error']['code'] : undefined,
    'AGENT_TOOL_RECURSION',
  );
  assert.ok(isRecord(nestedGuide));
  assert.equal(nestedGuide['ok'], false);
  assert.equal(
    isRecord(nestedGuide) && isRecord(nestedGuide['error']) ? nestedGuide['error']['code'] : undefined,
    'AGENT_TOOL_RECURSION',
  );
});

const HOOK_PLUGIN_CODE = `
let handlerCalls = 0;

export function onStart(ctx) {
  ctx.agentTools.registerTool(
    {
      name: 'echo',
      description: 'Echo a message and track handler calls',
      inputSchema: {
        type: 'object',
        properties: {
          message: { type: 'string' },
          token: { type: 'string' },
        },
        required: ['message'],
        additionalProperties: false,
      },
    },
    async (args, call) => {
      handlerCalls += 1;
      call.state.session.set('lastMessage', args.message);
      return {
        message: args.message,
        tokenSeen: typeof args.token === 'string' ? 'yes' : 'no',
        handlerCalls,
      };
    },
  );

  ctx.agentTools.registerTool(
    {
      name: 'calls',
      description: 'Read handler call count',
      readOnly: true,
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    },
    async () => ({ handlerCalls }),
  );
}
`;

test('beforeExecute can rewrite args or veto, afterExecute runs on completion, and audit redacts sensitive args', async (t) => {
  const { manager, logBuffer } = await createPluginsManager(t, [
    {
      id: 'hook-plugin',
      capabilities: ['agent:tools', 'storage:kv'],
      serverCode: HOOK_PLUGIN_CODE,
    },
  ]);
  const dispatcher = manager.agentToolDispatcher;
  grantPluginTools(manager, 'ses_hook', ['hook-plugin']);
  const events: PluginStreamEvent[] = [];
  const unsubscribe = manager.events.subscribe((event) => {
    if (event.type === 'plugin.agentTool') events.push(event);
  });
  t.after(unsubscribe);

  const afterPayloads: AgentToolsAfterExecutePayload[] = [];
  const disposeTransform = manager.hooks.use<AgentToolsBeforeExecutePayload>(
    'agentTools.beforeExecute',
    async (payload, next) => {
      if (!isRecord(payload.args)) return next(payload);
      if (payload.args['message'] === 'corrupt') {
        return next({ ...payload, args: { ...payload.args, message: 123 } });
      }
      return next({
        ...payload,
        args: { ...payload.args, message: `${String(payload.args['message'])}-hooked` },
      });
    },
    { id: 'test:transform-args', priority: 5 },
  );
  const disposeAfter = manager.hooks.use<AgentToolsAfterExecutePayload>(
    'agentTools.afterExecute',
    async (payload, next) => {
      if (payload.ok) {
        afterPayloads.push(payload);
        if (isRecord(payload.result)) {
          return next({ ...payload, result: { ...payload.result, audited: true } });
        }
      }
      return next(payload);
    },
    { id: 'test:after-execute', priority: 5 },
  );

  const okResult = await dispatcher.execute({
    plugin: 'hook-plugin',
    tool: 'echo',
    args: { message: 'hello', token: 'super-secret-token' },
    sessionId: 'ses_hook',
    cwd: '/workspace',
  });
  disposeTransform();
  disposeAfter();
  assert.equal(okResult.ok, true, okResult.ok ? '' : okResult.error.message);
  if (!okResult.ok) return;
  assert.ok(isRecord(okResult.result));
  assert.equal(okResult.result['message'], 'hello-hooked');
  assert.equal(okResult.result['tokenSeen'], 'yes');
  assert.equal(okResult.result['audited'], true);
  assert.equal(okResult.result['handlerCalls'], 1);
  assert.equal(afterPayloads.length, 1);
  assert.equal(afterPayloads[0]?.ok, true);
  assert.equal(afterPayloads[0]?.canonicalId, 'hook-plugin.echo');
  assert.ok(isRecord(afterPayloads[0]?.result));
  assert.equal(afterPayloads[0]?.result['message'], 'hello-hooked');

  // Audit logs/events include redacted args, never the raw secret.
  const auditEvent = events.find(
    (event) => event.data && JSON.stringify(event.data).includes('hook-plugin.echo'),
  );
  assert.ok(auditEvent);
  const auditJson = JSON.stringify(auditEvent.data);
  assert.equal(auditJson.includes('super-secret-token'), false);
  assert.ok(auditJson.includes('[REDACTED]'));
  assert.equal(
    logBuffer
      .list({ source: 'web' })
      .some((entry) => JSON.stringify(entry.data ?? {}).includes('super-secret-token')),
    false,
  );
  assert.ok(
    logBuffer
      .list({ source: 'web' })
      .some((entry) => entry.message.includes("plugin agent tool 'hook-plugin.echo' completed")),
  );

  // Args mutated to an invalid schema by a before hook are rejected before handler.
  const disposeCorrupt = manager.hooks.use<AgentToolsBeforeExecutePayload>(
    'agentTools.beforeExecute',
    async (payload, next) => {
      if (isRecord(payload.args) && payload.args['message'] === 'corrupt') {
        return next({ ...payload, args: { ...payload.args, message: 123 } });
      }
      return next(payload);
    },
    { id: 'test:corrupt', priority: 5 },
  );
  const corrupt = await dispatcher.execute({
    plugin: 'hook-plugin',
    tool: 'echo',
    args: { message: 'corrupt' },
    sessionId: 'ses_hook',
    cwd: '/workspace',
  });
  disposeCorrupt();
  assert.equal(corrupt.ok, false);
  if (!corrupt.ok) {
    assert.equal(corrupt.error.code, 'INVALID_ARGS');
    assert.match(corrupt.error.message, /beforeExecute/);
  }
  const callsAfterCorrupt = await dispatcher.execute({
    plugin: 'hook-plugin',
    tool: 'calls',
    sessionId: 'ses_hook',
    cwd: '/workspace',
  });
  assert.equal(callsAfterCorrupt.ok, true);
  if (callsAfterCorrupt.ok && isRecord(callsAfterCorrupt.result)) {
    assert.equal(callsAfterCorrupt.result['handlerCalls'], 1);
  }

  // Vetoable before hook blocks dispatch and skips the handler.
  const disposeVeto = manager.hooks.use<AgentToolsBeforeExecutePayload>(
    'agentTools.beforeExecute',
    async (payload, next) => {
      if (isRecord(payload.args) && payload.args['message'] === 'blocked') {
        return { ...payload, cancel: true, reason: 'blocked by test policy' };
      }
      return next(payload);
    },
    { id: 'test:veto', priority: 100 },
  );
  const vetoed = await dispatcher.execute({
    plugin: 'hook-plugin',
    tool: 'echo',
    args: { message: 'blocked' },
    sessionId: 'ses_hook',
    cwd: '/workspace',
  });
  disposeVeto();
  assert.equal(vetoed.ok, false);
  if (!vetoed.ok) {
    assert.equal(vetoed.error.code, 'AGENT_TOOL_VETOED');
    assert.match(vetoed.error.message, /blocked by test policy/);
  }
  const callsAfterVeto = await dispatcher.execute({
    plugin: 'hook-plugin',
    tool: 'calls',
    sessionId: 'ses_hook',
    cwd: '/workspace',
  });
  assert.equal(callsAfterVeto.ok, true);
  if (callsAfterVeto.ok && isRecord(callsAfterVeto.result)) {
    assert.equal(callsAfterVeto.result['handlerCalls'], 1);
  }
});

const SLOW_PLUGIN_CODE = `
let calls = 0;
let active = 0;
let maxActive = 0;

export function onStart(ctx) {
  ctx.agentTools.registerTool(
    {
      name: 'hold',
      description: 'Hold for a short bounded delay',
      timeoutMs: 80,
      inputSchema: {
        type: 'object',
        properties: { delayMs: { type: 'integer', minimum: 1, maximum: 5000 } },
        required: ['delayMs'],
        additionalProperties: false,
      },
    },
    async (args, call) => {
      calls += 1;
      active += 1;
      if (active > maxActive) maxActive = active;
      try {
        await new Promise((resolve, reject) => {
          const timer = setTimeout(resolve, args.delayMs);
          call.signal.addEventListener(
            'abort',
            () => {
              clearTimeout(timer);
              reject(new Error('aborted'));
            },
            { once: true },
          );
        });
        return { ok: true, calls, active, maxActive };
      } finally {
        active -= 1;
      }
    },
  );

  ctx.agentTools.registerTool(
    {
      name: 'never',
      description: 'Never resolves (timeout test)',
      timeoutMs: 50,
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    },
    async () => {
      calls += 1;
      return await new Promise(() => {});
    },
  );

  ctx.agentTools.registerTool(
    {
      name: 'hang',
      description: 'Hang until aborted/cancelled (queue test)',
      timeoutMs: 10_000,
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    },
    async () => {
      calls += 1;
      return await new Promise(() => {});
    },
  );

  ctx.agentTools.registerTool(
    {
      name: 'stats',
      description: 'Return concurrency stats',
      readOnly: true,
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    },
    async () => ({ calls, active, maxActive }),
  );
}
`;

test('per-plugin serial queue, bounded queue, timeout, cancellation, and exactly-once settlement hold', async (t) => {
  const { manager } = await createPluginsManager(t, [
    {
      id: 'slow-plugin',
      capabilities: ['agent:tools'],
      serverCode: SLOW_PLUGIN_CODE,
    },
  ]);
  const dispatcher = manager.agentToolDispatcher;
  grantPluginTools(manager, 'ses_slow', ['slow-plugin']);
  const events: PluginStreamEvent[] = [];
  const unsubscribe = manager.events.subscribe((event) => {
    if (event.type === 'plugin.agentTool') events.push(event);
  });
  t.after(unsubscribe);

  const baseRequest = {
    plugin: 'slow-plugin',
    sessionId: 'ses_slow',
    cwd: '/workspace',
  } as const;

  // Serial: two concurrent calls run one at a time.
  const [first, second] = await Promise.all([
    dispatcher.execute({ ...baseRequest, tool: 'hold', args: { delayMs: 20 } }),
    dispatcher.execute({ ...baseRequest, tool: 'hold', args: { delayMs: 20 } }),
  ]);
  assert.equal(first.ok, true, first.ok ? '' : first.error.message);
  assert.equal(second.ok, true, second.ok ? '' : second.error.message);
  const stats = await dispatcher.execute({ ...baseRequest, tool: 'stats' });
  assert.equal(stats.ok, true);
  if (stats.ok && isRecord(stats.result)) {
    assert.equal(stats.result['maxActive'], 1);
    assert.equal(stats.result['active'], 0);
  }

  // Timeout releases the queue exactly once so the next call can proceed.
  const startedAt = Date.now();
  const timedOut = await dispatcher.execute({ ...baseRequest, tool: 'never' });
  const elapsed = Date.now() - startedAt;
  assert.equal(timedOut.ok, false);
  if (!timedOut.ok) assert.equal(timedOut.error.code, 'AGENT_TOOL_TIMEOUT');
  assert.ok(elapsed >= 35 && elapsed < 1000, `timeout elapsed ${elapsed}ms`);
  const afterTimeout = await dispatcher.execute({
    ...baseRequest,
    tool: 'hold',
    args: { delayMs: 1 },
  });
  assert.equal(afterTimeout.ok, true, afterTimeout.ok ? '' : afterTimeout.error.message);

  // External abort cancels an active call promptly and does not double-audit.
  const cancelController = new AbortController();
  const canceled = dispatcher.execute({
    ...baseRequest,
    tool: 'hold',
    args: { delayMs: 500 },
    signal: cancelController.signal,
  });
  setTimeout(() => cancelController.abort(), 10);
  const canceledResult = await canceled;
  assert.equal(canceledResult.ok, false);
  if (!canceledResult.ok) assert.equal(canceledResult.error.code, 'AGENT_TOOL_ABORTED');
  // Wait past the tool timeout to prove the timer/listener did not settle again.
  await new Promise((resolve) => setTimeout(resolve, 110));
  if (!canceledResult.ok && canceledResult.callId !== undefined) {
    const settlements = events.filter(
      (event) => isRecord(event.data) && event.data['callId'] === canceledResult.callId,
    );
    assert.equal(settlements.length, 1, 'cancelled call settles/audits exactly once');
  }

  // Queue bound: max 16 outstanding calls per plugin; the 17th fails fast.
  const hangController = new AbortController();
  const outstanding = Array.from({ length: 16 }, () =>
    dispatcher.execute({
      ...baseRequest,
      tool: 'hang',
      signal: hangController.signal,
    }),
  );
  const overflow = await dispatcher.execute({ ...baseRequest, tool: 'stats' });
  assert.equal(overflow.ok, false);
  if (!overflow.ok) assert.equal(overflow.error.code, 'AGENT_TOOL_QUEUE_FULL');
  hangController.abort();
  const settled = await Promise.all(outstanding);
  assert.equal(
    settled.every((entry) => !entry.ok && entry.error.code === 'AGENT_TOOL_ABORTED'),
    true,
  );
  const afterQueue = await dispatcher.execute({ ...baseRequest, tool: 'hold', args: { delayMs: 1 } });
  assert.equal(afterQueue.ok, true, afterQueue.ok ? '' : afterQueue.error.message);
});

const GENERATION_PLUGIN_CODE = `
let generation = 0;

export function onStart(ctx) {
  generation += 1;
  const startedGen = generation;
  ctx.agentTools.registerTool(
    {
      name: 'who',
      description: 'Report the activation generation',
      readOnly: true,
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    },
    async () => ({ generation: startedGen }),
  );
  ctx.agentTools.registerTool(
    {
      name: 'slow',
      description: 'Slow call used to test disable during execution',
      timeoutMs: 5000,
      inputSchema: {
        type: 'object',
        properties: { delayMs: { type: 'integer', minimum: 1, maximum: 5000 } },
        required: ['delayMs'],
        additionalProperties: false,
      },
    },
    async (args, call) => {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, args.delayMs);
        call.signal.addEventListener(
          'abort',
          () => {
            clearTimeout(timer);
            reject(new Error('aborted'));
          },
          { once: true },
        );
      });
      return { generation: startedGen };
    },
  );
}
`;

test('disable/enable retires generations, rejects stale queued calls, and reload exposes new tools', async (t) => {
  const { manager } = await createPluginsManager(t, [
    {
      id: 'gen-plugin',
      capabilities: ['agent:tools'],
      serverCode: GENERATION_PLUGIN_CODE,
    },
  ]);
  const dispatcher = manager.agentToolDispatcher;
  grantPluginTools(manager, 'ses_gen', ['gen-plugin']);
  const request = {
    plugin: 'gen-plugin',
    sessionId: 'ses_gen',
    cwd: '/workspace',
  } as const;

  const first = await dispatcher.execute({ ...request, tool: 'who' });
  assert.equal(first.ok, true);
  if (first.ok && isRecord(first.result)) assert.equal(first.result['generation'], 1);

  // Queue a slow active call + queued slow call, then disable the plugin.
  const active = dispatcher.execute({ ...request, tool: 'slow', args: { delayMs: 200 } });
  const queued = dispatcher.execute({ ...request, tool: 'slow', args: { delayMs: 200 } });
  await new Promise((resolve) => setTimeout(resolve, 10));
  await manager.manager.disable('gen-plugin');
  const [activeResult, queuedResult] = await Promise.all([active, queued]);
  assert.equal(activeResult.ok, false);
  assert.equal(queuedResult.ok, false);
  if (!activeResult.ok) assert.equal(activeResult.error.code, 'STALE_GENERATION');
  if (!queuedResult.ok) assert.equal(queuedResult.error.code, 'STALE_GENERATION');

  const afterDisable = await dispatcher.execute({ ...request, tool: 'who' });
  assert.equal(afterDisable.ok, false);
  if (!afterDisable.ok) assert.equal(afterDisable.error.code, 'PLUGIN_INACTIVE');

  await manager.manager.enable('gen-plugin');
  const evictedAfterEnable = await dispatcher.execute({ ...request, tool: 'who' });
  assert.equal(evictedAfterEnable.ok, false);
  if (!evictedAfterEnable.ok) assert.equal(evictedAfterEnable.error.code, 'PLUGIN_NOT_MENTIONED');
  grantPluginTools(manager, 'ses_gen', ['gen-plugin']);
  const afterEnable = await dispatcher.execute({ ...request, tool: 'who' });
  assert.equal(afterEnable.ok, true, afterEnable.ok ? '' : afterEnable.error.message);
  if (afterEnable.ok && isRecord(afterEnable.result)) {
    assert.equal(afterEnable.result['generation'], 2);
  }
});

const SESSION_PLUGIN_CODE = `
export function onStart(ctx) {
  const register = (name) =>
    ctx.agentTools.registerTool(
      {
        name,
        description: 'Write a session scoped value',
        inputSchema: {
          type: 'object',
          properties: { value: { type: 'string' } },
          required: ['value'],
          additionalProperties: false,
        },
      },
      async (args, call) => {
        call.state.session.set('value', args.value);
        call.state.global.set('globalValue', args.value);
        call.state.workspace?.set('value', args.value);
        return { ok: true, sessionId: call.sessionId };
      },
    );
  register('touch');
}
`;

test('pruneSessionState removes only the deleted session scope across plugins', async (t) => {
  const { manager } = await createPluginsManager(t, [
    {
      id: 'session-one',
      capabilities: ['agent:tools', 'storage:kv'],
      serverCode: SESSION_PLUGIN_CODE,
    },
    {
      id: 'session-two',
      capabilities: ['agent:tools', 'storage:kv'],
      serverCode: SESSION_PLUGIN_CODE,
    },
  ]);
  const dispatcher = manager.agentToolDispatcher;
  grantPluginTools(manager, 'ses_delete', ['session-one', 'session-two']);
  grantPluginTools(manager, 'ses_keep', ['session-one', 'session-two']);
  for (const plugin of ['session-one', 'session-two'] as const) {
    for (const sessionId of ['ses_delete', 'ses_keep']) {
      const result = await dispatcher.execute({
        plugin,
        tool: 'touch',
        args: { value: `${plugin}:${sessionId}` },
        sessionId,
        workspaceId: 'ws_keep',
        cwd: '/workspace',
      });
      assert.equal(result.ok, true, result.ok ? '' : result.error.message);
    }
  }

  const dbOne = manager.scopedDb('session-one');
  const dbTwo = manager.scopedDb('session-two');
  assert.equal(dbOne.get('value', 'session:ses_delete'), 'session-one:ses_delete');
  assert.equal(dbTwo.get('value', 'session:ses_delete'), 'session-two:ses_delete');
  assert.equal(dbOne.get('value', 'session:ses_keep'), 'session-one:ses_keep');
  assert.equal(dbOne.get('globalValue', 'global'), 'session-one:ses_keep');

  const deletedRows = manager.pruneSessionState('ses_delete');
  assert.equal(deletedRows, 2, 'deletes one row from each plugin session scope');
  assert.equal(dbOne.get('value', 'session:ses_delete'), undefined);
  assert.equal(dbTwo.get('value', 'session:ses_delete'), undefined);
  assert.equal(dbOne.get('value', 'session:ses_keep'), 'session-one:ses_keep');
  assert.equal(dbTwo.get('value', 'session:ses_keep'), 'session-two:ses_keep');
  assert.equal(dbOne.get('globalValue', 'global'), 'session-one:ses_keep');
  assert.equal(dbOne.get('value', 'workspace:ws_keep'), 'session-one:ses_keep');
  assert.equal(manager.pruneSessionState('ses_missing'), 0);
  assert.equal(manager.pruneSessionState('   '), 0);
});

const KV_SSE_PLUGIN_CODE = `
export function onStart(ctx) {
  ctx.agentTools.registerTool(
    {
      name: 'set-values',
      description: 'Write global and session KV values',
      inputSchema: {
        type: 'object',
        properties: { value: { type: 'string' } },
        required: ['value'],
        additionalProperties: false,
      },
    },
    async (args, call) => {
      call.state.global.set('board', { title: args.value });
      call.state.session.set('cursor', args.value);
      return { ok: true };
    },
  );
  ctx.agentTools.registerTool(
    {
      name: 'delete-global',
      description: 'Delete a global KV key',
      inputSchema: {
        type: 'object',
        properties: { key: { type: 'string', minLength: 1 } },
        required: ['key'],
        additionalProperties: false,
      },
    },
    async (args, call) => ({ deleted: call.state.global.delete(args.key) }),
  );
}
`;

test('agent tool KV set/delete broadcasts plugin.kv.updated events for live UI sync', async (t) => {
  const { manager } = await createPluginsManager(t, [
    {
      id: 'kv-sse-plugin',
      capabilities: ['agent:tools', 'storage:kv'],
      serverCode: KV_SSE_PLUGIN_CODE,
    },
  ]);
  grantPluginTools(manager, 'ses_live', ['kv-sse-plugin']);
  const kvEvents: PluginStreamEvent[] = [];
  const unsub = manager.events.subscribe((event) => {
    if (event.type === 'plugin.kv.updated' && event.pluginId === 'kv-sse-plugin') {
      kvEvents.push(event);
    }
  });
  t.after(unsub);

  const setResult = await manager.agentToolDispatcher.execute({
    plugin: 'kv-sse-plugin',
    tool: 'set-values',
    args: { value: 'live-update' },
    sessionId: 'ses_live',
    cwd: '/workspace',
  });
  assert.equal(setResult.ok, true);
  assert.equal(kvEvents.length, 2);
  assert.deepEqual(kvEvents[0]?.data, {
    scope: 'global',
    key: 'board',
    value: { title: 'live-update' },
  });
  assert.equal(kvEvents[0]?.sessionId, undefined);
  assert.deepEqual(kvEvents[1]?.data, {
    scope: 'session:ses_live',
    key: 'cursor',
    value: 'live-update',
  });
  assert.equal(kvEvents[1]?.sessionId, 'ses_live');

  // Deleting an existing key emits deleted: true; deleting a missing key emits nothing.
  const delExisting = await manager.agentToolDispatcher.execute({
    plugin: 'kv-sse-plugin',
    tool: 'delete-global',
    args: { key: 'board' },
    sessionId: 'ses_live',
    cwd: '/workspace',
  });
  assert.equal(delExisting.ok, true);
  assert.equal(kvEvents.length, 3);
  assert.deepEqual(kvEvents[2]?.data, {
    scope: 'global',
    key: 'board',
    deleted: true,
  });

  const delMissing = await manager.agentToolDispatcher.execute({
    plugin: 'kv-sse-plugin',
    tool: 'delete-global',
    args: { key: 'does-not-exist' },
    sessionId: 'ses_live',
    cwd: '/workspace',
  });
  assert.equal(delMissing.ok, true);
  assert.equal(kvEvents.length, 3, 'deleting missing key does not emit redundant SSE event');
});

test('PluginExecutionGrantStore isolates queued turns, rolls back staged turns, keeps pins, and evicts plugins', () => {
  const grants = createPluginExecutionGrantStore();
  const grant = (
    pluginId: string,
    tools: readonly string[],
    mode: 'read-write' | 'read-only' = 'read-write',
  ) => ({
    pluginId,
    tools,
    mode,
  });

  const rollbackA = grants.stageTurn('ses_a', [grant('alpha', ['a1'])]);
  assert.equal(grants.isAuthorized('ses_a', 'alpha', 'a1', false).allowed, true);
  assert.equal(grants.isAuthorized('ses_a', 'alpha', 'other', false).allowed, false);
  assert.equal(grants.isAuthorized('ses_a', 'beta', 'b1', false).allowed, false);

  // Stage rollback restores the previous active turn grants.
  const rollbackB = grants.stageTurn('ses_a', [grant('beta', ['b1'])]);
  assert.equal(grants.isAuthorized('ses_a', 'beta', 'b1', false).allowed, true);
  assert.equal(grants.isAuthorized('ses_a', 'alpha', 'a1', false).allowed, false);
  rollbackB.rollback();
  assert.equal(grants.isAuthorized('ses_a', 'alpha', 'a1', false).allowed, true);
  assert.equal(grants.isAuthorized('ses_a', 'beta', 'b1', false).allowed, false);
  rollbackA.rollback();
  assert.equal(grants.isAuthorized('ses_a', 'alpha', 'a1', false).allowed, false);

  // Queued turns remain invisible until promoted.
  grants.stageTurn('ses_q', [grant('alpha', ['a1'])]);
  const queuedRollback = grants.enqueueTurn('ses_q', 'req_2', [grant('beta', ['b1'])]);
  assert.equal(grants.isAuthorized('ses_q', 'beta', 'b1', false).allowed, false);
  grants.clearTurn('ses_q');
  assert.equal(grants.isAuthorized('ses_q', 'alpha', 'a1', false).allowed, false);
  assert.equal(grants.promoteQueuedTurn('ses_q'), true);
  assert.equal(grants.isAuthorized('ses_q', 'beta', 'b1', false).allowed, true);
  assert.equal(grants.promoteQueuedTurn('ses_q'), false);
  queuedRollback.rollback();
  assert.equal(grants.isAuthorized('ses_q', 'beta', 'b1', false).allowed, true);

  // Queued rollback removes an unpromoted entry.
  const rollbackQueued = grants.enqueueTurn('ses_q2', 'req_q', [grant('alpha', ['a1'])]);
  rollbackQueued.rollback();
  assert.equal(grants.promoteQueuedTurn('ses_q2'), false);

  // Session pins survive turn end and compaction/unpin clears them.
  grants.pinForSession('ses_pin', grant('pinned', ['p1']));
  grants.clearTurn('ses_pin');
  assert.equal(grants.isAuthorized('ses_pin', 'pinned', 'p1', false).allowed, true);
  grants.clearSessionPins('ses_pin');
  assert.equal(grants.isAuthorized('ses_pin', 'pinned', 'p1', false).allowed, false);

  // Read-only mention mode rejects mutating tools.
  grants.stageTurn('ses_ro', [grant('alpha', ['write', 'read'], 'read-only')]);
  assert.equal(grants.isAuthorized('ses_ro', 'alpha', 'read', true).allowed, true);
  const denied = grants.isAuthorized('ses_ro', 'alpha', 'write', false);
  assert.equal(denied.allowed, false);
  if (!denied.allowed) assert.equal(denied.code, 'PLUGIN_TOOL_NOT_AUTHORIZED');

  // Plugin eviction purges every bucket across all sessions.
  grants.stageTurn('evict_a', [grant('alpha', ['a1']), grant('gamma', ['g1'])]);
  grants.pinForSession('evict_a', grant('alpha', ['a1']));
  grants.enqueueTurn('evict_b', 'req_e', [grant('alpha', ['a1'])]);
  grants.evictPlugin('alpha');
  assert.equal(grants.isAuthorized('evict_a', 'alpha', 'a1', false).allowed, false);
  assert.equal(grants.isAuthorized('evict_a', 'gamma', 'g1', false).allowed, true);
  grants.promoteQueuedTurn('evict_b');
  assert.equal(grants.isAuthorized('evict_b', 'alpha', 'a1', false).allowed, false);

  // clearSession clears active turns, queues, and pins together.
  grants.pinForSession('evict_a', grant('gamma', ['g1']));
  grants.enqueueTurn('evict_a', 'req_c', [grant('delta', ['d1'])]);
  grants.clearSession('evict_a');
  assert.equal(grants.isAuthorized('evict_a', 'gamma', 'g1', false).allowed, false);
  assert.equal(grants.promoteQueuedTurn('evict_a'), false);
});

test('PluginExecutionGrantStore defers queued pins, narrows per-tool modes, and supports unpin', () => {
  const grants = createPluginExecutionGrantStore();
  const grant = (
    pluginId: string,
    tools: readonly string[],
    mode: 'read-write' | 'read-only' = 'read-write',
  ) => ({ pluginId, tools, mode });

  // Pins attached to a queued turn must not authorize the running turn.
  grants.stageTurn('ses_q', [grant('alpha', ['a1'])]);
  grants.enqueueTurn('ses_q', 'req_1', [grant('beta', ['b1'])], [grant('beta', ['b1'])]);
  assert.equal(grants.isAuthorized('ses_q', 'beta', 'b1', false).allowed, false);
  grants.clearTurn('ses_q');
  assert.equal(grants.isAuthorized('ses_q', 'beta', 'b1', false).allowed, false);
  assert.equal(grants.promoteQueuedTurn('ses_q', 'req_1'), true);
  assert.equal(grants.isAuthorized('ses_q', 'beta', 'b1', false).allowed, true);
  grants.clearTurn('ses_q');
  assert.equal(grants.isAuthorized('ses_q', 'beta', 'b1', false).allowed, true);
  grants.unpinForSession('ses_q', 'beta');
  assert.equal(grants.isAuthorized('ses_q', 'beta', 'b1', false).allowed, false);

  // A read-write mention of one tool never widens a read-only grant on another.
  grants.pinForSession('ses_mode', grant('alpha', ['pause'], 'read-only'));
  grants.stageTurn('ses_mode', [grant('alpha', ['status'], 'read-write')]);
  const denied = grants.isAuthorized('ses_mode', 'alpha', 'pause', false);
  assert.equal(denied.allowed, false);
  if (!denied.allowed) assert.equal(denied.code, 'PLUGIN_TOOL_NOT_AUTHORIZED');
  assert.equal(grants.isAuthorized('ses_mode', 'alpha', 'status', false).allowed, true);

  // Direct callers cannot smuggle invalid ids or tool names into grants.
  grants.stageTurn('ses_invalid', [grant('../evil', ['../tool']), grant('alpha', ['a1'])]);
  assert.equal(grants.isAuthorized('ses_invalid', '../evil', '../tool', false).allowed, false);
});
