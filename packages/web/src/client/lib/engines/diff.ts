/**
 * Diff & patch parsing adapter backed by `diff` (`jsdiff`).
 *
 * Consolidates Myers line diffs, unified patch parsing, split-diff pairing,
 * context expansion, and intra-line changed span computation into one module
 * reused by both the Git Changes panel and the transcript file-change parser.
 */

import { diffLines as jsdiffLines, parsePatch, type StructuredPatch } from 'diff';

export type DiffRowKind = 'added' | 'removed' | 'context';

export interface GitDiffRow {
  readonly key: string;
  readonly kind: DiffRowKind;
  readonly marker: '+' | '−' | ' ';
  readonly oldLine: number | null;
  readonly newLine: number | null;
  readonly text: string;
}

export interface ParsedHunk {
  readonly index: number;
  readonly header: string;
  readonly context?: string | undefined;
  readonly deletionStart: number;
  readonly deletionCount: number;
  readonly additionStart: number;
  readonly additionCount: number;
  readonly collapsedBefore: number;
  readonly rows: readonly GitDiffRow[];
}

export interface ParsedPatchFile {
  readonly name: string;
  readonly prevName?: string | undefined;
  readonly hunks: readonly ParsedHunk[];
}

export interface SplitDiffPair {
  readonly key: string;
  readonly left: GitDiffRow | null;
  readonly right: GitDiffRow | null;
}

export interface UnifiedDiffLine {
  kind: 'context' | 'add' | 'remove' | 'hunk' | 'meta';
  text: string;
  oldLine?: number | undefined;
  newLine?: number | undefined;
}

export interface TextSpanChange {
  readonly aStart: number;
  readonly aEnd: number;
  readonly bStart: number;
  readonly bEnd: number;
}

export interface DiffEngine {
  parseGitPatches(patchesText: string): ParsedPatchFile[];
  parseUnifiedDiff(unified: string): UnifiedDiffLine[];
  computeLineDiff(oldText: string, newText: string, startLine?: number): UnifiedDiffLine[];
  changedSpanBetween(a: string, b: string): TextSpanChange | null;
}

function splitLinesNormalized(text: string): string[] {
  if (text === '') return [];
  const normalized = text.replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

function splitChangeValueLines(value: string): string[] {
  if (value === '') return [];
  const trimmed = value.endsWith('\n') ? value.slice(0, -1) : value;
  return trimmed.split('\n');
}

function stripGitPrefix(raw: string | undefined): string {
  if (raw === undefined) return '';
  const trimmed = raw.trim();
  if (trimmed.startsWith('a/') || trimmed.startsWith('b/')) return trimmed.slice(2);
  return trimmed;
}

function formatHunkHeader(oldStart: number, oldLines: number, newStart: number, newLines: number): string {
  return `@@ -${oldStart},${oldLines} +${newStart},${newLines} @@`;
}

const LOOSE_HUNK_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

/**
 * Fallback patch scanner used only when strict `diff.parsePatch()` rejects an
 * approximate/truncated hunk count (common in LLM tool outputs or UI examples).
 */
function parsePatchFallback(patchText: string): StructuredPatch[] {
  const lines = splitLinesNormalized(patchText);
  const patches: StructuredPatch[] = [];
  let current: StructuredPatch | null = null;
  let currentHunk: StructuredPatch['hunks'][number] | null = null;

  const ensurePatch = (): StructuredPatch => {
    if (current !== null) return current;
    current = { oldFileName: undefined, newFileName: undefined, oldHeader: '', newHeader: '', hunks: [] };
    patches.push(current);
    return current;
  };

  for (const line of lines) {
    if (line.startsWith('diff --git ')) {
      const m = /^diff --git (a\/.+?) (b\/.+)$/.exec(line);
      currentHunk = null;
      current = {
        oldFileName: m?.[1],
        newFileName: m?.[2],
        oldHeader: '',
        newHeader: '',
        isGit: true,
        hunks: [],
      };
      patches.push(current);
      continue;
    }
    if (line.startsWith('--- ')) {
      ensurePatch().oldFileName = line.slice(4).trim();
      currentHunk = null;
      continue;
    }
    if (line.startsWith('+++ ')) {
      ensurePatch().newFileName = line.slice(4).trim();
      currentHunk = null;
      continue;
    }
    const hunkMatch = LOOSE_HUNK_RE.exec(line);
    if (hunkMatch) {
      currentHunk = {
        oldStart: Number.parseInt(hunkMatch[1] ?? '1', 10),
        oldLines: hunkMatch[2] !== undefined ? Number.parseInt(hunkMatch[2], 10) : 1,
        newStart: Number.parseInt(hunkMatch[3] ?? '1', 10),
        newLines: hunkMatch[4] !== undefined ? Number.parseInt(hunkMatch[4], 10) : 1,
        lines: [],
      };
      ensurePatch().hunks.push(currentHunk);
      continue;
    }
    if (
      currentHunk !== null &&
      (line.startsWith('+') || line.startsWith('-') || line.startsWith(' ') || line.startsWith('\\'))
    ) {
      currentHunk.lines.push(line);
    }
  }
  return patches;
}

function safeParsePatch(patchText: string): StructuredPatch[] {
  try {
    return parsePatch(patchText);
  } catch {
    return parsePatchFallback(patchText);
  }
}

function isMetaHeaderLine(line: string): boolean {
  return (
    line.startsWith('diff ') ||
    line.startsWith('index ') ||
    line.startsWith('--- ') ||
    line.startsWith('+++ ') ||
    line.startsWith('new file') ||
    line.startsWith('deleted file') ||
    line.startsWith('rename ') ||
    line.startsWith('copy ') ||
    line.startsWith('similarity ') ||
    line.startsWith('old mode') ||
    line.startsWith('new mode') ||
    line.startsWith('Binary files')
  );
}

function resolvePatchNames(patch: StructuredPatch): { name: string; prevName?: string } {
  const rawOld = patch.oldFileName?.trim();
  const rawNew = patch.newFileName?.trim();
  const oldClean = rawOld && rawOld !== '/dev/null' ? stripGitPrefix(rawOld) : '';
  const newClean = rawNew && rawNew !== '/dev/null' ? stripGitPrefix(rawNew) : '';
  const name = newClean || oldClean || 'patch';
  const prevName = oldClean && oldClean !== name ? oldClean : undefined;
  return prevName !== undefined ? { name, prevName } : { name };
}

function parsePatchRows(hunkIndex: number, hunk: StructuredPatch['hunks'][number]): readonly GitDiffRow[] {
  const rows: GitDiffRow[] = [];
  let oldLn = hunk.oldStart;
  let newLn = hunk.newStart;

  for (let rowIdx = 0; rowIdx < hunk.lines.length; rowIdx += 1) {
    const line = hunk.lines[rowIdx] ?? '';
    if (line.startsWith('\\ No newline')) continue;
    if (line.startsWith('+')) {
      rows.push({
        key: `${hunkIndex}-add-${rowIdx}`,
        kind: 'added',
        marker: '+',
        oldLine: null,
        newLine: newLn++,
        text: line.slice(1),
      });
    } else if (line.startsWith('-')) {
      rows.push({
        key: `${hunkIndex}-rem-${rowIdx}`,
        kind: 'removed',
        marker: '−',
        oldLine: oldLn++,
        newLine: null,
        text: line.slice(1),
      });
    } else {
      const text = line.startsWith(' ') ? line.slice(1) : line;
      rows.push({
        key: `${hunkIndex}-ctx-${rowIdx}`,
        kind: 'context',
        marker: ' ',
        oldLine: oldLn++,
        newLine: newLn++,
        text,
      });
    }
  }
  return rows;
}

function extractHunkContexts(patchesText: string): string[] {
  const contexts: string[] = [];
  const pattern = /^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@(.*)$/gm;
  for (const match of patchesText.matchAll(pattern)) {
    contexts.push((match[1] ?? '').trim());
  }
  return contexts;
}

export const DIFF_RESULT_CACHE_MAX_ENTRIES = 32;

/**
 * Bounded LRU for parse/diff results, keyed by the exact input text (the
 * `Map` hashes the key itself, and full-text keys can never collide).
 * Results are shared by reference — callers treat them as read-only.
 */
function createBoundedResultCache<V>(maxEntries: number): {
  get(key: string): V | undefined;
  set(key: string, value: V): void;
} {
  const map = new Map<string, V>();
  return {
    get(key: string): V | undefined {
      const hit = map.get(key);
      if (hit === undefined) return undefined;
      map.delete(key);
      map.set(key, hit);
      return hit;
    },
    set(key: string, value: V): void {
      if (map.has(key)) map.delete(key);
      while (map.size >= maxEntries) {
        const oldest = map.keys().next().value;
        if (oldest === undefined) break;
        map.delete(oldest);
      }
      map.set(key, value);
    },
  };
}

/** Create the default `DiffEngine` powered by `diff` (`jsdiff`). */
export function createJsDiffEngine(): DiffEngine {
  const uncached: DiffEngine = {
    parseGitPatches(patchesText: string): ParsedPatchFile[] {
      if (patchesText.trim() === '') return [];
      const structured = safeParsePatch(patchesText);
      const hunkContexts = extractHunkContexts(patchesText);
      let contextCursor = 0;
      const files: ParsedPatchFile[] = [];

      for (const filePatch of structured) {
        const names = resolvePatchNames(filePatch);
        const hunks: ParsedHunk[] = [];
        let prevAdditionEnd = 1;

        for (const rawHunk of filePatch.hunks) {
          const index = hunks.length;
          const collapsedBefore = Math.max(0, rawHunk.newStart - prevAdditionEnd);
          const context = hunkContexts[contextCursor] ?? '';
          contextCursor += 1;
          hunks.push({
            index,
            header: formatHunkHeader(rawHunk.oldStart, rawHunk.oldLines, rawHunk.newStart, rawHunk.newLines),
            ...(context !== '' ? { context } : {}),
            deletionStart: rawHunk.oldStart,
            deletionCount: rawHunk.oldLines,
            additionStart: rawHunk.newStart,
            additionCount: rawHunk.newLines,
            collapsedBefore,
            rows: parsePatchRows(index, rawHunk),
          });
          prevAdditionEnd = Math.max(prevAdditionEnd, rawHunk.newStart + Math.max(1, rawHunk.newLines));
        }

        files.push({
          name: names.name,
          ...(names.prevName !== undefined ? { prevName: names.prevName } : {}),
          hunks,
        });
      }
      return files;
    },

    parseUnifiedDiff(unified: string): UnifiedDiffLine[] {
      if (unified.trim() === '') return [];
      const lines = splitLinesNormalized(unified);
      const out: UnifiedDiffLine[] = [];

      for (const line of lines) {
        if (line.startsWith('@@')) break;
        if (isMetaHeaderLine(line)) {
          out.push({ kind: 'meta', text: line });
        }
      }

      const structured = safeParsePatch(unified);
      for (const patch of structured) {
        for (const hunk of patch.hunks) {
          out.push({
            kind: 'hunk',
            text: formatHunkHeader(hunk.oldStart, hunk.oldLines, hunk.newStart, hunk.newLines),
          });
          let oldLn = hunk.oldStart;
          let newLn = hunk.newStart;
          for (const rawLine of hunk.lines) {
            if (rawLine.startsWith('\\ No newline')) {
              out.push({ kind: 'meta', text: rawLine });
            } else if (rawLine.startsWith('+')) {
              out.push({
                kind: 'add',
                text: rawLine.slice(1),
                newLine: newLn > 0 ? newLn++ : undefined,
              });
            } else if (rawLine.startsWith('-')) {
              out.push({
                kind: 'remove',
                text: rawLine.slice(1),
                oldLine: oldLn > 0 ? oldLn++ : undefined,
              });
            } else {
              out.push({
                kind: 'context',
                text: rawLine.startsWith(' ') ? rawLine.slice(1) : rawLine,
                oldLine: oldLn > 0 ? oldLn++ : undefined,
                newLine: newLn > 0 ? newLn++ : undefined,
              });
            }
          }
        }
      }
      return out;
    },

    computeLineDiff(oldText: string, newText: string, startLine = 1): UnifiedDiffLine[] {
      const oldLines = splitLinesNormalized(oldText);
      const newLines = splitLinesNormalized(newText);

      if (oldLines.length === 0 && newLines.length === 0) return [];
      if (oldLines.length === 0) {
        return newLines.map((text, idx) => ({ kind: 'add', text, newLine: startLine + idx }));
      }
      if (newLines.length === 0) {
        return oldLines.map((text, idx) => ({ kind: 'remove', text, oldLine: startLine + idx }));
      }

      const changes = jsdiffLines(oldLines.join('\n'), newLines.join('\n'), {
        ignoreNewlineAtEof: true,
      });

      const out: UnifiedDiffLine[] = [];
      let oldLn = startLine;
      let newLn = startLine;

      for (const change of changes) {
        const chunkLines = splitChangeValueLines(change.value);
        if (change.added) {
          for (const text of chunkLines) {
            out.push({ kind: 'add', text, newLine: newLn++ });
          }
        } else if (change.removed) {
          for (const text of chunkLines) {
            out.push({ kind: 'remove', text, oldLine: oldLn++ });
          }
        } else {
          for (const text of chunkLines) {
            out.push({ kind: 'context', text, oldLine: oldLn++, newLine: newLn++ });
          }
        }
      }
      return out;
    },

    changedSpanBetween(a: string, b: string): TextSpanChange | null {
      if (a === b || a.length === 0 || b.length === 0) return null;
      let prefix = 0;
      const minLen = Math.min(a.length, b.length);
      while (prefix < minLen && a[prefix] === b[prefix]) prefix += 1;

      let suffix = 0;
      while (suffix < minLen - prefix && a[a.length - 1 - suffix] === b[b.length - 1 - suffix]) {
        suffix += 1;
      }

      const aEnd = a.length - suffix;
      const bEnd = b.length - suffix;
      if (prefix === 0 && suffix === 0) return null;
      if (prefix >= aEnd && prefix >= bEnd) return null;
      return { aStart: prefix, aEnd, bStart: prefix, bEnd };
    },
  };

  // Parsing/diffing identical patch text repeatedly (every re-render,
  // pane switch, or git-panel refresh) is pure waste; memoize the three
  // text-keyed results in bounded LRUs. `changedSpanBetween` is a cheap
  // linear scan and stays uncached.
  const patchCache = createBoundedResultCache<ParsedPatchFile[]>(DIFF_RESULT_CACHE_MAX_ENTRIES);
  const unifiedCache = createBoundedResultCache<UnifiedDiffLine[]>(DIFF_RESULT_CACHE_MAX_ENTRIES);
  const lineDiffCache = createBoundedResultCache<UnifiedDiffLine[]>(DIFF_RESULT_CACHE_MAX_ENTRIES);

  return {
    parseGitPatches(patchesText: string): ParsedPatchFile[] {
      const hit = patchCache.get(patchesText);
      if (hit !== undefined) return hit;
      const result = uncached.parseGitPatches(patchesText);
      patchCache.set(patchesText, result);
      return result;
    },
    parseUnifiedDiff(unified: string): UnifiedDiffLine[] {
      const hit = unifiedCache.get(unified);
      if (hit !== undefined) return hit;
      const result = uncached.parseUnifiedDiff(unified);
      unifiedCache.set(unified, result);
      return result;
    },
    computeLineDiff(oldText: string, newText: string, startLine = 1): UnifiedDiffLine[] {
      const key = `${startLine}\u0000${oldText}\u0000${newText}`;
      const hit = lineDiffCache.get(key);
      if (hit !== undefined) return hit;
      const result = uncached.computeLineDiff(oldText, newText, startLine);
      lineDiffCache.set(key, result);
      return result;
    },
    changedSpanBetween(a: string, b: string): TextSpanChange | null {
      return uncached.changedSpanBetween(a, b);
    },
  };
}

export const diffEngine: DiffEngine = createJsDiffEngine();

export function buildExpandedRows(input: {
  readonly direction: 'above' | 'below';
  readonly count: number;
  readonly hunk: ParsedHunk;
  readonly oldLines: readonly string[];
  readonly newLines: readonly string[];
  readonly minOldLine?: number | undefined;
  readonly maxNewLine?: number | undefined;
}): readonly GitDiffRow[] {
  const { direction, count, hunk, oldLines, newLines } = input;
  if (count <= 0) return [];
  const rows: GitDiffRow[] = [];
  if (direction === 'above') {
    const floorOld = Math.max(1, input.minOldLine ?? 1);
    const lastOld = hunk.deletionStart - 1;
    if (lastOld < floorOld) return [];
    const firstOld = Math.max(floorOld, hunk.deletionStart - count);
    for (let oldLine = firstOld; oldLine <= lastOld; oldLine += 1) {
      const newLine = hunk.additionStart - (hunk.deletionStart - oldLine);
      rows.push({
        key: `above-${hunk.index}-${oldLine}`,
        kind: 'context',
        marker: ' ',
        oldLine,
        newLine: newLine >= 1 ? newLine : null,
        text: oldLines[oldLine - 1] ?? '',
      });
    }
    return rows;
  }

  const firstNew = hunk.additionStart + hunk.additionCount;
  const ceilingNew = Math.min(newLines.length, input.maxNewLine ?? newLines.length);
  if (firstNew > ceilingNew) return [];
  const lastNew = Math.min(ceilingNew, firstNew + count - 1);
  for (let newLine = firstNew; newLine <= lastNew; newLine += 1) {
    const oldLine = hunk.deletionStart + hunk.deletionCount + (newLine - firstNew);
    rows.push({
      key: `below-${hunk.index}-${newLine}`,
      kind: 'context',
      marker: ' ',
      oldLine: oldLine <= oldLines.length ? oldLine : null,
      newLine,
      text: newLines[newLine - 1] ?? '',
    });
  }
  return rows;
}

/** Pair removed/added blocks side-by-side for Split view. */
export function buildSplitPairs(rows: readonly GitDiffRow[]): SplitDiffPair[] {
  const pairs: SplitDiffPair[] = [];
  let idx = 0;
  while (idx < rows.length) {
    const row = rows[idx];
    if (row === undefined) break;
    if (row.kind === 'context') {
      pairs.push({ key: `split-${row.key}`, left: row, right: row });
      idx += 1;
      continue;
    }

    const removed: GitDiffRow[] = [];
    const added: GitDiffRow[] = [];
    while (idx < rows.length && rows[idx]?.kind === 'removed') {
      removed.push(rows[idx] as GitDiffRow);
      idx += 1;
    }
    while (idx < rows.length && rows[idx]?.kind === 'added') {
      added.push(rows[idx] as GitDiffRow);
      idx += 1;
    }
    const maxLen = Math.max(removed.length, added.length);
    for (let offset = 0; offset < maxLen; offset += 1) {
      const left = removed[offset] ?? null;
      const right = added[offset] ?? null;
      pairs.push({
        key: `split-${left?.key ?? 'empty'}-${right?.key ?? 'empty'}`,
        left,
        right,
      });
    }
  }
  return pairs;
}
