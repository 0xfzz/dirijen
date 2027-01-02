/**
 * Property tests for VCC chunk/paging metadata and context-line jumps
 * (T-24): deterministic chunk bounds/coverage, line/word counts, cursor
 * round-trips, stable coordinates, idempotence, and clamped context expansion.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Block, Message } from '@dirijen/protocol';
import * as fc from 'fast-check';
import { buildSessionView } from '../src/views/compiler.ts';
import { buildTranscriptIr } from '../src/views/ir.ts';
import { buildViewChunks, VIEW_CHUNK_LINES } from '../src/views/lower.ts';
import { countTokens } from '../src/views/tokenizer.ts';
import { fcParams } from './setup-fc.ts';

const SESSION_ID = 'ses_prop';

function messagesOf(texts: readonly string[]): Message[] {
  return texts.map((text, index) => ({
    id: `m${index + 1}`,
    sessionId: SESSION_ID,
    seq: index + 1,
    at: index + 1,
    role: index % 2 === 0 ? 'user' : 'assistant',
    blocks: [{ type: 'text', text }] satisfies Block[],
  }));
}

const compiledOf = (texts: readonly string[]) =>
  buildTranscriptIr({
    sessionId: SESSION_ID,
    messages: messagesOf(texts),
    projectionHeadSeq: 5,
    source: 'dirijen-log',
    redact: false,
  });

const textsArb = fc.array(
  fc
    .array(fc.string({ minLength: 0, maxLength: 24 }), { minLength: 1, maxLength: 5 })
    .map((lines) => lines.join('\n')),
  { minLength: 1, maxLength: 5 },
);

test('chunk manifest — contiguous bounded coverage with exact line/word counts', async () => {
  await fc.assert(
    fc.property(textsArb, (texts) => {
      const compiled = compiledOf(texts);
      const view = buildSessionView(compiled, { view: 'full' });
      const chunks = view.chunks ?? [];
      if (view.lines.length === 0) {
        assert.equal(chunks.length, 0);
        return;
      }
      assert.ok(chunks.length >= 1);
      assert.equal(chunks[0]?.startLine, 1);
      assert.equal(chunks[chunks.length - 1]?.endLine, view.lines.length);
      let covered = 0;
      for (const [index, chunk] of chunks.entries()) {
        assert.equal(chunk.index, index + 1);
        assert.equal(chunk.startLine, covered + 1);
        assert.equal(chunk.endLine, chunk.startLine + chunk.lineCount - 1);
        assert.ok(chunk.lineCount >= 1);
        assert.ok(chunk.lineCount <= VIEW_CHUNK_LINES);
        assert.ok(chunk.endLine <= view.lines.length);
        assert.equal(
          chunk.wordCount,
          countTokens(view.lines.slice(chunk.startLine - 1, chunk.endLine).join('\n')),
        );
        assert.equal(chunk.cursor, `chunk:${chunk.index}`);
        covered += chunk.lineCount;
      }
      assert.equal(covered, view.lines.length);
      assert.equal(
        chunks.reduce((total, chunk) => total + chunk.wordCount, 0),
        chunks.reduce(
          (total, chunk) =>
            total + countTokens(view.lines.slice(chunk.startLine - 1, chunk.endLine).join('\n')),
          0,
        ),
      );
    }),
    { ...fcParams, numRuns: 80 },
  );
});

test('chunk manifest — helper covers arbitrary line arrays and is idempotent', async () => {
  const linesArb = fc.array(fc.string({ maxLength: 20 }), { minLength: 0, maxLength: 40 });
  await fc.assert(
    fc.property(linesArb, fc.integer({ min: 1, max: 8 }), (lines, chunkLines) => {
      const first = buildViewChunks(lines, { chunkLines });
      const second = buildViewChunks(lines, { chunkLines });
      assert.deepEqual(first, second);
      assert.equal(
        first.reduce((sum, chunk) => sum + chunk.lineCount, 0),
        lines.length,
      );
      for (const [index, chunk] of first.entries()) {
        assert.equal(chunk.index, index + 1);
        assert.ok(chunk.startLine >= 1);
        assert.ok(chunk.endLine <= lines.length);
        assert.ok(chunk.lineCount <= chunkLines);
        assert.equal(
          chunk.wordCount,
          countTokens(lines.slice(chunk.startLine - 1, chunk.endLine).join('\n')),
        );
      }
    }),
    { ...fcParams, numRuns: 80 },
  );
});

test('chunk cursors — full view paging reconstructs stable full-view coordinates', () => {
  // Enough lines to produce multiple deterministic 200-line chunks.
  const longText = Array.from({ length: 260 }, (_, index) => `line ${index} chunk detail`).join('\n');
  const compiled = compiledOf([longText]);
  const base = buildSessionView(compiled, { view: 'full' });
  const chunks = base.chunks ?? [];
  assert.ok(chunks.length >= 2, 'long transcript yields multiple numbered chunks');
  assert.deepEqual(buildSessionView(compiled, { view: 'full' }).chunks, chunks);

  const collected: string[] = [];
  for (const [index, chunk] of chunks.entries()) {
    const page = buildSessionView(compiled, { view: 'full', cursor: chunk.cursor });
    assert.equal(page.cursor, chunk.cursor);
    assert.equal(page.totalLines, base.totalLines, 'total full-view coordinates stay stable');
    assert.deepEqual(page.lines, base.lines.slice(chunk.startLine - 1, chunk.endLine));
    assert.equal(page.markdown, page.lines.join('\n'));
    assert.equal(page.tokens, countTokens(page.markdown));
    assert.equal(page.truncated, chunk.lineCount !== base.lines.length);
    if (index + 1 < chunks.length) {
      assert.equal(page.nextCursor, chunks[index + 1]?.cursor);
    } else {
      assert.equal(page.nextCursor, undefined);
    }
    assert.deepEqual(
      buildSessionView(compiled, { view: 'full', cursor: chunk.cursor }),
      page,
      'cursor paging is idempotent',
    );
    collected.push(...page.lines);
  }
  assert.deepEqual(collected, base.lines);
  assert.equal(base.cursor, undefined);
  assert.equal(base.nextCursor, undefined);
});

test('chunk cursors — malformed/out-of-range cursors fail closed', () => {
  const compiled = compiledOf(['alpha\nbeta']);
  const view = buildSessionView(compiled, { view: 'full' });
  assert.ok((view.chunks?.length ?? 0) >= 1);
  for (const cursor of ['', 'chunk:', 'chunk:0', 'chunk:-1', 'chunk:x', 'L1-L2', 'chunk:999']) {
    assert.throws(
      () => buildSessionView(compiled, { view: 'full', cursor }),
      (error: unknown) =>
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        (error as { code?: string }).code === 'INVALID_STATE',
    );
  }
});

test('contextLines — slice expansion is bounded, deterministic, and idempotent', async () => {
  await fc.assert(
    fc.property(
      textsArb,
      fc.integer({ min: 1, max: 80 }),
      fc.integer({ min: 0, max: 80 }),
      fc.integer({ min: 0, max: 8 }),
      (texts, rawStart, rawEndDelta, context) => {
        const compiled = compiledOf(texts);
        const base = buildSessionView(compiled, { view: 'full' });
        const total = base.lines.length;
        if (total === 0) return;
        const start = rawStart;
        const end = Math.max(start, start + rawEndDelta);
        const expectedStart = Math.max(1, start - context);
        const expectedEnd = Math.min(total, end + context);
        const expected = expectedStart > expectedEnd ? [] : base.lines.slice(expectedStart - 1, expectedEnd);

        const view = buildSessionView(compiled, {
          view: 'full',
          lines: { start, end },
          contextLines: context,
        });
        assert.deepEqual(view.lines, expected);
        assert.equal(view.markdown, view.lines.join('\n'));
        assert.equal(view.tokens, countTokens(view.markdown));
        assert.equal(view.truncated, expected.length !== base.lines.length);
        assert.deepEqual(view.chunks, base.chunks, 'chunk manifest stays over the unsliced view');
        assert.ok(view.lines.length <= total);
        if (context > 0) {
          const zero = buildSessionView(compiled, {
            view: 'full',
            lines: { start, end },
            contextLines: 0,
          });
          assert.ok(view.lines.length >= zero.lines.length);
          assert.ok(expectedStart <= Math.max(1, start));
          assert.ok(expectedEnd >= Math.min(total, end));
        }
        assert.deepEqual(
          buildSessionView(compiled, {
            view: 'full',
            lines: { start, end },
            contextLines: context,
          }),
          view,
          'repeated context-line reads are identical',
        );
      },
    ),
    { ...fcParams, numRuns: 80 },
  );
});

test('contextLines — non-finite/negative values normalize to zero and never exceed bounds', () => {
  const compiled = compiledOf(['one\ntwo\nthree\nfour\nfive']);
  const base = buildSessionView(compiled, { view: 'full' });
  const zoom = buildSessionView(compiled, { view: 'full', lines: { start: 3, end: 3 } });
  for (const contextLines of [-5, -0.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    const view = buildSessionView(compiled, {
      view: 'full',
      lines: { start: 3, end: 3 },
      contextLines,
    });
    assert.deepEqual(view.lines, zoom.lines);
    assert.ok(view.lines.length <= base.lines.length);
  }
  const huge = buildSessionView(compiled, {
    view: 'full',
    lines: { start: 3, end: 3 },
    contextLines: 999,
  });
  assert.deepEqual(huge.lines, base.lines);
  assert.equal(huge.truncated, false);
});
