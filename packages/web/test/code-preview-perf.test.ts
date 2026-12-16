import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  analyzeCodeText,
  clampMentionSnippet,
  computeVirtualWindow,
  findMatchingLines,
  findMatchingLinesChunked,
  isJsonFilename,
  LINE_HEIGHT_PX,
  MAX_DISPLAY_LINE_CHARS,
  MAX_FIND_MATCHES,
  MAX_JSON_FORMAT_INPUT_CHARS,
  MAX_MENTION_SNIPPET_CHARS,
  scrollTopForLine,
  sliceLineForDisplay,
  splitTextLines,
  tryFormatJson,
} from '../src/client/files/code-preview-perf.ts';

test('splitTextLines handles LF, CRLF, and single trailing newline without mutating lines', () => {
  assert.deepEqual(splitTextLines(''), ['']);
  assert.deepEqual(splitTextLines('a\nb\n'), ['a', 'b']);
  assert.deepEqual(splitTextLines('a\r\nb\r\n'), ['a', 'b']);
  assert.deepEqual(splitTextLines('single line'), ['single line']);
});

test('analyzeCodeText disables default wrap on large line counts, large payloads, or minified lines', () => {
  const small = 'const a = 1;\nconst b = 2;\n';
  const smallStats = analyzeCodeText(small, splitTextLines(small));
  assert.equal(smallStats.isLargeText, false);
  assert.equal(smallStats.defaultWrap, true);

  const manyLines = Array.from({ length: 400 }, (_, i) => `line ${i + 1}`).join('\n');
  const manyStats = analyzeCodeText(manyLines, splitTextLines(manyLines));
  assert.equal(manyStats.isLargeLines, true);
  assert.equal(manyStats.isLargeText, true);
  assert.equal(manyStats.defaultWrap, false);

  const singleLongLine = `{"data":"${'x'.repeat(2_000)}"}`;
  const longStats = analyzeCodeText(singleLongLine, splitTextLines(singleLongLine));
  assert.equal(longStats.hasLongLines, true);
  assert.equal(longStats.isLargeText, true);
  assert.equal(longStats.defaultWrap, false);
});

test('computeVirtualWindow and scrollTopForLine window 100k+ lines cleanly', () => {
  const totalLines = 100_000;
  const topWin = computeVirtualWindow({
    totalLines,
    scrollTop: 0,
    viewportHeight: 400,
    lineHeight: LINE_HEIGHT_PX,
    overscan: 10,
  });
  assert.equal(topWin.startIndex, 0);
  assert.equal(topWin.endIndex, 30);
  assert.equal(topWin.topSpacerPx, 0);
  assert.equal(topWin.bottomSpacerPx, (totalLines - 30) * LINE_HEIGHT_PX);

  const targetScroll = scrollTopForLine(50_000, { totalLines, viewportHeight: 400 });
  const midWin = computeVirtualWindow({
    totalLines,
    scrollTop: targetScroll,
    viewportHeight: 400,
    overscan: 10,
  });
  assert.equal(midWin.startIndex <= 49_999 && midWin.endIndex > 49_999, true);

  // Scaled path (> MAX_SCROLL_HEIGHT_PX = 10M px) stays bounded and reaches target lines
  const hugeLines = 1_000_000;
  const hugeTargetScroll = scrollTopForLine(750_000, { totalLines: hugeLines, viewportHeight: 400 });
  const hugeWin = computeVirtualWindow({
    totalLines: hugeLines,
    scrollTop: hugeTargetScroll,
    viewportHeight: 400,
    overscan: 10,
  });
  assert.equal(hugeWin.scale < 1, true);
  assert.equal(hugeWin.totalScrollHeightPx, 10_000_000);
  assert.equal(hugeWin.startIndex <= 749_999 && hugeWin.endIndex > 749_999, true);
});

test('sliceLineForDisplay caps oversized single lines until expanded', () => {
  const oversized = 'a'.repeat(MAX_DISPLAY_LINE_CHARS + 500);
  const capped = sliceLineForDisplay(oversized, false);
  assert.equal(capped.truncated, true);
  assert.equal(capped.displayText.length, MAX_DISPLAY_LINE_CHARS);
  assert.equal(capped.hiddenChars, 500);

  const expanded = sliceLineForDisplay(oversized, true);
  assert.equal(expanded.truncated, false);
  assert.equal(expanded.displayText.length, oversized.length);
  assert.equal(expanded.hiddenChars, 0);
});

test('findMatchingLines scans case-insensitively and enforces match cap', () => {
  const lines = Array.from({ length: MAX_FIND_MATCHES + 50 }, (_, i) => `row-${i}-Needle`);
  const result = findMatchingLines(lines, 'needle');
  assert.equal(result.lineNumbers.length, MAX_FIND_MATCHES);
  assert.equal(result.capped, true);
  assert.equal(result.lineNumbers[0], 1);
});

test('findMatchingLinesChunked matches the sync scan and honors abort', async () => {
  const lines = Array.from({ length: 20_000 }, (_, i) => (i % 1000 === 0 ? 'has NEEDLE here' : `row ${i}`));
  const chunked = await findMatchingLinesChunked(lines, 'needle');
  assert.deepEqual(chunked, findMatchingLines(lines, 'needle'));

  const controller = new AbortController();
  controller.abort();
  assert.equal(await findMatchingLinesChunked(lines, 'needle', { signal: controller.signal }), null);
});

test('isJsonFilename, tryFormatJson, and clampMentionSnippet handle normal and edge inputs safely', () => {
  assert.equal(isJsonFilename('data.json'), true);
  assert.equal(isJsonFilename('CONFIG.JSON'), true);
  assert.equal(isJsonFilename('config.jsonc'), false);

  const formatted = tryFormatJson('{"b":2,"a":[1,2]}');
  assert.equal(formatted.ok, true);
  if (formatted.ok) {
    assert.equal(formatted.formatted, '{\n  "b": 2,\n  "a": [\n    1,\n    2\n  ]\n}');
  }

  const invalid = tryFormatJson('{"a": ');
  assert.equal(invalid.ok, false);

  const tooBig = tryFormatJson('x'.repeat(MAX_JSON_FORMAT_INPUT_CHARS + 1));
  assert.equal(tooBig.ok, false);

  const clamped = clampMentionSnippet('z'.repeat(MAX_MENTION_SNIPPET_CHARS + 10));
  assert.equal(clamped.includes('truncated after'), true);
  assert.equal(clamped.length < MAX_MENTION_SNIPPET_CHARS + 100, true);
});
