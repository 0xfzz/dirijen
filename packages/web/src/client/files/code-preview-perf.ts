/**
 * Pure performance guards, windowing math, search helpers, and JSON formatting
 * safeguards for viewing large text and JSON files without freezing the UI.
 */

import { formatFileSize } from '@dirijen/web-sdk/ui/format';
import { splitTextLines } from '../lib/text-lines.ts';
import { FALLBACK_VIEWPORT_HEIGHT_PX } from '../lib/ui-geometry.ts';
import { runChunked } from '../lib/yield.ts';

export { FALLBACK_VIEWPORT_HEIGHT_PX, splitTextLines };
export const LINE_HEIGHT_PX = 20;
export const VIRTUAL_OVERSCAN = 15;
export const VIRTUALIZE_LINE_THRESHOLD = 250;
export const WRAPPED_WINDOW_CHUNK = 400;
export const LARGE_FILE_CHAR_THRESHOLD = 100_000;
export const MAX_LONG_LINE_CHARS = 1_000;
export const MAX_DISPLAY_LINE_CHARS = 4_000;
export const MAX_MENTION_SNIPPET_CHARS = 16_000;
export const MAX_SCROLL_HEIGHT_PX = 10_000_000;
export const MAX_FIND_MATCHES = 10_000;
export const MAX_JSON_FORMAT_INPUT_CHARS = 1_500_000;
export const MAX_JSON_FORMAT_OUTPUT_CHARS = 4 * 1024 * 1024;
export const LARGE_MARKDOWN_CHAR_THRESHOLD = 150_000;

export interface CodeTextStats {
  readonly totalChars: number;
  readonly lineCount: number;
  readonly maxLineLength: number;
  readonly hasLongLines: boolean;
  readonly isLargeLines: boolean;
  readonly isLargeText: boolean;
  readonly defaultWrap: boolean;
}

export interface VirtualWindowParams {
  readonly totalLines: number;
  readonly scrollTop: number;
  readonly viewportHeight: number;
  readonly lineHeight?: number | undefined;
  readonly overscan?: number | undefined;
  readonly maxScrollHeightPx?: number | undefined;
}

export interface VirtualWindow {
  readonly startIndex: number;
  readonly endIndex: number;
  readonly topSpacerPx: number;
  readonly bottomSpacerPx: number;
  readonly totalScrollHeightPx: number;
  readonly scale: number;
}

export interface DisplayLineSlice {
  readonly displayText: string;
  readonly hiddenChars: number;
  readonly truncated: boolean;
}

export interface FindLinesResult {
  readonly lineNumbers: readonly number[];
  readonly capped: boolean;
}

export type JsonFormatResult =
  | { readonly ok: true; readonly formatted: string }
  | { readonly ok: false; readonly reason: string };

/** Measure line counts and ultra-long lines to select safe viewer defaults. */
export function analyzeCodeText(text: string, lines: readonly string[]): CodeTextStats {
  let maxLineLength = 0;
  for (let i = 0; i < lines.length; i += 1) {
    const len = lines[i]?.length ?? 0;
    if (len > maxLineLength) maxLineLength = len;
  }
  const hasLongLines = maxLineLength > MAX_LONG_LINE_CHARS;
  const isLargeLines = lines.length > VIRTUALIZE_LINE_THRESHOLD;
  const isLargeText = text.length > LARGE_FILE_CHAR_THRESHOLD || isLargeLines || hasLongLines;
  return {
    totalChars: text.length,
    lineCount: lines.length,
    maxLineLength,
    hasLongLines,
    isLargeLines,
    isLargeText,
    defaultWrap: !isLargeText,
  };
}

/** Compute the visible slice and spacer geometry for virtualized fixed-height lines. */
export function computeVirtualWindow(params: VirtualWindowParams): VirtualWindow {
  const totalLines = Math.max(0, Math.trunc(params.totalLines));
  const lineHeight = params.lineHeight ?? LINE_HEIGHT_PX;
  const overscan = params.overscan ?? VIRTUAL_OVERSCAN;
  const maxScrollHeightPx = params.maxScrollHeightPx ?? MAX_SCROLL_HEIGHT_PX;

  if (totalLines === 0) {
    return {
      startIndex: 0,
      endIndex: 0,
      topSpacerPx: 0,
      bottomSpacerPx: 0,
      totalScrollHeightPx: 0,
      scale: 1,
    };
  }

  const rawHeight = totalLines * lineHeight;
  const scale = rawHeight > maxScrollHeightPx ? maxScrollHeightPx / rawHeight : 1;
  const totalScrollHeightPx = Math.min(rawHeight, maxScrollHeightPx);
  const effectiveLineHeight = lineHeight * scale;

  const scrollTop = Math.max(0, params.scrollTop);
  const viewportHeight = Math.max(lineHeight, params.viewportHeight);
  const firstVisible = Math.min(totalLines - 1, Math.floor(scrollTop / effectiveLineHeight));
  const visibleRows = Math.max(1, Math.ceil(viewportHeight / lineHeight));

  const startIndex = Math.max(0, firstVisible - overscan);
  const endIndex = Math.min(totalLines, firstVisible + visibleRows + overscan);

  if (scale === 1) {
    return {
      startIndex,
      endIndex,
      topSpacerPx: startIndex * lineHeight,
      bottomSpacerPx: (totalLines - endIndex) * lineHeight,
      totalScrollHeightPx,
      scale,
    };
  }

  const renderedHeight = (endIndex - startIndex) * lineHeight;
  const remainingPx = Math.max(0, totalScrollHeightPx - renderedHeight);
  const hiddenLines = Math.max(1, totalLines - (endIndex - startIndex));
  const topSpacerPx = Math.round((startIndex / hiddenLines) * remainingPx);
  const bottomSpacerPx = Math.max(0, remainingPx - topSpacerPx);
  return {
    startIndex,
    endIndex,
    topSpacerPx,
    bottomSpacerPx,
    totalScrollHeightPx,
    scale,
  };
}

/** Target scroll offset that centers a 1-based line inside the virtualized viewport. */
export function scrollTopForLine(
  lineNumber: number,
  params: {
    readonly totalLines: number;
    readonly viewportHeight: number;
    readonly lineHeight?: number | undefined;
    readonly maxScrollHeightPx?: number | undefined;
  },
): number {
  const totalLines = Math.max(1, Math.trunc(params.totalLines));
  const lineHeight = params.lineHeight ?? LINE_HEIGHT_PX;
  const maxScrollHeightPx = params.maxScrollHeightPx ?? MAX_SCROLL_HEIGHT_PX;
  const clampedLine = Math.min(totalLines, Math.max(1, Math.trunc(lineNumber)));
  const rawHeight = totalLines * lineHeight;
  const scale = rawHeight > maxScrollHeightPx ? maxScrollHeightPx / rawHeight : 1;
  const lineTopPx = (clampedLine - 1) * lineHeight * scale;
  return Math.max(0, lineTopPx - Math.max(0, params.viewportHeight - lineHeight) / 2);
}

/** Bound an ultra-long single line so DOM text shaping stays responsive. */
export function sliceLineForDisplay(
  line: string,
  expanded: boolean,
  maxChars = MAX_DISPLAY_LINE_CHARS,
): DisplayLineSlice {
  if (expanded || line.length <= maxChars) {
    return { displayText: line, hiddenChars: 0, truncated: false };
  }
  return {
    displayText: line.slice(0, maxChars),
    hiddenChars: line.length - maxChars,
    truncated: true,
  };
}

/** Find 1-based matching line numbers with a match-count cap for huge files. */
export function findMatchingLines(
  lines: readonly string[],
  query: string,
  maxMatches = MAX_FIND_MATCHES,
): FindLinesResult {
  const needle = query.trim().toLowerCase();
  if (needle === '') return { lineNumbers: [], capped: false };

  const hits: number[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    if ((lines[i] ?? '').toLowerCase().includes(needle)) {
      hits.push(i + 1);
      if (hits.length >= maxMatches) {
        return { lineNumbers: hits, capped: true };
      }
    }
  }
  return { lineNumbers: hits, capped: false };
}

/**
 * Chunked variant of `findMatchingLines` for very large files: yields to the
 * main thread between budgeted slices so typing stays responsive while a
 * 100k-line scan runs. Returns `null` when aborted (stale query/unmount);
 * the caller keeps its previous result.
 */
export async function findMatchingLinesChunked(
  lines: readonly string[],
  query: string,
  options: { readonly signal?: AbortSignal; readonly maxMatches?: number } = {},
): Promise<FindLinesResult | null> {
  const needle = query.trim().toLowerCase();
  if (needle === '') return { lineNumbers: [], capped: false };
  const maxMatches = options.maxMatches ?? MAX_FIND_MATCHES;
  const hits: number[] = [];
  let capped = false;
  const completed = await runChunked({
    length: lines.length,
    ...(options.signal !== undefined ? { signal: options.signal } : {}),
    shouldStop: () => capped,
    step: (start, end) => {
      for (let i = start; i < end; i += 1) {
        if ((lines[i] ?? '').toLowerCase().includes(needle)) {
          hits.push(i + 1);
          if (hits.length >= maxMatches) {
            capped = true;
            return;
          }
        }
      }
    },
  });
  if (!completed) return null;
  return { lineNumbers: hits, capped };
}

/** Check whether a filename is strict JSON (eligible for JSON pretty-printing). */
export function isJsonFilename(filename: string): boolean {
  return filename.toLowerCase().endsWith('.json');
}

/** Parse and pretty-print JSON safely under memory/size limits. */
export function tryFormatJson(text: string): JsonFormatResult {
  if (text.length > MAX_JSON_FORMAT_INPUT_CHARS) {
    return {
      ok: false,
      reason: `JSON preview is over ${formatFileSize(MAX_JSON_FORMAT_INPUT_CHARS, { empty: '—', preciseKb: true }) ?? '—'}; kept raw for responsiveness.`,
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return {
      ok: false,
      reason: 'Invalid or incomplete JSON cannot be formatted.',
    };
  }
  const formatted = JSON.stringify(parsed, null, 2);
  if (formatted === undefined || formatted.length > MAX_JSON_FORMAT_OUTPUT_CHARS) {
    return {
      ok: false,
      reason: `Formatted JSON exceeds ${formatFileSize(MAX_JSON_FORMAT_OUTPUT_CHARS, { empty: '—', preciseKb: true }) ?? '—'} preview cap.`,
    };
  }
  return { ok: true, formatted };
}

/** Clamp oversized line-selection snippets sent to prompt mentions. */
export function clampMentionSnippet(snippet: string, maxChars = MAX_MENTION_SNIPPET_CHARS): string {
  if (snippet.length <= maxChars) return snippet;
  return `${snippet.slice(0, maxChars)}\n… (truncated after ${maxChars.toLocaleString()} characters)`;
}
