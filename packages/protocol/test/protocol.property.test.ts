/**
 * Property-based tests for `@dirijen/protocol` using `fast-check`.
 *
 * Verifies algebraic and structural invariants across:
 * - `defineAdapter`, `normalizeLaunchEnv`, `withLaunchEnv`
 * - `mergeMcpStatus` (precedence lattice, metadata fallback, defensive copies, sorting)
 * - `isCommandName` / `validCommands`
 * - `toDirijenEvent`, `toAttentionOptionKind`, `isHarnessState`, `isReportedState`
 * - Branded ID constructors/guards & `isRecord`
 * - `DirijenError` subclasses, `assert`, `never`, `assertNever`
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fc from 'fast-check';
import { type AdapterDefinition, defineAdapter, normalizeLaunchEnv, withLaunchEnv } from '../src/adapter.ts';
import {
  AdapterInvalidError,
  AdapterNotFoundError,
  AGENT_EVENT_TYPES,
  type AgentEvent,
  ATTENTION_KINDS,
  ATTENTION_OPTION_KINDS,
  ATTENTION_OUTCOMES,
  AttentionInvalidError,
  asAdapterId,
  asAgentId,
  asRequestId,
  asSessionId,
  assertNever,
  asTaskId,
  asTurnId,
  CONTRACT_VERSION,
  ContractMismatchError,
  DirijenError,
  ensureToolActivity,
  finalizeToolBlockActivity,
  HARNESS_STATES,
  InvalidStateError,
  isAdapterId,
  isAgentId,
  isCommandName,
  isHarnessState,
  isRecord,
  isReportedState,
  isRequestId,
  isSessionId,
  isTaskId,
  isTurnId,
  type McpServerConnectionState,
  type McpServerSource,
  type McpServerStatus,
  ModelError,
  mergeMcpStatus,
  mergeToolActivity,
  never,
  PERMISSION_MODE_IDS,
  PolicyRequiredError,
  assert as protocolAssert,
  REPORTED_STATES,
  SessionNotFoundError,
  StateLockedError,
  type StreamItem,
  TOOL_KINDS,
  TOOL_OPERATIONS,
  type ToolActivity,
  type ToolActivityInput,
  type ToolCallBlockLike,
  type ToolOperation,
  toAttentionOptionKind,
  toDirijenEvent,
  validCommands,
} from '../src/index.ts';
import { fcParams } from './setup-fc.ts';

const validSlugArb = fc
  .tuple(
    fc.constantFrom(...'abcdefghijklmnopqrstuvwxyz0123456789'.split('')),
    fc.stringMatching(/^[a-z0-9-]{0,20}$/),
  )
  .map(([first, rest]) => `${first}${rest}`);

const invalidSlugArb = fc.oneof(
  fc.constant(''),
  fc.stringMatching(/^-[a-z0-9-]{0,8}$/),
  fc.stringMatching(/^[a-z0-9]*[A-Z_ ][a-z0-9A-Z_ ]{0,8}$/),
);

const envKeyArb = fc.stringMatching(/^[A-Z][A-Z0-9_]{0,12}$/);
const envValArb = fc.string({ maxLength: 20 });

const mcpStateArb = fc.constantFrom<McpServerConnectionState>(
  'connected',
  'connecting',
  'failed',
  'needs_auth',
  'disabled',
  'configured',
);

const mcpSourceArb = fc.constantFrom<McpServerSource>('config', 'session', 'runtime');

const mcpEntryArb = fc.record({
  name: fc.oneof(fc.constant(''), fc.stringMatching(/^[a-z0-9_-]{1,10}$/)),
  status: mcpStateArb,
  source: mcpSourceArb,
  transport: fc.option(fc.constantFrom<'stdio' | 'http' | 'sse'>('stdio', 'http', 'sse'), {
    nil: undefined,
  }),
  target: fc.option(fc.string({ minLength: 1, maxLength: 20 }), { nil: undefined }),
  scope: fc.option(fc.constantFrom('user', 'project', 'dynamic'), { nil: undefined }),
  tools: fc.option(fc.array(fc.string({ minLength: 1, maxLength: 10 }), { maxLength: 4 }), {
    nil: undefined,
  }),
  error: fc.option(fc.string({ minLength: 1, maxLength: 20 }), { nil: undefined }),
}) as fc.Arbitrary<McpServerStatus>;

function makeMinimalDefinition(overrides: Partial<AdapterDefinition> = {}): AdapterDefinition {
  return {
    id: 'demo-tool',
    name: 'Demo Tool',
    auth: {
      allowed: ['none'],
      orchestratorConsumerOAuth: 'allowed',
      requiresUnmodifiedBinary: false,
    },
    probe: async () => ({
      installed: true,
      binary: 'demo-tool',
      version: '1.0.0',
      auth: { state: 'unknown' },
    }),
    async *run() {
      yield { type: 'turn.completed', stopReason: 'end_turn' };
    },
    ...overrides,
  };
}

test('property: defineAdapter accepts valid slugs, rejects invalid ones, and enforces attention/capability defaults', async () => {
  await fc.assert(
    fc.property(
      validSlugArb,
      fc.boolean(),
      fc.option(
        fc.constantFrom<'deny' | 'cancel' | 'defer' | 'allow_once'>('deny', 'cancel', 'defer', 'allow_once'),
        {
          nil: undefined,
        },
      ),
      fc.option(fc.constantFrom<'T1' | 'T2'>('T1', 'T2'), { nil: undefined }),
      fc.boolean(),
      (id, structured, onNoAnswer, tier, streaming) => {
        const adapter = defineAdapter(
          makeMinimalDefinition({
            id,
            ...(tier ? { tier } : {}),
            capabilities: { streaming },
            attention: { structured, outcomes: ['approved', 'rejected'] },
            ...(onNoAnswer !== undefined ? { onNoAnswer } : {}),
          }),
        );
        assert.equal(adapter.id, id);
        assert.equal(adapter.contract, CONTRACT_VERSION);
        assert.equal(adapter.tier, tier ?? 'T2');
        assert.equal(adapter.capabilities.streaming, streaming);
        assert.equal(adapter.capabilities.mcp, false);
        if (!structured && onNoAnswer === undefined) {
          assert.deepEqual(adapter.attention.outcomes, []);
        } else {
          assert.deepEqual(adapter.attention.outcomes, ['approved', 'rejected']);
        }
      },
    ),
    fcParams,
  );

  await fc.assert(
    fc.property(invalidSlugArb, (badId) => {
      assert.throws(
        () => defineAdapter(makeMinimalDefinition({ id: badId })),
        (error: unknown) =>
          error instanceof AdapterInvalidError &&
          error.code === 'ADAPTER_INVALID' &&
          error.name === 'AdapterInvalidError' &&
          /lowercase slug/.test(error.message) &&
          error.message.startsWith('defineAdapter.id:'),
      );
    }),
    fcParams,
  );

  assert.throws(
    () =>
      defineAdapter({
        ...makeMinimalDefinition(),
        // @ts-expect-error runtime authoring guard receives an invalid value
        run: null,
      }),
    (error: unknown) =>
      error instanceof AdapterInvalidError &&
      error.code === 'ADAPTER_INVALID' &&
      /'run' is required/.test(error.message),
  );
  assert.throws(
    () =>
      defineAdapter({
        ...makeMinimalDefinition(),
        // @ts-expect-error runtime authoring guard receives an invalid value
        probe: null,
      }),
    (error: unknown) =>
      error instanceof AdapterInvalidError &&
      error.code === 'ADAPTER_INVALID' &&
      /'probe' is required/.test(error.message),
  );
});

test('property: normalizeLaunchEnv handles undefined, maps, and KEY=VALUE lists with malformed entries', async () => {
  assert.deepEqual(normalizeLaunchEnv(undefined), {});

  await fc.assert(
    fc.property(fc.dictionary(envKeyArb, envValArb, { maxKeys: 10 }), (rawRecord) => {
      const record = { ...rawRecord };
      const normalized = normalizeLaunchEnv(record);
      assert.deepEqual(normalized, record);
      assert.notEqual(normalized, record);

      const asList = Object.entries(record).map(([k, v]) => ` ${k} =${v}`);
      assert.deepEqual(normalizeLaunchEnv(asList), record);
    }),
    fcParams,
  );

  await fc.assert(
    fc.property(
      fc.array(
        fc.oneof(
          fc.constant('NO_EQUALS'),
          fc.constant('=leading-equals'),
          fc.constant('   =blank-key'),
          fc.tuple(envKeyArb, envValArb).map(([k, v]) => `${k}=${v}`),
        ),
        { maxLength: 20 },
      ),
      (entries) => {
        const result = normalizeLaunchEnv(entries);
        for (const key of Object.keys(result)) {
          assert.ok(key.length > 0 && key === key.trim());
        }
      },
    ),
    fcParams,
  );

  // @ts-expect-error runtime guard ignores malformed non-string entries
  assert.deepEqual(normalizeLaunchEnv([42, 'A=1']), { A: '1' });
});

test('property: withLaunchEnv is identity for empty env and overrides caller env across all adapter methods', async () => {
  const baseMinimal = defineAdapter(makeMinimalDefinition());
  assert.equal(withLaunchEnv(baseMinimal, undefined), baseMinimal);
  assert.equal(withLaunchEnv(baseMinimal, {}), baseMinimal);
  assert.equal(withLaunchEnv(baseMinimal, ['invalid', '=empty']), baseMinimal);

  const wrappedMinimal = withLaunchEnv(baseMinimal, { FIXED: '1' });
  assert.equal(wrappedMinimal.openSession, undefined);
  assert.equal(wrappedMinimal.models, undefined);
  assert.equal(wrappedMinimal.quota, undefined);
  assert.equal(wrappedMinimal.login, undefined);
  assert.equal(wrappedMinimal.listNativeSessions, undefined);
  assert.equal(wrappedMinimal.readNativeHistory, undefined);
  assert.equal(wrappedMinimal.listMcpServers, undefined);

  await fc.assert(
    fc.asyncProperty(
      fc.dictionary(envKeyArb, envValArb, { minKeys: 1, maxKeys: 5 }),
      fc.dictionary(envKeyArb, envValArb, { maxKeys: 5 }),
      fc.boolean(),
      async (fixedEnv, callerEnv, useListForm) => {
        const seen: Record<string, Record<string, string> | undefined> = {};
        const full = defineAdapter(
          makeMinimalDefinition({
            probe: async (env) => {
              seen['probe'] = env;
              return { installed: true, binary: 'demo-tool', version: '1', auth: { state: 'unknown' } };
            },
            async *run(opts) {
              seen['run'] = opts.env;
              yield { type: 'turn.completed', stopReason: 'end_turn' };
            },
            openSession: async (launch) => {
              seen['openSession'] = launch.env;
              return {
                nativeId: null,
                async *send() {
                  yield { type: 'turn.completed', stopReason: 'end_turn' };
                },
                async close() {},
              };
            },
            models: async (env) => {
              seen['models'] = env;
              return [];
            },
            quota: async (env) => {
              seen['quota'] = env;
              return [];
            },
            login: async (opts) => {
              seen['login'] = opts?.env;
              return { ok: true, detail: 'ok' };
            },
            listNativeSessions: async (opts) => {
              seen['listNativeSessions'] = opts.env;
              return [];
            },
            readNativeHistory: async (opts) => {
              seen['readNativeHistory'] = opts.env;
              return { messages: [] };
            },
            listMcpServers: async (opts) => {
              seen['listMcpServers'] = opts.env;
              return [];
            },
          }),
        );

        const launchEnv = useListForm ? Object.entries(fixedEnv).map(([k, v]) => `${k}=${v}`) : fixedEnv;
        const wrapped = withLaunchEnv(full, launchEnv);
        const expected = { ...callerEnv, ...fixedEnv };

        await wrapped.probe(callerEnv);
        for await (const _ of wrapped.run({
          sessionId: 's',
          cwd: '/workspace',
          prompt: 'hi',
          env: callerEnv,
          attention: { canAsk: false, interactive: false, onNoAnswer: 'deny' },
        })) {
          /* drain */
        }
        await wrapped.openSession?.({ sessionId: 's', cwd: '/workspace', env: callerEnv });
        await wrapped.models?.(callerEnv);
        await wrapped.quota?.(callerEnv);
        await wrapped.login?.({ env: callerEnv });
        await wrapped.listNativeSessions?.({ cwd: '/workspace', env: callerEnv });
        await wrapped.readNativeHistory?.({ nativeId: 'n', cwd: '/workspace', env: callerEnv });
        await wrapped.listMcpServers?.({ cwd: '/workspace', env: callerEnv });

        for (const key of Object.keys(seen)) {
          assert.deepEqual(seen[key], expected, `${key} env mismatch`);
        }
      },
    ),
    { ...fcParams, numRuns: Math.min(fcParams.numRuns, 100) },
  );
});

test('property: mergeMcpStatus obeys source priority, fallback preservation, sorting, and defensive copying', async () => {
  const priority: Record<McpServerSource, number> = { config: 1, session: 2, runtime: 3 };

  await fc.assert(
    fc.property(
      fc.array(fc.option(fc.array(mcpEntryArb, { maxLength: 8 }), { nil: undefined }), { maxLength: 5 }),
      (layers) => {
        const merged = mergeMcpStatus(...layers);

        // 1. Names are non-empty, unique, and sorted by localeCompare.
        for (let i = 0; i < merged.length; i += 1) {
          const item = merged[i] as McpServerStatus;
          assert.ok(item.name.length > 0);
          if (i > 0) {
            const prev = merged[i - 1] as McpServerStatus;
            assert.ok(prev.name.localeCompare(item.name) < 0);
          }
        }

        // 2. For every server name present, winning source has maximal priority among inputs.
        const flat = layers.flatMap((l) => l ?? []).filter((e) => e.name.length > 0);
        const names = new Set(flat.map((e) => e.name));
        assert.equal(merged.length, names.size);

        for (const item of merged) {
          const candidates = flat.filter((e) => e.name === item.name);
          const maxPrio = Math.max(...candidates.map((c) => priority[c.source]));
          assert.equal(priority[item.source], maxPrio);
          // The last candidate at maxPrio decides status and error.
          const lastWinner = [...candidates].reverse().find((c) => priority[c.source] === maxPrio);
          assert.equal(item.status, lastWinner?.status);
          assert.equal(item.error, lastWinner?.error);
        }

        // 3. Idempotent when re-merged as a single layer.
        assert.deepEqual(mergeMcpStatus(merged), merged);
      },
    ),
    fcParams,
  );

  // Explicit check that lower-priority metadata fills missing fields on higher-priority winner,
  // and mutating returned tools array never mutates input.
  const inputTools = ['read', 'write'];
  const merged = mergeMcpStatus(
    [{ name: 'srv', status: 'connected', source: 'runtime' }],
    [
      {
        name: 'srv',
        status: 'failed',
        source: 'config',
        transport: 'stdio',
        target: 'npx demo',
        scope: 'user',
        tools: inputTools,
        error: 'stale config error',
      },
    ],
  );
  assert.deepEqual(merged, [
    {
      name: 'srv',
      status: 'connected',
      source: 'runtime',
      transport: 'stdio',
      target: 'npx demo',
      scope: 'user',
      tools: ['read', 'write'],
    },
  ]);
  merged[0]?.tools?.push('mutated');
  assert.deepEqual(inputTools, ['read', 'write']);
});

test('property: isCommandName and validCommands reject empty or whitespace names', async () => {
  await fc.assert(
    fc.property(fc.string({ maxLength: 30 }), (name) => {
      const expected = name.length > 0 && !/\s/.test(name);
      assert.equal(isCommandName(name), expected);
    }),
    fcParams,
  );

  await fc.assert(
    fc.property(
      fc.array(
        fc.record({
          name: fc.string({ maxLength: 15 }),
          description: fc.string({ maxLength: 30 }),
        }),
        { maxLength: 15 },
      ),
      (commands) => {
        const filtered = validCommands(commands);
        assert.ok(filtered.every((c) => isCommandName(c.name)));
        assert.equal(filtered.length, commands.filter((c) => isCommandName(c.name)).length);
      },
    ),
    fcParams,
  );
});

test('property: toDirijenEvent flattens agent items and drops runtime items', async () => {
  const agentEventArb: fc.Arbitrary<AgentEvent> = fc.oneof(
    fc.record({ type: fc.constant('text.delta' as const), text: fc.string({ maxLength: 20 }) }),
    fc.record({ type: fc.constant('turn.started' as const) }),
    fc.record({
      type: fc.constant('turn.completed' as const),
      stopReason: fc.constantFrom('end_turn', 'cancelled'),
    }),
  );

  await fc.assert(
    fc.property(
      fc.nat({ max: 10_000 }),
      fc.nat({ max: 1_000_000 }),
      fc.string({ minLength: 1, maxLength: 10 }),
      fc.string({ minLength: 1, maxLength: 10 }),
      fc.option(fc.string({ minLength: 1, maxLength: 10 }), { nil: null }),
      fc.option(fc.string({ minLength: 1, maxLength: 10 }), { nil: undefined }),
      agentEventArb,
      (seq, at, sessionId, adapterId, parentSessionId, turnId, event) => {
        const agentItem: StreamItem = {
          stream: 'agent',
          seq,
          at,
          sessionId,
          adapterId,
          parentSessionId,
          ...(turnId ? { turnId } : {}),
          event,
        };
        const flat = toDirijenEvent(agentItem);
        assert.ok(flat !== null);
        assert.equal(flat.type, event.type);
        assert.equal(flat.seq, seq);
        assert.equal(flat.at, at);
        assert.equal(flat.sessionId, sessionId);
        assert.equal(flat.adapterId, adapterId);
        assert.equal(flat.parentSessionId, parentSessionId);
        if (turnId) {
          assert.equal(flat.turnId, turnId);
        } else {
          assert.equal('turnId' in flat, false);
        }

        const runtimeItem: StreamItem = {
          stream: 'runtime',
          seq,
          at,
          sessionId,
          event: { type: 'session.closed', sessionId },
        };
        assert.equal(toDirijenEvent(runtimeItem), null);
      },
    ),
    fcParams,
  );
});

test('property: state, attention option, and ID guards match exact domain vocabularies', async () => {
  await fc.assert(
    fc.property(fc.anything(), (value) => {
      const expectedHarness =
        typeof value === 'string' && (HARNESS_STATES as readonly string[]).includes(value);
      const expectedReported =
        typeof value === 'string' && (REPORTED_STATES as readonly string[]).includes(value);
      assert.equal(isHarnessState(value), expectedHarness);
      assert.equal(isReportedState(value), expectedReported);

      const expectedOption =
        typeof value === 'string' && (ATTENTION_OPTION_KINDS as readonly string[]).includes(value)
          ? value
          : 'other';
      assert.equal(toAttentionOptionKind(value), expectedOption);

      const expectedNonEmptyString = typeof value === 'string' && value.length > 0;
      assert.equal(isSessionId(value), expectedNonEmptyString);
      assert.equal(isTurnId(value), expectedNonEmptyString);
      assert.equal(isAdapterId(value), expectedNonEmptyString);
      assert.equal(isRequestId(value), expectedNonEmptyString);
      assert.equal(isTaskId(value), expectedNonEmptyString);
      assert.equal(isAgentId(value), expectedNonEmptyString);

      const expectedRecord = typeof value === 'object' && value !== null && !Array.isArray(value);
      assert.equal(isRecord(value), expectedRecord);
    }),
    fcParams,
  );

  for (const s of HARNESS_STATES) assert.equal(isHarnessState(s), true);
  for (const s of REPORTED_STATES) assert.equal(isReportedState(s), true);
  for (const k of ATTENTION_OPTION_KINDS) assert.equal(toAttentionOptionKind(k), k);

  await fc.assert(
    fc.property(fc.string({ minLength: 1, maxLength: 20 }), (raw) => {
      assert.equal(asSessionId(raw), raw);
      assert.equal(asTurnId(raw), raw);
      assert.equal(asAdapterId(raw), raw);
      assert.equal(asRequestId(raw), raw);
      assert.equal(asTaskId(raw), raw);
      assert.equal(asAgentId(raw), raw);
    }),
    fcParams,
  );

  assert.ok(ATTENTION_KINDS.length === 7);
  assert.ok(ATTENTION_OUTCOMES.length === 8);
  assert.ok(AGENT_EVENT_TYPES.length > 0);
  assert.ok(TOOL_KINDS.length > 0);
  assert.ok(PERMISSION_MODE_IDS.length > 0);
});

test('property: DirijenError subclasses, assert, never, and assertNever preserve codes, names, and messages', async () => {
  await fc.assert(
    fc.property(
      fc.string({ minLength: 1, maxLength: 20 }),
      fc.string({ minLength: 1, maxLength: 20 }),
      fc.array(fc.string({ minLength: 1, maxLength: 10 }), { maxLength: 4 }),
      fc.integer({ min: 1, max: 99_999 }),
      fc.constantFrom<'MODEL_UNSUPPORTED' | 'MODEL_UNKNOWN' | 'MODEL_REJECTED'>(
        'MODEL_UNSUPPORTED',
        'MODEL_UNKNOWN',
        'MODEL_REJECTED',
      ),
      (a, b, known, pid, modelCode) => {
        const base = new DirijenError('ADAPTER_FAILED', a, b);
        assert.equal(base.name, 'DirijenError');
        assert.equal(base.code, 'ADAPTER_FAILED');
        assert.equal(base.message, a);
        assert.equal(base.hint, b);

        const mismatch = new ContractMismatchError(a, pid);
        assert.equal(mismatch.name, 'ContractMismatchError');
        assert.equal(mismatch.code, 'CONTRACT_MISMATCH');
        assert.ok(mismatch.message.includes(a));

        const notFound = new AdapterNotFoundError(a, known);
        assert.equal(notFound.name, 'AdapterNotFoundError');
        assert.equal(notFound.code, 'ADAPTER_NOT_FOUND');
        assert.ok(
          known.length > 0
            ? notFound.hint?.includes(known[0] as string)
            : notFound.hint?.includes('no adapters are installed'),
        );

        const invalid = new AdapterInvalidError(a, b);
        assert.equal(invalid.name, 'AdapterInvalidError');
        assert.equal(invalid.code, 'ADAPTER_INVALID');

        const sessionMissing = new SessionNotFoundError(a);
        assert.equal(sessionMissing.name, 'SessionNotFoundError');
        assert.equal(sessionMissing.code, 'SESSION_NOT_FOUND');

        const invalidState = new InvalidStateError(a, b);
        assert.equal(invalidState.name, 'InvalidStateError');
        assert.equal(invalidState.code, 'INVALID_STATE');

        const locked = new StateLockedError(a, pid);
        assert.equal(locked.name, 'StateLockedError');
        assert.equal(locked.code, 'STATE_LOCKED');

        const modelErr = new ModelError(modelCode, a, b);
        assert.equal(modelErr.name, 'ModelError');
        assert.equal(modelErr.code, modelCode);

        const policyErr = new PolicyRequiredError(a);
        assert.equal(policyErr.name, 'PolicyRequiredError');
        assert.equal(policyErr.code, 'POLICY_REQUIRED');

        const attErr = new AttentionInvalidError(a);
        assert.equal(attErr.name, 'AttentionInvalidError');
        assert.equal(attErr.code, 'ATTENTION_INVALID');

        // protocolAssert passes on truthy and throws DirijenError on falsy
        protocolAssert(true, a);
        assert.throws(
          () => protocolAssert(false, a),
          (err: unknown) =>
            err instanceof DirijenError && err.code === 'INVALID_STATE' && err.message.includes(a),
        );

        // never / assertNever always throw INVALID_STATE
        assert.throws(
          () => never(a as never),
          (err: unknown) => err instanceof DirijenError && err.code === 'INVALID_STATE',
        );
        assert.throws(
          () => assertNever(a as never, b),
          (err: unknown) => err instanceof DirijenError && err.message.includes(b),
        );
      },
    ),
    fcParams,
  );
});

test('property: mergeToolActivity is monotonic and finalizeToolBlockActivity is idempotent', async () => {
  const opArb = fc.constantFrom<ToolOperation>(...TOOL_OPERATIONS);
  const nonEmptyStr = fc.string({ minLength: 1, maxLength: 20 });
  const activityArb: fc.Arbitrary<ToolActivity> = fc.record(
    {
      operation: opArb,
      label: nonEmptyStr,
      nativeName: nonEmptyStr,
      subject: fc.oneof(
        fc.record({ type: fc.constant('file' as const), path: nonEmptyStr }),
        fc.record({ type: fc.constant('command' as const), command: nonEmptyStr }),
        fc.record({ type: fc.constant('text' as const), text: nonEmptyStr }),
        fc.record({ type: fc.constant('none' as const) }),
      ),
      input: fc.dictionary(fc.string({ minLength: 1, maxLength: 8 }), fc.string({ maxLength: 12 }), {
        maxKeys: 3,
      }),
      content: fc.array(
        fc.record({ type: fc.constant('text' as const), text: fc.string({ maxLength: 24 }) }),
        {
          maxLength: 3,
        },
      ),
      error: fc.string({ maxLength: 24 }),
    },
    { requiredKeys: ['operation'] },
  );

  await fc.assert(
    fc.property(activityArb, opArb, (base, patchOp) => {
      const mergedOther = mergeToolActivity(base, {
        operation: 'other',
        nativeName: '',
        subject: { type: 'none' },
        input: {},
      });
      assert.equal(mergedOther?.operation, base.operation);
      if (base.nativeName) assert.equal(mergedOther?.nativeName, base.nativeName);
      if (base.subject && base.subject.type !== 'none') {
        assert.deepEqual(mergedOther?.subject, base.subject);
      }

      const patch: ToolActivityInput = { operation: patchOp };
      const mergedShell = mergeToolActivity(base, patch);
      if (base.operation !== 'other' && base.operation !== 'shell' && patchOp === 'shell') {
        assert.equal(mergedShell?.operation, base.operation);
      }

      const firstText = base.content?.[0]?.type === 'text' ? base.content[0].text : undefined;
      const block: ToolCallBlockLike = {
        type: 'tool_call',
        id: 'tc_prop',
        name: base.nativeName ?? 'tool',
        status: base.error ? 'failed' : 'ok',
        activity: base,
        input: base.input,
        ...(firstText !== undefined ? { output: firstText } : {}),
      };
      const once = finalizeToolBlockActivity(block);
      const twice = finalizeToolBlockActivity({ ...block, activity: once });
      assert.deepEqual(twice, once);
      assert.equal(typeof ensureToolActivity(block).operation, 'string');
    }),
    fcParams,
  );
});
