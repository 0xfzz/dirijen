/**
 * Property-based invariants for the Claude adapter's pure functions.
 *
 * The example suites (`sessions.test.ts`, `quota.test.ts`, `history.test.ts`,
 * `claude-control.test.ts`, `mcp.test.ts`) pin hand-picked wire shapes; these
 * properties quantify over generated inputs drawn from small pools. The claims
 * are the ones a caller relies on without re-checking: the project-dir encoding
 * is shape-preserving, a session title is never empty or multi-line garbage,
 * quota percents are clamped to 0-100, the transcript fold preserves text
 * order under the caller's session id, a control reply only allows with a real
 * answer or approval, MCP extraction only yields protocol statuses, and auth
 * parsing is total (it reports `null`, never throws, whatever the CLI printed).
 *
 * fast-check samples these spaces (seeded, shrinkable) — executable
 * invariants, not proofs.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AttentionOutcome, AttentionRequestDraft, AuthState } from '@dirijen/protocol/adapter';
import * as fc from 'fast-check';
import { parseClaudeAuthStatus } from '../src/claude.ts';
import { claudePromptFrame, claudeReply, claudeResponse } from '../src/claude-control.ts';
import { foldTranscript } from '../src/claude-history.ts';
import { extractClaudeMcpServers } from '../src/claude-mcp.ts';
import { quotaWindowsFromUsage } from '../src/claude-quota.ts';
import { describeHead, encodeProjectDir, titleOf } from '../src/claude-sessions.ts';
import { fcParams } from './setup-fc.ts';

const line = (value: unknown): string => JSON.stringify(value);

const asRecord = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

const sessionIdArb = fc.constantFrom('s1', 's2');
const windowLabelArb = fc.constantFrom('five_hour', 'seven_day', 'weekly_all', 'session', 'custom_window');
const resetArb = fc.constantFrom('2026-12-13T10:00:00.000Z', '2027-01-01T00:00:00.000Z');

const clampPercent = (value: number): number => Math.round(Math.min(100, Math.max(0, value)));
const statusForPercent = (percent: number): string =>
  percent >= 100 ? 'rejected' : percent >= 90 ? 'warning' : 'allowed';

// --- claude-sessions.ts ------------------------------------------------------

test('property: encodeProjectDir preserves length and alphanumerics, admits only [a-zA-Z0-9-], and is idempotent', async () => {
  await fc.assert(
    fc.property(fc.string(), (cwd) => {
      const encoded = encodeProjectDir(cwd);
      assert.equal(encoded.length, cwd.length);
      assert.match(encoded, /^[a-zA-Z0-9-]*$/);
      for (let i = 0; i < cwd.length; i += 1) {
        const ch = cwd.charAt(i);
        if (/^[a-zA-Z0-9]$/.test(ch)) assert.equal(encoded.charAt(i), ch);
      }
      assert.equal(encodeProjectDir(encoded), encoded);
    }),
    fcParams,
  );
});

test('property: describeHead/titleOf never throw and yield only a bounded single-line title (or none) and a sane cwd', async () => {
  await fc.assert(
    fc.property(fc.string(), (text) => {
      const head = describeHead(text);
      const title = titleOf(text);
      assert.equal(title, head.title);
      if (title !== undefined) {
        assert.ok(title.length >= 1 && title.length <= 80, 'title is non-empty and capped');
        assert.equal(title.trim(), title, 'title has no surrounding whitespace');
        assert.ok(!/[\n\r\t]/.test(title), 'title is single-line');
      }
      if (head.cwd !== undefined) {
        assert.equal(typeof head.cwd, 'string');
        assert.ok(head.cwd.trim() !== '', 'cwd is present only when non-blank');
      }
    }),
    fcParams,
  );
});

test('property: the first prompt names the session and a single summary wins over every prompt', async () => {
  const promptArb = fc.constantFrom(
    'fix the build',
    'reply with pong',
    'héllo 🌍',
    'a',
    'add tests for the parser',
  );
  const summaryArb = fc.constantFrom('Polished title', 'Session summary', 'héllo summary');
  await fc.assert(
    fc.property(
      fc.array(promptArb, { minLength: 1, maxLength: 4 }),
      fc.option(summaryArb, { nil: undefined }),
      fc.integer({ min: 0, max: 5 }),
      (prompts, summary, insertAt) => {
        const lines = prompts.map((lastPrompt) => line({ type: 'last-prompt', lastPrompt }));
        if (summary !== undefined) {
          lines.splice(insertAt % (lines.length + 1), 0, line({ type: 'summary', summary }));
        }
        const text = [
          'not json at all',
          line({ type: 'user', message: { content: [{ type: 'tool_result', content: 'grep output' }] } }),
          ...lines,
          line({ type: 'last-prompt', lastPrompt: 'a much later prompt' }),
        ].join('\n');
        const expected = summary ?? prompts[0];
        assert.equal(titleOf(text), expected);
        assert.equal(describeHead(text).title, expected);
        assert.equal(describeHead(text).cwd, undefined);
      },
    ),
    fcParams,
  );
});

// --- claude-quota.ts ---------------------------------------------------------

const QUOTA_STATUSES = ['allowed', 'warning', 'rejected'] as const;

test('property: quotaWindowsFromUsage never throws on arbitrary JSON and only yields protocol-shaped windows; garbage yields []', async () => {
  await fc.assert(
    fc.property(fc.jsonValue(), (payload) => {
      const windows = quotaWindowsFromUsage(payload);
      assert.ok(Array.isArray(windows));
      for (const window of windows) {
        assert.ok((QUOTA_STATUSES as readonly string[]).includes(window.status));
        if (window.usedPercent !== undefined) {
          assert.ok(Number.isInteger(window.usedPercent));
          assert.ok(window.usedPercent >= 0 && window.usedPercent <= 100);
        }
        if (window.windowSeconds !== undefined) assert.ok(window.windowSeconds > 0);
        if (window.resetsAt !== undefined) assert.ok(Number.isFinite(window.resetsAt));
        if (window.limitType !== undefined) assert.equal(typeof window.limitType, 'string');
      }
    }),
    fcParams,
  );
  const garbageArb = fc.oneof(
    fc.constantFrom(null, true, 0, 42, '', 'nope'),
    fc.array(fc.jsonValue(), { maxLength: 3 }),
    fc.constantFrom(
      {},
      { five_hour: null },
      { five_hour: { utilization: null, resets_at: null } },
      { limits: [] },
    ),
  );
  await fc.assert(
    fc.property(garbageArb, (payload) => {
      assert.deepEqual(quotaWindowsFromUsage(payload), []);
    }),
    fcParams,
  );
});

test('property: quota utilization is clamped into a 0-100 percent (and implies the matching status) in both endpoint shapes', async () => {
  const tenthsArb = fc.integer({ min: -500, max: 2500 }).map((n) => n / 10);
  await fc.assert(
    fc.property(tenthsArb, windowLabelArb, resetArb, (utilization, label, reset) => {
      const windows = quotaWindowsFromUsage({ [label]: { utilization, resets_at: reset } });
      assert.equal(windows.length, 1);
      const expectedPercent = clampPercent(utilization);
      assert.equal(windows[0]?.limitType, label);
      assert.equal(windows[0]?.usedPercent, expectedPercent);
      assert.equal(windows[0]?.status, statusForPercent(expectedPercent));
      assert.equal(windows[0]?.resetsAt, Date.parse(reset));
    }),
    fcParams,
  );
  await fc.assert(
    fc.property(
      fc.array(fc.record({ kind: windowLabelArb, percent: tenthsArb }), { minLength: 1, maxLength: 4 }),
      resetArb,
      (rows, reset) => {
        const windows = quotaWindowsFromUsage({
          limits: rows.map((row) => ({ kind: row.kind, percent: row.percent, resets_at: reset })),
        });
        assert.equal(windows.length, rows.length);
        windows.forEach((window, index) => {
          assert.equal(window.limitType, rows[index]?.kind);
          assert.equal(window.usedPercent, clampPercent(rows[index]?.percent ?? 0));
        });
      },
    ),
    fcParams,
  );
});

// --- claude-history.ts -------------------------------------------------------

test('property: foldTranscript never throws on arbitrary text, stamps the given sessionId on every message, and folds garbage-only input to []', async () => {
  await fc.assert(
    fc.property(fc.string(), sessionIdArb, (text, sessionId) => {
      const messages = foldTranscript(text, sessionId);
      let previousSeq = -1;
      for (const message of messages) {
        assert.equal(message.sessionId, sessionId);
        assert.ok(message.role === 'user' || message.role === 'assistant');
        assert.ok(message.blocks.length > 0);
        assert.ok(message.seq > previousSeq, 'message seqs increase in fold order');
        previousSeq = message.seq;
      }
    }),
    fcParams,
  );
  const garbageLineArb = fc.oneof(
    fc.constantFrom('', '   ', 'not json', '123', 'null', 'true', '[]', '"text"', '{broken', '[1,2,3]'),
    fc.string().map((suffix) => `garbage-${suffix}`),
  );
  await fc.assert(
    fc.property(fc.array(garbageLineArb, { maxLength: 6 }), (lines) => {
      assert.deepEqual(foldTranscript(lines.join('\n'), 's1'), []);
    }),
    fcParams,
  );
});

test('property: foldTranscript preserves assistant text and user text in source order and drops sidechain work', async () => {
  const assistantTextArb = fc.constantFrom('', 'hello', 'héllo 🌍', 'done ✓', 'multi word reply');
  const userTextArb = fc.constantFrom('hi', 'fix the build', 'héllo 🌍', 'please run the tests');
  await fc.assert(
    fc.property(
      fc.array(assistantTextArb, { maxLength: 5 }),
      fc.array(userTextArb, { maxLength: 5 }),
      sessionIdArb,
      (assistantTexts, userTexts, sessionId) => {
        const lines: string[] = ['garbage line', '{"type":"assistant","message":{"id":"cut'];
        let ai = 0;
        let ui = 0;
        while (ai < assistantTexts.length || ui < userTexts.length) {
          if (ai < assistantTexts.length) {
            const text = assistantTexts[ai] ?? '';
            lines.push(
              line({
                type: 'assistant',
                timestamp: '2026-11-01T10:00:00Z',
                message: { id: `m-${ai}`, model: 'claude-sonnet-5-5', content: [{ type: 'text', text }] },
              }),
            );
            ai += 1;
          }
          if (ui < userTexts.length) {
            const text = userTexts[ui] ?? 'hi';
            // Both real wire shapes: a text-block array and a plain string.
            const content = ui % 2 === 0 ? [{ type: 'text', text }] : text;
            lines.push(line({ type: 'user', message: { role: 'user', content } }));
            ui += 1;
          }
        }
        lines.push(
          line({
            type: 'assistant',
            isSidechain: true,
            message: { id: 'sub-1', content: [{ type: 'text', text: 'subagent secret' }] },
          }),
          line({
            type: 'user',
            isMeta: true,
            message: { role: 'user', content: [{ type: 'text', text: 'injected context' }] },
          }),
        );

        const messages = foldTranscript(lines.join('\n'), sessionId);
        assert.equal(messages.length, assistantTexts.length + userTexts.length);
        let assistantConcat = '';
        const userTextsOut: string[] = [];
        for (const message of messages) {
          assert.equal(message.sessionId, sessionId);
          for (const block of message.blocks) {
            if (block.type !== 'text') continue;
            if (message.role === 'assistant') assistantConcat += block.text;
            else userTextsOut.push(block.text);
          }
        }
        assert.equal(assistantConcat, assistantTexts.join(''));
        assert.deepEqual(userTextsOut, userTexts);
      },
    ),
    fcParams,
  );
});

// --- claude-control.ts -------------------------------------------------------

interface ReplyInner {
  behavior?: unknown;
  message?: unknown;
  updatedInput?: unknown;
}
interface ReplyShape {
  type?: unknown;
  response?: { subtype?: unknown; request_id?: unknown; response?: ReplyInner };
}
const asReply = (value: unknown): ReplyShape => value as ReplyShape;

const assertReplyEnvelope = (reply: ReplyShape, requestId: string): ReplyInner => {
  assert.equal(reply.type, 'control_response');
  assert.equal(reply.response?.subtype, 'success');
  assert.equal(reply.response?.request_id, requestId);
  const inner = reply.response?.response;
  assert.ok(inner !== undefined, 'reply carries an inner response');
  return inner;
};

test('property: claudePromptFrame wraps any prompt (empty and unicode included) in a user frame that round-trips through JSON', async () => {
  await fc.assert(
    fc.property(fc.string(), (prompt) => {
      const frame = claudePromptFrame(prompt);
      assert.deepEqual(frame, {
        type: 'user',
        message: { role: 'user', content: [{ type: 'text', text: prompt }] },
      });
      assert.deepEqual(JSON.parse(JSON.stringify(frame)), frame);
    }),
    fcParams,
  );
});

test('property: claudeResponse is true/false only for a control_response whose request_id matches, and null for any other id', async () => {
  const expectedFor = (value: Record<string, unknown>, id: string): boolean | null => {
    if (value['type'] !== 'control_response') return null;
    const body = asRecord(value['response']);
    if (body?.['request_id'] !== id) return null;
    return body['subtype'] === 'success';
  };
  const poolsArb = fc.record({
    type: fc.constantFrom('control_response', 'assistant', 'system', 'control_request'),
    subtype: fc.constantFrom('success', 'error', 'other'),
    lineId: fc.constantFrom('req-1', 'req-2', 'req-3', ''),
    includeResponse: fc.boolean(),
  });
  const requestIdArb = fc.constantFrom('req-1', 'req-2');
  await fc.assert(
    fc.property(poolsArb, requestIdArb, (pools, requestId) => {
      const value: Record<string, unknown> = pools.includeResponse
        ? { type: pools.type, response: { subtype: pools.subtype, request_id: pools.lineId } }
        : { type: pools.type };
      assert.equal(claudeResponse(value, requestId), expectedFor(value, requestId));
      // Metamorphic: a different request id never matches the same line (the
      // flipped id is outside the line-id pool by construction).
      const flipped = `${requestId}-diff`;
      assert.equal(claudeResponse(value, flipped), expectedFor(value, flipped));
      if (claudeResponse(value, requestId) !== null) assert.equal(claudeResponse(value, flipped), null);
    }),
    fcParams,
  );
  await fc.assert(
    fc.property(
      fc.record({ type: fc.jsonValue(), response: fc.jsonValue() }),
      requestIdArb,
      (fields, requestId) => {
        const value: Record<string, unknown> = { type: fields.type, response: fields.response };
        const result = claudeResponse(value, requestId);
        assert.ok(result === true || result === false || result === null);
        assert.equal(result, expectedFor(value, requestId));
      },
    ),
    fcParams,
  );
});

test('property: claudeReply allows a question only with an answer keyed by question text, and denies every refusal shape', async () => {
  const answerValueArb: fc.Arbitrary<string | string[]> = fc.constantFrom<string | string[]>('Red', [
    'Red',
    'Blue',
  ]);
  await fc.assert(
    fc.property(
      fc.constantFrom('Which colour?', 'Pick a repo?', 'héllo?'),
      fc.constantFrom('Red', 'Blue', 'Green'),
      fc.constantFrom('Red', 'Blue', 'Green'),
      fc.boolean(),
      fc.constantFrom('selected-valid', 'selected-invalid', 'answers', 'refusal', 'approved'),
      fc.constantFrom('id', 'prompt', 'both', 'other', 'none'),
      answerValueArb,
      fc.constantFrom('cancelled', 'rejected', 'timed_out', 'deferred'),
      (prompt, label1, label2, first, kind, answerKey, answerValue, refusal) => {
        const rawQuestions = [
          {
            question: prompt,
            header: 'Colour',
            multiSelect: false,
            options: [
              { label: label1, description: 'd1' },
              { label: label2, description: 'd2' },
            ],
          },
        ];
        const draft: AttentionRequestDraft = {
          kind: 'question',
          behaviour: 'blocking',
          title: prompt,
          canDefer: false,
          questions: [
            {
              id: 'q1',
              prompt,
              multi: false,
              header: 'Colour',
              options: [
                { id: 'q1o1', label: label1, detail: 'd1' },
                { id: 'q1o2', label: label2, detail: 'd2' },
              ],
            },
          ],
          native: { requestId: 'req-q1', questions: rawQuestions },
        };

        let outcome: AttentionOutcome;
        let expectedAnswers: Record<string, string | string[]> | undefined;
        switch (kind) {
          case 'selected-valid': {
            const chosenId = first ? 'q1o1' : 'q1o2';
            outcome = { type: 'selected', optionId: chosenId };
            expectedAnswers = { [prompt]: first ? label1 : label2 };
            break;
          }
          case 'selected-invalid':
            outcome = { type: 'selected', optionId: 'nope' };
            break;
          case 'answers': {
            if (answerKey === 'id') {
              outcome = { type: 'answers', values: { q1: answerValue } };
              expectedAnswers = { [prompt]: answerValue };
            } else if (answerKey === 'prompt') {
              outcome = { type: 'answers', values: { [prompt]: answerValue } };
              expectedAnswers = { [prompt]: answerValue };
            } else if (answerKey === 'both') {
              // The question id outranks the prompt text when both are sent.
              outcome = { type: 'answers', values: { q1: 'Blue', [prompt]: 'Red' } };
              expectedAnswers = { [prompt]: 'Blue' };
            } else if (answerKey === 'other') {
              outcome = { type: 'answers', values: { other: answerValue } };
            } else {
              outcome = { type: 'answers', values: {} };
            }
            break;
          }
          case 'refusal':
            outcome =
              refusal === 'cancelled'
                ? { type: 'cancelled' }
                : refusal === 'rejected'
                  ? { type: 'rejected' }
                  : refusal === 'timed_out'
                    ? { type: 'timed_out' }
                    : { type: 'deferred' };
            break;
          case 'approved':
            outcome = { type: 'approved' };
            break;
          default:
            assert.fail(`unreachable outcome kind ${kind}`);
        }

        const inner = assertReplyEnvelope(asReply(claudeReply(draft, outcome)), 'req-q1');
        if (expectedAnswers !== undefined) {
          assert.equal(inner.behavior, 'allow');
          const updated = asRecord(inner.updatedInput);
          assert.deepEqual(updated?.['answers'], expectedAnswers);
          assert.deepEqual(updated?.['questions'], rawQuestions);
        } else {
          assert.equal(inner.behavior, 'deny');
          assert.equal(inner.updatedInput, undefined);
          if (typeof inner.message !== 'string') assert.fail('deny carries a message');
          assert.ok(inner.message.length > 0);
        }
      },
    ),
    fcParams,
  );
});

test('property: claudeReply allows a permission only for approval-shaped outcomes and preserves the (possibly edited) input', async () => {
  const outcomeKindArb = fc.constantFrom(
    'approved-edit',
    'approved-plain',
    'approved-nonrecord',
    'submitted',
    'selected-other',
    'selected-deny',
    'answers',
    'rejected',
    'cancelled',
    'timed_out',
    'deferred',
  );
  await fc.assert(
    fc.property(
      fc.constantFrom('req-1', 'req-2'),
      fc.constantFrom('git status', 'ls -la', 'echo héllo'),
      fc.boolean(),
      outcomeKindArb,
      fc.constantFrom('allow', 'anything'),
      (requestId, command, emptyQuestions, kind, optionId) => {
        const originalInput = { command, description: 'run it' };
        const draft: AttentionRequestDraft = {
          kind: 'permission',
          behaviour: 'blocking',
          title: 'Allow Bash?',
          canDefer: false,
          ...(emptyQuestions ? { questions: [] } : {}),
          options: [
            { id: 'allow', label: 'Allow', kind: 'allow_once', severity: 'normal' },
            { id: 'deny', label: 'Deny', kind: 'reject_once', severity: 'dangerous' },
          ],
          native: { requestId, input: originalInput },
        };

        const editedInput = { command: 'edited command', path: '/workspace/other' };
        let outcome: AttentionOutcome;
        let expectedUpdatedInput: unknown;
        switch (kind) {
          case 'approved-edit':
            outcome = { type: 'approved', input: editedInput };
            expectedUpdatedInput = editedInput;
            break;
          case 'approved-plain':
            outcome = { type: 'approved' };
            expectedUpdatedInput = originalInput;
            break;
          case 'approved-nonrecord':
            outcome = { type: 'approved', input: 'not-a-record' };
            expectedUpdatedInput = originalInput;
            break;
          case 'submitted':
            outcome = { type: 'submitted', values: { command: 'x' } };
            expectedUpdatedInput = originalInput;
            break;
          case 'selected-other':
            outcome = { type: 'selected', optionId };
            expectedUpdatedInput = originalInput;
            break;
          case 'selected-deny':
            outcome = { type: 'selected', optionId: 'deny' };
            break;
          case 'answers':
            outcome = { type: 'answers', values: { q1: 'Red' } };
            break;
          case 'rejected':
            outcome = { type: 'rejected' };
            break;
          case 'cancelled':
            outcome = { type: 'cancelled' };
            break;
          case 'timed_out':
            outcome = { type: 'timed_out' };
            break;
          case 'deferred':
            outcome = { type: 'deferred' };
            break;
          default:
            assert.fail(`unreachable outcome kind ${kind}`);
        }

        const inner = assertReplyEnvelope(asReply(claudeReply(draft, outcome)), requestId);
        if (expectedUpdatedInput !== undefined) {
          assert.equal(inner.behavior, 'allow');
          assert.deepEqual(inner.updatedInput, expectedUpdatedInput);
        } else {
          assert.equal(inner.behavior, 'deny');
          assert.equal(inner.updatedInput, undefined);
          if (typeof inner.message !== 'string') assert.fail('deny carries a message');
          assert.ok(inner.message.length > 0);
        }
      },
    ),
    fcParams,
  );
});

// --- claude-mcp.ts -----------------------------------------------------------

const MCP_STATUSES = ['connected', 'connecting', 'failed', 'needs_auth', 'disabled', 'configured'] as const;

test('property: extractClaudeMcpServers never throws on arbitrary lines and yields only protocol statuses with runtime source', async () => {
  await fc.assert(
    fc.property(
      fc.record({
        type: fc.jsonValue(),
        subtype: fc.jsonValue(),
        mcp_servers: fc.jsonValue(),
        tools: fc.jsonValue(),
      }),
      (fields) => {
        const value: Record<string, unknown> = {
          type: fields.type,
          subtype: fields.subtype,
          mcp_servers: fields.mcp_servers,
          tools: fields.tools,
        };
        const result = extractClaudeMcpServers(value);
        const isInitFrame =
          value['type'] === 'system' && value['subtype'] === 'init' && Array.isArray(value['mcp_servers']);
        if (!isInitFrame) {
          assert.equal(result, undefined);
          return;
        }
        assert.ok(result !== undefined);
        for (const server of result ?? []) {
          assert.ok(typeof server.name === 'string' && server.name.length > 0);
          assert.ok((MCP_STATUSES as readonly string[]).includes(server.status));
          assert.equal(server.source, 'runtime');
          if (server.scope !== undefined) assert.ok(server.scope.length > 0);
          if (server.error !== undefined) assert.ok(server.error.length > 0);
          if (server.tools !== undefined) {
            for (const tool of server.tools) assert.ok(typeof tool === 'string' && tool.length > 0);
          }
        }
      },
    ),
    fcParams,
  );
});

test('property: extractClaudeMcpServers keeps named servers in order, normalizes known statuses, and correlates mcp__ tools', async () => {
  const statusCaseArb: fc.Arbitrary<readonly [unknown, string]> = fc.constantFrom(
    ['connected', 'connected'] as const,
    ['ready', 'connected'] as const,
    ['starting', 'connecting'] as const,
    ['needs-auth', 'needs_auth'] as const,
    ['failed', 'failed'] as const,
    ['disabled', 'disabled'] as const,
    ['garbage-status', 'configured'] as const,
    [42, 'configured'] as const,
    [null, 'configured'] as const,
    [true, 'configured'] as const,
  );
  const entryArb = fc.record({
    name: fc.constantFrom('docs', 'tracker', 'issue-tracker', 'claude.ai Docs', ''),
    statusCase: statusCaseArb,
    scope: fc.option(fc.constantFrom('user', 'project', 'claudeai'), { nil: undefined }),
    error: fc.option(fc.constantFrom('ENOENT', 'boom'), { nil: undefined }),
  });
  const toolArb: fc.Arbitrary<unknown> = fc.oneof(
    fc.constantFrom(
      'Bash',
      'mcp__docs__search',
      'mcp__docs__batch',
      'mcp__docs__',
      'mcp__tracker__list',
      'mcp__issue-tracker__get',
      'mcp__claude_ai_Docs__batch',
      'mcp__unknown__x',
    ),
    fc.integer({ min: 0, max: 9 }),
    fc.constant(null),
  );
  await fc.assert(
    fc.property(
      fc.array(entryArb, { maxLength: 5 }),
      fc.array(toolArb, { maxLength: 6 }),
      (entries, tools) => {
        const frame: Record<string, unknown> = {
          type: 'system',
          subtype: 'init',
          mcp_servers: entries.map((entry) => ({
            name: entry.name,
            status: entry.statusCase[0],
            ...(entry.scope !== undefined ? { source: entry.scope } : {}),
            ...(entry.error !== undefined ? { error: entry.error } : {}),
          })),
          tools,
        };
        const result = extractClaudeMcpServers(frame);
        assert.ok(result !== undefined);
        const expectedEntries = entries.filter((entry) => entry.name !== '');
        assert.equal(result?.length, expectedEntries.length);
        result?.forEach((server, index) => {
          const entry = expectedEntries[index];
          assert.ok(entry !== undefined);
          assert.equal(server.name, entry.name);
          assert.equal(server.status, entry.statusCase[1]);
          assert.equal(server.source, 'runtime');
          assert.equal(server.scope, entry.scope);
          assert.equal(server.error, entry.error);
          const prefix = `mcp__${entry.name.replace(/[^a-zA-Z0-9_-]/g, '_')}__`;
          const expectedTools = tools.flatMap((tool) =>
            typeof tool === 'string' && tool.startsWith(prefix) && tool.length > prefix.length
              ? [tool.slice(prefix.length)]
              : [],
          );
          if (expectedTools.length === 0) assert.equal(server.tools, undefined);
          else assert.deepEqual(server.tools, expectedTools);
        });
      },
    ),
    fcParams,
  );
});

// --- claude.ts (parseClaudeAuthStatus) ---------------------------------------

test('property: parseClaudeAuthStatus never throws, only yields protocol auth states, ignores stderr/exitCode, and maps loggedIn faithfully', async () => {
  await fc.assert(
    fc.property(fc.string(), fc.string(), fc.integer({ min: -1, max: 255 }), (stdout, stderr, exitCode) => {
      const result = parseClaudeAuthStatus({ stdout, stderr, exitCode });
      // The answer must not depend on the channel the CLI happened to print to.
      assert.deepEqual(parseClaudeAuthStatus({ stdout, stderr: 'something else', exitCode: 999 }), result);
      if (result === null) return;
      assert.ok(
        result.state === 'authenticated' || result.state === 'unauthenticated' || result.state === 'unknown',
      );
      if (result.state === 'authenticated') {
        assert.ok((['api-key', 'oauth-personal', 'cloud', 'none'] as string[]).includes(result.mode));
        for (const label of [result.account, result.provider]) {
          if (label === undefined) continue;
          assert.ok(label.length >= 1 && label.length <= 80);
          assert.equal(label.trim(), label);
          assert.ok(!/[\n\r\t]/.test(label) && !label.includes('  '));
        }
      }
      if (result.state === 'unauthenticated') {
        assert.ok(typeof result.reason === 'string' && result.reason.length > 0);
      }
    }),
    fcParams,
  );

  const loggedInCaseArb = fc.constantFrom(
    'true',
    'false',
    'truthy-string',
    'truthy-number',
    'missing',
    'garbage',
  );
  const cleanLabelArb = fc.constantFrom(
    'user@example.com',
    'a@b.co',
    'Acme Org',
    'org-name',
    'cloud',
    'anthropic',
  );
  await fc.assert(
    fc.property(
      loggedInCaseArb,
      fc.option(fc.constantFrom('api_key', 'API', 'oauth', 'claude.ai'), { nil: undefined }),
      fc.option(cleanLabelArb, { nil: undefined }),
      fc.option(cleanLabelArb, { nil: undefined }),
      fc.option(cleanLabelArb, { nil: undefined }),
      fc.string(),
      (loggedInCase, authMethod, email, orgName, apiProvider, suffix) => {
        let stdout: string;
        let expected: AuthState | null;
        if (loggedInCase === 'true') {
          const authMethodLower = authMethod?.toLowerCase();
          const mode: Extract<AuthState, { state: 'authenticated' }>['mode'] =
            authMethodLower?.includes('api') || authMethodLower === 'api_key' ? 'api-key' : 'oauth-personal';
          const account = email ?? orgName;
          const provider = apiProvider ?? authMethodLower;
          expected = {
            state: 'authenticated',
            mode,
            ...(account !== undefined ? { account } : {}),
            ...(provider !== undefined ? { provider } : {}),
          };
          const rec: Record<string, unknown> = { loggedIn: true };
          if (authMethod !== undefined) rec['authMethod'] = authMethod;
          if (email !== undefined) rec['email'] = email;
          if (orgName !== undefined) rec['orgName'] = orgName;
          if (apiProvider !== undefined) rec['apiProvider'] = apiProvider;
          stdout = JSON.stringify(rec);
        } else if (loggedInCase === 'false') {
          expected = { state: 'unauthenticated', reason: 'Not logged in to Claude Code' };
          stdout = JSON.stringify({ loggedIn: false });
        } else if (loggedInCase === 'truthy-string') {
          expected = null;
          stdout = JSON.stringify({ loggedIn: 'yes' });
        } else if (loggedInCase === 'truthy-number') {
          expected = null;
          stdout = JSON.stringify({ loggedIn: 1 });
        } else if (loggedInCase === 'missing') {
          expected = null;
          stdout = JSON.stringify({ email: 'user@example.com' });
        } else {
          expected = null;
          stdout = `not-json:${suffix}`;
        }
        assert.deepEqual(parseClaudeAuthStatus({ stdout, stderr: '', exitCode: 0 }), expected);
      },
    ),
    fcParams,
  );
});

// Pinned regression: a wire label named like an Object.prototype member must
// not acquire a non-numeric windowSeconds through the prototype.
test('regression: quota label "constructor" gets no windowSeconds', () => {
  const windows = quotaWindowsFromUsage({ constructor: { utilization: 0.5 } });
  assert.equal(windows.length, 1);
  assert.equal(windows[0]?.limitType, 'constructor');
  assert.equal(windows[0]?.windowSeconds, undefined);
});
