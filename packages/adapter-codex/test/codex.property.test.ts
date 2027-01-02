/**
 * Property-based invariants for the Codex adapter's pure mappings.
 *
 * `mapping.test.ts` / `mcp.test.ts` pin hand-picked examples; these properties
 * quantify over generated inputs. The load-bearing claims:
 *
 * - `decisionFor` is total over the `AttentionOutcome` space and never
 *   approves anything the spec does not approve (unknown => decline).
 * - `approvalDraft` never throws, returns `null` exactly for methods we do
 *   not model, and otherwise returns the fixed four-option draft.
 * - `quotaWindowsFromSnapshot` never throws; its windows keep the provider's
 *   percent/duration/reset facts and the documented status thresholds.
 * - `eventsFromNotification` never throws on arbitrary method/params garbage
 *   and only ever emits event types in the frozen protocol vocabulary;
 *   unhandled and handlerless-silent methods emit nothing.
 * - `threadOf` round-trips a non-empty string `threadId` and nothing else.
 * - The MCP mappers never throw, drop nameless rows, preserve identity
 *   fields across startup updates, and never leak URL userinfo/query secrets.
 * - `parseCodexLoginStatus` never throws, its authenticated branch is
 *   internally consistent (mode/provider/account agree), and "not logged in"
 *   text is never read as authenticated (the negation contains the positive
 *   substring; exit 0 still wins).
 *
 * Generation is mostly constructive over small record baths (notifications,
 * items, quota slots, MCP rows) mixed with bounded garbage JSON, so no run
 * is discarded to satisfy a precondition. Two candidate claims from the
 * sources are deliberately not asserted because they are false as stated:
 * `SILENT_NOTIFICATIONS` methods do not all emit `[]` (four of them carry
 * handlers), and `usedPercent` is a 0-100 percent passthrough, not a [0,1]
 * fraction.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AttentionOutcome, McpServerStatus } from '@dirijen/protocol';
import { AGENT_EVENT_TYPES } from '@dirijen/protocol';
import * as fc from 'fast-check';
import {
  approvalDraft,
  decisionFor,
  eventsFromNotification,
  quotaWindowsFromSnapshot,
  SILENT_NOTIFICATIONS,
  threadOf,
} from '../src/app-server-events.ts';
import { parseCodexLoginStatus } from '../src/codex.ts';
import {
  applyMcpStartupUpdate,
  mcpStatusesFromListResponse,
  parseCodexMcpListJson,
} from '../src/codex-mcp.ts';
import { fcParams } from './setup-fc.ts';

const EVENT_TYPES = new Set<string>(AGENT_EVENT_TYPES);
const DECISIONS = new Set(['accept', 'acceptForSession', 'decline', 'cancel']);
const MCP_STATES = ['connected', 'connecting', 'failed', 'needs_auth', 'disabled', 'configured'] as const;
const MCP_STATE_SET = new Set<string>(MCP_STATES);
const QUOTA_STATUSES = new Set(['allowed', 'warning', 'rejected']);

const isRec = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const nonEmptyString = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined;

const idArb = fc.string({ minLength: 1, maxLength: 8 });
const textArb = fc.string({ maxLength: 12 });

const scalarArb = fc.oneof(
  fc.string({ maxLength: 8 }),
  fc.integer({ min: -100, max: 100_000 }),
  fc.boolean(),
  fc.constant(null),
);
const jsonDepth1Arb = fc.oneof(
  scalarArb,
  fc.array(scalarArb, { maxLength: 4 }),
  fc.dictionary(fc.string({ maxLength: 6 }), scalarArb, { maxKeys: 4 }),
);
const garbageArb: fc.Arbitrary<unknown> = fc.oneof(
  jsonDepth1Arb,
  fc.array(jsonDepth1Arb, { maxLength: 4 }),
  fc.dictionary(fc.string({ maxLength: 6 }), jsonDepth1Arb, { maxKeys: 4 }),
  fc.constant(undefined),
);

const changeArb = fc.record({
  path: fc.option(idArb, { nil: undefined }),
  diff: fc.option(textArb, { nil: undefined }),
  kind: fc.option(fc.record({ type: fc.constantFrom('add', 'update', 'delete', 'move', 'bogus') }), {
    nil: undefined,
  }),
});
const commandArb = fc.oneof(
  textArb,
  fc.array(fc.oneof(fc.string({ maxLength: 6 }), fc.integer({ min: -5, max: 99 }), fc.constant(null)), {
    maxLength: 4,
  }),
);
const itemArb = fc.record({
  type: fc.oneof(
    fc.constantFrom(
      'commandExecution',
      'fileChange',
      'mcpToolCall',
      'dynamicToolCall',
      'webSearch',
      'collabAgentToolCall',
      'agentMessage',
      'reasoning',
    ),
    idArb,
  ),
  id: fc.option(idArb, { nil: undefined }),
  command: fc.option(commandArb, { nil: undefined }),
  status: fc.option(fc.oneof(fc.constantFrom('completed', 'failed', 'declined', 'inProgress'), idArb), {
    nil: undefined,
  }),
  exitCode: fc.option(fc.integer({ min: -1, max: 3 }), { nil: undefined }),
  aggregatedOutput: fc.option(textArb, { nil: undefined }),
  changes: fc.option(fc.array(changeArb, { maxLength: 4 }), { nil: undefined }),
  query: fc.option(textArb, { nil: undefined }),
  server: fc.option(idArb, { nil: undefined }),
  tool: fc.option(idArb, { nil: undefined }),
  arguments: fc.option(jsonDepth1Arb, { nil: undefined }),
  result: fc.option(jsonDepth1Arb, { nil: undefined }),
  error: fc.option(fc.oneof(fc.constant(null), jsonDepth1Arb), { nil: undefined }),
  success: fc.option(fc.boolean(), { nil: undefined }),
});

const realisticParamsArb = fc.record({
  threadId: fc.option(idArb, { nil: undefined }),
  delta: fc.oneof(textArb, fc.integer({ min: -5, max: 99 }), fc.constant(null)),
  itemId: fc.option(idArb, { nil: undefined }),
  item: fc.option(itemArb, { nil: undefined }),
  threadName: fc.option(textArb, { nil: undefined }),
  message: fc.option(textArb, { nil: undefined }),
  summary: fc.option(textArb, { nil: undefined }),
  willRetry: fc.option(fc.boolean(), { nil: undefined }),
  turn: fc.option(
    fc.record({
      id: fc.option(idArb, { nil: undefined }),
      status: fc.option(
        fc.oneof(fc.constantFrom('completed', 'interrupted', 'failed', 'in_progress'), idArb),
        { nil: undefined },
      ),
    }),
    { nil: undefined },
  ),
  error: fc.option(
    fc.record({ message: fc.oneof(textArb, fc.constant('{"error":{"message":"inner boom"}}')) }),
    { nil: undefined },
  ),
  tokenUsage: fc.option(
    fc.record({
      last: fc.option(
        fc.record({
          inputTokens: fc.option(fc.nat({ max: 1000 }), { nil: undefined }),
          outputTokens: fc.option(fc.nat({ max: 1000 }), { nil: undefined }),
          cachedInputTokens: fc.option(fc.nat({ max: 1000 }), { nil: undefined }),
          reasoningOutputTokens: fc.option(fc.nat({ max: 1000 }), { nil: undefined }),
          totalTokens: fc.option(fc.nat({ max: 1000 }), { nil: undefined }),
        }),
        { nil: undefined },
      ),
      total: fc.option(fc.record({ totalTokens: fc.option(fc.nat({ max: 100_000 }), { nil: undefined }) }), {
        nil: undefined,
      }),
      modelContextWindow: fc.option(fc.nat({ max: 100_000 }), { nil: undefined }),
    }),
    { nil: undefined },
  ),
  rateLimits: fc.option(jsonDepth1Arb, { nil: undefined }),
});

const HANDLED_METHODS = [
  'turn/started',
  'turn/completed',
  'item/agentMessage/delta',
  'item/reasoning/textDelta',
  'item/reasoning/summaryTextDelta',
  'item/commandExecution/outputDelta',
  'item/fileChange/outputDelta',
  'item/started',
  'item/completed',
  'thread/tokenUsage/updated',
  'thread/compacted',
  'thread/name/updated',
  'error',
  'warning',
  'configWarning',
  'deprecationNotice',
  'account/rateLimits/updated',
] as const;

/** Silent methods with no handler in `eventsFromNotification` (the rest of the silent set does emit). */
const SILENT_EMITS_NOTHING = [
  'item/reasoning/summaryPartAdded',
  'thread/status/changed',
  'serverRequest/resolved',
  'rawResponseItem/completed',
  'rawResponse/completed',
  'hook/started',
  'hook/completed',
] as const;

const methodArb = fc.oneof(
  fc.constantFrom(...HANDLED_METHODS, ...SILENT_EMITS_NOTHING),
  fc.string({ maxLength: 8 }).map((s) => `probe/${s}`),
  fc.array(fc.string({ maxLength: 4 }), { minLength: 1, maxLength: 3 }).map((parts) => parts.join('/')),
);
const paramsArb: fc.Arbitrary<unknown> = fc.oneof(realisticParamsArb, garbageArb);

test('property: decisionFor is total, valid, and approves only what the spec approves', async () => {
  const outcomeArb = fc.oneof(
    fc.record({
      type: fc.constant('selected'),
      optionId: fc.oneof(fc.constantFrom('accept', 'acceptForSession', 'decline', 'cancel'), textArb),
    }),
    fc.record({
      type: fc.constant('answers'),
      values: fc.dictionary(fc.string({ maxLength: 6 }), fc.string({ maxLength: 6 }), { maxKeys: 3 }),
    }),
    fc.record({
      type: fc.constant('submitted'),
      values: fc.dictionary(fc.string({ maxLength: 6 }), scalarArb, { maxKeys: 3 }),
    }),
    fc.record({ type: fc.constant('approved'), input: fc.option(jsonDepth1Arb, { nil: undefined }) }),
    fc.record({ type: fc.constantFrom('rejected', 'cancelled', 'timed_out', 'deferred') }),
  ) as fc.Arbitrary<AttentionOutcome>;

  const expectedDecision = (outcome: AttentionOutcome): string => {
    if (outcome.type === 'selected') return DECISIONS.has(outcome.optionId) ? outcome.optionId : 'decline';
    if (outcome.type === 'approved') return 'accept';
    if (outcome.type === 'cancelled' || outcome.type === 'timed_out') return 'cancel';
    return 'decline';
  };

  await fc.assert(
    fc.property(outcomeArb, (outcome) => {
      const decision = decisionFor(outcome);
      assert.ok(DECISIONS.has(decision), `decision ${decision} is valid`);
      assert.equal(decision, expectedDecision(outcome));
      if (decision === 'accept' || decision === 'acceptForSession') {
        assert.ok(
          outcome.type === 'approved' || (outcome.type === 'selected' && outcome.optionId === decision),
          'an approval only comes from an explicit approval outcome',
        );
      }
    }),
    fcParams,
  );
});

test('property: approvalDraft never throws, is null iff unmodeled, and keeps options contained', async () => {
  const KNOWN_METHODS = ['item/commandExecution/requestApproval', 'item/fileChange/requestApproval'] as const;
  const known = new Set<string>(KNOWN_METHODS);
  const EXPECTED_OPTIONS = [
    { id: 'accept', label: 'Allow once', kind: 'allow_once', severity: 'normal' },
    { id: 'acceptForSession', label: 'Allow for this session', kind: 'allow_session', severity: 'normal' },
    { id: 'decline', label: 'Decline', kind: 'reject_once', severity: 'dangerous' },
    { id: 'cancel', label: 'Cancel the turn', kind: 'other', severity: 'dangerous' },
  ];

  const requestArb = fc.record({
    id: fc.oneof(fc.integer({ min: -100, max: 100_000 }), idArb),
    method: fc.oneof(
      fc.constantFrom(...KNOWN_METHODS, 'item/tool/requestUserInput', 'thread/start', ''),
      idArb,
    ),
    params: fc.oneof(
      fc.record({
        command: fc.option(fc.oneof(textArb, fc.array(fc.string({ maxLength: 6 }), { maxLength: 3 })), {
          nil: undefined,
        }),
        reason: fc.option(textArb, { nil: undefined }),
      }),
      garbageArb,
    ),
  });

  await fc.assert(
    fc.property(requestArb, (request) => {
      const draft = approvalDraft(request);
      assert.equal(draft === null, !known.has(request.method));
      if (draft === null) return;
      assert.equal(draft.kind, 'permission');
      assert.equal(draft.behaviour, 'blocking');
      assert.equal(draft.canDefer, false);
      assert.deepEqual(draft.options, EXPECTED_OPTIONS);
      assert.ok(
        (draft.options ?? []).every(
          (option) => DECISIONS.has(option.id) && EXPECTED_OPTIONS.some((o) => o.kind === option.kind),
        ),
        'every option id maps back to a server decision',
      );
      assert.deepEqual(draft.native, { requestId: request.id });
      if (request.method === 'item/commandExecution/requestApproval') {
        assert.equal(draft.meta?.tool, 'shell');
        const command = isRec(request.params) ? nonEmptyString(request.params['command']) : undefined;
        if (command !== undefined) assert.equal(draft.meta?.command, command);
      }
      if (request.method === 'item/fileChange/requestApproval') assert.equal(draft.meta?.tool, 'apply_patch');
    }),
    fcParams,
  );
});

test('property: quotaWindowsFromSnapshot never throws, and windows keep their provider facts', async () => {
  const snapshotArb: fc.Arbitrary<unknown> = fc.oneof(
    garbageArb,
    fc.record({
      primary: fc.option(jsonDepth1Arb, { nil: undefined }),
      secondary: fc.option(jsonDepth1Arb, { nil: undefined }),
    }),
  );
  await fc.assert(
    fc.property(snapshotArb, (snapshot) => {
      const windows = quotaWindowsFromSnapshot(snapshot);
      assert.ok(Array.isArray(windows));
      assert.ok(windows.length <= 2, 'at most the primary and secondary windows');
      for (const window of windows) {
        assert.ok(QUOTA_STATUSES.has(window.status));
        assert.ok(typeof window.limitType === 'string' && window.limitType !== '');
        for (const value of [window.usedPercent, window.windowSeconds, window.resetsAt]) {
          if (value !== undefined) assert.ok(Number.isFinite(value));
        }
        if (window.resetsAt !== undefined) assert.ok(window.resetsAt > 0);
      }
    }),
    fcParams,
  );

  const slotArb = fc.record({
    usedPercent: fc.integer({ min: 0, max: 120 }),
    windowDurationMins: fc.integer({ min: 0, max: 50_000 }),
    resetsAt: fc.integer({ min: 1, max: 2_000_000_000_000 }),
    label: fc.option(idArb, { nil: undefined }),
  });
  const statusFor = (usedPercent: number): string =>
    usedPercent < 90 ? 'allowed' : usedPercent >= 100 ? 'rejected' : 'warning';
  const expectedWindow = (
    slot: { usedPercent: number; windowDurationMins: number; resetsAt: number; label?: string | undefined },
    fallback: string,
  ) => ({
    status: statusFor(slot.usedPercent),
    limitType: slot.label ?? fallback,
    windowSeconds: slot.windowDurationMins * 60,
    usedPercent: slot.usedPercent,
    resetsAt: slot.resetsAt > 1e11 ? slot.resetsAt : slot.resetsAt * 1000,
  });

  await fc.assert(
    fc.property(slotArb, slotArb, (primary, secondary) => {
      const toRaw = (slot: {
        usedPercent: number;
        windowDurationMins: number;
        resetsAt: number;
        label?: string | undefined;
      }) => ({
        usedPercent: slot.usedPercent,
        windowDurationMins: slot.windowDurationMins,
        resetsAt: slot.resetsAt,
        ...(slot.label === undefined ? {} : { limitName: slot.label }),
      });
      const windows = quotaWindowsFromSnapshot({ primary: toRaw(primary), secondary: toRaw(secondary) });
      assert.deepEqual(windows, [expectedWindow(primary, 'primary'), expectedWindow(secondary, 'secondary')]);
    }),
    fcParams,
  );
});

test('property: threadOf round-trips a non-empty string threadId and nothing else', async () => {
  const paramsArb: fc.Arbitrary<unknown> = fc.oneof(
    fc.record({
      threadId: fc.oneof(fc.option(idArb, { nil: undefined }), scalarArb, fc.constant('')),
    }),
    garbageArb,
    fc.constant(undefined),
    fc.constant(null),
  );
  await fc.assert(
    fc.property(paramsArb, (params) => {
      const threadId = isRec(params) ? params['threadId'] : undefined;
      assert.equal(threadOf(params), nonEmptyString(threadId));
    }),
    fcParams,
  );
});

test('property: eventsFromNotification never throws and only emits protocol event types', async () => {
  await fc.assert(
    fc.property(methodArb, paramsArb, (method, params) => {
      const events = eventsFromNotification(method, params);
      assert.ok(Array.isArray(events));
      for (const event of events) {
        assert.ok(event !== null && typeof event === 'object');
        assert.ok(EVENT_TYPES.has(event.type), `event type ${event.type} is in the protocol vocabulary`);
      }
    }),
    fcParams,
  );
});

test('property: delta notifications round-trip their text', async () => {
  const cases = [
    ['item/agentMessage/delta', 'text.delta'],
    ['item/reasoning/textDelta', 'thinking.delta'],
    ['item/reasoning/summaryTextDelta', 'thinking.delta'],
  ] as const;
  const deltaArb = fc.oneof(
    fc.string({ maxLength: 12 }),
    fc.integer({ min: -5, max: 99 }),
    fc.boolean(),
    fc.constant(null),
    fc.array(fc.string({ maxLength: 4 }), { maxLength: 3 }),
  );
  await fc.assert(
    fc.property(fc.constantFrom(...cases), deltaArb, ([method, expectedType], delta) => {
      const expectedText = typeof delta === 'string' ? delta : '';
      assert.deepEqual(eventsFromNotification(method, { delta }), [
        { type: expectedType, text: expectedText },
      ]);
    }),
    fcParams,
  );
});

test('property: turn/completed maps the turn status to its stop reason', async () => {
  const statusArb = fc.oneof(
    fc.constantFrom('completed', 'interrupted', 'failed', 'in_progress', ''),
    textArb,
  );
  const paramsArb: fc.Arbitrary<unknown> = fc.oneof(
    fc.record({
      turn: fc.record({
        id: fc.option(idArb, { nil: undefined }),
        status: fc.option(statusArb, { nil: undefined }),
      }),
    }),
    fc.record({}),
    garbageArb,
  );
  await fc.assert(
    fc.property(paramsArb, (params) => {
      const turn = isRec(params) && isRec(params['turn']) ? params['turn'] : undefined;
      const status = turn?.['status'];
      const stopReason =
        status === 'completed' ? 'end_turn' : status === 'interrupted' ? 'cancelled' : 'error';
      assert.deepEqual(eventsFromNotification('turn/completed', params), [
        { type: 'turn.completed', stopReason },
      ]);
    }),
    fcParams,
  );
});

test('property: unknown and handlerless-silent notifications emit nothing', async () => {
  assert.ok(
    SILENT_EMITS_NOTHING.every((method) => SILENT_NOTIFICATIONS.has(method)),
    'the handlerless list is a subset of the silent set',
  );
  const methodArb2 = fc.oneof(
    fc.constantFrom(...SILENT_EMITS_NOTHING),
    fc.string({ maxLength: 8 }).map((s) => `unknown/${s}`),
    fc.constant(''),
  );
  await fc.assert(
    fc.property(methodArb2, paramsArb, (method, params) => {
      assert.deepEqual(eventsFromNotification(method, params), []);
    }),
    fcParams,
  );
});

test('property: commandExecution items open as shell calls and close with their exit status', async () => {
  await fc.assert(
    fc.property(fc.string({ maxLength: 8 }), commandArb, (id, command) => {
      const joined =
        typeof command === 'string'
          ? command
          : command.filter((v): v is string => typeof v === 'string').join(' ');
      const events = eventsFromNotification('item/started', {
        item: { type: 'commandExecution', id, command },
      });
      assert.equal(events.length, 1);
      const event = events[0];
      assert.equal(event?.type, 'tool.call');
      if (event?.type !== 'tool.call') return;
      assert.equal(event.id, id);
      assert.equal(event.name, 'shell');
      assert.deepEqual(event.input, { command: joined });
      assert.equal(event.title, joined);
      assert.equal(event.kind, 'execute');
      assert.deepEqual(event.activity, {
        operation: 'shell',
        label: 'Shell',
        nativeName: 'shell',
        input: { command: joined },
        ...(joined === '' ? {} : { subject: { type: 'command', command: joined } }),
      });
    }),
    fcParams,
  );

  await fc.assert(
    fc.property(
      fc.string({ maxLength: 8 }),
      fc.oneof(fc.constantFrom('completed', 'failed', 'declined', 'inProgress'), textArb),
      fc.option(fc.integer({ min: -1, max: 3 }), { nil: undefined }),
      fc.option(textArb, { nil: undefined }),
      (id, status, exitCode, aggregatedOutput) => {
        const expectedStatus =
          status === 'declined'
            ? 'declined'
            : status === 'failed' || (exitCode !== undefined && exitCode !== 0)
              ? 'failed'
              : 'ok';
        const events = eventsFromNotification('item/completed', {
          item: {
            type: 'commandExecution',
            id,
            status,
            ...(exitCode === undefined ? {} : { exitCode }),
            ...(aggregatedOutput === undefined ? {} : { aggregatedOutput }),
          },
        });
        assert.equal(events.length, 1);
        const event = events[0];
        assert.equal(event?.type, 'tool.result');
        if (event?.type !== 'tool.result') return;
        assert.equal(event.id, id);
        assert.equal(event.status, expectedStatus);
        assert.deepEqual(event.result, { exitCode, output: nonEmptyString(aggregatedOutput) });
        assert.equal(event.activity?.operation, 'shell');
      },
    ),
    fcParams,
  );
});

test('property: token usage carries only present fields, with this-request context tokens', async () => {
  const lastArb = fc.record({
    inputTokens: fc.option(fc.nat({ max: 100_000 }), { nil: undefined }),
    outputTokens: fc.option(fc.nat({ max: 100_000 }), { nil: undefined }),
    cachedInputTokens: fc.option(fc.nat({ max: 100_000 }), { nil: undefined }),
    reasoningOutputTokens: fc.option(fc.nat({ max: 100_000 }), { nil: undefined }),
    totalTokens: fc.option(fc.nat({ max: 100_000 }), { nil: undefined }),
  });
  await fc.assert(
    fc.property(
      lastArb,
      fc.option(fc.nat({ max: 100_000 }), { nil: undefined }),
      fc.nat({ max: 1_000_000 }),
      (last, modelContextWindow, accumulatedTotal) => {
        const contextTokens =
          last.totalTokens ??
          (last.inputTokens === undefined && last.outputTokens === undefined
            ? undefined
            : (last.inputTokens ?? 0) + (last.outputTokens ?? 0));
        const expected: Record<string, unknown> = { type: 'usage' };
        if (last.inputTokens !== undefined) expected['inputTokens'] = last.inputTokens;
        if (last.outputTokens !== undefined) expected['outputTokens'] = last.outputTokens;
        if (last.cachedInputTokens !== undefined) expected['cachedInputTokens'] = last.cachedInputTokens;
        if (last.reasoningOutputTokens !== undefined)
          expected['reasoningTokens'] = last.reasoningOutputTokens;
        if (contextTokens !== undefined) expected['contextTokens'] = contextTokens;
        if (modelContextWindow !== undefined) expected['contextWindow'] = modelContextWindow;

        const events = eventsFromNotification('thread/tokenUsage/updated', {
          tokenUsage: {
            total: { totalTokens: accumulatedTotal },
            last,
            ...(modelContextWindow === undefined ? {} : { modelContextWindow }),
          },
        });
        assert.deepEqual(events, [expected]);
      },
    ),
    fcParams,
  );
});

test('property: mcpStatusesFromListResponse never throws, drops nameless rows, and redacts targets', async () => {
  const originArb = fc.oneof(
    fc.constantFrom(
      'https://example.com/mcp',
      'https://user:s3cr3t@example.com/mcp?token=tok123',
      'http://localhost:8080/sse',
      'https://docs.example.com',
      '',
    ),
    fc.constant(null),
    fc.integer({ min: 0, max: 99 }),
  );
  const rowArb = fc.record({
    name: fc.oneof(fc.string({ maxLength: 8 }), fc.integer({ min: -5, max: 99 }), fc.constant(null)),
    runtimeStatus: fc.oneof(
      fc.constantFrom(
        'ready',
        'starting',
        'notStarted',
        'failed',
        'connected',
        'disabled',
        'bogus-state',
        '',
      ),
      fc.integer({ min: 0, max: 9 }),
      fc.constant(null),
    ),
    authStatus: fc.oneof(fc.constantFrom('notLoggedIn', 'oAuth', ''), fc.constant(null)),
    httpOrigin: originArb,
    tools: fc.oneof(
      fc.dictionary(fc.string({ minLength: 1, maxLength: 6 }), fc.constant(null), { maxKeys: 4 }),
      fc.array(fc.oneof(fc.string({ maxLength: 6 }), fc.integer({ min: 0, max: 9 })), { maxLength: 4 }),
      fc.constant(null),
      fc.integer({ min: 0, max: 9 }),
    ),
    toolsError: fc.option(textArb, { nil: undefined }),
  });
  const responseArb: fc.Arbitrary<unknown> = fc.oneof(
    garbageArb,
    fc.record({ data: fc.array(rowArb, { maxLength: 4 }) }),
    fc.record({
      data: fc.oneof(fc.integer({ min: 0, max: 9 }), fc.constant(null), fc.string({ maxLength: 6 })),
    }),
    fc.record({ other: fc.constant(1) }),
  );

  await fc.assert(
    fc.property(responseArb, (response) => {
      const out = mcpStatusesFromListResponse(response);
      assert.ok(Array.isArray(out));
      const rows = isRec(response) && Array.isArray(response['data']) ? response['data'] : undefined;
      if (rows === undefined) return assert.deepEqual(out, []);

      const validRows = rows.filter(
        (row): row is Record<string, unknown> => isRec(row) && nonEmptyString(row['name']) !== undefined,
      );
      assert.deepEqual(
        out.map((entry) => entry.name),
        validRows.map((row) => row['name'] as string),
      );
      validRows.forEach((row, index) => {
        const entry = out[index];
        assert.ok(entry !== undefined);
        assert.ok(MCP_STATE_SET.has(entry.status));
        assert.equal(entry.source, 'runtime');

        let expectedTools: string[] | undefined;
        if (Array.isArray(row['tools'])) {
          const names = row['tools'].filter((v): v is string => typeof v === 'string');
          expectedTools = names.length > 0 ? names : undefined;
        } else if (isRec(row['tools'])) {
          const names = Object.keys(row['tools']).sort();
          expectedTools = names.length > 0 ? names : undefined;
        }
        assert.deepEqual(entry.tools, expectedTools);

        const origin = nonEmptyString(row['httpOrigin']);
        assert.equal(entry.transport, origin === undefined ? undefined : 'http');
        if (entry.target !== undefined) {
          assert.ok(!entry.target.includes('@'), 'target carries no userinfo');
          assert.ok(!entry.target.includes('s3cr3t'), 'target carries no planted secret');
          assert.ok(!entry.target.includes('tok123'), 'target carries no query token');
        }
        assert.equal(entry.error, nonEmptyString(row['toolsError']));
      });
    }),
    fcParams,
  );
});

test('property: applyMcpStartupUpdate never throws and preserves identity fields', async () => {
  const entryArb = fc.record({
    name: idArb,
    status: fc.constantFrom(...MCP_STATES),
    source: fc.constantFrom('runtime', 'config', 'session'),
    transport: fc.option(fc.constantFrom('stdio', 'http', 'sse'), { nil: undefined }),
    target: fc.option(fc.constantFrom('https://example.com', 'npx @org/mcp', '/usr/bin/tool'), {
      nil: undefined,
    }),
    scope: fc.option(idArb, { nil: undefined }),
    tools: fc.option(fc.array(idArb, { maxLength: 3 }), { nil: undefined }),
    error: fc.option(textArb, { nil: undefined }),
  });
  const currentArb = fc.array(entryArb, { maxLength: 5 }).map((entries): McpServerStatus[] =>
    [...new Map(entries.map((e) => [e.name, e])).values()].map(
      (e): McpServerStatus => ({
        name: e.name,
        status: e.status,
        source: e.source,
        ...(e.transport === undefined ? {} : { transport: e.transport }),
        ...(e.target === undefined ? {} : { target: e.target }),
        ...(e.scope === undefined ? {} : { scope: e.scope }),
        ...(e.tools === undefined ? {} : { tools: e.tools }),
        ...(e.error === undefined ? {} : { error: e.error }),
      }),
    ),
  );

  const paramsArb: fc.Arbitrary<unknown> = fc.oneof(
    garbageArb,
    fc.record({
      name: fc.oneof(fc.string({ maxLength: 8 }), fc.integer({ min: 0, max: 9 }), fc.constant(null)),
      status: fc.oneof(
        fc.constantFrom('ready', 'failed', 'starting', 'connected', 'bogus', ''),
        fc.integer({ min: 0, max: 9 }),
      ),
      error: fc.option(textArb, { nil: undefined }),
      failureReason: fc.option(textArb, { nil: undefined }),
      threadId: fc.option(idArb, { nil: undefined }),
    }),
  );

  await fc.assert(
    fc.property(currentArb, paramsArb, (current, params) => {
      const result = applyMcpStartupUpdate(current, params);
      const name = isRec(params) ? nonEmptyString(params['name']) : undefined;
      if (name === undefined) return assert.equal(result, undefined);
      assert.ok(result !== undefined);

      const entry = result.find((e) => e.name === name);
      assert.ok(entry !== undefined);
      assert.equal(entry.source, 'runtime');
      assert.ok(MCP_STATE_SET.has(entry.status));
      const expectedError = isRec(params)
        ? (nonEmptyString(params['error']) ?? nonEmptyString(params['failureReason']))
        : undefined;
      assert.equal(entry.error, expectedError);

      const prior = current.find((e) => e.name === name);
      if (prior?.target !== undefined) assert.equal(entry.target, prior.target);
      if (prior?.transport !== undefined) assert.equal(entry.transport, prior.transport);
      if (prior?.scope !== undefined) assert.equal(entry.scope, prior.scope);
      if (prior?.tools !== undefined) assert.deepEqual(entry.tools, prior.tools);

      for (const existing of current) assert.ok(result.some((e) => e.name === existing.name));
      const names = result.map((e) => e.name);
      assert.deepEqual(
        names,
        [...names].sort((a, b) => a.localeCompare(b)),
      );
    }),
    fcParams,
  );
});

test('property: parseCodexMcpListJson never throws, invalid JSON yields [], rows keep their shape', async () => {
  await fc.assert(
    fc.property(
      fc.oneof(
        fc.string({ maxLength: 20 }),
        fc.array(jsonDepth1Arb, { maxLength: 4 }).map((v) => JSON.stringify(v) ?? 'null'),
        jsonDepth1Arb.map((v) => JSON.stringify(v) ?? 'null'),
      ),
      (text) => {
        const out = parseCodexMcpListJson(text);
        assert.ok(Array.isArray(out));
        let validJson = true;
        try {
          JSON.parse(text);
        } catch {
          validJson = false;
        }
        if (!validJson) assert.deepEqual(out, []);
        for (const entry of out) {
          assert.ok(entry.name !== '');
          assert.equal(entry.source, 'config');
          assert.equal(entry.scope, 'user');
          assert.ok(entry.status === 'disabled' || entry.status === 'configured');
        }
      },
    ),
    fcParams,
  );

  const urlArb = fc.option(
    fc.constantFrom(
      'https://example.com/mcp',
      'https://user:s3cr3t@example.com/mcp?token=tok123',
      'https://mcp.linear.app/sse?token=XYZ',
    ),
    { nil: undefined },
  );
  const commandArb = fc.option(fc.constantFrom('npx', 'node', '/usr/bin/tool', 'my-server'), {
    nil: undefined,
  });
  const argsArb = fc.option(
    fc.array(fc.constantFrom('-y', '@org/mcp-local', '--stdio', 'pkg'), { maxLength: 3 }),
    {
      nil: undefined,
    },
  );
  const rowArb = fc.record({
    name: fc.oneof(fc.string({ maxLength: 8 }), fc.integer({ min: 0, max: 9 }), fc.constant(null)),
    enabled: fc.option(fc.boolean(), { nil: undefined }),
    disabled: fc.option(fc.boolean(), { nil: undefined }),
    transport: fc.option(
      fc.record({
        type: fc.option(fc.constantFrom('stdio', 'http', 'sse', 'streamable_http', 'bogus', ''), {
          nil: undefined,
        }),
        url: urlArb,
        command: commandArb,
        args: argsArb,
      }),
      { nil: undefined },
    ),
    url: urlArb,
    command: commandArb,
    args: argsArb,
  });

  await fc.assert(
    fc.property(fc.array(rowArb, { maxLength: 4 }), (rows) => {
      const out = parseCodexMcpListJson(JSON.stringify(rows));
      const validRows = rows.filter((row) => nonEmptyString(row.name) !== undefined);
      assert.deepEqual(
        out.map((entry) => entry.name),
        validRows.map((row) => row.name as string),
      );
      validRows.forEach((row, index) => {
        const entry = out[index];
        assert.ok(entry !== undefined);
        assert.equal(entry.source, 'config');
        assert.equal(entry.scope, 'user');
        assert.equal(
          entry.status,
          row.enabled === false || row.disabled === true ? 'disabled' : 'configured',
        );
        if (entry.transport !== undefined) {
          assert.ok(entry.transport === 'stdio' || entry.transport === 'http' || entry.transport === 'sse');
        }
        if (entry.target !== undefined) {
          assert.ok(!entry.target.includes('s3cr3t'), 'target carries no planted secret');
          assert.ok(!entry.target.includes('tok123'), 'target carries no query token');
        }
      });
    }),
    fcParams,
  );
});

test('property: parseCodexLoginStatus never throws and authenticated results are consistent', async () => {
  const resultArb = fc.record({
    stdout: fc.oneof(
      fc.constantFrom(
        'Logged in using ChatGPT',
        'Logged in with an API key',
        'Logged in using api-key',
        'user@example.com logged in',
        'Not logged in',
        '',
        'something went wrong',
        'auth error 401',
      ),
      fc.string({ maxLength: 15 }),
    ),
    stderr: fc.oneof(fc.constant(''), fc.string({ maxLength: 10 })),
    exitCode: fc.integer({ min: -1, max: 3 }),
  });

  await fc.assert(
    fc.property(resultArb, (result) => {
      const auth = parseCodexLoginStatus(result);
      const combined = `${result.stdout}\n${result.stderr}`.trim();

      if (auth !== null && auth.state === 'authenticated') {
        assert.ok(auth.mode === 'api-key' || auth.mode === 'oauth-personal');
        assert.equal(auth.provider, auth.mode === 'api-key' ? 'api-key' : 'chatgpt');
        if (auth.account !== undefined) {
          assert.ok(!/\s/.test(auth.account));
          assert.ok(auth.account.length <= 80);
        }
      }
      if (auth !== null && auth.state === 'unauthenticated') assert.ok(auth.reason.length > 0);

      if (result.exitCode === 0) {
        assert.ok(auth !== null && auth.state === 'authenticated');
        if (auth?.state === 'authenticated') {
          const isApiKey = /api[\s_-]*key/i.test(combined);
          assert.equal(auth.mode, isApiKey ? 'api-key' : 'oauth-personal');
          assert.equal(auth.provider, isApiKey ? 'api-key' : 'chatgpt');
        }
      }
      if (result.exitCode === 1 && !/logged in/i.test(combined)) {
        assert.ok(auth !== null && auth.state === 'unauthenticated');
      }
      // Regression (shrunk counterexample): "Not logged in" contains the
      // substring "logged in", which the positive branch used to match first.
      if (result.exitCode !== 0 && /not logged in/i.test(combined)) {
        assert.ok(auth !== null && auth.state === 'unauthenticated');
      }
    }),
    fcParams,
  );
});

// Pinned regression examples for the shrunk counterexample above.
test('regression: "Not logged in" text is unauthenticated, not authenticated', () => {
  assert.equal(
    parseCodexLoginStatus({ stdout: 'Not logged in', stderr: '', exitCode: 1 })?.state,
    'unauthenticated',
  );
  assert.equal(
    parseCodexLoginStatus({ stdout: 'You are not logged in to Codex', stderr: '', exitCode: 2 })?.state,
    'unauthenticated',
  );
  // Exit 0 still wins: the probe succeeded, so the session is authenticated.
  assert.equal(
    parseCodexLoginStatus({ stdout: 'Not logged in', stderr: '', exitCode: 0 })?.state,
    'authenticated',
  );
  assert.equal(
    parseCodexLoginStatus({ stdout: 'Logged in using ChatGPT', stderr: '', exitCode: 1 })?.state,
    'authenticated',
  );
});

// Pinned regressions: prototype keys must read as unmodeled methods, not as
// inherited Object.prototype members of the handler maps.
test('regression: Object.prototype method names are unmodeled for codex dispatch', () => {
  for (const method of ['valueOf', 'toString', 'constructor', '__proto__', 'hasOwnProperty']) {
    assert.equal(approvalDraft({ id: 'req-1', method, params: { command: 'ls' } }), null, method);
    assert.deepEqual(eventsFromNotification(method, {}), [], method);
  }
});
