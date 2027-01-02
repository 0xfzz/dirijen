/**
 * Property-based invariants for agy's pure parsers/adapters.
 *
 * fast-check samples the input space (seeded and shrinkable), so these are
 * executable sampled invariants, not proofs. The claims quantified here:
 * quota payloads never throw and always yield well-formed windows whose
 * percent/status agree; conversation/workspace/MCP table parsers never throw
 * on garbage and preserve the rows they are given; the protobuf history
 * decoder round-trips encoded fields and never throws on arbitrary bytes;
 * step->message mapping preserves user/model text and coalesces a model run
 * into one reply; and the login/question/background extractors never throw
 * on arbitrary JSON and keep their documented shapes when they do fire.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fc from 'fast-check';
import { backgroundFromUpdate, parseAgyLoginStatus, questionFromUpdate } from '../src/agy.ts';
import { type AgyStep, decode, messagesFromSteps } from '../src/agy-history.ts';
import { parseAgyMcpTable } from '../src/agy-mcp.ts';
import { quotaWindowsFromAgyUsage } from '../src/agy-quota.ts';
import {
  conversationsFromTable,
  firstWorkspace,
  workspacePath,
  workspacesFromMetadata,
} from '../src/agy-sessions.ts';
import { fcParams } from './setup-fc.ts';

const WORDS = ['alpha', 'beta', 'build', 'fix', 'hello', 'ready', 's1', 's2', 'task', 'weekly'] as const;
const phraseArb = fc
  .array(fc.constantFrom(...WORDS), { minLength: 1, maxLength: 4 })
  .map((words) => words.join(' '));
const relaxedTextArb = fc.oneof(phraseArb, fc.constantFrom('', ' ', '  hello  '));

const RESET = '2026-12-17T02:01:17.000Z';
const WINDOW_SECONDS: Readonly<Record<string, number | undefined>> = {
  '5h': 18_000,
  five_hour: 18_000,
  daily: 86_400,
  weekly: 604_800,
};

function expectedQuotaStatus(usedPercent: number): 'allowed' | 'warning' | 'rejected' {
  return usedPercent < 90 ? 'allowed' : usedPercent >= 100 ? 'rejected' : 'warning';
}

function assertQuotaWindows(windows: ReturnType<typeof quotaWindowsFromAgyUsage>): void {
  assert.ok(Array.isArray(windows), 'quota result is always an array');
  for (const window of windows) {
    assert.ok(
      window.status === 'allowed' || window.status === 'warning' || window.status === 'rejected',
      `quota status is in the protocol set: ${window.status}`,
    );
    assert.equal(typeof window.limitType, 'string', 'limitType is always a string');
    assert.notEqual(window.limitType, '', 'limitType is never empty');
    if (window.windowSeconds !== undefined) {
      assert.ok(
        [18_000, 86_400, 604_800].includes(window.windowSeconds),
        `windowSeconds is a known fixed duration: ${window.windowSeconds}`,
      );
    }
    if (window.resetsAt !== undefined) {
      assert.ok(Number.isFinite(window.resetsAt), `resetsAt is finite: ${window.resetsAt}`);
    }
    if (window.disabled === true) {
      assert.equal(window.usedPercent, undefined, 'a disabled window carries no percent');
      assert.equal(window.status, 'allowed', 'a disabled window is reported allowed');
    } else {
      assert.notEqual(window.usedPercent, undefined, 'an enabled window carries a percent');
      const used = window.usedPercent ?? -1;
      assert.ok(Number.isInteger(used) && used >= 0 && used <= 100, `usedPercent in [0,100]: ${used}`);
      assert.equal(window.status, expectedQuotaStatus(used), 'status agrees with usedPercent');
    }
  }
}

test('property: quotaWindowsFromAgyUsage never throws and yields well-formed windows on arbitrary payloads', async () => {
  const bucketArb = fc.record({
    window: fc.constantFrom('weekly', '5h', 'daily', 'five_hour', 'monthly', ''),
    remaining: fc.oneof(
      fc.double({ min: -0.5, max: 1.5, noNaN: true }),
      fc.constant(Number.NaN),
      fc.constant(Number.POSITIVE_INFINITY),
    ),
    disabled: fc.boolean(),
    reset: fc.oneof(fc.constant(RESET), fc.integer({ min: 0, max: 2_000_000_000 }), fc.constant('garbage')),
  });
  const structuredArb = fc
    .array(
      fc.record({
        name: fc.constantFrom('Gemini Models', 'Claude Models', ''),
        buckets: fc.array(bucketArb, { maxLength: 3 }),
      }),
      { maxLength: 3 },
    )
    .map((groups) => ({
      groups: groups.map((group) => ({
        name: group.name,
        buckets: group.buckets.map((bucket) => ({
          id: 'b1',
          window: bucket.window,
          remaining_fraction: bucket.remaining,
          disabled: bucket.disabled,
          reset_time: bucket.reset,
        })),
      })),
    }));

  await fc.assert(
    fc.property(fc.jsonValue(), structuredArb, (garbage, structured) => {
      for (const payload of [garbage, structured, { command: { data: structured } }]) {
        const windows = quotaWindowsFromAgyUsage(payload);
        assertQuotaWindows(windows);
      }
    }),
    fcParams,
  );
});

test('property: a quota bucket converts remaining fraction to a clamped used percent, unless disabled', async () => {
  await fc.assert(
    fc.property(
      fc.integer({ min: -2_000, max: 3_000 }),
      fc.boolean(),
      fc.constantFrom('weekly', '5h', 'daily', 'monthly'),
      fc.constantFrom('Gemini Models', ''),
      (remainingPermille, disabled, windowName, groupName) => {
        const remaining = remainingPermille / 1000;
        const windows = quotaWindowsFromAgyUsage({
          groups: [
            {
              name: groupName,
              buckets: [
                { id: 'b1', window: windowName, remaining_fraction: remaining, disabled, reset_time: RESET },
              ],
            },
          ],
        });
        assert.equal(windows.length, 1, 'one usable bucket yields exactly one window');
        const window = windows[0];
        assert.ok(window !== undefined);
        assert.equal(window.limitType, [groupName, windowName].filter(Boolean).join(' '));
        assert.equal(window.windowSeconds, WINDOW_SECONDS[windowName]);
        if (disabled) {
          assert.equal(window.disabled, true);
          assert.equal(window.usedPercent, undefined, 'disabled buckets skip the percent entirely');
          assert.equal(window.status, 'allowed');
          return;
        }
        const expectedUsed = Math.round(Math.min(100, Math.max(0, (1 - remaining) * 100)));
        assert.equal(window.usedPercent, expectedUsed, `remaining ${remaining} -> used ${expectedUsed}`);
        assert.equal(window.status, expectedQuotaStatus(expectedUsed));
        assert.equal(window.resetsAt, Date.parse(RESET));
        assert.equal(window.disabled, undefined);
      },
    ),
    fcParams,
  );
});

const CONVERSATION_UUIDS = [
  '11111111-1111-1111-1111-111111111111',
  '22222222-2222-2222-2222-222222222222',
  'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
  'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
  '53aec552-8ed0-49ef-a390-8e7fc933e8aa',
  '7c9e6679-7425-40de-944b-e07fc1f90ae7',
] as const;
const CONVERSATION_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function assertConversationRows(text: string): ReturnType<typeof conversationsFromTable> {
  const sessions = conversationsFromTable(text);
  let previous = Number.POSITIVE_INFINITY;
  for (const session of sessions) {
    assert.match(session.nativeId, CONVERSATION_ID_RE, `id is a uuid: ${session.nativeId}`);
    assert.equal(session.cwd, undefined, 'the table itself carries no directory');
    if (session.title !== undefined) {
      assert.notEqual(session.title.trim(), '', 'a present title is non-blank');
      assert.equal(session.title, session.title.trim(), 'a present title is trimmed');
    }
    if (session.updatedAt !== undefined) {
      assert.ok(Number.isFinite(session.updatedAt), 'updatedAt is finite when present');
    }
    const at = session.updatedAt ?? 0;
    assert.ok(at <= previous, 'sessions are sorted newest first');
    previous = at;
  }
  return sessions;
}

test('property: conversationsFromTable never throws, keeps only uuid rows newest-first, and preserves generated rows', async () => {
  const garbageArb = fc
    .array(
      fc.constantFrom(
        '',
        'Saved conversations: 1 (total 1 MB)',
        'ID  SIZE  MODIFIED  STATUS  TITLE',
        'not a row at all',
        '53aec552-8ed0-49ef-a390',
      ),
      { maxLength: 6 },
    )
    .map((lines) => lines.join('\n'));
  const idsArb = fc.uniqueArray(fc.integer({ min: 0, max: CONVERSATION_UUIDS.length - 1 }), { maxLength: 4 });
  const detailsArb = fc.array(
    fc.record({
      day: fc.integer({ min: 1, max: 28 }),
      hour: fc.integer({ min: 0, max: 23 }),
      minute: fc.integer({ min: 0, max: 59 }),
      title: phraseArb,
    }),
    { maxLength: 4 },
  );

  await fc.assert(
    fc.property(garbageArb, idsArb, detailsArb, (garbage, idIndexes, details) => {
      assertConversationRows(garbage);
      const ids = idIndexes.map((index) => CONVERSATION_UUIDS[index] ?? CONVERSATION_UUIDS[0]);
      const rows = ids.map((id, i) => {
        const detail = details[i] ?? { day: 1, hour: 0, minute: 0, title: 'fallback' };
        const modified = `2026-11-${String(detail.day).padStart(2, '0')} ${String(detail.hour).padStart(2, '0')}:${String(detail.minute).padStart(2, '0')}`;
        return {
          id,
          modified,
          title: detail.title,
          line: `${id}  1.2 MB  ${modified}  idle    ${detail.title}`,
        };
      });
      const table = [
        'Saved conversations: 1',
        '',
        'ID  SIZE  MODIFIED  STATUS  TITLE',
        ...rows.map((r) => r.line),
      ].join('\n');
      const sessions = assertConversationRows(table);
      assert.equal(sessions.length, rows.length, 'every generated uuid row becomes a session');
      assert.deepEqual(new Set(sessions.map((s) => s.nativeId)), new Set(ids));
      for (const row of rows) {
        const session = sessions.find((s) => s.nativeId === row.id);
        assert.ok(session !== undefined, `session preserved for ${row.id}`);
        assert.equal(session.title, row.title, 'title words survive the column split');
        assert.equal(session.updatedAt, Date.parse(row.modified.replace(' ', 'T')));
      }
    }),
    fcParams,
  );
});

const PATH_SEGMENTS = [
  'workspace',
  'home',
  'user',
  'Sample API',
  'my project',
  'a+b',
  '100%',
  'under_score',
] as const;

test('property: workspacePath never throws, only yields absolute paths, and round-trips absolute and file:// paths', async () => {
  const inputArb = fc.oneof(
    fc.record({ kind: fc.constant('raw' as const), value: fc.string({ maxLength: 40 }) }),
    fc.record({
      kind: fc.constant('path' as const),
      segments: fc.array(fc.constantFrom(...PATH_SEGMENTS), { minLength: 1, maxLength: 4 }),
    }),
  );

  await fc.assert(
    fc.property(inputArb, (input) => {
      if (input.kind === 'raw') {
        const result = workspacePath(input.value);
        assert.ok(result === undefined || result.startsWith('/'), `result is absolute or absent: ${result}`);
        return;
      }
      const path = `/${input.segments.join('/')}`;
      assert.equal(workspacePath(path), path, 'a plain absolute path is returned as-is');
      assert.equal(workspacePath(`  ${path}  `), path, 'surrounding whitespace is trimmed');
      const uri = `file:///${input.segments.map((segment) => encodeURIComponent(segment)).join('/')}`;
      assert.equal(workspacePath(uri), path, 'a percent-encoded file:// URI decodes to the path');
      assert.equal(workspacePath(` ${uri} `), path);
    }),
    fcParams,
  );
});

const VALID_WORKSPACES = [
  { uri: 'file:///workspace/a', path: '/workspace/a' },
  { uri: '/workspace/b', path: '/workspace/b' },
  { uri: 'file:///home/user/Sample%20API', path: '/home/user/Sample API' },
] as const;
const JUNK_WORKSPACE_ENTRIES: readonly unknown[] = [
  '',
  '   ',
  'https://example.com/repo',
  'relative/path',
  'file://relative',
  'cloud://proj',
  null,
  42,
  true,
];

test('property: firstWorkspace skips leading junk to the first usable workspace, identically as JSON text or a list', async () => {
  const junkArb = fc.array(fc.constantFrom(...JUNK_WORKSPACE_ENTRIES), { maxLength: 3 });
  const trailingArb = fc.array(
    fc.oneof(
      fc.constantFrom(...JUNK_WORKSPACE_ENTRIES),
      fc.constantFrom(...VALID_WORKSPACES.map((w) => w.uri)),
    ),
    { maxLength: 2 },
  );

  await fc.assert(
    fc.property(
      fc.jsonValue(),
      junkArb,
      fc.constantFrom(...VALID_WORKSPACES),
      trailingArb,
      (garbage, junk, valid, trailing) => {
        const garbageResult = firstWorkspace(garbage);
        assert.ok(
          garbageResult === undefined || garbageResult.startsWith('/'),
          'arbitrary values yield an absolute path or nothing',
        );
        const list: unknown[] = [...junk, valid.uri, ...trailing];
        assert.equal(
          firstWorkspace(list),
          valid.path,
          'the first usable entry wins over junk and later entries',
        );
        assert.equal(
          firstWorkspace(JSON.stringify(list)),
          valid.path,
          'the JSON-text shape agrees with the list shape',
        );
      },
    ),
    fcParams,
  );
});

test('property: workspacesFromMetadata never throws and maps only usable summaries to absolute directories', async () => {
  const entryArb = fc.record({
    id: fc.constantFrom('s1', 's2', 's3'),
    workspace: fc.constantFrom(...VALID_WORKSPACES.map((w) => w.uri), ...JUNK_WORKSPACE_ENTRIES),
    shape: fc.constantFrom('list', 'json', 'no-summary', 'garbage'),
  });

  await fc.assert(
    fc.property(fc.jsonValue(), fc.array(entryArb, { maxLength: 4 }), (garbage, entries) => {
      const garbageMap = workspacesFromMetadata(garbage);
      assert.ok(garbageMap instanceof Map, 'arbitrary input still yields a Map');
      for (const path of garbageMap.values()) {
        assert.ok(path.startsWith('/'), `metadata value is absolute: ${path}`);
      }

      const conversations: Record<string, unknown> = {};
      const expected = new Map<string, string>();
      for (const entry of entries) {
        if (entry.shape === 'list') {
          conversations[entry.id] = { summary: { WorkspaceURIs: [entry.workspace] } };
        } else if (entry.shape === 'json') {
          conversations[entry.id] = { summary: { WorkspaceURIs: JSON.stringify([entry.workspace]) } };
        } else if (entry.shape === 'no-summary') {
          conversations[entry.id] = { summary: {} };
        } else {
          conversations[entry.id] = entry.id === 's1' ? null : 42;
        }
        // Each entry replaces whatever the object held for this id, so an
        // unusable later entry erases an earlier usable one.
        expected.delete(entry.id);
        if (entry.shape === 'list' || entry.shape === 'json') {
          const valid = VALID_WORKSPACES.find((w) => w.uri === entry.workspace);
          if (valid !== undefined) expected.set(entry.id, valid.path);
        }
      }
      const byId = (a: [string, string], b: [string, string]): number => a[0].localeCompare(b[0]);
      assert.deepEqual(
        [...workspacesFromMetadata({ conversations })].sort(byId),
        [...expected].sort(byId),
        'the last entry per id wins; junk summaries add nothing',
      );
    }),
    fcParams,
  );
});

const MCP_STATUSES = ['connected', 'connecting', 'failed', 'needs_auth', 'disabled', 'configured'] as const;
const MCP_TRANSPORTS = ['stdio', 'http', 'sse'] as const;
const MCP_STATUS_ORACLE: Readonly<Record<string, string>> = {
  connected: 'connected',
  ready: 'connected',
  failed: 'failed',
  enabled: 'configured',
  disabled: 'disabled',
  connecting: 'connecting',
  bogus: 'configured',
};

function assertMcpRows(rows: ReturnType<typeof parseAgyMcpTable>): void {
  for (const row of rows) {
    assert.notEqual(row.name, '', 'an MCP row name is non-empty');
    assert.ok(
      (MCP_STATUSES as readonly string[]).includes(row.status),
      `status is normalised: ${row.status}`,
    );
    assert.equal(row.source, 'config');
    assert.equal(row.scope, 'user');
    assert.ok(
      row.transport !== undefined && (MCP_TRANSPORTS as readonly string[]).includes(row.transport),
      `transport is in the allowed set: ${row.transport}`,
    );
    if (row.target !== undefined) {
      assert.notEqual(row.target, '', 'a present target is non-empty');
      assert.ok(!row.target.includes('?'), 'a present target carries no query string');
    }
  }
}

test('property: parseAgyMcpTable never throws on arbitrary text and preserves generated rows with normalised status/transport', async () => {
  const garbageArb = fc
    .array(fc.constantFrom('', '  ', 'NAME  TYPE  STATUS', 'garbage line', 'a  stdio', 'x  http  enabled'), {
      maxLength: 5,
    })
    .map((lines) => lines.join('\n'));
  const rowArb = fc.record({
    name: fc.constantFrom('docs', 'tracker', 'alpha', 's1-server'),
    type: fc.constantFrom('stdio', 'http', 'sse', 'HTTP', 'weird'),
    statusRaw: fc.constantFrom(...Object.keys(MCP_STATUS_ORACLE)),
    targetKind: fc.constantFrom('none', 'cmd', 'url'),
  });

  await fc.assert(
    fc.property(garbageArb, fc.array(rowArb, { maxLength: 4 }), (garbage, specs) => {
      assertMcpRows(parseAgyMcpTable(garbage));
      const lines = specs.map((spec) => {
        const base = `${spec.name}  ${spec.type}  ${spec.statusRaw}`;
        if (spec.targetKind === 'cmd') return `${base}  /opt/mcp/run.sh --token=SECRET`;
        if (spec.targetKind === 'url') return `${base}  https://docs.example.com/mcp?token=SECRET`;
        return base;
      });
      const rows = parseAgyMcpTable(['NAME  TYPE  STATUS  COMMAND/URL', ...lines].join('\n'));
      assertMcpRows(rows);
      assert.equal(rows.length, specs.length, 'every generated row is parsed, header excluded');
      specs.forEach((spec, i) => {
        const row = rows[i];
        assert.ok(row !== undefined);
        assert.equal(row.name, spec.name, 'row order and names are preserved');
        const kind = spec.type.toLowerCase();
        assert.equal(row.transport, kind === 'sse' ? 'sse' : kind === 'http' ? 'http' : 'stdio');
        assert.equal(row.status, MCP_STATUS_ORACLE[spec.statusRaw], `status ${spec.statusRaw} is normalised`);
        if (spec.targetKind === 'none') assert.equal(row.target, undefined);
        if (spec.targetKind === 'cmd') assert.equal(row.target, 'run.sh', 'command targets are basenamed');
        if (spec.targetKind === 'url') {
          assert.equal(row.target, 'https://docs.example.com', 'url targets keep only the origin');
        }
        assert.ok(
          row.target === undefined || !row.target.includes('SECRET'),
          'query/flag secrets never surface',
        );
      });
    }),
    fcParams,
  );
});

// A tiny protobuf encoder, mirroring the wire format (not mocks of the decoder).
const pbVarint = (n: number): number[] => {
  const out: number[] = [];
  let v = n;
  while (v > 127) {
    out.push((v & 127) | 128);
    v = Math.floor(v / 128);
  }
  out.push(v);
  return out;
};
const pbMsg = (num: number, body: Uint8Array | string): number[] => {
  const bytes = typeof body === 'string' ? new TextEncoder().encode(body) : body;
  return [...pbVarint(num * 8 + 2), ...pbVarint(bytes.length), ...bytes];
};
const pbNum = (num: number, v: number): number[] => [...pbVarint(num * 8), ...pbVarint(v)];
const pbBytes = (...parts: number[][]): Uint8Array => Uint8Array.from(parts.flat());

type EncodedFieldSpec =
  { kind: 'value'; num: number; value: number } | { kind: 'bytes'; num: number; text: string };

test('property: decode never throws on arbitrary bytes and round-trips encoded varint/length-delimited fields', async () => {
  const fieldArb: fc.Arbitrary<EncodedFieldSpec> = fc.oneof(
    fc.record({
      kind: fc.constant('value' as const),
      num: fc.integer({ min: 1, max: 140 }),
      value: fc.integer({ min: 0, max: 100_000 }),
    }),
    fc.record({
      kind: fc.constant('bytes' as const),
      num: fc.integer({ min: 1, max: 140 }),
      text: phraseArb,
    }),
  );
  const inputArb = fc.oneof(
    fc.uint8Array({ maxLength: 24 }).map((bytes) => ({ kind: 'raw' as const, bytes })),
    fc.array(fieldArb, { maxLength: 4 }).map((fields) => ({ kind: 'encoded' as const, fields })),
  );

  await fc.assert(
    fc.property(inputArb, (input) => {
      if (input.kind === 'raw') {
        const fields = decode(input.bytes);
        if (fields === undefined) return;
        assert.ok(fields.length <= input.bytes.length, 'no more fields than input bytes');
        for (const field of fields) {
          assert.ok(Number.isInteger(field.num) && field.num >= 1, `field number is positive: ${field.num}`);
          assert.ok(
            (field.value !== undefined) !== (field.bytes !== undefined),
            'each field carries exactly one of value/bytes',
          );
          if (field.value !== undefined) assert.ok(field.value >= 0n, 'varint values are unsigned');
          if (field.bytes !== undefined) assert.ok(field.bytes instanceof Uint8Array);
        }
        return;
      }
      const bytes = pbBytes(
        ...input.fields.map((field) =>
          field.kind === 'value' ? pbNum(field.num, field.value) : pbMsg(field.num, field.text),
        ),
      );
      const fields = decode(bytes);
      assert.ok(fields !== undefined, 'well-formed encodings decode');
      assert.equal(fields.length, input.fields.length);
      input.fields.forEach((spec, i) => {
        const field = fields[i];
        assert.ok(field !== undefined);
        assert.equal(field.num, spec.num, 'field order/count are preserved');
        if (spec.kind === 'value') {
          assert.equal(field.value, BigInt(spec.value));
          assert.equal(field.bytes, undefined);
        } else {
          assert.equal(field.value, undefined);
          assert.deepEqual([...(field.bytes ?? [])], [...new TextEncoder().encode(spec.text)]);
        }
      });
    }),
    fcParams,
  );
});

const stampFor = (idx: number): number[] => pbMsg(1, pbBytes(pbNum(1, 100 + idx)));
const userStep = (idx: number, text: string): AgyStep => ({
  idx,
  type: 14,
  payload: pbBytes(pbNum(1, 14), pbMsg(5, pbBytes(stampFor(idx))), pbMsg(19, pbBytes(pbMsg(2, text)))),
});
const modelStep = (idx: number, text: string): AgyStep => ({
  idx,
  type: 15,
  payload: pbBytes(pbNum(1, 15), pbMsg(5, pbBytes(stampFor(idx))), pbMsg(20, pbBytes(pbMsg(1, text)))),
});

test('property: messagesFromSteps preserves user/model text, coalesces model runs, and never throws on arbitrary steps', async () => {
  const specArb = fc.record({
    kind: fc.constantFrom('user', 'model', 'other'),
    text: relaxedTextArb,
  });
  const arbitraryStepArb = fc.record({
    idx: fc.integer({ min: 0, max: 20 }),
    type: fc.constantFrom(14, 15, 132, 101, 999),
    payload: fc.uint8Array({ maxLength: 16 }),
  });

  await fc.assert(
    fc.property(
      fc.array(specArb, { maxLength: 6 }),
      fc.array(arbitraryStepArb, { maxLength: 5 }),
      fc.integer({ min: 0, max: 50 }),
      fc.constantFrom('s1', 's2'),
      (specs, arbitrarySpecs, startIdx, sessionId) => {
        const steps: AgyStep[] = specs.map((spec, i) => {
          const idx = startIdx + i;
          if (spec.kind === 'user') return userStep(idx, spec.text);
          if (spec.kind === 'model') return modelStep(idx, spec.text);
          return { idx, type: 101, payload: pbBytes(pbMsg(1, 'system noise')) };
        });
        const expected: Array<{ seq: number; role: 'user' | 'assistant'; at: number; texts: string[] }> = [];
        // Oracle: any user step (blank or not) closes the current model run;
        // a non-blank model step joins the open run or opens a new one;
        // other step types neither open nor close a run.
        let assistantOpen = false;
        specs.forEach((spec, i) => {
          const idx = startIdx + i;
          if (spec.kind === 'user') {
            assistantOpen = false;
            if (spec.text.trim() === '') return;
            expected.push({ seq: idx, role: 'user', at: (100 + idx) * 1000, texts: [spec.text] });
          } else if (spec.kind === 'model' && spec.text.trim() !== '') {
            if (!assistantOpen) {
              expected.push({ seq: idx, role: 'assistant', at: (100 + idx) * 1000, texts: [spec.text] });
              assistantOpen = true;
            } else {
              const last = expected[expected.length - 1];
              assert.ok(last?.role === 'assistant', 'an open run has an assistant message to join');
              last.texts.push(spec.text);
            }
          }
        });
        const messages = messagesFromSteps(steps, sessionId);
        assert.equal(messages.length, expected.length, 'one message per user turn / model run');
        messages.forEach((message, i) => {
          const want = expected[i];
          assert.ok(want !== undefined);
          assert.equal(message.seq, want.seq);
          assert.equal(message.at, want.at);
          assert.equal(message.sessionId, sessionId);
          assert.equal(message.role, want.role);
          assert.deepEqual(
            message.blocks.map((b) => (b.type === 'text' ? b.text : b.type)),
            want.texts,
            'block texts are preserved verbatim, in step order',
          );
        });

        const arbitrarySteps: AgyStep[] = arbitrarySpecs.map((s) => ({
          idx: s.idx,
          type: s.type,
          payload: s.payload,
        }));
        const arbitraryMessages = messagesFromSteps(arbitrarySteps, sessionId);
        assert.ok(arbitraryMessages.length <= arbitrarySteps.length, 'at most one message per step');
        const idxSet = new Set(arbitrarySteps.map((s) => s.idx));
        for (const message of arbitraryMessages) {
          assert.ok(
            message.role === 'user' || message.role === 'assistant',
            `role is mapped: ${message.role}`,
          );
          assert.equal(message.sessionId, sessionId);
          assert.ok(idxSet.has(message.seq), 'message seq comes from a step idx');
          assert.ok(message.blocks.length >= 1, 'messages are never empty shells');
          for (const block of message.blocks) {
            if (block.type === 'text') {
              assert.notEqual(block.text.trim(), '', 'text blocks are never blank');
            } else if (block.type === 'tool_call') {
              assert.equal(typeof block.id, 'string');
              assert.equal(typeof block.name, 'string');
              assert.ok(
                block.status === 'in_progress' || block.status === 'ok',
                `tool status: ${block.status}`,
              );
            }
          }
        }
      },
    ),
    fcParams,
  );
});

test('property: parseAgyLoginStatus maps exit/text branches to the AuthState shapes and preserves a signed-in account', async () => {
  const lineArb = fc.constantFrom(
    '',
    'Signed in as user@example.com (Google)',
    'Not signed in',
    'error: not logged in',
    'unauthenticated',
    'some other output',
  );
  const structuredArb = fc.record({
    account: fc.constantFrom('user@example.com', 'dev@example.org', 's1@example.com'),
    provider: fc.constantFrom('Google', 'GitHub', ''),
  });

  await fc.assert(
    fc.property(
      fc.constantFrom(-1, 0, 1, 2, 127),
      lineArb,
      lineArb,
      structuredArb,
      (exitCode, stdout, stderr, structured) => {
        const result = parseAgyLoginStatus({ stdout, stderr, exitCode });
        const combined = `${stdout}\n${stderr}`;
        if (exitCode === 0) {
          assert.ok(result !== null && result.state === 'authenticated', 'exit 0 is authenticated');
          assert.equal(result.mode, 'oauth-personal');
          if (result.account !== undefined) {
            assert.notEqual(result.account, '');
            assert.ok(result.account.length <= 80);
          }
          if (result.provider !== undefined) assert.notEqual(result.provider, '');
        } else if (exitCode === 1 || /not signed in|not logged in|unauthenticated/i.test(combined)) {
          assert.ok(
            result !== null && result.state === 'unauthenticated',
            'exit 1 / signed-out text is unauthenticated',
          );
          assert.notEqual(result.reason.trim(), '', 'an unauthenticated reason is always present');
          assert.ok(result.reason.length <= 160, 'the reason is capped');
        } else {
          assert.equal(result, null, 'other failures with no signed-out text stay unknown (null)');
        }

        const signedIn = parseAgyLoginStatus({
          stdout: `Signed in as ${structured.account}${structured.provider === '' ? '' : ` (${structured.provider})`}`,
          stderr: '',
          exitCode: 0,
        });
        assert.ok(signedIn !== null && signedIn.state === 'authenticated');
        assert.equal(signedIn.account, structured.account, 'the account label is preserved');
        assert.equal(signedIn.provider, structured.provider === '' ? undefined : structured.provider);
      },
    ),
    fcParams,
  );
});

test('property: questionFromUpdate never throws on arbitrary JSON and preserves generated ask_question prompts/options', async () => {
  const specArb = fc.record({
    prompt: phraseArb,
    multi: fc.boolean(),
    options: fc.array(fc.constantFrom('SQLite', 'Postgres', 'Alpha', 'Beta'), { maxLength: 3 }),
    id: fc.option(fc.constantFrom('custom-1', 's1'), { nil: undefined }),
  });

  const assertDraftShape = (draft: ReturnType<typeof questionFromUpdate>): void => {
    if (draft === null) return;
    assert.equal(draft.kind, 'question');
    assert.equal(draft.behaviour, 'turn-ending');
    assert.equal(draft.canDefer, true);
    assert.equal(draft.meta?.tool, 'ask_question');
    const questions = draft.questions ?? [];
    assert.ok(questions.length >= 1, 'a fired draft carries at least one question');
    assert.equal(draft.title, questions[0]?.prompt, 'the title is the first prompt');
    assert.ok(
      typeof draft.detail === 'string' && draft.detail.includes(draft.title ?? ''),
      'detail renders the prompt',
    );
    for (const question of questions) {
      assert.notEqual(question.id, '', 'question ids are non-empty');
      assert.equal(question.prompt, question.prompt.trim(), 'prompts are trimmed');
      assert.notEqual(question.prompt, '', 'prompts are non-blank');
      assert.equal(typeof question.multi, 'boolean');
      if (question.options !== undefined) {
        assert.ok(question.options.length >= 1, 'present options are non-empty');
        for (const option of question.options) {
          assert.equal(typeof option.id, 'string');
          assert.equal(typeof option.label, 'string');
        }
      }
    }
  };

  await fc.assert(
    fc.property(
      fc.jsonValue(),
      fc.array(specArb, { minLength: 1, maxLength: 3 }),
      fc.boolean(),
      (garbage, specs, many) => {
        const garbageDraft = questionFromUpdate(garbage);
        assertDraftShape(garbageDraft);
        const record =
          typeof garbage === 'object' && garbage !== null && !Array.isArray(garbage)
            ? (garbage as Record<string, unknown>)
            : undefined;
        if (record?.['sessionUpdate'] !== 'tool_call' || record?.['name'] !== 'ask_question') {
          assert.equal(garbageDraft, null, 'non-ask_question frames never become questions');
        }

        const buildQuestion = (spec: (typeof specs)[number]) => ({
          ...(spec.id !== undefined ? { id: spec.id } : {}),
          question: ` ${spec.prompt} `,
          options: spec.options,
          is_multi_select: spec.multi,
        });
        const update = many
          ? {
              sessionUpdate: 'tool_call',
              name: 'ask_question',
              args: { questions: specs.map(buildQuestion) },
            }
          : {
              sessionUpdate: 'tool_call',
              name: 'ask_question',
              ...buildQuestion(specs[0] ?? { prompt: 'fallback', multi: false, options: [], id: undefined }),
            };
        const draft = questionFromUpdate(update);
        assert.ok(draft !== null, 'a generated ask_question always fires');
        assertDraftShape(draft);
        const wanted = many ? specs : specs.slice(0, 1);
        const questions = draft.questions ?? [];
        assert.equal(questions.length, wanted.length);
        wanted.forEach((spec, i) => {
          const question = questions[i];
          assert.ok(question !== undefined);
          assert.equal(question.prompt, spec.prompt, 'the prompt is preserved, trimmed');
          assert.equal(question.multi, spec.multi);
          assert.equal(question.id, spec.id ?? (many ? `q${i + 1}` : 'q1'));
          if (spec.options.length === 0) {
            assert.equal(question.options, undefined);
          } else {
            assert.deepEqual(
              (question.options ?? []).map((o) => o.label),
              spec.options,
              'string options keep their labels in order',
            );
          }
        });
      },
    ),
    fcParams,
  );
});

test('property: backgroundFromUpdate never throws on arbitrary JSON and maps generated start/finish texts to task events', async () => {
  const taskIdPattern = /^[A-Za-z0-9._-]+\/task-\d+$/;
  const specArb = fc.record({
    conv: fc.constantFrom('conv-1', 's1', 'abc_2'),
    n: fc.integer({ min: 1, max: 999 }),
    desc: fc.option(phraseArb, { nil: undefined }),
    case: fc.constantFrom(
      'start',
      'finish-ok',
      'finish-failed',
      'finish-cancelled',
      'stabilized',
      'wrong-kind',
    ),
  });

  const assertEventShape = (events: ReturnType<typeof backgroundFromUpdate>): void => {
    if (events === null) return;
    assert.equal(events.length, 1, 'a background marker yields exactly one event');
    const event = events[0];
    assert.ok(event !== undefined);
    if (event.type === 'task.started') {
      assert.match(event.taskId, taskIdPattern);
      assert.equal(event.kind, 'shell');
      if (event.title !== undefined) {
        assert.notEqual(event.title.trim(), '');
        assert.equal(event.title, event.title.trim());
      }
    } else if (event.type === 'task.finished') {
      assert.match(event.taskId, taskIdPattern);
      assert.ok(event.status === 'ok' || event.status === 'failed' || event.status === 'cancelled');
    } else {
      assert.fail(`unexpected background event type: ${event.type}`);
    }
  };

  await fc.assert(
    fc.property(fc.jsonValue(), specArb, (garbage, spec) => {
      assertEventShape(backgroundFromUpdate(garbage));

      const taskId = `${spec.conv}/task-${spec.n}`;
      if (spec.case === 'start') {
        const text = `Tool is running as a background task with task id: ${taskId}\n${spec.desc === undefined ? '' : `Task Description: ${spec.desc}\n`}`;
        const events = backgroundFromUpdate({
          sessionUpdate: 'tool_call_update',
          status: 'completed',
          kind: 'execute',
          name: 'run_command',
          content: [{ type: 'content', content: { type: 'text', text } }],
        });
        assert.deepEqual(events, [
          {
            type: 'task.started',
            taskId,
            kind: 'shell',
            ...(spec.desc === undefined ? {} : { title: spec.desc }),
          },
        ]);
      } else if (spec.case === 'wrong-kind') {
        assert.equal(
          backgroundFromUpdate({
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: `Tool is running as a background task with task id: ${taskId}` },
          }),
          null,
          'start text in a plain message chunk opens nothing',
        );
      } else if (spec.case === 'stabilized') {
        assert.equal(
          backgroundFromUpdate({
            sessionUpdate: 'agent_message_chunk',
            content: {
              type: 'text',
              text: `sender=${taskId} content=The command output has stabilized for 5s. The command appears to be waiting for input.`,
            },
          }),
          null,
          'a stabilized wake closes nothing',
        );
      } else {
        const [phrase, verdict, status] =
          spec.case === 'finish-ok'
            ? ['finished with result', 'The command completed successfully.', 'ok']
            : spec.case === 'finish-failed'
              ? ['finished with result', 'The command failed with exit code 1.', 'failed']
              : ['was canceled', 'Step was canceled: context canceled by user', 'cancelled'];
        assert.deepEqual(
          backgroundFromUpdate({
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: `Task id "${taskId}" ${phrase}:\n${verdict}` },
          }),
          [{ type: 'task.finished', taskId, status }],
          `${spec.case} maps to status ${status}`,
        );
      }
    }),
    fcParams,
  );
});

// Pinned regression: a provider-supplied window named like an Object.prototype
// member must not acquire a non-numeric windowSeconds through the prototype.
test('regression: quota window named "constructor" gets no windowSeconds', () => {
  const windows = quotaWindowsFromAgyUsage({
    groups: [{ name: 'g', buckets: [{ window: 'constructor', remaining_fraction: 0.5, id: 'b1' }] }],
  });
  assert.equal(windows.length, 1);
  assert.equal(windows[0]?.usedPercent, 50);
  assert.equal(windows[0]?.windowSeconds, undefined);
});
