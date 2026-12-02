/**
 * Git patch facade backed by the shared `DiffEngine` adapter (`src/client/lib/engines/diff.ts`).
 */

import {
  buildExpandedRows,
  buildSplitPairs,
  type DiffRowKind,
  diffEngine,
  type GitDiffRow,
  type ParsedHunk,
  type ParsedPatchFile,
  type SplitDiffPair,
  type TextSpanChange,
} from '../lib/engines/diff.ts';

export type { DiffRowKind, GitDiffRow, ParsedHunk, ParsedPatchFile, SplitDiffPair, TextSpanChange };
export { buildExpandedRows, buildSplitPairs };

export function parseGitPatches(patchesText: string): ParsedPatchFile[] {
  return diffEngine.parseGitPatches(patchesText);
}

/** Compute common prefix/suffix range to highlight the changed span between paired lines. */
export function changedSpanBetween(a: string, b: string): TextSpanChange | null {
  return diffEngine.changedSpanBetween(a, b);
}
