/**
 * VCC compatibility tests for the wrapper's native transcript normalization
 * and the runtime view compiler. Fixtures mirror the reference compiler's
 * JSONL normalization (merge, junk discard, compact summaries, Read cleanup,
 * artifact extraction) without requiring a Python runtime.
 */
import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildSessionView, compileTranscript, resolveCompiledPointer } from '@dirijen/runtime';
import { foldTranscript, pageOf, readClaudeHistory } from '../src/claude-history.ts';
import { normalizeClaudeEvent } from '../src/claude-normalize.ts';
import { encodeProjectDir } from '../src/claude-sessions.ts';
import { parseClaudeTranscript } from '../src/claude-transcript.ts';

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), 'fixtures');
const TRANSCRIPT = join(FIXTURES, 'claude-transcript.jsonl');

test('VCC parity — full/brief lines match the reference pre-compaction transcript', async () => {
  const source = await readFile(TRANSCRIPT, 'utf8');
  const parsed = parseClaudeTranscript(source, 'ses_parity');
  assert.equal(parsed.compactSummary, true);
  assert.deepEqual(
    parsed.messages.map((m) => m.role),
    ['user', 'assistant', 'assistant', 'user', 'assistant'],
  );
  const call = parsed.messages[1]?.blocks.find((block) => block.type === 'tool_call');
  assert.equal(call?.type === 'tool_call' && call.status, 'ok');
  assert.equal(call?.type === 'tool_call' && call.output?.split('\n')[0], 'const singleFlight = refresh();');

  const compiled = compileTranscript({
    sessionId: 'ses_parity',
    messages: parsed.messages,
    projectionHeadSeq: 3,
    source: 'native:test',
    redact: false,
  });
  const full = buildSessionView(compiled, { view: 'full' });
  // Lines 1-25 are the reference pre-compaction full view, byte-for-byte.
  assert.deepEqual(full.lines.slice(0, 25), [
    '[user]',
    '',
    'why did token refresh race after idle?',
    '',
    '══════════════════════════════',
    '[assistant]',
    '',
    '>>>thinking',
    'two tabs both refresh',
    '<<<thinking',
    '',
    '>>>tool_call Read:abcdef',
    'file_path: src/auth/refresh.ts',
    '<<<tool_call',
    '',
    '══════════════════════════════',
    '[tool] Read:abcdef',
    '',
    'const singleFlight = refresh();',
    'await singleFlight;',
    '',
    '══════════════════════════════',
    '[assistant]',
    '',
    'switched to single-flight promise',
  ]);
  assert.ok(full.lines.includes('[compact summary — 2 lines]'));
  assert.ok(full.lines.some((line) => line.startsWith('api_calls: 2  tool_uses: 1')));

  const brief = buildSessionView(compiled, { view: 'brief' });
  assert.equal(brief.lines[0], '[user]');
  assert.equal(brief.lines[2], 'why did token refresh race after idle?');
  assert.equal(brief.lines[6], '* Read "src/auth/refresh.ts" (ses_parity:L12-L14,L17-L20)');
  assert.ok(brief.lines.includes('switched to single-flight promise'));
  assert.ok(!brief.lines.some((line) => line.includes('>>>thinking')));

  const adaptive = buildSessionView(compiled, { view: 'adaptive', grep: 'token|single-flight' });
  assert.deepEqual(
    adaptive.lines.filter((line) => /^\s+\d+: /.test(line)),
    ['  3: why did token refresh race after idle?', '  25: switched to single-flight promise'],
  );
  assert.ok(adaptive.lines.includes('══════════════════════════════'));
  assert.ok(!adaptive.markdown.includes('[compact summary'));

  const transposed = buildSessionView(compiled, { view: 'transposed', grep: 'token|single-flight' });
  assert.deepEqual(
    transposed.lines.filter((line) => /^\s+\d+: /.test(line)),
    adaptive.lines.filter((line) => /^\s+\d+: /.test(line)),
  );

  for (const pointer of adaptive.pointers) {
    const resolved = resolveCompiledPointer(compiled, pointer);
    assert.equal(resolved.stale, false);
    assert.deepEqual(resolved.lines, full.lines.slice(pointer.startLine - 1, pointer.endLine));
  }
});

const VCC_FIXTURES = join(FIXTURES, 'vcc');

test('VCC parity — golden Claude JSONL normalization matches reference views', async () => {
  const fixture = await readFile(join(VCC_FIXTURES, 'claude-transcript.jsonl'), 'utf8');
  const golden = JSON.parse(await readFile(join(VCC_FIXTURES, 'golden.json'), 'utf8')) as {
    full: string[];
    brief: string[];
    adaptiveToken: string[];
    transposedToken: string[];
  };
  const parsed = parseClaudeTranscript(fixture, 'ses_claude_vcc');
  assert.equal(parsed.compactSummary, true);
  assert.equal(parsed.messages.length, 5, 'junk discarded and split assistant chunks merged');
  const assistant = parsed.messages[1];
  assert.equal(assistant?.role, 'assistant');
  const calls = assistant?.blocks.filter((block) => block.type === 'tool_call') ?? [];
  assert.deepEqual(
    calls.map((block) => (block.type === 'tool_call' ? block.name : '')),
    ['Read', 'TodoWrite'],
  );
  const read = calls[0];
  assert.equal(
    read?.type === 'tool_call' && read.output,
    'const singleFlight = refresh();\nawait singleFlight;',
  );
  assert.equal(calls[1]?.type === 'tool_call' && calls[1].briefHidden, true);
  assert.equal(
    parsed.messages[0]?.blocks[0]?.type === 'text' ? parsed.messages[0].blocks[0].text : '',
    'why did token refresh race after idle?',
  );

  const compiled = compileTranscript({
    sessionId: 'ses_claude_vcc',
    messages: parsed.messages,
    projectionHeadSeq: 4,
    source: 'native:claude',
    redact: false,
  });
  const full = buildSessionView(compiled, { view: 'full' });
  const brief = buildSessionView(compiled, { view: 'brief' });
  const adaptive = buildSessionView(compiled, { view: 'adaptive', grep: 'token|single-flight' });
  const transposed = buildSessionView(compiled, { view: 'transposed', grep: 'token|single-flight' });

  assert.deepEqual(full.lines, golden.full);
  assert.deepEqual(brief.lines, golden.brief);
  assert.deepEqual(adaptive.lines, golden.adaptiveToken);
  assert.deepEqual(transposed.lines, golden.transposedToken);

  assert.ok(!brief.lines.some((line) => line.includes('TodoWrite')));
  assert.ok(!brief.lines.some((line) => line.includes('>>>thinking')));
  assert.equal(
    brief.lines.find((line) => line.startsWith('* Read ')),
    '* Read "src/auth/refresh.ts" (ses_claude_vcc:L14-L16,L24-L27)',
  );
  assert.ok(!full.lines.some((line) => line.includes('10→')));
  assert.ok(adaptive.lines.includes('(ses_claude_vcc:L3)'));
  assert.equal(transposed.lines[0], '(ses_claude_vcc:L3) [user]');
  assert.equal(transposed.lines[3], '(ses_claude_vcc:L37) [assistant]');
  for (const pointer of [...brief.pointers, ...adaptive.pointers, ...transposed.pointers]) {
    const resolved = resolveCompiledPointer(compiled, pointer);
    assert.equal(resolved.stale, false);
    assert.deepEqual(resolved.lines, full.lines.slice(pointer.startLine - 1, pointer.endLine));
  }
});

test('VCC parity — compact summary marker is non-searchable, pre-compaction detail stays lossless', () => {
  const parsed = parseClaudeTranscript(
    [
      JSON.stringify({ type: 'user', message: { content: 'pre-compaction vivid detail' } }),
      JSON.stringify({
        type: 'assistant',
        message: { id: 'a', content: [{ type: 'text', text: 'pre-compaction answer' }] },
      }),
      JSON.stringify({ type: 'system', subtype: 'compact_boundary' }),
      JSON.stringify({
        type: 'user',
        isCompactSummary: true,
        message: { content: 'line one\nline two\nline three' },
      }),
      JSON.stringify({
        type: 'assistant',
        message: { id: 'b', content: [{ type: 'text', text: 'post-compaction answer' }] },
      }),
    ].join('\n'),
    'ses_compact',
  );
  const compiled = compileTranscript({
    sessionId: 'ses_compact',
    messages: parsed.messages,
    projectionHeadSeq: 1,
    source: 'native:test',
    redact: false,
  });
  assert.equal(compiled.compactSummary, true);
  const view = buildSessionView(compiled, { view: 'full' });
  assert.ok(view.markdown.includes('pre-compaction vivid detail'));
  assert.ok(view.markdown.includes('[compact summary — 3 lines]'));
  assert.ok(view.markdown.includes('post-compaction answer'));
  const summarySearch = buildSessionView(compiled, { view: 'adaptive', grep: 'compact summary' });
  assert.equal(summarySearch.markdown.includes('compact summary'), false);
  const detailSearch = buildSessionView(compiled, { view: 'adaptive', grep: 'vivid detail' });
  assert.ok(detailSearch.markdown.includes('pre-compaction vivid detail'));
});

test('VCC parity — junk discarded, split assistant chunks merged, Read prefixes stripped', () => {
  const text = [
    JSON.stringify({ type: 'progress', data: 1 }),
    JSON.stringify({
      type: 'assistant',
      message: { id: 'm1', content: [{ type: 'thinking', thinking: 'hm' }] },
    }),
    JSON.stringify({
      type: 'assistant',
      message: {
        id: 'm1',
        content: [{ type: 'tool_use', id: 't1', name: 'Read', input: { file_path: 'a.ts' } }],
      },
    }),
    JSON.stringify({
      type: 'user',
      message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: '10→alpha\n11→beta' }] },
    }),
  ].join('\n');
  const parsed = parseClaudeTranscript(text, 's');
  assert.equal(parsed.messages.length, 1);
  const assistant = parsed.messages[0];
  assert.equal(assistant?.role, 'assistant');
  assert.equal(assistant?.blocks.length, 2, 'thinking + merged tool call remain one message');
  const call = assistant?.blocks.find((block) => block.type === 'tool_call');
  assert.equal(call?.type === 'tool_call' && call.output, 'alpha\nbeta');
  assert.equal(
    assistant?.blocks.some((block) => block.type === 'thinking'),
    true,
  );
});

test('native history — artifacts extract to a private directory with stable placeholders', async () => {
  const home = await mkdtemp(join(tmpdir(), 'claude-artifact-home-'));
  const artifactDir = await mkdtemp(join(tmpdir(), 'claude-artifacts-'));
  try {
    const cwd = '/workspace/app';
    const projectDir = join(home, '.claude', 'projects', encodeProjectDir(cwd));
    const transcriptPath = join(projectDir, 'native-img.jsonl');
    await mkdir(projectDir, { recursive: true });
    const bytes = Buffer.from('tiny-image-bytes').toString('base64');
    await writeFile(
      transcriptPath,
      `${JSON.stringify({
        type: 'user',
        message: {
          role: 'user',
          content: [
            { type: 'text', text: 'see the screenshot' },
            { type: 'image', source: { type: 'base64', media_type: 'image/png', data: bytes } },
          ],
        },
      })}\n${JSON.stringify({
        type: 'assistant',
        message: { id: 'a1', content: [{ type: 'text', text: 'ack' }] },
      })}\n`,
      'utf8',
    );
    const page = await readClaudeHistory({
      nativeId: 'native-img',
      cwd,
      env: { HOME: home },
      artifactDir,
    });
    const placeholder = page.messages
      .flatMap((message) => message.blocks)
      .find((block) => block.type === 'text' && block.text.startsWith('[image: artifact_'));
    assert.ok(placeholder && placeholder.type === 'text');
    const artifactId = /\[image: (artifact_[^\]]+)\]/.exec(placeholder.text)?.[1];
    assert.ok(artifactId);
    const artifactPath = join(artifactDir, artifactId);
    assert.equal(await readFile(artifactPath, 'utf8'), 'tiny-image-bytes');
    assert.equal((await stat(artifactPath)).mode & 0o777, 0o600);
    // The parser never writes artifacts next to the input transcript.
    const transcriptFiles = await readdir(projectDir);
    assert.deepEqual(
      transcriptFiles.filter((name) => name.startsWith('artifact_')),
      [],
    );
  } finally {
    await chmod(artifactDir, 0o700).catch(() => {});
    await rm(home, { recursive: true, force: true });
    await rm(artifactDir, { recursive: true, force: true });
  }
});

test('VCC parity — generic noise, markup-only turns, Read tabs and media placeholders normalize consistently', () => {
  const text = [
    JSON.stringify({
      type: 'user',
      message: {
        role: 'user',
        content:
          '<system-reminder>ignore this</system-reminder>\n<ide_opened_file>/workspace/a.ts</ide_opened_file>\nwhy did the race happen?',
      },
    }),
    JSON.stringify({
      type: 'user',
      message: { role: 'user', content: '<div class="empty">\n<span></span>\n</div>' },
    }),
    JSON.stringify({
      type: 'user',
      message: { role: 'user', content: '<local-command-stdout>hidden output</local-command-stdout>' },
    }),
    JSON.stringify({
      type: 'assistant',
      message: {
        id: 'm1',
        content: [{ type: 'tool_use', id: 't1', name: 'Read', input: { file_path: 'a.ts' } }],
      },
    }),
    JSON.stringify({
      type: 'user',
      message: {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 't1', content: '1\talpha\n2\tbeta' }],
      },
    }),
    JSON.stringify({
      type: 'assistant',
      message: {
        id: 'm2',
        content: [{ type: 'text', text: 'saw data:image/png;base64,AAAA in the trace' }],
      },
    }),
  ].join('\n');
  const parsed = parseClaudeTranscript(text, 's');
  assert.deepEqual(
    parsed.messages.map((message) => message.role),
    ['user', 'assistant', 'assistant'],
  );
  assert.equal(
    parsed.messages[0]?.blocks[0]?.type === 'text' ? parsed.messages[0].blocks[0].text : '',
    'why did the race happen?',
  );
  const call = parsed.messages[1]?.blocks.find((block) => block.type === 'tool_call');
  assert.equal(call?.type === 'tool_call' && call.output, 'alpha\nbeta');
  const assistantText = parsed.messages[2]?.blocks[0];
  assert.ok(assistantText?.type === 'text' && assistantText.text.includes('[image: artifact_'));
  assert.ok(assistantText?.type === 'text' && !assistantText.text.includes('AAAA'));

  const projectedText = normalizeClaudeEvent({
    type: 'text.delta',
    text: '\u001b[31m<system-reminder>x</system-reminder>\nsafe data:image/png;base64,AAAA',
  });
  assert.equal(projectedText.type, 'text.delta');
  assert.ok(projectedText.type === 'text.delta' && projectedText.text.includes('safe'));
  assert.ok(projectedText.type === 'text.delta' && projectedText.text.includes('[image: artifact_'));
  const projectedResult = normalizeClaudeEvent({
    type: 'tool.result',
    id: 't1',
    status: 'ok',
    name: 'Read',
    result: '1→alpha\n2\tbeta',
  });
  assert.equal(projectedResult.type === 'tool.result' && projectedResult.result, 'alpha\nbeta');
});

test('foldTranscript — paging still works through the normalized parser', () => {
  const lines = Array.from({ length: 4 }, (_, index) =>
    JSON.stringify({
      type: index % 2 === 0 ? 'user' : 'assistant',
      message: {
        ...(index % 2 === 1 ? { id: `m_${index}` } : {}),
        content: [{ type: 'text', text: `turn ${index}` }],
      },
    }),
  ).join('\n');
  const all = foldTranscript(lines, 's');
  assert.equal(all.length, 4);
  const first = pageOf(all, undefined, 2);
  assert.equal(first.messages.length, 2);
  const second = pageOf(all, first.nextCursor, 2);
  assert.equal(second.messages.length, 2);
  assert.equal(second.nextCursor, undefined);
});
