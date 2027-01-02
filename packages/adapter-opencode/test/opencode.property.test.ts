/**
 * Property-based invariants for the opencode adapter's pure mappers.
 *
 * Sessions: arbitrary JSON never throws and non-arrays map to [], a cwd filter
 * keeps exactly the matching sessions in order (child sessions dropped, blank
 * titles omitted, timestamps parsed when finite/parseable). History: arbitrary
 * export docs never throw, garbage docs map to [], every message carries the
 * given sessionId, v2 types map user/assistant (system/other dropped) with
 * text/thinking blocks in part order, and the legacy fallback maps any
 * non-`user` role to assistant. Auth: `parseOpencodeAuthList` never throws,
 * ignores stderr/exit code, yields null for blank/invalid JSON and
 * unauthenticated for provider-less JSON, and reports deduped providers with
 * oauth-personal exactly when an oauth entry is present; `opencodeProbeAuth`
 * differs only in command args/timeout and the exported constant equals the
 * standalone spec. ACP frames: `opencodeChildFrame` never throws on arbitrary
 * JSON and is null exactly when the child identity or frame shape is unusable,
 * with status lifecycles mapping to started/finished/empty frames; and
 * `backgroundFromMarker` never throws on arbitrary records, returns null for
 * texts without its markers, and maps completion/moved-to-background frames
 * to task.finished/task.started events.
 *
 * Scope notes: `sessionsFromAcpList` does not itself dedupe (its async caller
 * does), so uniqueness is claimed only for index-unique generated ids.
 * `backgroundFromMarker` takes a record by signature, so its arbitrary-input
 * claim quantifies over records. `opencode-mcp.ts` has no pure export (an
 * async filesystem lister) and is skipped.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AGENT_EVENT_TYPES } from '@dirijen/protocol';
import type { AuthState } from '@dirijen/protocol/adapter';
import * as fc from 'fast-check';
import { OPENCODE_PROBE_AUTH, opencodeProbeAuth, parseOpencodeAuthList } from '../src/opencode.ts';
import { backgroundFromMarker, opencodeChildFrame } from '../src/opencode-acp.ts';
import { messagesFromExport } from '../src/opencode-history.ts';
import { sessionsFromAcpList } from '../src/opencode-sessions.ts';
import { fcParams } from './setup-fc.ts';

const SESSION_ID = 'ses_property';

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function assertAuthShape(result: AuthState | null): void {
  if (result === null) return;
  if (result.state === 'authenticated') {
    assert.ok(result.mode === 'api-key' || result.mode === 'oauth-personal');
    if (result.provider !== undefined) assert.ok(result.provider.length > 0);
    assert.equal('account' in result, false);
    assert.equal('reason' in result, false);
  } else if (result.state === 'unauthenticated') {
    assert.ok(result.reason.length > 0);
    assert.equal('mode' in result, false);
    assert.equal('provider' in result, false);
  } else {
    assert.fail(`unexpected auth state: ${result.state}`);
  }
}

test('property: sessionsFromAcpList never throws on arbitrary JSON, maps non-arrays to [], and filters on cwd', async () => {
  await fc.assert(
    fc.property(fc.jsonValue(), fc.option(fc.string({ maxLength: 20 }), { nil: undefined }), (input, cwd) => {
      const sessions = sessionsFromAcpList(input, cwd);
      assert.ok(Array.isArray(sessions));
      if (!Array.isArray(input)) assert.deepEqual(sessions, []);
      for (const session of sessions) {
        assert.ok(session.nativeId.length > 0);
        if (session.title !== undefined) {
          assert.equal(session.title, session.title.trim());
          assert.ok(session.title.length > 0);
        }
        if (session.cwd !== undefined) assert.ok(session.cwd.length > 0);
        if (session.updatedAt !== undefined) assert.ok(Number.isFinite(session.updatedAt));
        if (cwd !== undefined) assert.equal(session.cwd, cwd);
      }
    }),
    fcParams,
  );
});

test('property: sessionsFromAcpList preserves order, drops child sessions, trims titles, and filters exactly on cwd', async () => {
  const entryArb = fc.record({
    child: fc.boolean(),
    title: fc.option(
      fc.oneof(fc.constantFrom('', '   ', '  hello  ', 'plain title'), fc.string({ maxLength: 10 })),
      { nil: undefined },
    ),
    cwd: fc.option(fc.constantFrom('/workspace/a', '/workspace/b', ''), { nil: undefined }),
    updatedAt: fc.option(
      fc.oneof(
        fc.integer({ min: 0, max: 1_800_000_000_000 }),
        fc.constantFrom('2026-01-01T00:00:00.000Z', 'not-a-date', ''),
      ),
      { nil: undefined },
    ),
  });

  await fc.assert(
    fc.property(
      fc.array(entryArb, { maxLength: 8 }),
      fc.constantFrom('/workspace/a', '/workspace/b', '/workspace/elsewhere'),
      (entries, filterCwd) => {
        const rawEntries = entries.map((entry, index) => {
          const raw: Record<string, unknown> = { sessionId: `ses_${index}` };
          if (entry.child) raw['_meta'] = { 'opencode/child-session': { id: `ses_${index}` } };
          if (entry.title !== undefined) raw['title'] = entry.title;
          if (entry.cwd !== undefined) raw['cwd'] = entry.cwd;
          if (entry.updatedAt !== undefined) raw['updatedAt'] = entry.updatedAt;
          return raw;
        });

        const expected = entries.flatMap((entry, index) => {
          if (entry.child || entry.cwd !== filterCwd) return [];
          const title =
            typeof entry.title === 'string' && entry.title.trim() !== '' ? entry.title.trim() : undefined;
          const updatedAt =
            typeof entry.updatedAt === 'number'
              ? entry.updatedAt
              : typeof entry.updatedAt === 'string' &&
                  entry.updatedAt.trim() !== '' &&
                  Number.isFinite(Date.parse(entry.updatedAt))
                ? Date.parse(entry.updatedAt)
                : undefined;
          return [
            {
              nativeId: `ses_${index}`,
              ...(title !== undefined ? { title } : {}),
              cwd: filterCwd,
              ...(updatedAt !== undefined ? { updatedAt } : {}),
            },
          ];
        });

        // Index-generated ids are unique by construction, so the deep equality
        // also proves order and uniqueness of the surviving ids.
        assert.deepEqual(sessionsFromAcpList(rawEntries, filterCwd), expected);
      },
    ),
    fcParams,
  );
});

test('property: messagesFromExport never throws on arbitrary JSON and stamps every message with the given sessionId', async () => {
  await fc.assert(
    fc.property(fc.jsonValue(), fc.string({ maxLength: 16 }), (doc, sessionId) => {
      const messages = messagesFromExport(doc, sessionId);
      assert.ok(Array.isArray(messages));
      const validDoc = isPlainRecord(doc) && Array.isArray(doc['messages']);
      if (!validDoc) assert.deepEqual(messages, []);
      for (const message of messages) {
        assert.equal(message.sessionId, sessionId);
        assert.ok(message.role === 'user' || message.role === 'assistant');
        assert.ok(message.blocks.length > 0);
        assert.equal(message.id, `native_${message.seq}`);
        assert.ok(Number.isInteger(message.seq) && message.seq >= 0);
        for (const block of message.blocks) {
          assert.ok(
            block.type === 'text' ||
              block.type === 'thinking' ||
              block.type === 'tool_call' ||
              block.type === 'usage',
          );
          if (block.type === 'text' || block.type === 'thinking') assert.ok(block.text.length > 0);
          if (block.type === 'tool_call') assert.ok(block.id.length > 0);
        }
      }
    }),
    fcParams,
  );
});

test('messagesFromExport drops a user message that is only markup', () => {
  const doc = { messages: [{ id: 'msg_0', type: 'user', content: [{ type: 'text', text: '<A>' }] }] };
  assert.deepEqual(messagesFromExport(doc, SESSION_ID), []);
});

test('property: messagesFromExport maps v2 user/assistant roles and preserves text/thinking part order', async () => {
  const partArb = fc.record({
    type: fc.constantFrom('text', 'reasoning', 'step-start'),
    // Plain text only: a user part that is all markup is dropped on purpose
    // (asserted below), and this property is about roles and order.
    text: fc.oneof(
      fc.constant(''),
      fc.string({ minLength: 1, maxLength: 8 }).map((text) => text.replace(/[<>]/g, '_')),
    ),
  });
  const entryArb = fc.record({
    roleType: fc.constantFrom('user', 'assistant', 'system', 'other'),
    created: fc.integer({ min: 0, max: 1_000_000 }),
    parts: fc.array(partArb, { minLength: 1, maxLength: 5 }),
  });

  await fc.assert(
    fc.property(fc.array(entryArb, { maxLength: 6 }), (entries) => {
      const doc = {
        messages: entries.map((entry, index) => ({
          id: `msg_${index}`,
          type: entry.roleType,
          time: { created: entry.created },
          content: entry.parts,
        })),
      };

      const expected = entries.flatMap((entry, index) => {
        if (entry.roleType !== 'user' && entry.roleType !== 'assistant') return [];
        const blocks = entry.parts.flatMap((part) => {
          if (part.text === '') return [];
          if (part.type === 'text') return [{ type: 'text', text: part.text }];
          if (part.type === 'reasoning') return [{ type: 'thinking', text: part.text }];
          return [];
        });
        if (blocks.length === 0) return [];
        return [
          {
            id: `native_${index}`,
            sessionId: SESSION_ID,
            seq: index,
            at: entry.created,
            role: entry.roleType,
            blocks,
          },
        ];
      });

      assert.deepEqual(messagesFromExport(doc, SESSION_ID), expected);
    }),
    fcParams,
  );
});

test('property: messagesFromExport legacy fallback maps only user to user and preserves text order', async () => {
  const entryArb = fc.record({
    role: fc.option(fc.constantFrom('user', 'assistant', 'system', ''), { nil: undefined }),
    created: fc.integer({ min: 0, max: 1_000_000 }),
    // Plain text only, for the same reason as the property above.
    texts: fc.array(
      fc.string({ minLength: 1, maxLength: 8 }).map((text) => text.replace(/[<>]/g, '_')),
      { minLength: 1, maxLength: 4 },
    ),
  });

  await fc.assert(
    fc.property(fc.array(entryArb, { maxLength: 6 }), (entries) => {
      const doc = {
        messages: entries.map((entry) => ({
          info: {
            ...(entry.role !== undefined ? { role: entry.role } : {}),
            time: { created: entry.created },
          },
          parts: entry.texts.map((text) => ({ type: 'text', text })),
        })),
      };

      const expected = entries.map((entry, index) => ({
        id: `native_${index}`,
        sessionId: SESSION_ID,
        seq: index,
        at: entry.created,
        role: entry.role === 'user' ? 'user' : 'assistant',
        blocks: entry.texts.map((text) => ({ type: 'text', text })),
      }));

      assert.deepEqual(messagesFromExport(doc, SESSION_ID), expected);
    }),
    fcParams,
  );
});

test('property: parseOpencodeAuthList never throws, ignores stderr/exitCode, and maps blank/invalid/provider-less JSON', async () => {
  const blankArb = fc
    .array(fc.constantFrom(' ', '\t', '\n', '\r\n'), { maxLength: 5 })
    .map((chunks) => chunks.join(''));
  const invalidArb = fc.string({ maxLength: 12 }).map((text) => `not-json:${text}`);
  const scalarArb = fc
    .constantFrom<unknown>([], {}, 0, 42, 'provider-x', null, true)
    .map((value) => JSON.stringify(value) ?? '');
  const stdoutArb = fc.oneof(
    fc.string({ maxLength: 40 }).map((stdout) => ({ tag: 'any' as const, stdout })),
    blankArb.map((stdout) => ({ tag: 'blank' as const, stdout })),
    invalidArb.map((stdout) => ({ tag: 'invalid' as const, stdout })),
    scalarArb.map((stdout) => ({ tag: 'scalar' as const, stdout })),
  );

  await fc.assert(
    fc.property(
      stdoutArb,
      fc.string({ maxLength: 16 }),
      fc.string({ maxLength: 16 }),
      fc.integer(),
      fc.integer(),
      ({ tag, stdout }, stderrA, stderrB, exitA, exitB) => {
        const first = parseOpencodeAuthList({ stdout, stderr: stderrA, exitCode: exitA });
        const second = parseOpencodeAuthList({ stdout, stderr: stderrB, exitCode: exitB });
        assert.deepEqual(second, first);
        assertAuthShape(first);

        if (tag === 'blank' || tag === 'invalid') {
          assert.equal(first, null);
        } else if (tag === 'scalar') {
          assert.deepEqual(first, {
            state: 'unauthenticated',
            reason: 'No OpenCode auth providers configured',
          });
        } else if (stdout.trim() === '') {
          assert.equal(first, null);
        } else {
          let parseFailed = false;
          try {
            JSON.parse(stdout.trim());
          } catch {
            parseFailed = true;
          }
          if (parseFailed) assert.equal(first, null);
        }
      },
    ),
    fcParams,
  );
});

test('property: parseOpencodeAuthList reports deduped clean providers and oauth mode exactly', async () => {
  const entryArb = fc.record({
    name: fc.constantFrom('openai', 'anthropic', 'google', 'openrouter'),
    type: fc.constantFrom('oauth', 'api-key', 'other'),
    asString: fc.boolean(),
  });

  await fc.assert(
    fc.property(fc.array(entryArb, { maxLength: 6 }), (entries) => {
      const raw = entries.map((entry) =>
        entry.asString ? entry.name : { provider: entry.name, type: entry.type },
      );
      const unique = [...new Set(entries.map((entry) => entry.name))];
      const hasOauth = entries.some((entry) => !entry.asString && entry.type === 'oauth');
      const expected =
        unique.length === 0
          ? { state: 'unauthenticated', reason: 'No OpenCode auth providers configured' }
          : {
              state: 'authenticated',
              mode: hasOauth ? 'oauth-personal' : 'api-key',
              provider: unique.slice(0, 3).join(', '),
            };

      assert.deepEqual(
        parseOpencodeAuthList({ stdout: JSON.stringify(raw), stderr: '', exitCode: 0 }),
        expected,
      );
    }),
    fcParams,
  );
});

test('property: opencodeProbeAuth differs only in command args/timeout and OPENCODE_PROBE_AUTH equals the standalone spec', async () => {
  await fc.assert(
    fc.property(fc.boolean(), (standalone) => {
      const spec = opencodeProbeAuth(standalone);
      if (spec.kind !== 'anyOf') throw new Error('expected an anyOf probe spec');
      assert.equal(spec.checks.length, 3);

      const [command, env, file] = spec.checks;
      if (command?.kind !== 'command') throw new Error('expected a command check first');
      if (env?.kind !== 'env') throw new Error('expected an env check second');
      if (file?.kind !== 'file') throw new Error('expected a file check third');

      assert.deepEqual(
        command.args,
        standalone
          ? ['auth', 'list', '--format', 'json', '--standalone']
          : ['auth', 'list', '--format', 'json'],
      );
      assert.equal(command.timeoutMs, standalone ? 15_000 : 5_000);
      assert.equal(command.parse, parseOpencodeAuthList);
      assert.deepEqual(env, {
        kind: 'env',
        names: ['OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'GEMINI_API_KEY', 'OPENROUTER_API_KEY'],
        mode: 'api-key',
      });
      assert.deepEqual(file, {
        kind: 'file',
        path: 'opencode/auth.json',
        xdg: 'data',
        nonEmptyJson: true,
        mode: 'api-key',
      });

      assert.deepEqual(opencodeProbeAuth(standalone), spec);
      assert.deepEqual(OPENCODE_PROBE_AUTH, opencodeProbeAuth(true));
      assert.deepEqual(opencodeProbeAuth(), opencodeProbeAuth(true));
    }),
    fcParams,
  );
});

test('property: opencodeChildFrame never throws on arbitrary JSON and is null exactly when the frame is unusable', async () => {
  await fc.assert(
    fc.property(fc.jsonValue(), (params) => {
      const frame = opencodeChildFrame(params);
      const record = isPlainRecord(params) ? params : undefined;
      const rawId = record?.['childSessionId'];
      const validId = typeof rawId === 'string' && rawId !== '';
      if (!validId) {
        assert.equal(frame, null);
        return;
      }

      const type = record?.['type'];
      const usableUpdate = type === 'update' && isPlainRecord(record?.['update']);
      if (type === 'status' || usableUpdate) {
        if (frame === null) throw new Error('expected a child frame');
        assert.equal(frame.agentId, rawId);
        assert.ok(Array.isArray(frame.events));
        for (const event of frame.events) {
          assert.ok((AGENT_EVENT_TYPES as readonly string[]).includes(event.type));
        }
      } else {
        assert.equal(frame, null);
      }
    }),
    fcParams,
  );
});

test('property: opencodeChildFrame maps status lifecycles to started/finished/empty frames and declines other types', async () => {
  const frameArb = fc.record({
    agentId: fc.string({ minLength: 1, maxLength: 12 }),
    frameType: fc.constantFrom('status', 'mystery'),
    status: fc.constantFrom(
      'created',
      'running',
      'completed',
      'failed',
      'interrupted',
      'pending',
      'unknown-xyz',
      '',
    ),
    title: fc.option(fc.string({ maxLength: 10 }), { nil: undefined }),
  });

  await fc.assert(
    fc.property(frameArb, ({ agentId, frameType, status, title }) => {
      const params = {
        childSessionId: agentId,
        type: frameType,
        status,
        ...(title !== undefined ? { title } : {}),
      };

      const expected =
        frameType !== 'status'
          ? null
          : status === 'created'
            ? {
                agentId,
                events: [{ type: 'subagent.started', agentId, ...(title ? { title } : {}) }],
              }
            : status === 'completed' || status === 'failed' || status === 'interrupted'
              ? {
                  agentId,
                  events: [
                    {
                      type: 'subagent.finished',
                      agentId,
                      status:
                        status === 'completed' ? 'ok' : status === 'interrupted' ? 'cancelled' : 'failed',
                    },
                  ],
                }
              : { agentId, events: [] };

      assert.deepEqual(opencodeChildFrame(params), expected);
    }),
    fcParams,
  );
});

test('property: backgroundFromMarker never throws on arbitrary records and returns only valid task events or null', async () => {
  const updateArb = fc.record({
    sessionUpdate: fc.jsonValue(),
    status: fc.jsonValue(),
    kind: fc.jsonValue(),
    title: fc.jsonValue(),
    content: fc.jsonValue(),
    rawOutput: fc.jsonValue(),
    _meta: fc.jsonValue(),
  });

  await fc.assert(
    fc.property(updateArb, (update) => {
      const events = backgroundFromMarker(update as unknown as Record<string, unknown>);
      if (events === null) return;
      assert.equal(events.length, 1);

      const event = events[0];
      if (!event) throw new Error('expected exactly one event');
      assert.ok((AGENT_EVENT_TYPES as readonly string[]).includes(event.type));

      const record = event as unknown as Record<string, unknown>;
      if (event.type === 'task.started') {
        assert.ok(typeof record['taskId'] === 'string' && record['taskId'].length > 0);
        assert.equal(record['kind'], 'shell');
      } else if (event.type === 'task.finished') {
        assert.equal(record['taskId'], '');
        assert.ok(record['status'] === 'ok' || record['status'] === 'failed');
      } else {
        assert.fail(`unexpected background event type: ${event.type}`);
      }
    }),
    fcParams,
  );
});

test('property: backgroundFromMarker returns null for chunk and tool texts without the background marker', async () => {
  const frameArb = fc.record({
    toTool: fc.boolean(),
    chunkKind: fc.constantFrom('agent_message_chunk', 'user_message_chunk'),
    contentForm: fc.constantFrom('string', 'object', 'array'),
    executeKind: fc.boolean(),
    text: fc.string({ maxLength: 24 }),
  });

  await fc.assert(
    fc.property(frameArb, ({ toTool, chunkKind, contentForm, executeKind, text }) => {
      fc.pre(
        !/^Background command (completed|failed|finished|exited)\b/.test(text.trim()) &&
          !/moved to the background/i.test(text),
      );

      const content =
        contentForm === 'string'
          ? text
          : contentForm === 'object'
            ? { type: 'text', text }
            : [{ type: 'text', text }];
      const update: Record<string, unknown> = toTool
        ? {
            sessionUpdate: 'tool_call_update',
            status: 'completed',
            ...(executeKind ? { kind: 'execute' } : {}),
            content,
          }
        : { sessionUpdate: chunkKind, content };

      assert.equal(backgroundFromMarker(update), null);
    }),
    fcParams,
  );
});

test('property: backgroundFromMarker maps completion chunks to task.finished and moved-to-background shells to task.started', async () => {
  const frameArb = fc.record({
    finished: fc.boolean(),
    verb: fc.constantFrom('completed', 'failed', 'finished', 'exited'),
    suffix: fc.string({ maxLength: 10 }),
    chunkKind: fc.constantFrom('agent_message_chunk', 'user_message_chunk'),
    shellId: fc.stringMatching(/^[A-Za-z0-9_-]{1,12}$/),
    extra: fc.string({ maxLength: 12 }),
    title: fc.option(fc.string({ maxLength: 12 }), { nil: undefined }),
    executeKind: fc.boolean(),
  });

  await fc.assert(
    fc.property(frameArb, ({ finished, verb, suffix, chunkKind, shellId, extra, title, executeKind }) => {
      if (finished) {
        const text = `Background command ${verb}:${suffix}`;
        const update: Record<string, unknown> = {
          sessionUpdate: chunkKind,
          content: { type: 'text', text },
        };
        assert.deepEqual(backgroundFromMarker(update), [
          { type: 'task.finished', taskId: '', status: verb === 'failed' ? 'failed' : 'ok' },
        ]);
      } else {
        const text = `Command moved to the background (shell ID: ${shellId}).${extra}`;
        const update: Record<string, unknown> = {
          sessionUpdate: 'tool_call_update',
          status: 'completed',
          ...(executeKind ? { kind: 'execute' } : {}),
          ...(title !== undefined ? { title } : {}),
          content: [{ type: 'content', content: { type: 'text', text } }],
        };
        assert.deepEqual(backgroundFromMarker(update), [
          { type: 'task.started', taskId: shellId, kind: 'shell', ...(title ? { title } : {}) },
        ]);
      }
    }),
    fcParams,
  );
});
