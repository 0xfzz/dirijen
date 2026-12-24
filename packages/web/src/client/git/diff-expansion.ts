/**
 * Pure diff-section expansion math for `git/use-diff-expansion.ts`.
 *
 * Each hunk section gets expanded context rows above/below, bounded so adjacent
 * hunks never reveal overlapping source lines, plus its split-view pairing and
 * changed-span word highlights.
 */
import type { GitPanelViewMode } from '@dirijen/web-sdk';
import {
  buildExpandedRows,
  buildSplitPairs,
  changedSpanBetween,
  type GitDiffRow,
  type ParsedHunk,
  type ParsedPatchFile,
  type SplitDiffPair,
} from './patch-parser.ts';

export interface ExpansionState {
  [hunkIndex: number]: { above?: number; below?: number } | undefined;
}

export interface FullFile {
  readonly path: string;
  readonly oldLines: readonly string[];
  readonly newLines: readonly string[];
}

export interface DiffSection {
  readonly hunk: ParsedHunk;
  readonly prevHunkIndex: number | null;
  readonly isFirst: boolean;
  readonly isLast: boolean;
  readonly above: readonly GitDiffRow[];
  readonly below: readonly GitDiffRow[];
  readonly remainingBefore: number;
  readonly remainingAfter: number | null;
  readonly allRows: readonly GitDiffRow[];
  readonly splitPairs: readonly SplitDiffPair[];
}

/** Compute the visible sections for a parsed patch under the current expansions. */
export function computeDiffSections(
  patch: ParsedPatchFile | undefined,
  expanded: ExpansionState,
  effectiveView: GitPanelViewMode,
  full: FullFile | null,
): DiffSection[] {
  if (patch === undefined) return [];
  const hunks = patch.hunks;
  return hunks.map((hunk, idx) => {
    const prevHunk = idx > 0 ? hunks[idx - 1] : undefined;
    const nextHunk = idx + 1 < hunks.length ? hunks[idx + 1] : undefined;

    const prevOldEnd =
      prevHunk === undefined
        ? 0
        : prevHunk.deletionCount === 0
          ? prevHunk.deletionStart
          : prevHunk.deletionStart + prevHunk.deletionCount - 1;
    const prevBelowRequested = prevHunk !== undefined ? (expanded[prevHunk.index]?.below ?? 0) : 0;
    const prevBelowActual = prevHunk !== undefined ? Math.min(prevBelowRequested, hunk.collapsedBefore) : 0;
    const minOldLine = prevOldEnd + prevBelowActual + 1;

    const aboveRequested = Math.min(expanded[hunk.index]?.above ?? 0, hunk.collapsedBefore - prevBelowActual);
    const belowRequested = expanded[hunk.index]?.below ?? 0;

    const gapAfter = nextHunk?.collapsedBefore ?? 0;
    const belowActual = nextHunk !== undefined ? Math.min(belowRequested, gapAfter) : belowRequested;
    const nextAboveActual =
      nextHunk !== undefined ? Math.min(expanded[nextHunk.index]?.above ?? 0, gapAfter - belowActual) : 0;
    const maxNewLine =
      nextHunk !== undefined ? Math.max(0, nextHunk.additionStart - 1 - nextAboveActual) : undefined;

    const above =
      aboveRequested > 0 && full !== null
        ? buildExpandedRows({
            direction: 'above',
            count: aboveRequested,
            hunk,
            oldLines: full.oldLines,
            newLines: full.newLines,
            minOldLine,
          })
        : [];
    const below =
      belowActual > 0 && full !== null
        ? buildExpandedRows({
            direction: 'below',
            count: belowActual,
            hunk,
            oldLines: full.oldLines,
            newLines: full.newLines,
            ...(maxNewLine !== undefined ? { maxNewLine } : {}),
          })
        : [];

    const remainingBefore = Math.max(0, hunk.collapsedBefore - prevBelowActual - aboveRequested);
    const lastNewLine = hunk.additionStart + hunk.additionCount - 1;
    const remainingAfter =
      nextHunk !== undefined
        ? Math.max(0, gapAfter - belowActual - nextAboveActual)
        : full !== null
          ? Math.max(0, full.newLines.length - lastNewLine - belowActual)
          : null;

    const allRows = [...above, ...hunk.rows, ...below];
    return {
      hunk,
      prevHunkIndex: prevHunk?.index ?? null,
      isFirst: idx === 0,
      isLast: idx === hunks.length - 1,
      above,
      below,
      remainingBefore,
      remainingAfter,
      allRows,
      splitPairs: effectiveView === 'split' ? buildSplitPairs(allRows) : [],
    };
  });
}

/** Changed-span highlight ranges for paired removed/added rows across sections. */
export function wordHighlightSpans(
  sections: readonly DiffSection[],
): Map<string, { start: number; end: number }> {
  const map = new Map<string, { start: number; end: number }>();
  for (const section of sections) {
    const pairs = buildSplitPairs(section.allRows);
    for (const pair of pairs) {
      if (pair.left?.kind === 'removed' && pair.right?.kind === 'added') {
        const span = changedSpanBetween(pair.left.text, pair.right.text);
        if (span !== null) {
          map.set(pair.left.key, { start: span.aStart, end: span.aEnd });
          map.set(pair.right.key, { start: span.bStart, end: span.bEnd });
        }
      }
    }
  }
  return map;
}
