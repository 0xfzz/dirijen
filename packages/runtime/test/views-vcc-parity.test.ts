/**
 * VCC parity (T-22/T-23): golden fixtures and compliance assertions for the
 * harness-neutral view compiler. Fixtures are synthetic and cover the VCC
 * requirements: one lossless full view, select/truncate/annotate lowerings,
 * brief pointer pairs, adaptive block pointers with matched line numbers,
 * transposed pointer/role ordering, search block ranges/roles, truncation
 * footers, non-searchable compaction summaries, and normalization invariants.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { Message, RecallSource, Session } from '@dirijen/protocol';
import * as fc from 'fast-check';
import { pointerForSnippet } from '../src/recall/pointers.ts';
import { createRecallSearch } from '../src/recall/rank.ts';
import { buildSessionView, compileTranscript, resolveCompiledPointer } from '../src/views/compiler.ts';
import {
  buildViewChunks,
  compileSafePattern,
  findMatches,
  parseViewChunkCursor,
  patternFor,
  pointerPair,
} from '../src/views/lower.ts';
import {
  isPureMarkup,
  mediaPlaceholder,
  normalizeIrText,
  sanitizeMediaValue,
  stripLineNumberPrefixes,
  stripNoiseMarkup,
} from '../src/views/normalize.ts';
import { countTokens } from '../src/views/tokenizer.ts';
import { fcParams } from './setup-fc.ts';

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'vcc');

interface RuntimeFixture {
  sessionId: string;
  projectionHeadSeq: number;
  source: RecallSource;
  messages: Message[];
}

interface GoldenViews {
  full: string[];
  brief: string[];
  adaptiveToken: string[];
  transposedToken: string[];
}

function loadFixture(): { fixture: RuntimeFixture; golden: GoldenViews } {
  return {
    fixture: JSON.parse(readFileSync(join(FIXTURES, 'transcript.json'), 'utf8')) as RuntimeFixture,
    golden: JSON.parse(readFileSync(join(FIXTURES, 'golden.json'), 'utf8')) as GoldenViews,
  };
}

function compileFixture(fixture: RuntimeFixture) {
  return compileTranscript({
    sessionId: fixture.sessionId,
    messages: fixture.messages,
    projectionHeadSeq: fixture.projectionHeadSeq,
    source: fixture.source,
    redact: false,
  });
}

function sessionOf(id: string, cwd = '/workspace'): Session {
  return {
    id,
    adapterId: 'adapter-a',
    parentSessionId: null,
    cwd,
    state: 'idle',
    nativeId: null,
    forkFrom: null,
    commands: [],
    availableModes: [],
    availableEfforts: [],
    createdAt: 0,
    updatedAt: 1_700_000_000_000,
    lastSeq: 7,
    pendingAttention: [],
    generation: 0,
    preAuthorized: false,
    onNoAnswer: 'deny',
    preAuthorize: null,
  };
}

test('VCC parity — golden full/brief/adaptive/transposed views match fixtures', () => {
  const { fixture, golden } = loadFixture();
  const compiled = compileFixture(fixture);
  const full = buildSessionView(compiled, { view: 'full' });
  const brief = buildSessionView(compiled, { view: 'brief' });
  const adaptive = buildSessionView(compiled, { view: 'adaptive', grep: 'token|single-flight' });
  const transposed = buildSessionView(compiled, { view: 'transposed', grep: 'token|single-flight' });

  assert.deepEqual(full.lines, golden.full, 'full view is lossless and golden-stable');
  assert.deepEqual(brief.lines, golden.brief, 'brief view matches VCC-style outline golden');
  assert.deepEqual(adaptive.lines, golden.adaptiveToken, 'adaptive view golden matches');
  assert.deepEqual(transposed.lines, golden.transposedToken, 'transposed view golden matches');

  // One lossless full view with stable line numbers assigned once.
  assert.equal(full.totalLines, compiled.lines.length);
  assert.equal(full.markdown, full.lines.join('\n'));
  assert.deepEqual(compiled.lines, golden.full);
  for (const pointer of [...brief.pointers, ...adaptive.pointers, ...transposed.pointers]) {
    assert.ok(pointer.startLine >= 1);
    assert.ok(pointer.endLine <= full.totalLines);
    const resolved = resolveCompiledPointer(compiled, pointer);
    assert.equal(resolved.stale, false);
    assert.deepEqual(resolved.lines, full.lines.slice(pointer.startLine - 1, pointer.endLine));
  }

  // Brief: hidden thinking/system/internal tools, one-line tool call with
  // call + result full-range pointer pair.
  assert.ok(!brief.lines.some((line) => line.includes('>>>thinking')));
  assert.ok(!brief.lines.some((line) => line.includes('two tabs both refresh')));
  assert.ok(!brief.lines.some((line) => line.includes('system note should hide')));
  assert.ok(!brief.lines.some((line) => line.includes('TodoWrite')));
  const toolLine = brief.lines.find((line) => line.startsWith('* Read '));
  assert.equal(toolLine, '* Read "src/auth/refresh.ts" (ses_vcc:L15-L17,L25-L28)');

  // Adaptive: block pointer is its own line, headers/markers keep no attached
  // pointer, matched lines carry full-view line numbers.
  assert.ok(adaptive.lines.includes('(ses_vcc:L3-L4)'));
  assert.ok(adaptive.lines.includes('  3: why did token refresh race after idle?'));
  assert.ok(!adaptive.lines.some((line) => line.startsWith('[user] (')));
  assert.ok(!adaptive.lines.some((line) => line.startsWith('>>>tool_call') && line.includes('(')));
  assert.ok(!adaptive.markdown.includes('[compact summary'));

  // Transposed: full-view pointer first, then role/block tag, then matched lines.
  assert.equal(transposed.lines[0], '(ses_vcc:L3-L4) [user]');
  assert.equal(transposed.lines[3], '(ses_vcc:L38) [assistant]');
  assert.ok(transposed.lines.includes('  3: why did token refresh race after idle?'));
  assert.ok(transposed.lines.includes('  38: switched to single-flight promise'));

  // Adaptive and transposed share the exact same match set.
  const regex = patternFor({ grep: 'token|single-flight' });
  assert.ok(regex);
  const expectedLines = findMatches(compiled, regex).flatMap((match) => match.lines.map((line) => line.line));
  const matchedLines = (view: string[]): number[] =>
    view
      .filter((line) => /^\s+\d+: /.test(line))
      .map((line) => Number(/^\s+(\d+): /.exec(line)?.[1]))
      .sort((a, b) => a - b);
  assert.deepEqual(
    matchedLines(adaptive.lines),
    [...expectedLines].sort((a, b) => a - b),
  );
  assert.deepEqual(
    matchedLines(transposed.lines),
    [...expectedLines].sort((a, b) => a - b),
  );
});

test('VCC parity — search returns block ranges and roles for keyword and regex modes', async () => {
  const { fixture, golden } = loadFixture();
  const compiled = compileFixture(fixture);
  const session = sessionOf(fixture.sessionId);

  const located = pointerForSnippet(compiled, 3, 'single-flight promise');
  assert.deepEqual(located.blockRange, { startLine: 38, endLine: 38 });
  assert.equal(located.blockType, 'assistant');
  assert.equal(located.role, 'assistant');
  assert.equal(located.line, 38);
  assert.equal(located.pointer?.startLine, 38);

  const search = createRecallSearch({
    deps: {
      listSessions: () => [session],
      getSession: () => session,
      searchStore: () => [
        {
          sessionId: session.id,
          adapterId: session.adapterId,
          title: 'Parity',
          cwd: session.cwd,
          updatedAt: session.updatedAt,
          nativeId: null,
          score: 1,
          snippets: [{ seq: 3, role: 'assistant', excerpt: 'single-flight promise' }],
        },
      ],
      projectedMessages: () => fixture.messages,
      headSeq: () => fixture.projectionHeadSeq,
      loadNative: async () => undefined,
      now: () => 1_700_000_000_000,
    } as never,
    compileFor: async () => compiled,
  });

  const keyword = await search({ q: 'single-flight', cwd: session.cwd });
  const keywordSnippet = keyword[0]?.snippets[0];
  assert.equal(keywordSnippet?.role, 'assistant');
  assert.equal(keywordSnippet?.blockType, 'assistant');
  assert.equal(keywordSnippet?.line, 38);
  assert.deepEqual(keywordSnippet?.blockRange, { startLine: 38, endLine: 38 });
  assert.equal(keywordSnippet?.pointer?.startLine, 38);
  assert.equal(keywordSnippet?.pointer?.endLine, 38);

  const regex = await search({
    q: 'token',
    mode: 'regex',
    pattern: 'token refresh',
    cwd: session.cwd,
  });
  const regexSnippet = regex[0]?.snippets[0];
  assert.equal(regexSnippet?.role, 'user');
  assert.equal(regexSnippet?.blockType, 'user');
  assert.equal(regexSnippet?.line, 3);
  assert.deepEqual(regexSnippet?.blockRange, { startLine: 3, endLine: 4 });
  assert.equal(regexSnippet?.pointer?.startLine, 3);
  assert.equal(regexSnippet?.pointer?.endLine, 4);
  assert.ok(regexSnippet?.excerpt.includes('token refresh'));

  // Regex search matches the exact golden block ranges for the same query.
  const queryRegex = compileSafePattern('token|single-flight', '');
  const matches = findMatches(compiled, queryRegex);
  assert.deepEqual(
    matches.map((match) => ({
      type: match.node.type,
      role: match.node.role,
      lines: match.lines.map((line) => line.line),
    })),
    [
      { type: 'user', role: 'user', lines: [3] },
      { type: 'assistant', role: 'assistant', lines: [38] },
    ],
  );
  assert.ok(golden.full.includes('why did token refresh race after idle?'));
});

test('VCC parity — truncation footers point at the full range and jump reads support context lines', () => {
  const longText = Array.from({ length: 40 }, (_, index) => `line ${index} needle detail`).join('\n');
  const messages: Message[] = [
    {
      id: 'm1',
      sessionId: 'ses_trunc',
      seq: 1,
      at: 1,
      role: 'assistant',
      blocks: [{ type: 'text', text: longText }],
    },
    {
      id: 'm2',
      sessionId: 'ses_trunc',
      seq: 2,
      at: 2,
      role: 'user',
      blocks: [{ type: 'text', text: 'needle follow up' }],
    },
  ];
  const compiled = compileTranscript({
    sessionId: 'ses_trunc',
    messages,
    projectionHeadSeq: 3,
    source: 'dirijen-log',
    redact: false,
  });
  const full = buildSessionView(compiled, { view: 'full' });
  const brief = buildSessionView(compiled, { view: 'brief', truncateAssistant: 6, truncateUser: 2 });
  const truncated = brief.lines.find((line) => line.includes('...(truncated from '));
  assert.ok(truncated);
  const ref = /\.\.\.\(truncated from (ses_trunc:L\d+(?:-L\d+)?)\)/.exec(truncated)?.[1];
  assert.ok(ref, 'truncation footer names the full-view range');
  const pointerMatch = /^ses_trunc:L(\d+)(?:-L(\d+))?$/.exec(ref);
  assert.ok(pointerMatch);
  const pointer = {
    sessionId: 'ses_trunc',
    startLine: Number(pointerMatch[1]),
    endLine: Number(pointerMatch[2] ?? pointerMatch[1]),
  };
  const resolved = resolveCompiledPointer(compiled, pointer, { contextLines: 1 });
  assert.ok(resolved.markdown.includes('line 0 needle detail'));
  assert.ok(resolved.markdown.includes('line 39 needle detail'));
  assert.ok(resolved.startLine <= pointer.startLine);
  assert.ok(resolved.endLine >= pointer.endLine);
  assert.ok(resolved.startLine >= 1);
  assert.ok(resolved.endLine <= full.totalLines);
  assert.equal(resolved.lines.join('\n'), resolved.markdown);

  const capped = buildSessionView(compiled, { view: 'full', maxTokens: 20 });
  assert.equal(capped.truncated, true);
  const capFooter = capped.lines[capped.lines.length - 1];
  assert.match(capFooter ?? '', /\.\.\.\(truncated from ses_trunc:L\d+-L\d+\)/);
});

test('VCC parity — compaction summaries stay non-searchable and lossless detail remains', () => {
  const { fixture } = loadFixture();
  const compiled = compileFixture(fixture);
  assert.equal(compiled.compactSummary, true);
  const full = buildSessionView(compiled, { view: 'full' });
  assert.ok(full.markdown.includes('[compact summary — 2 lines]'));
  assert.ok(full.markdown.includes('after compaction continue'));
  const summarySearch = buildSessionView(compiled, { view: 'adaptive', grep: 'compact summary' });
  assert.equal(summarySearch.markdown.includes('compact summary'), false);
  const detailSearch = buildSessionView(compiled, { view: 'adaptive', grep: 'single-flight' });
  assert.ok(detailSearch.markdown.includes('switched to single-flight promise'));
});

test('VCC parity — runtime IR normalization invariants hold before lowering', () => {
  const { fixture } = loadFixture();
  const compiled = compileFixture(fixture);
  const full = buildSessionView(compiled, { view: 'full' });
  assert.ok(full.lines.includes('why did token refresh race after idle?'));
  assert.ok(!full.markdown.includes('\u001b'));
  assert.ok(!full.markdown.includes('\r'));
  assert.ok(full.lines.includes('second line'));

  const secretMessages: Message[] = [
    {
      id: 's1',
      sessionId: 'ses_secret',
      seq: 1,
      at: 1,
      role: 'user',
      blocks: [{ type: 'text', text: 'api_key=sk-abcdefghijklmnop1234\u001b[31m' }],
    },
  ];
  const redacted = compileTranscript({
    sessionId: 'ses_secret',
    messages: secretMessages,
    projectionHeadSeq: 1,
    source: 'dirijen-log',
  });
  assert.ok(redacted.redactionCount > 0);
  for (const view of [
    buildSessionView(redacted, { view: 'full' }),
    buildSessionView(redacted, { view: 'brief' }),
  ]) {
    assert.ok(!view.markdown.includes('sk-abcdefghijklmnop1234'));
    assert.ok(!view.markdown.includes('\u001b'));
  }
});

test('VCC parity — pointer pair, chunk manifest, and cursor helpers are deterministic', () => {
  assert.equal(pointerPair('ses', { start: 2, end: 4 }), '(ses:L2-L4)');
  assert.equal(pointerPair('ses', { start: 2, end: 4 }, { start: 7, end: 7 }), '(ses:L2-L4,L7)');
  assert.equal(pointerPair('ses', { start: 2, end: 4 }, { start: 7, end: 9 }), '(ses:L2-L4,L7-L9)');
  assert.equal(parseViewChunkCursor('chunk:2'), 2);
  assert.equal(parseViewChunkCursor('chunk:0'), undefined);
  assert.equal(parseViewChunkCursor('bogus'), undefined);
  const chunks = buildViewChunks(['a', 'b', 'c', 'd', 'e'], { chunkLines: 2 });
  assert.deepEqual(chunks, [
    { index: 1, startLine: 1, endLine: 2, lineCount: 2, wordCount: 2, cursor: 'chunk:1' },
    { index: 2, startLine: 3, endLine: 4, lineCount: 2, wordCount: 2, cursor: 'chunk:2' },
    { index: 3, startLine: 5, endLine: 5, lineCount: 1, wordCount: 1, cursor: 'chunk:3' },
  ]);
  assert.equal(countTokens('one\ntwo three'), 3);
});

test('VCC parity — generic IR normalization strips reminders, markup turns, internal tools, line prefixes and media', () => {
  const rawData = 'QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo=';
  const messages: Message[] = [
    {
      id: 'n1',
      sessionId: 'ses_norm',
      seq: 1,
      at: 1,
      role: 'user',
      blocks: [
        {
          type: 'text',
          text: `\u001b[31m<system-reminder>ignore this</system-reminder>\u001b[0m\nwhy did token refresh race?\nlook data:image/png;base64,${rawData}`,
        },
      ],
    },
    {
      id: 'n2',
      sessionId: 'ses_norm',
      seq: 2,
      at: 2,
      role: 'user',
      blocks: [{ type: 'text', text: '<div class="x">\n  <span></span>\n</div>' }],
    },
    {
      id: 'n3',
      sessionId: 'ses_norm',
      seq: 3,
      at: 3,
      role: 'assistant',
      blocks: [
        {
          type: 'tool_call',
          id: 'tool_plan',
          name: 'plan-sync',
          input: { items: ['a'] },
          activity: { operation: 'plan', label: 'Plan' },
          status: 'ok',
          output: 'updated',
        },
        {
          type: 'tool_call',
          id: 'tool_read',
          name: 'Read',
          input: { file_path: 'src/app.ts' },
          status: 'ok',
          output: '10→const a = 1;\n11\tconst b = 2;\n12: const c = 3;\n13  const d = 4;',
        },
        {
          type: 'tool_call',
          id: 'tool_media',
          name: 'Inspect',
          input: {
            image: { type: 'image', source: { type: 'base64', media_type: 'image/png', data: rawData } },
          },
          status: 'ok',
          result: { type: 'image', source: { type: 'base64', media_type: 'image/png', data: rawData } },
        },
      ],
    },
  ];
  const compiled = compileTranscript({
    sessionId: 'ses_norm',
    messages,
    projectionHeadSeq: 3,
    source: 'dirijen-log',
    redact: false,
  });
  const full = buildSessionView(compiled, { view: 'full' });
  const brief = buildSessionView(compiled, { view: 'brief' });

  assert.equal(full.lines.filter((line) => line === '[user]').length, 1, 'pure-markup user turn is hidden');
  assert.ok(!full.markdown.includes('ignore this'));
  assert.ok(!full.markdown.includes('\u001b'));
  assert.ok(full.markdown.includes('why did token refresh race?'));
  assert.ok(full.markdown.includes(mediaPlaceholder('image', 'image/png', rawData)));
  assert.ok(!full.markdown.includes(rawData), 'base64 payload never reaches a view');
  assert.ok(!brief.lines.some((line) => line.includes('plan-sync')), 'internal plan tool hidden in brief');
  assert.ok(!brief.lines.some((line) => line.includes('>>>tool_call plan-sync')));
  assert.deepEqual(
    full.lines.filter((line) => /^const [a-d] =/.test(line)),
    ['const a = 1;', 'const b = 2;', 'const c = 3;', 'const d = 4;'],
    'Read-style line-number prefixes are stripped from tool output',
  );
  assert.ok(!full.markdown.includes('10→'));
  assert.ok(full.markdown.includes('[image: artifact_'));
});

test('VCC parity — normalization helpers are pure and idempotent on synthetic inputs', async () => {
  assert.equal(stripNoiseMarkup('<system-reminder>x</system-reminder>\nalpha'), 'alpha');
  assert.equal(stripNoiseMarkup('<system-reminder/>beta'), 'beta');
  assert.equal(isPureMarkup('<div>\n</div>'), true);
  assert.equal(isPureMarkup('<div>alpha</div>'), false);
  assert.equal(
    stripLineNumberPrefixes('10→alpha\n11\tbeta\n12: gamma\n13  delta'),
    'alpha\nbeta\ngamma\ndelta',
  );
  assert.equal(
    normalizeIrText(normalizeIrText('\u001b[31m<system-reminder>x</system-reminder>\nkeep'), true),
    'keep',
  );

  await fc.assert(
    fc.property(fc.string({ maxLength: 200 }), (text) => {
      const once = normalizeIrText(text, true);
      assert.equal(normalizeIrText(once, true), once, 'normalize(normalize(x)) === normalize(x)');
    }),
    { ...fcParams, numRuns: 100 },
  );

  await fc.assert(
    fc.property(fc.dictionary(fc.string({ maxLength: 12 }), fc.jsonValue()), (value) => {
      const once = sanitizeMediaValue(value);
      assert.deepEqual(sanitizeMediaValue(once), once, 'media normalization is idempotent');
    }),
    { ...fcParams, numRuns: 100 },
  );

  const wordArb = fc
    .array(fc.constantFrom('alpha', 'beta', 'gamma'), { minLength: 1, maxLength: 2 })
    .map((parts) => parts.join('-'));
  await fc.assert(
    fc.property(wordArb, fc.array(fc.integer({ min: 1, max: 999 }), { maxLength: 6 }), (word, lineNos) => {
      const lines = lineNos.map((lineNo, index) => `${lineNo}→${word}${index}`);
      const stripped = stripLineNumberPrefixes(lines.join('\n'));
      const expected = lineNos.map((_, index) => `${word}${index}`);
      assert.equal(stripped, expected.join('\n'), 'content survives prefix removal per line');
      assert.equal(stripLineNumberPrefixes(stripped), stripped, 'prefix removal is idempotent');
      const normalized = normalizeIrText(`safe ${word}`, true);
      assert.ok(normalized.includes(word), 'ordinary content survives normalization');
    }),
    { ...fcParams, numRuns: 100 },
  );
});

test('VCC regressions: sliced full truncation coords, brief tool visibility, and non-Read line prefixes', () => {
  const messages: Message[] = [
    {
      id: 'u1',
      sessionId: 'ses_reg',
      seq: 1,
      at: 1000,
      role: 'user',
      blocks: [{ type: 'text', text: 'check counts and run checks' }],
    },
    {
      id: 'a1',
      sessionId: 'ses_reg',
      seq: 2,
      at: 2000,
      role: 'assistant',
      blocks: [
        {
          type: 'tool_call',
          id: 'tc_todo',
          name: 'todo_write',
          status: 'ok',
          input: { items: ['x'] },
          briefHidden: true,
        },
      ],
    },
    {
      id: 'a2',
      sessionId: 'ses_reg',
      seq: 3,
      at: 3000,
      role: 'assistant',
      blocks: [
        {
          type: 'tool_call',
          id: 'tc_empty',
          name: 'status',
          input: {},
          output: '42  src/app.ts\n10: match',
          status: 'ok',
        },
        {
          type: 'tool_call',
          id: 'tc_read',
          name: 'read_file',
          input: { path: 'a.ts' },
          output: '1→alpha\n2→beta',
          status: 'ok',
        },
      ],
    },
    {
      id: 'a3',
      sessionId: 'ses_reg',
      seq: 4,
      at: 4000,
      role: 'assistant',
      blocks: [
        {
          type: 'text',
          text: Array.from({ length: 40 }, (_, i) => `filler-line-${i + 1} content`).join('\n'),
        },
      ],
    },
  ];
  const compiled = compileTranscript({
    sessionId: 'ses_reg',
    projectionHeadSeq: 4,
    source: 'dirijen-log',
    messages,
  });
  const brief = buildSessionView(compiled, { view: 'brief' }).markdown;
  assert.ok(brief.includes('status'), 'parameterless tool call remains visible in brief');
  assert.ok(!brief.includes('todo_write'), 'briefHidden tool call omitted');
  assert.equal((brief.match(/^\[assistant\]$/gm) ?? []).length, 1, 'hidden-only omitted and adjacent merged');

  const full = buildSessionView(compiled, { view: 'full' }).markdown;
  assert.ok(full.includes('42  src/app.ts'), 'non-Read numeric prefix preserved');
  assert.ok(full.includes('10: match'), 'non-Read grep -n prefix preserved');
  assert.ok(!full.includes('1→alpha'), 'Read line prefix stripped');

  const sliced = buildSessionView(compiled, {
    view: 'full',
    lines: { start: 25, end: 50 },
    maxTokens: 25,
  });
  assert.equal(sliced.truncated, true);
  assert.match(sliced.markdown, /\.\.\.\(truncated from ses_reg:L2[5-9]-|L[3-4]\d-/);
});
