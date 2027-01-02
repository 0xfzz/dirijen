/**
 * Property-based invariants for the Pi wrapper's pure translation layer.
 *
 * `mapping.test.ts` pins hand-picked frames; these properties quantify over
 * generated names, tool args, usage records, UI frames, session JSONL lines,
 * and model refs. The load-bearing claims are the ones live RPC traffic
 * depends on: unknown Pi events degrade to inert `raw` events instead of
 * throwing, UI answers always echo the request id they belong to, usage
 * context-token sums stay consistent with their parts, and persisted-session
 * parsing stamps every folded message with the requested session id.
 *
 * Generation is constructive over small pools of realistic values (tool names
 * `read`/`bash`/`edit`, levels `off`..`xhigh`, `provider/model` refs), so
 * collisions — duplicate levels, a slash inside a model id, a 429 hiding in a
 * numeric suffix — are exercised rather than hoped for. `fc.pre` is used only
 * where a precondition really is a filter (digit suffixes that must not
 * smuggle a status code past an earlier regex, distinct simple paths).
 * Lookup-map keys are generated as arbitrary strings, including inherited
 * `Object.prototype` names (`toString`, `constructor`, `__proto__`): those
 * are ordinary unknown names to the mappers and must never resolve as
 * entries (regression: plain-object indexing used to leak them).
 */

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  AGENT_EVENT_TYPES,
  type AgentEvent,
  type AttentionOutcome,
  type FailureClass,
  type ToolKind,
  type Usage,
} from '@dirijen/protocol';
import * as fc from 'fast-check';
import {
  classifyFailure,
  createPiEventState,
  eventsFromPiRecord,
  extractContentText,
  thinkingOptions,
  toolKindFor,
  toolLocationsFor,
  usageFromPi,
} from '../src/pi-events.ts';
import { foldPiTranscript } from '../src/pi-history.ts';
import { formatModelRef, resolveModelTarget } from '../src/pi-models.ts';
import { describePiSessionHead, encodePiSessionDir, piAgentDir, piSessionsRoot } from '../src/pi-sessions.ts';
import { uiNoticeEvents, uiRequestDraft, uiResponseFor } from '../src/pi-ui.ts';
import { fcParams } from './setup-fc.ts';

/** Mirror of the shared `str` reader: a present value only when a non-empty string. */
const nonEmptyStr = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined;

/** Mirror of the shared `num` reader: a present value only when a finite number. */
const finiteNum = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;

/** Build a JSON-ish record with `undefined` fields truly absent (harness payloads omit them). */
function present(entries: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(entries)) {
    if (value !== undefined) out[key] = value;
  }
  return out;
}

const AGENT_EVENT_TYPE_SET = new Set<string>(AGENT_EVENT_TYPES);
const FAILURE_CLASSES: readonly FailureClass[] = [
  'usage_limit',
  'rate_limit',
  'auth',
  'provider_error',
  'transport_error',
  'harness_crash',
  'unknown',
];

test('property: toolKindFor maps the built-in table and falls back to other for custom names', async () => {
  const table: ReadonlyArray<readonly [string, ToolKind]> = [
    ['read', 'read'],
    ['ls', 'read'],
    ['find', 'read'],
    ['grep', 'search'],
    ['edit', 'edit'],
    ['write', 'edit'],
    ['bash', 'execute'],
    ['powershell', 'execute'],
  ];
  await fc.assert(
    fc.property(fc.constantFrom(...table), ([name, expected]) => {
      assert.equal(toolKindFor(name), expected);
    }),
    fcParams,
  );

  await fc.assert(
    fc.property(fc.stringMatching(/^custom_[a-z0-9]{1,8}$/), (name) => {
      assert.equal(toolKindFor(name), 'other');
    }),
    fcParams,
  );

  // Arbitrary names — including Object.prototype keys — are always a ToolKind.
  const TOOL_KINDS: ReadonlySet<string> = new Set([
    'read',
    'edit',
    'delete',
    'move',
    'search',
    'execute',
    'think',
    'fetch',
    'other',
  ]);
  await fc.assert(
    fc.property(fc.string({ maxLength: 16 }), (name) => {
      assert.ok(TOOL_KINDS.has(toolKindFor(name)), `toolKindFor(${JSON.stringify(name)})`);
    }),
    fcParams,
  );
});

test('property: toolLocationsFor never throws and resolves path/line by field precedence', async () => {
  const lineSourceArb = fc.oneof(
    fc.constant(undefined),
    fc.integer({ min: -10, max: 1000 }),
    fc.string({ maxLength: 5 }),
    fc.boolean(),
    fc.constant(null),
  );
  const argsArb = fc.record({
    path: fc.oneof(fc.constant(undefined), fc.string({ maxLength: 12 }), fc.integer(), fc.constant(null)),
    offset: lineSourceArb,
    line: lineSourceArb,
    startLine: lineSourceArb,
  });
  await fc.assert(
    fc.property(argsArb, (args) => {
      const result = toolLocationsFor(args);
      const path = nonEmptyStr(args.path);
      if (path === undefined) {
        assert.equal(result, undefined);
        return;
      }
      const line = finiteNum(args.offset) ?? finiteNum(args.line) ?? finiteNum(args.startLine);
      assert.deepEqual(result, line !== undefined ? [{ path, line }] : [{ path }]);
    }),
    fcParams,
  );

  await fc.assert(
    fc.property(fc.anything(), (value) => {
      const result = toolLocationsFor(value);
      if (result === undefined) return;
      assert.equal(result.length, 1);
      const location = result[0];
      assert.ok(location !== undefined && typeof location.path === 'string' && location.path !== '');
      if (location.line !== undefined) assert.ok(Number.isFinite(location.line));
    }),
    fcParams,
  );
});

test('property: extractContentText never throws, returns strings verbatim, and joins text blocks in order', async () => {
  await fc.assert(
    fc.property(fc.anything(), (value) => {
      const out = extractContentText(value);
      assert.ok(out === undefined || typeof out === 'string');
      if (typeof value === 'string') assert.equal(out, value);
    }),
    fcParams,
  );

  await fc.assert(
    fc.property(
      fc.array(fc.string({ minLength: 1, maxLength: 12 }), { minLength: 1, maxLength: 6 }),
      (texts) => {
        const blocks = texts.flatMap((text, index) =>
          index % 2 === 0
            ? [{ type: 'text', text }]
            : [null, { type: 'image', data: 'x' }, { type: 'text', text }],
        );
        assert.equal(extractContentText({ content: blocks }), texts.join('\n'));
      },
    ),
    fcParams,
  );
});

test('property: usageFromPi maps fields exactly, sums context tokens, and only yields finite numbers', async () => {
  const optionalCountArb = fc.option(fc.integer({ min: 0, max: 100_000 }), { nil: undefined });
  await fc.assert(
    fc.property(
      fc.record({
        input: optionalCountArb,
        output: optionalCountArb,
        cacheRead: optionalCountArb,
        cacheWrite: optionalCountArb,
        cost: fc.option(fc.double({ min: 0, max: 100, noNaN: true }), { nil: undefined }),
      }),
      fc.oneof(
        fc.constant(undefined),
        fc.integer({ min: -5, max: 0 }),
        fc.integer({ min: 1, max: 1_000_000 }),
      ),
      ({ input, output, cacheRead, cacheWrite, cost }, contextWindow) => {
        const raw = present({
          input,
          output,
          cacheRead,
          cacheWrite,
          ...(cost !== undefined ? { cost: { total: cost } } : {}),
        });
        const usage = usageFromPi(raw, contextWindow);
        if (
          input === undefined &&
          output === undefined &&
          cacheRead === undefined &&
          cacheWrite === undefined &&
          cost === undefined
        ) {
          assert.equal(usage, undefined);
          return;
        }
        const expected: Usage = {
          ...(input !== undefined ? { inputTokens: input } : {}),
          ...(output !== undefined ? { outputTokens: output } : {}),
          ...(cacheRead !== undefined ? { cachedInputTokens: cacheRead } : {}),
          ...(cacheWrite !== undefined ? { cacheWriteTokens: cacheWrite } : {}),
          ...(cost !== undefined ? { costUsd: cost } : {}),
          ...(input !== undefined || cacheRead !== undefined || cacheWrite !== undefined
            ? { contextTokens: (input ?? 0) + (cacheRead ?? 0) + (cacheWrite ?? 0) }
            : {}),
          ...(contextWindow !== undefined && contextWindow > 0 ? { contextWindow } : {}),
        };
        assert.deepEqual(usage, expected);
        for (const value of Object.values(expected)) {
          assert.ok(typeof value === 'number' && value >= 0, 'generated usage fields stay non-negative');
        }
      },
    ),
    fcParams,
  );

  await fc.assert(
    fc.property(
      fc.anything(),
      fc.oneof(fc.constant(undefined), fc.integer({ min: -100, max: 100_000 })),
      (raw, contextWindow) => {
        const usage = usageFromPi(raw, contextWindow);
        if (usage === undefined) return;
        for (const value of Object.values(usage)) {
          assert.ok(typeof value === 'number' && Number.isFinite(value));
        }
        if (contextWindow !== undefined)
          assert.equal(usage.contextWindow, contextWindow > 0 ? contextWindow : undefined);
      },
    ),
    fcParams,
  );
});

test('property: thinkingOptions offers exactly the current level among the levels, and nothing for a single level', async () => {
  const levelArb = fc.constantFrom('off', 'low', 'medium', 'high', 'xhigh');
  await fc.assert(
    fc.property(fc.array(levelArb, { minLength: 2, maxLength: 5 }), levelArb, (levels, current) => {
      fc.pre(levels.includes(current));
      const options = thinkingOptions(current, levels);
      assert.equal(options.length, 1);
      const option = options[0];
      assert.ok(option !== undefined);
      assert.equal(option.id, 'thinkingLevel');
      assert.equal(option.category, 'thought');
      assert.equal(option.type, 'select');
      assert.equal(option.current, current);
      assert.deepEqual(
        option.choices?.map((choice) => choice.value),
        levels,
        'choices preserve the offered level order',
      );
      assert.deepEqual(
        option.choices?.map((choice) => choice.name),
        levels,
      );
    }),
    fcParams,
  );

  await fc.assert(
    fc.property(fc.array(levelArb, { maxLength: 1 }), fc.string({ maxLength: 12 }), (levels, current) => {
      assert.deepEqual(thinkingOptions(current, levels), []);
    }),
    fcParams,
  );
});

test('property: classifyFailure always returns an allowed class and keyword phrases keep their precedence', async () => {
  await fc.assert(
    fc.property(fc.string({ maxLength: 40 }), (message) => {
      assert.ok(FAILURE_CLASSES.includes(classifyFailure(message)));
    }),
    fcParams,
  );

  const phrases: ReadonlyArray<readonly [string, FailureClass]> = [
    ['429 too many requests', 'rate_limit'],
    ['rate limit exceeded', 'rate_limit'],
    ['quota exhausted', 'usage_limit'],
    ['usage limit reached', 'usage_limit'],
    ['billing failed', 'usage_limit'],
    ['401 unauthorized', 'auth'],
    ['invalid api key', 'auth'],
    ['ECONNRESET socket hangup', 'transport_error'],
    ['network transport error', 'transport_error'],
    ['unexpected internal fault', 'provider_error'],
    ['', 'provider_error'],
  ];
  await fc.assert(
    fc.property(
      fc.constantFrom(...phrases),
      fc.stringMatching(/^[0-9]{1,4}$/),
      ([phrase, expected], suffix) => {
        // Digits cannot spell a usage/auth/transport keyword, but a 429/401/403
        // substring would win an earlier regex than the phrase under test.
        fc.pre(!/(429|401|403)/.test(suffix));
        assert.equal(classifyFailure(`${phrase} ${suffix}`), expected);
      },
    ),
    fcParams,
  );
});

test('property: eventsFromPiRecord never throws on arbitrary records and only emits known event types', async () => {
  const textArb = fc.string({ maxLength: 12 });
  const junkScalarArb = fc.oneof(
    fc.constant(undefined),
    fc.constant(null),
    fc.string({ maxLength: 8 }),
    fc.integer({ min: -5, max: 100 }),
    fc.boolean(),
  );
  const usageRecordArb = fc.record({
    input: fc.integer({ min: 0, max: 10_000 }),
    output: fc.integer({ min: 0, max: 10_000 }),
    cacheRead: fc.integer({ min: 0, max: 10_000 }),
    cacheWrite: fc.integer({ min: 0, max: 10_000 }),
    cost: fc.record({ total: fc.double({ min: 0, max: 10, noNaN: true }) }),
  });
  const contentArb = fc.oneof(
    fc.constant(undefined),
    fc.string({ maxLength: 12 }),
    fc.array(fc.record({ type: fc.constantFrom('text', 'image'), text: textArb }), { maxLength: 3 }),
  );
  const piTypeArb = fc.constantFrom(
    'agent_start',
    'message_update',
    'message_end',
    'tool_execution_start',
    'tool_execution_update',
    'tool_execution_end',
    'bash_execution_update',
    'compaction_start',
    'compaction_end',
    'auto_retry_start',
    'auto_retry_end',
    'session_info_changed',
    'thinking_level_changed',
    'extension_error',
    'agent_settled',
    'turn_start',
    'future_event',
  );
  const recordArb = fc.record({
    // Arbitrary type/tool-name strings, Object.prototype keys included: the
    // mappers must probe their fallback paths, never inherited members.
    type: fc.oneof(
      piTypeArb,
      fc.string({ maxLength: 12 }),
      fc.constant(undefined),
      fc.constant(null),
      fc.integer(),
    ),
    toolCallId: junkScalarArb,
    toolName: fc.oneof(
      fc.constantFrom('read', 'bash', 'edit', 'grep', 'custom'),
      fc.string({ maxLength: 12 }),
      fc.constant(undefined),
      fc.constant(null),
    ),
    args: fc.oneof(
      fc.constant(undefined),
      fc.constant(null),
      fc.record({ path: fc.string({ maxLength: 12 }), offset: fc.integer({ min: 0, max: 100 }) }),
      fc.string({ maxLength: 8 }),
      fc.array(textArb, { maxLength: 3 }),
    ),
    assistantMessageEvent: fc.oneof(
      fc.constant(undefined),
      fc.constant(null),
      fc.record({
        type: fc.constantFrom('text_delta', 'thinking_delta', 'error', 'toolcall_delta'),
        delta: textArb,
        reason: textArb,
        error: fc.record({ errorMessage: textArb }),
      }),
    ),
    message: fc.oneof(
      fc.constant(undefined),
      fc.constant(null),
      fc.record({
        role: fc.constantFrom('assistant', 'user', 'system'),
        stopReason: fc.constantFrom('stop', 'error', 'aborted', 'length', ''),
        errorMessage: textArb,
        usage: usageRecordArb,
      }),
    ),
    result: fc.oneof(
      fc.constant(undefined),
      fc.record({
        content: contentArb,
        tokensBefore: fc.integer({ min: 0, max: 1000 }),
        estimatedTokensAfter: fc.integer({ min: 0, max: 1000 }),
      }),
      fc.string({ maxLength: 12 }),
    ),
    partialResult: fc.oneof(
      fc.constant(undefined),
      fc.record({ content: contentArb }),
      fc.string({ maxLength: 12 }),
    ),
    id: junkScalarArb,
    delta: textArb,
    attempt: fc.oneof(fc.integer({ min: 0, max: 5 }), fc.constant(undefined), fc.string({ maxLength: 4 })),
    maxAttempts: fc.integer({ min: 0, max: 5 }),
    delayMs: fc.integer({ min: 0, max: 5000 }),
    errorMessage: textArb,
    finalError: textArb,
    level: fc.oneof(fc.constantFrom('low', 'medium', 'high', 'off'), textArb),
    name: textArb,
    extensionPath: textArb,
    error: textArb,
    aborted: fc.boolean(),
    isError: fc.boolean(),
    success: fc.boolean(),
  });

  await fc.assert(
    fc.property(
      recordArb,
      fc.array(fc.constantFrom('off', 'low', 'medium', 'high'), { maxLength: 4 }),
      fc.oneof(fc.constant(undefined), fc.integer({ min: 1, max: 200_000 })),
      (record, levels, contextWindow) => {
        const state = createPiEventState({
          availableThinkingLevels: levels,
          ...(contextWindow === undefined ? {} : { contextWindow }),
        });
        const events = eventsFromPiRecord({ ...record }, state);
        assert.ok(Array.isArray(events));
        for (const event of events) {
          assert.ok(
            AGENT_EVENT_TYPE_SET.has(event.type),
            `emitted type ${event.type} is in AGENT_EVENT_TYPES`,
          );
        }
      },
    ),
    fcParams,
  );

  await fc.assert(
    fc.property(
      fc.record({
        type: fc.stringMatching(/^future_[a-z]{1,6}$/),
        x: fc.integer(),
        note: fc.string({ maxLength: 8 }),
      }),
      (extra) => {
        const record = { ...extra };
        assert.deepEqual(eventsFromPiRecord(record, createPiEventState()), [
          { type: 'raw', transport: 'pi-rpc', payload: record },
        ]);
      },
    ),
    fcParams,
  );

  await fc.assert(
    fc.property(
      fc.oneof(
        fc.constant(undefined),
        fc.constant(null),
        fc.constant(''),
        fc.integer(),
        fc.boolean(),
        fc.record({}),
      ),
      (typeValue) => {
        assert.deepEqual(eventsFromPiRecord({ type: typeValue }, createPiEventState()), []);
      },
    ),
    fcParams,
  );
});

test('property: formatModelRef never throws and composes provider/model ids exactly as specified', async () => {
  await fc.assert(
    fc.property(fc.anything(), (raw) => {
      const ref = formatModelRef(raw);
      if (ref === null) return;
      assert.ok(ref.id !== '' && ref.rawId !== '');
      if (ref.provider !== undefined) assert.ok(ref.provider !== '');
      if (ref.name !== undefined) assert.ok(ref.name !== '');
      if (ref.contextWindow !== undefined)
        assert.ok(Number.isFinite(ref.contextWindow) && ref.contextWindow > 0);
    }),
    fcParams,
  );

  await fc.assert(
    fc.property(
      fc.constantFrom('model-1', 'gpt-x', 'a/b', 'provider/model'),
      fc.option(fc.constantFrom('openai', 'anthropic', 'fake'), { nil: undefined }),
      fc.option(fc.constantFrom('GPT X', ''), { nil: undefined }),
      fc.option(
        fc.oneof(fc.integer({ min: 1, max: 1_000_000 }), fc.constant(0), fc.integer({ min: -5, max: -1 })),
        { nil: undefined },
      ),
      (rawId, provider, name, contextWindow) => {
        const raw = present({ id: rawId, provider, name, contextWindow });
        const expected = {
          id: provider !== undefined && !rawId.includes('/') ? `${provider}/${rawId}` : rawId,
          rawId,
          ...(provider !== undefined ? { provider } : {}),
          ...(name !== undefined && name !== '' ? { name } : {}),
          ...(contextWindow !== undefined && contextWindow > 0 ? { contextWindow } : {}),
        };
        assert.deepEqual(formatModelRef(raw), expected);
      },
    ),
    fcParams,
  );
});

test('property: resolveModelTarget round-trips formatted ids, splits at the first slash, and otherwise returns null', async () => {
  const providerArb = fc.constantFrom('openai', 'anthropic', 'fake');
  const rawIdArb = fc.constantFrom('model-1', 'gpt-x', 'claude-y');

  await fc.assert(
    fc.property(providerArb, rawIdArb, (provider, rawId) => {
      const ref = formatModelRef({ id: rawId, provider });
      assert.ok(ref !== null);
      assert.deepEqual(
        resolveModelTarget(ref.id, [ref]),
        { provider, modelId: rawId },
        'formatted id round-trip',
      );
      assert.deepEqual(
        resolveModelTarget(rawId, [ref]),
        { provider, modelId: rawId },
        'raw id resolves via the catalogue',
      );
    }),
    fcParams,
  );

  await fc.assert(
    fc.property(providerArb, fc.constantFrom('model', 'model/v2', 'a/b/c'), (provider, modelId) => {
      assert.deepEqual(resolveModelTarget(`${provider}/${modelId}`, []), { provider, modelId });
    }),
    fcParams,
  );

  await fc.assert(
    fc.property(fc.oneof(rawIdArb, fc.constantFrom('/model', 'provider/', '/', '')), (requested) => {
      assert.equal(resolveModelTarget(requested, []), null);
    }),
    fcParams,
  );

  await fc.assert(
    fc.property(rawIdArb, (rawId) => {
      const ref = formatModelRef({ id: rawId });
      assert.ok(ref !== null);
      assert.equal(resolveModelTarget(rawId, [ref]), null, 'a provider-less catalogue entry cannot resolve');
    }),
    fcParams,
  );
});

test('property: encodePiSessionDir leaves no path separators and is injective on simple segment paths', async () => {
  await fc.assert(
    fc.property(fc.string({ maxLength: 60 }), (cwd) => {
      const encoded = encodePiSessionDir(cwd);
      assert.ok(encoded.startsWith('--') && encoded.endsWith('--'));
      assert.equal(/[\\/:]/.test(encoded), false);
    }),
    fcParams,
  );

  const segmentArb = fc.constantFrom('a', 'b', 'repo', 'app', 'src', 'x1', 'main');
  const pathOf = (segments: readonly string[]): string => `/${segments.join('/')}`;

  await fc.assert(
    fc.property(fc.array(segmentArb, { minLength: 1, maxLength: 5 }), (segments) => {
      assert.equal(encodePiSessionDir(pathOf(segments)), `--${segments.join('-')}--`);
    }),
    fcParams,
  );

  await fc.assert(
    fc.property(
      fc.array(segmentArb, { minLength: 1, maxLength: 4 }),
      fc.array(segmentArb, { minLength: 1, maxLength: 4 }),
      (left, right) => {
        fc.pre(left.join('/') !== right.join('/'));
        assert.notEqual(encodePiSessionDir(pathOf(left)), encodePiSessionDir(pathOf(right)));
      },
    ),
    fcParams,
  );
});

test('property: describePiSessionHead never throws, truncates the title, and ignores garbage before the real head', async () => {
  await fc.assert(
    fc.property(fc.string({ maxLength: 200 }), (text) => {
      const head = describePiSessionHead(text);
      if (head.nativeId !== undefined) assert.ok(head.nativeId !== '');
      if (head.cwd !== undefined) assert.ok(head.cwd !== '');
      if (head.title !== undefined) assert.ok(head.title !== '' && head.title.length <= 80);
    }),
    fcParams,
  );

  await fc.assert(
    fc.property(
      fc.array(fc.constantFrom('', 'not json', '{}', '[]', 'null', '{"type":"other"}', 'garbage line'), {
        maxLength: 3,
      }),
      fc.stringMatching(/^[a-z0-9-]{1,12}$/),
      fc.constantFrom('/tmp/app', '/workspace/repo', '/home/user/proj'),
      fc.constantFrom('Inspect main.ts', 'Explain the bug', 'Fix the parser'),
      fc.option(fc.constantFrom('Disk Session', 'My Task'), { nil: undefined }),
      (garbage, nativeId, cwd, prompt, name) => {
        const lines = [
          ...garbage,
          JSON.stringify({ type: 'session', id: nativeId, cwd }),
          ...(name !== undefined ? [JSON.stringify({ type: 'session_info', name })] : []),
          JSON.stringify({ type: 'message', message: { role: 'user', content: prompt } }),
          JSON.stringify({
            type: 'message',
            message: { role: 'user', content: 'second prompt should not win' },
          }),
        ];
        assert.deepEqual(describePiSessionHead(lines.join('\n')), {
          nativeId,
          cwd,
          title: name ?? prompt,
        });
      },
    ),
    fcParams,
  );
});

test('property: piAgentDir and piSessionsRoot honour env overrides and otherwise fall back under HOME', async () => {
  const overrideArb = fc.constantFrom('/tmp/pi-agent', '/workspace/.pi-agent', 'relative/agent');
  const padArb = fc.constantFrom('', ' ', '  ');

  await fc.assert(
    fc.property(overrideArb, padArb, (base, pad) => {
      const env = { PI_CODING_AGENT_DIR: `${pad}${base}${pad}`, HOME: '/home/user' };
      assert.equal(piAgentDir(env, '/somewhere/else'), base, 'trimmed agent-dir override wins over HOME');
    }),
    fcParams,
  );

  await fc.assert(
    fc.property(overrideArb, overrideArb, padArb, (agentBase, sessionBase, pad) => {
      const env = {
        PI_CODING_AGENT_DIR: agentBase,
        PI_CODING_AGENT_SESSION_DIR: `${pad}${sessionBase}${pad}`,
        HOME: '/home/user',
      };
      assert.equal(piSessionsRoot(env), sessionBase, 'session-dir override wins over the agent dir');
    }),
    fcParams,
  );

  await fc.assert(
    fc.property(
      fc.constantFrom('/home/user', '/workspace/home', '/tmp/home'),
      overrideArb,
      (home, agentBase) => {
        const homeEnv = { HOME: home };
        assert.equal(piAgentDir(homeEnv), join(home, '.pi', 'agent'));
        assert.equal(piSessionsRoot(homeEnv), join(home, '.pi', 'agent', 'sessions'));
        assert.equal(
          piSessionsRoot({ PI_CODING_AGENT_DIR: agentBase }),
          join(agentBase, 'sessions'),
          'sessions root follows an agent-dir override',
        );
        const blankEnv = { HOME: home, PI_CODING_AGENT_DIR: '   ', PI_CODING_AGENT_SESSION_DIR: '  ' };
        assert.equal(piAgentDir(blankEnv), join(home, '.pi', 'agent'), 'whitespace-only overrides fall back');
        assert.equal(piSessionsRoot(blankEnv), join(home, '.pi', 'agent', 'sessions'));
      },
    ),
    fcParams,
  );
});

const uiIdArb = fc.oneof(
  fc.constant(undefined),
  fc.constant(null),
  fc.constant(''),
  fc.constant('ui-1'),
  fc.stringMatching(/^[a-z0-9-]{1,8}$/),
  fc.integer({ min: 0, max: 99 }),
);
const uiMethodArb = fc.oneof(
  fc.constantFrom('confirm', 'select', 'input', 'editor', 'notify', 'setTitle', 'unknown_method'),
  // Arbitrary strings, Object.prototype keys included, probe the fallback path.
  fc.string({ maxLength: 12 }),
  fc.constant(undefined),
  fc.constant(null),
  fc.integer({ min: 0, max: 9 }),
);
const uiTextArb = fc.oneof(
  fc.constant(undefined),
  fc.constant(null),
  fc.constant(''),
  fc.constantFrom('Branch?', 'Run migration', 'main', 'draft'),
  fc.integer(),
);
const BLOCKING_METHODS = new Set(['confirm', 'select', 'input', 'editor']);

test('property: uiRequestDraft is null without a blocking handler and otherwise echoes id and method in native', async () => {
  await fc.assert(
    fc.property(
      uiIdArb,
      uiMethodArb,
      uiTextArb,
      uiTextArb,
      uiTextArb,
      uiTextArb,
      fc.oneof(
        fc.constant(undefined),
        fc.constant(null),
        fc.constantFrom('fast'),
        fc.array(fc.oneof(fc.constantFrom('fast', 'thorough', 'low'), fc.constant(null), fc.integer()), {
          maxLength: 4,
        }),
      ),
      (id, method, title, message, placeholder, prefill, options) => {
        const request = present({ id, method, title, message, placeholder, prefill, options });
        const draft = uiRequestDraft(request);
        const idStr = nonEmptyStr(id);
        const methodStr = nonEmptyStr(method);
        const blocking = idStr !== undefined && methodStr !== undefined && BLOCKING_METHODS.has(methodStr);
        if (!blocking) {
          assert.equal(draft, null);
          return;
        }
        assert.ok(draft !== null);
        assert.deepEqual(draft.native, { id: idStr, method: methodStr });
        assert.equal(draft.kind, methodStr === 'confirm' ? 'permission' : 'question');
        assert.equal(draft.behaviour, 'blocking');
        assert.equal(draft.canDefer, false);
        assert.ok(typeof draft.title === 'string' && draft.title !== '');
        const defaults: Record<string, string> = {
          confirm: 'Confirm action',
          select: 'Select an option',
          input: 'Input required',
          editor: 'Input required',
        };
        const expectedTitle = nonEmptyStr(title) ?? defaults[methodStr ?? ''];
        assert.equal(draft.title, expectedTitle);
        if (methodStr === 'confirm') {
          assert.deepEqual(
            draft.options?.map((option) => option.id),
            ['confirm', 'deny'],
          );
        } else {
          assert.equal(draft.questions?.length, 1);
          if (methodStr === 'select') {
            const expectedOptions = (Array.isArray(options) ? options : []).filter(
              (option): option is 'fast' | 'thorough' | 'low' => typeof option === 'string',
            );
            assert.deepEqual(
              draft.questions?.[0]?.options,
              expectedOptions.map((option) => ({ id: option, label: option })),
            );
          }
        }
      },
    ),
    fcParams,
  );
});

test('property: uiNoticeEvents maps notify and setTitle exactly and everything else to no events', async () => {
  await fc.assert(
    fc.property(
      uiMethodArb,
      uiTextArb,
      uiTextArb,
      fc.oneof(
        fc.constantFrom('info', 'warning', 'error', 'debug'),
        fc.constant(undefined),
        fc.constant(null),
        fc.integer(),
        fc.string({ maxLength: 8 }),
      ),
      (method, message, title, notifyType) => {
        const request = present({ method, message, title, notifyType });
        const messageStr = nonEmptyStr(message);
        const titleStr = nonEmptyStr(title);
        let expected: AgentEvent[];
        if (method === 'notify' && messageStr !== undefined) {
          expected = [
            {
              type: 'notice',
              level: notifyType === 'warning' || notifyType === 'error' ? 'warning' : 'info',
              message: messageStr,
            },
          ];
        } else if (method === 'setTitle' && titleStr !== undefined) {
          expected = [{ type: 'session.info', title: titleStr }];
        } else {
          expected = [];
        }
        assert.deepEqual(uiNoticeEvents(request), expected);
      },
    ),
    fcParams,
  );
});

const outcomeArb: fc.Arbitrary<AttentionOutcome> = fc.oneof(
  fc
    .record({ optionId: fc.constantFrom('confirm', 'deny', 'fast', '') })
    .map((value): AttentionOutcome => ({ type: 'selected', optionId: value.optionId })),
  fc
    .dictionary(
      fc.constantFrom('text', 'choice', 'other'),
      fc.oneof(fc.string({ maxLength: 8 }), fc.array(fc.string({ maxLength: 6 }), { maxLength: 3 })),
      { maxKeys: 3 },
    )
    .map((values): AttentionOutcome => ({ type: 'answers', values })),
  fc.constantFrom<AttentionOutcome>(
    { type: 'approved' },
    { type: 'rejected' },
    { type: 'cancelled' },
    { type: 'timed_out' },
    { type: 'deferred' },
    { type: 'submitted', values: {} },
  ),
);

test('property: uiResponseFor always echoes the request id as an extension_ui_response', async () => {
  await fc.assert(
    fc.property(uiIdArb, uiMethodArb, outcomeArb, (id, method, outcome) => {
      const request = present({ id, method });
      const response = uiResponseFor(request, outcome);
      const idStr = nonEmptyStr(id) ?? '';
      assert.equal(response['type'], 'extension_ui_response');
      assert.equal(response['id'], idStr);
      const methodStr = nonEmptyStr(method);
      if (methodStr === undefined || !BLOCKING_METHODS.has(methodStr)) {
        assert.deepEqual(response, { type: 'extension_ui_response', id: idStr, cancelled: true });
      }
    }),
    fcParams,
  );

  await fc.assert(
    fc.property(
      fc.stringMatching(/^[a-z0-9-]{1,8}$/),
      fc.constantFrom('confirm', 'deny', 'other'),
      (id, optionId) => {
        const request = { id, method: 'confirm' };
        assert.deepEqual(uiResponseFor(request, { type: 'approved' }), {
          type: 'extension_ui_response',
          id,
          confirmed: true,
        });
        assert.deepEqual(uiResponseFor(request, { type: 'rejected' }), {
          type: 'extension_ui_response',
          id,
          confirmed: false,
        });
        assert.deepEqual(uiResponseFor(request, { type: 'selected', optionId }), {
          type: 'extension_ui_response',
          id,
          confirmed: optionId === 'confirm',
        });
      },
    ),
    fcParams,
  );
});

test('property: foldPiTranscript never throws on JSONL plus garbage and stamps the requested session id', async () => {
  const userLineArb = fc
    .record({
      content: fc.oneof(
        fc.string({ maxLength: 20 }),
        fc.array(fc.record({ type: fc.constant('text'), text: fc.string({ maxLength: 10 }) }), {
          maxLength: 3,
        }),
      ),
      timestamp: fc.integer({ min: 0, max: 5000 }),
    })
    .map(({ content, timestamp }) =>
      JSON.stringify({ type: 'message', message: { role: 'user', content, timestamp } }),
    );
  const assistantLineArb = fc
    .record({
      text: fc.string({ maxLength: 12 }),
      toolId: fc.constantFrom('tc1', 'tc2'),
      toolName: fc.constantFrom('read', 'bash', 'edit'),
      path: fc.constantFrom('main.ts', 'src/index.ts'),
    })
    .map(({ text, toolId, toolName, path }) =>
      JSON.stringify({
        type: 'message',
        message: {
          role: 'assistant',
          content: [
            { type: 'text', text },
            { type: 'toolCall', id: toolId, name: toolName, arguments: { path } },
          ],
          timestamp: 2000,
        },
      }),
    );
  const bashLineArb = fc
    .record({
      command: fc.string({ maxLength: 12 }),
      output: fc.string({ maxLength: 12 }),
      exitCode: fc.integer({ min: -1, max: 2 }),
      cancelled: fc.boolean(),
    })
    .map(({ command, output, exitCode, cancelled }) =>
      JSON.stringify({
        type: 'message',
        message: { role: 'bashExecution', command, output, exitCode, cancelled, timestamp: 3000 },
      }),
    );
  const toolResultLineArb = fc
    .record({
      toolCallId: fc.constantFrom('tc1', 'tc2', 'missing'),
      text: fc.string({ maxLength: 12 }),
      isError: fc.boolean(),
    })
    .map(({ toolCallId, text, isError }) =>
      JSON.stringify({
        type: 'message',
        message: {
          role: 'toolResult',
          toolCallId,
          content: [{ type: 'text', text }],
          isError,
          timestamp: 4000,
        },
      }),
    );
  const lineArb = fc.oneof(
    fc.constantFrom(
      '',
      'not json',
      '{}',
      '[]',
      'null',
      '42',
      '"text"',
      '{"type":"other"}',
      '{"type":"message"}',
    ),
    userLineArb,
    assistantLineArb,
    bashLineArb,
    toolResultLineArb,
  );

  await fc.assert(
    fc.property(
      fc.array(lineArb, { maxLength: 8 }),
      fc.constantFrom('ses-1', 'ses-2', 'native-9'),
      (lines, sessionId) => {
        const messages = foldPiTranscript(lines.join('\n'), sessionId);
        let previousSeq = -1;
        for (const message of messages) {
          assert.equal(message.sessionId, sessionId);
          assert.ok(message.blocks.length > 0);
          assert.equal(message.id, `native_${message.seq}`);
          assert.ok(message.role === 'user' || message.role === 'assistant' || message.role === 'tool');
          assert.ok(message.seq > previousSeq, 'seqs increase in file order');
          previousSeq = message.seq;
        }
      },
    ),
    fcParams,
  );

  await fc.assert(
    fc.property(
      fc.record({
        userText: fc.constantFrom('hello user', 'Inspect main.ts', 'Explain bug x'),
        toolName: fc.constantFrom('read', 'bash', 'edit', 'grep', 'custom'),
        toolPath: fc.constantFrom('main.ts', 'src/index.ts'),
        toolText: fc.constantFrom('console.log(1)', 'done', 'file body'),
        isError: fc.boolean(),
        sessionId: fc.constantFrom('ses-1', 'native-9'),
      }),
      ({ userText, toolName, toolPath, toolText, isError, sessionId }) => {
        const lines = [
          'garbage not json',
          JSON.stringify({
            type: 'message',
            message: { role: 'user', content: userText, timestamp: 1000 },
          }),
          JSON.stringify({
            type: 'message',
            message: {
              role: 'assistant',
              provider: 'prov-x',
              model: 'model-y',
              content: [
                { type: 'text', text: 'checking' },
                { type: 'toolCall', id: 'tc1', name: toolName, arguments: { path: toolPath } },
              ],
              timestamp: 2000,
            },
          }),
          JSON.stringify({
            type: 'message',
            message: {
              role: 'toolResult',
              toolCallId: 'tc1',
              content: [{ type: 'text', text: toolText }],
              isError,
              timestamp: 3000,
            },
          }),
          '{"broken":',
        ];
        const messages = foldPiTranscript(lines.join('\n'), sessionId);
        assert.equal(messages.length, 2);
        assert.deepEqual(messages[0], {
          id: 'native_1',
          sessionId,
          seq: 1,
          at: 1000,
          role: 'user',
          blocks: [{ type: 'text', text: userText }],
        });
        const assistant = messages[1];
        assert.ok(assistant !== undefined);
        assert.equal(assistant.role, 'assistant');
        assert.equal(assistant.model, 'prov-x/model-y');
        const tool = assistant.blocks.find((block) => block.type === 'tool_call');
        assert.ok(tool !== undefined && tool.type === 'tool_call');
        if (tool.type === 'tool_call') {
          assert.equal(tool.name, toolName);
          assert.equal(tool.kind, toolKindFor(toolName));
          assert.equal(tool.status, isError ? 'failed' : 'ok');
          assert.equal(tool.output, toolText);
          assert.equal(tool.result, toolText);
          assert.deepEqual(tool.locations, [{ path: toolPath }]);
        }
      },
    ),
    fcParams,
  );
});

// Pinned regressions: plain-object lookup maps used to resolve inherited
// Object.prototype members for these keys (shrunk counterexamples).
test('regression: Object.prototype keys are ordinary unknown names to every Pi lookup', () => {
  for (const key of ['toString', 'constructor', 'valueOf', 'hasOwnProperty', '__proto__']) {
    assert.equal(toolKindFor(key), 'other', `toolKindFor(${key})`);
    assert.equal(uiRequestDraft({ id: 'a', method: key }), null, `uiRequestDraft(${key})`);
    assert.deepEqual(uiNoticeEvents({ method: key }), [], `uiNoticeEvents(${key})`);
    assert.deepEqual(
      uiResponseFor({ id: 'a', method: key }, { type: 'approved' }),
      { type: 'extension_ui_response', id: 'a', cancelled: true },
      `uiResponseFor(${key})`,
    );
    const events = eventsFromPiRecord({ type: key }, createPiEventState());
    assert.deepEqual(
      events.map((e) => e.type),
      ['raw'],
      `eventsFromPiRecord(${key})`,
    );
  }
});
