import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  AGENT_TOOL_DEFAULT_TIMEOUT_MS,
  AGENT_TOOL_MAX_TIMEOUT_MS,
  type AgentToolStateBackend,
  createAgentToolRegistry,
  createAgentToolState,
  validateAgentToolArgs,
  validateAgentToolSchema,
} from '../src/server/agent-tools.ts';
import { HttpError } from '../src/shared/http-error.ts';

const objectSchema = (properties: Record<string, unknown>, required: string[] = []) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
});

const expectHttpError = (fn: () => unknown, code: string): void => {
  assert.throws(fn, (error: unknown) => error instanceof HttpError && error.code === code);
};

test('agent tool registry stamps generations, validates names, namespaces ids, and disposes idempotently', () => {
  const registry = createAgentToolRegistry();
  expectHttpError(() => registry.beginGeneration('Bad.Id'), 'INVALID_AGENT_TOOL');
  const first = registry.beginGeneration('example-home-camera');
  assert.equal(first, 1);
  assert.equal(registry.currentGeneration('example-home-camera'), 1);
  assert.equal(registry.isGenerationActive('example-home-camera', 1), true);
  assert.equal(registry.isGenerationActive('example-home-camera', 2), false);

  const statusSpec = {
    name: 'status',
    description: 'Read camera status',
    inputSchema: objectSchema({ verbose: { type: 'boolean' } }),
    readOnly: true,
  };
  const disposeStatus = registry.registerTool('example-home-camera', first, statusSpec, (args, ctx) => {
    assert.equal(ctx.pluginId, 'example-home-camera');
    assert.equal(ctx.toolName, 'status');
    return { ok: true, args };
  });
  const status = registry.getTool('example-home-camera', 'status');
  assert.ok(status);
  assert.equal(status.id, 'example-home-camera.status');
  assert.equal(status.generation, 1);
  assert.equal(status.readOnly, true);
  assert.equal(status.timeoutMs, AGENT_TOOL_DEFAULT_TIMEOUT_MS);
  assert.equal(status.inputSchema, registry.getToolByCanonicalId('example-home-camera.status')?.inputSchema);
  assert.equal(registry.getToolByCanonicalId('example-home-camera.status'), status);
  assert.equal(registry.getToolByCanonicalId('example-home-camera.status.extra'), undefined);
  assert.equal(registry.getToolByCanonicalId('example-home-camera'), undefined);
  assert.equal(registry.getToolByCanonicalId('.status'), undefined);
  assert.equal(Object.isFrozen(status), true);
  assert.equal(Object.isFrozen(status.inputSchema), true);

  assert.equal(registry.getTool('example-home-camera', 'status')?.handler, status.handler);
  assert.equal(typeof status.handler, 'function');

  // Local names are unique per plugin; other plugin namespaces stay independent.
  expectHttpError(
    () => registry.registerTool('example-home-camera', first, statusSpec, () => null),
    'AGENT_TOOL_DUPLICATE',
  );
  const second = registry.beginGeneration('other-camera');
  registry.registerTool('other-camera', second, statusSpec, () => null);
  assert.equal(registry.getToolByCanonicalId('other-camera.status')?.id, 'other-camera.status');

  // Local slug validation rejects dotted/uppercase/empty names.
  for (const badName of ['', 'Bad', 'bad.name', '-bad', 'a'.repeat(65), 'bad name']) {
    expectHttpError(
      () => registry.registerTool('other-camera', second, { ...statusSpec, name: badName }, () => null),
      'INVALID_AGENT_TOOL',
    );
  }
  expectHttpError(
    () =>
      registry.registerTool(
        'other-camera',
        second,
        { ...statusSpec, name: 'bad', description: '   ' },
        () => null,
      ),
    'INVALID_AGENT_TOOL',
  );
  expectHttpError(
    () =>
      registry.registerTool('other-camera', second, { ...statusSpec, name: 'bad', timeoutMs: 0 }, () => null),
    'INVALID_AGENT_TOOL',
  );
  expectHttpError(
    () =>
      registry.registerTool(
        'other-camera',
        second,
        { ...statusSpec, name: 'bad', timeoutMs: Number.NaN },
        () => null,
      ),
    'INVALID_AGENT_TOOL',
  );

  // Timeout is clamped to the explicit max; fractional values floor to >= 1ms.
  registry.registerTool(
    'other-camera',
    second,
    { ...statusSpec, name: 'clamped', timeoutMs: 999_999 },
    () => null,
  );
  assert.equal(registry.getTool('other-camera', 'clamped')?.timeoutMs, AGENT_TOOL_MAX_TIMEOUT_MS);
  registry.registerTool('other-camera', second, { ...statusSpec, name: 'tiny', timeoutMs: 0.5 }, () => null);
  assert.equal(registry.getTool('other-camera', 'tiny')?.timeoutMs, 1);

  // Unsupported schema constructs fail closed at registration.
  expectHttpError(
    () =>
      registry.registerTool(
        'other-camera',
        second,
        {
          ...statusSpec,
          name: 'refs',
          inputSchema: { type: 'object', properties: { x: { $ref: '#/defs/x' } } },
        },
        () => null,
      ),
    'INVALID_AGENT_TOOL_SCHEMA',
  );

  // Disposal is idempotent and scoped to the exact registration.
  disposeStatus();
  assert.equal(registry.getTool('example-home-camera', 'status'), undefined);
  disposeStatus();
  assert.equal(registry.getTool('other-camera', 'status')?.id, 'other-camera.status');

  const replacement = registry.registerTool('example-home-camera', first, statusSpec, () => null);
  const replacementEntry = registry.getTool('example-home-camera', 'status');
  disposeStatus();
  assert.equal(registry.getTool('example-home-camera', 'status'), replacementEntry);
  replacement();
  assert.equal(registry.getTool('example-home-camera', 'status'), undefined);
});

test('agent tool registry isolates generations and snapshots are immutable', () => {
  const registry = createAgentToolRegistry();
  const gen1 = registry.beginGeneration('alpha');
  const disposeA = registry.registerTool(
    'alpha',
    gen1,
    { name: 'a', description: 'A', inputSchema: objectSchema({}) },
    () => 'a1',
  );
  const guideDispose = registry.registerGuide('alpha', gen1, '# Alpha guide', {
    title: 'Alpha',
    summary: 'Alpha summary',
  });
  assert.equal(registry.getGuide('alpha')?.markdown, '# Alpha guide');
  expectHttpError(() => registry.registerGuide('alpha', gen1, '# Duplicate'), 'AGENT_TOOL_DUPLICATE');

  const snapshot1 = registry.snapshot();
  assert.equal(snapshot1.length, 1);
  assert.equal(snapshot1[0]?.pluginId, 'alpha');
  assert.equal(snapshot1[0]?.generation, 1);
  assert.equal(snapshot1[0]?.tools.length, 1);
  assert.equal(snapshot1[0]?.guide?.markdown, '# Alpha guide');
  assert.equal(Object.isFrozen(snapshot1), true);
  assert.equal(Object.isFrozen(snapshot1[0]?.tools), true);

  registry.registerTool(
    'alpha',
    gen1,
    { name: 'b', description: 'B', inputSchema: objectSchema({}) },
    () => 'b1',
  );
  const snapshot2 = registry.snapshot();
  assert.equal(snapshot1[0]?.tools.length, 1, 'earlier snapshot is not mutated');
  assert.deepEqual(
    snapshot2[0]?.tools.map((tool) => tool.name),
    ['a', 'b'],
  );

  // Guide disposal is idempotent and only removes its own registration.
  registry.getGuide('alpha');
  guideDispose();
  assert.equal(registry.getGuide('alpha'), undefined);
  guideDispose();
  assert.equal(registry.getGuide('alpha'), undefined);

  // A fresh generation hides all old tools/guides and rejects stale registration.
  const gen2 = registry.beginGeneration('alpha');
  assert.equal(gen2, 2);
  assert.equal(registry.currentGeneration('alpha'), 2);
  assert.equal(registry.getTool('alpha', 'a'), undefined);
  expectHttpError(
    () =>
      registry.registerTool(
        'alpha',
        gen1,
        { name: 'stale', description: 'Stale', inputSchema: objectSchema({}) },
        () => null,
      ),
    'AGENT_TOOL_STALE_GENERATION',
  );
  expectHttpError(() => registry.registerGuide('alpha', gen1, '# stale'), 'AGENT_TOOL_STALE_GENERATION');

  const disposeNewA = registry.registerTool(
    'alpha',
    gen2,
    { name: 'a', description: 'A2', inputSchema: objectSchema({}) },
    () => 'a2',
  );
  disposeA();
  assert.equal(registry.getTool('alpha', 'a')?.generation, 2, 'old disposer cannot remove new generation');

  registry.endGeneration('alpha');
  assert.equal(registry.currentGeneration('alpha'), undefined);
  assert.equal(registry.isGenerationActive('alpha', gen2), false);
  assert.equal(registry.getTool('alpha', 'a'), undefined);
  assert.equal(registry.snapshotPlugin('alpha'), undefined);
  assert.deepEqual(registry.snapshot(), []);
  registry.endGeneration('alpha');
  disposeNewA();
  assert.equal(registry.beginGeneration('alpha'), 3);
});

test('safe JSON-Schema subset validator accepts typical schemas and rejects unsupported constructs', () => {
  const schema = {
    type: 'object',
    properties: {
      name: { type: 'string', minLength: 2, maxLength: 8 },
      mode: { type: 'string', enum: ['active', 'paused'] },
      count: { type: 'integer', minimum: 1, maximum: 5 },
      ratio: { type: 'number', minimum: 0, maximum: 1 },
      enabled: { type: 'boolean' },
      tags: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 3 },
      nested: {
        type: 'object',
        properties: { label: { type: 'string' } },
        required: ['label'],
        additionalProperties: false,
      },
      nullable: { type: ['string', 'null'] },
    },
    required: ['name', 'mode', 'count'],
    additionalProperties: false,
  };
  assert.deepEqual(validateAgentToolSchema(schema), { ok: true, issues: [] });
  assert.equal(
    validateAgentToolArgs(schema, {
      name: 'cam',
      mode: 'active',
      count: 2,
      ratio: 0.5,
      enabled: true,
      tags: ['a', 'b'],
      nested: { label: 'ok' },
      nullable: null,
    }).ok,
    true,
  );

  const invalidCases: Array<[unknown, string]> = [
    [{ mode: 'active', count: 2 }, 'required'],
    [{ name: 'c', mode: 'active', count: 2 }, 'at least 2'],
    [{ name: 'camera-too-long', mode: 'active', count: 2 }, 'at most 8'],
    [{ name: 'cam', mode: 'off', count: 2 }, 'enum'],
    [{ name: 'cam', mode: 'active', count: 2.5 }, 'integer'],
    [{ name: 'cam', mode: 'active', count: 0 }, 'at least 1'],
    [{ name: 'cam', mode: 'active', count: 9 }, 'at most 5'],
    [{ name: 'cam', mode: 'active', count: 1, ratio: 2 }, 'at most'],
    [{ name: 'cam', mode: 'active', count: 1, tags: [] }, 'at least'],
    [{ name: 'cam', mode: 'active', count: 1, tags: ['ok', 2] }, 'type'],
    [{ name: 'cam', mode: 'active', count: 1, nested: {} }, 'label'],
    [{ name: 'cam', mode: 'active', count: 1, nested: { label: 'ok', extra: 1 } }, 'additional'],
    [{ name: 'cam', mode: 'active', count: 1, extra: true }, 'additional'],
    [{ name: 'cam', mode: 'active', count: 1, nullable: 4 }, 'type'],
  ];
  for (const [args, fragment] of invalidCases) {
    const result = validateAgentToolArgs(schema, args);
    assert.equal(result.ok, false, `expected rejection for ${JSON.stringify(args)}`);
    assert.ok(
      result.errors.some((error) => error.includes(fragment)),
      `expected '${fragment}' in ${result.errors.join('; ')}`,
    );
  }

  // additionalProperties as a schema validates unknown keys instead of rejecting them.
  const openSchema = {
    type: 'object',
    properties: { known: { type: 'string' } },
    additionalProperties: { type: 'integer' },
  };
  assert.equal(validateAgentToolArgs(openSchema, { known: 'x', extra: 2 }).ok, true);
  assert.equal(validateAgentToolArgs(openSchema, { extra: 'nope' }).ok, false);

  // Unsupported constructs are rejected safely and never execute dynamic code.
  for (const keyword of [
    '$ref',
    'oneOf',
    'anyOf',
    'allOf',
    'not',
    'pattern',
    'format',
    'if',
    'then',
    'else',
    '$schema',
  ]) {
    const unsupported = { type: 'object', [keyword]: keyword === '$ref' ? '#/x' : {} };
    const check = validateAgentToolSchema(unsupported);
    assert.equal(check.ok, false, `expected ${keyword} to be rejected`);
    const argsResult = validateAgentToolArgs(unsupported, {});
    assert.equal(argsResult.ok, false);
  }
  assert.equal(validateAgentToolSchema({ type: 'date' }).ok, false);
  assert.equal(validateAgentToolSchema({ type: 'object', properties: 3 }).ok, false);
  assert.equal(validateAgentToolSchema({ type: 'object', required: ['a', 'a'] }).ok, false);
  assert.equal(validateAgentToolSchema({ type: 'integer', minimum: 4, maximum: 2 }).ok, false);
  assert.equal(validateAgentToolSchema({ type: 'string', minLength: -1 }).ok, false);
  assert.equal(validateAgentToolSchema({ type: 'array', minItems: 4, maxItems: 2 }).ok, false);
  assert.equal(validateAgentToolSchema({ type: 'object', enum: [] }).ok, false);

  // Bounds protect against deep/wide schemas, cycles, and non-JSON values.
  let deep: Record<string, unknown> = { type: 'string' };
  for (let i = 0; i < 20; i += 1) deep = { type: 'object', properties: { x: deep } };
  assert.equal(validateAgentToolSchema(deep).ok, false);

  const cyclic: Record<string, unknown> = {};
  cyclic['self'] = cyclic;
  assert.equal(validateAgentToolArgs({ type: 'object' }, cyclic).ok, false);
  assert.equal(validateAgentToolArgs({ type: 'object' }, { bad: undefined }).ok, false);
  assert.equal(validateAgentToolArgs({ type: 'number' }, Number.NaN).ok, false);
  assert.equal(validateAgentToolArgs({ type: 'object' }, { fn: () => null }).ok, false);

  let deepArgs: Record<string, unknown> = {};
  const rootArgs = deepArgs;
  for (let i = 0; i < 40; i += 1) {
    const next: Record<string, unknown> = {};
    deepArgs['x'] = next;
    deepArgs = next;
  }
  assert.equal(validateAgentToolArgs({ type: 'object' }, rootArgs).ok, false);
});

test('state scope views enforce plugin/scope/session isolation and readOnly guards', () => {
  const rows = new Map<string, Map<string, unknown>>();
  const calls: Array<{ op: string; pluginId: string; scope: string; key: string }> = [];
  const backend: AgentToolStateBackend = {
    get(pluginId, scope, key) {
      calls.push({ op: 'get', pluginId, scope, key });
      return rows.get(pluginId)?.get(`${scope}\u0000${key}`);
    },
    set(pluginId, scope, key, value) {
      calls.push({ op: 'set', pluginId, scope, key });
      const bucket = rows.get(pluginId) ?? new Map<string, unknown>();
      bucket.set(`${scope}\u0000${key}`, value);
      rows.set(pluginId, bucket);
    },
    delete(pluginId, scope, key) {
      calls.push({ op: 'delete', pluginId, scope, key });
      return rows.get(pluginId)?.delete(`${scope}\u0000${key}`) ?? false;
    },
    keys(pluginId, scope) {
      calls.push({ op: 'keys', pluginId, scope, key: '' });
      const prefix = `${scope}\u0000`;
      return [...(rows.get(pluginId)?.keys() ?? [])]
        .filter((entry) => entry.startsWith(prefix))
        .map((entry) => entry.slice(prefix.length))
        .sort();
    },
    all(pluginId, scope) {
      calls.push({ op: 'all', pluginId, scope, key: '' });
      const prefix = `${scope}\u0000`;
      const out: Record<string, unknown> = {};
      for (const [entry, value] of rows.get(pluginId) ?? []) {
        if (entry.startsWith(prefix)) out[entry.slice(prefix.length)] = value;
      }
      return out;
    },
  };

  const alpha = createAgentToolState({
    pluginId: 'alpha',
    sessionId: 'ses_1',
    workspaceId: 'ws_1',
    readOnly: false,
    backend,
  });
  assert.equal(alpha.global.scope, 'global');
  assert.equal(alpha.workspace?.scope, 'workspace');
  assert.equal(alpha.session.scope, 'session');
  alpha.global.set('shared', 'g');
  alpha.workspace?.set('prefs', { compact: true });
  alpha.session.set('last', 'pause');
  assert.equal(alpha.global.get('shared'), 'g');
  assert.deepEqual(alpha.workspace?.all(), { prefs: { compact: true } });
  assert.deepEqual(alpha.session.keys(), ['last']);
  assert.equal(alpha.session.delete('last'), true);
  assert.equal(alpha.session.delete('last'), false);
  assert.ok(
    calls.some(
      (entry) =>
        entry.op === 'set' &&
        entry.pluginId === 'alpha' &&
        entry.scope === 'session:ses_1' &&
        entry.key === 'last',
    ),
  );
  assert.ok(calls.some((entry) => entry.pluginId === 'alpha' && entry.scope === 'workspace:ws_1'));

  // Same plugin + workspace, different session: global/workspace are shared, session is isolated.
  const alphaSession2 = createAgentToolState({
    pluginId: 'alpha',
    sessionId: 'ses_2',
    workspaceId: 'ws_1',
    readOnly: false,
    backend,
  });
  assert.equal(alphaSession2.global.get('shared'), 'g');
  assert.deepEqual(alphaSession2.workspace?.all(), { prefs: { compact: true } });
  assert.deepEqual(alphaSession2.session.all(), {});

  // Different plugin is fully isolated even for the global scope.
  const beta = createAgentToolState({
    pluginId: 'beta',
    sessionId: 'ses_1',
    workspaceId: 'ws_1',
    readOnly: false,
    backend,
  });
  assert.equal(beta.global.get('shared'), undefined);
  assert.deepEqual(beta.workspace?.all(), {});
  assert.deepEqual(beta.session.all(), {});

  // No workspaceId omits the workspace view entirely; invalid identifiers fail closed.
  const noWorkspace = createAgentToolState({
    pluginId: 'alpha',
    sessionId: 'ses_3',
    readOnly: true,
    backend,
  });
  assert.equal('workspace' in noWorkspace, false);
  expectHttpError(
    () =>
      createAgentToolState({
        pluginId: 'alpha',
        sessionId: '',
        readOnly: false,
        backend,
      }),
    'INVALID_AGENT_TOOL_CONTEXT',
  );
  expectHttpError(
    () =>
      createAgentToolState({
        pluginId: 'Bad.Plugin',
        sessionId: 'ses_1',
        readOnly: false,
        backend,
      }),
    'INVALID_AGENT_TOOL_CONTEXT',
  );

  const readOnly = createAgentToolState({
    pluginId: 'alpha',
    sessionId: 'ses_1',
    workspaceId: 'ws_1',
    readOnly: true,
    backend,
  });
  assert.equal(readOnly.global.get('shared'), 'g');
  const rowCountBefore = rows.get('alpha')?.size ?? 0;
  expectHttpError(() => readOnly.global.set('hacked', true), 'AGENT_TOOL_READ_ONLY');
  expectHttpError(() => readOnly.workspace?.set('hacked', true), 'AGENT_TOOL_READ_ONLY');
  expectHttpError(() => readOnly.session.set('hacked', true), 'AGENT_TOOL_READ_ONLY');
  expectHttpError(() => readOnly.session.delete('last'), 'AGENT_TOOL_READ_ONLY');
  assert.equal(rows.get('alpha')?.size ?? 0, rowCountBefore);
});

test('schema validator rejects duplicate type arrays and freezes valid type arrays', () => {
  const dup = validateAgentToolSchema({ type: ['string', 'string'] });
  assert.equal(dup.ok, false);
  assert.ok(dup.issues.some((issue) => issue.includes('duplicate type')));
  assert.equal(validateAgentToolArgs({ type: ['string', 'string'] }, 12345).ok, false);

  const registry = createAgentToolRegistry();
  const gen = registry.beginGeneration('beta');
  registry.registerTool(
    'beta',
    gen,
    {
      name: 'echo',
      description: 'Echo',
      inputSchema: { type: 'object', properties: { v: { type: ['string', 'null'] } } },
    },
    (args) => args,
  );
  const registered = registry.getTool('beta', 'echo');
  assert.ok(registered);
  const propType = (registered.inputSchema as { properties: { v: { type: readonly string[] } } }).properties.v
    .type;
  assert.ok(Object.isFrozen(propType));
});
