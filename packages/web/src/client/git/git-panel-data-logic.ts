/**
 * Pure git-panel data selection/merge rules for `git/use-git-panel-data.ts`.
 *
 * Extracted so patch-priority ordering, response merge, commit selection, and
 * the empty-worktree auto-switch decision can be modeled without React effects
 * or transport.
 */
import type {
  GitPanelCommit,
  GitPanelFileRow,
  GitPanelMode,
  GitPanelPatchesOutcome,
  GitPanelPatchFragment,
  GitPanelScope,
} from '@dirijen/web-sdk';
import type { ParsedPatchFile } from './patch-parser.ts';

/** Initial batched patch request cap; files beyond it fetch on demand. */
export const MAX_INITIAL_PATCH_FILES = 40;

/** Files eligible for a text patch (not binary, not hidden by workspace settings). */
export function patchablePaths(files: readonly GitPanelFileRow[]): string[] {
  return files.filter((f) => !f.binary && !f.hiddenBy).map((f) => f.path);
}

/** Eligible patch paths with the selected file first, capped to the initial batch. */
export function prioritizedPatchPaths(
  files: readonly GitPanelFileRow[],
  selectedPath: string | null,
  limit = MAX_INITIAL_PATCH_FILES,
): string[] {
  const patchable = patchablePaths(files);
  const prioritized =
    selectedPath !== null && patchable.includes(selectedPath)
      ? [selectedPath, ...patchable.filter((p) => p !== selectedPath)]
      : patchable;
  return prioritized.slice(0, limit);
}

/** Status message precedence: patch failure wins, then omitted-file note. */
export function patchMessageFor(
  patchRes: { readonly state: 'ok' } | { readonly state: 'error'; readonly message: string } | null,
  omittedFiles: number,
): string | null {
  if (patchRes?.state === 'error') return patchRes.message;
  if (omittedFiles > 0) return `${omittedFiles} more files omitted`;
  return null;
}

/** Parsed patches indexed by current and previous file names. */
export function indexParsedPatches(parsedPatches: readonly ParsedPatchFile[]): Map<string, ParsedPatchFile> {
  const map = new Map<string, ParsedPatchFile>();
  for (const p of parsedPatches) {
    map.set(p.name, p);
    if (p.prevName !== undefined) map.set(p.prevName, p);
  }
  return map;
}

export function indexFragments(
  fragments: readonly GitPanelPatchFragment[],
): Map<string, GitPanelPatchFragment> {
  return new Map(fragments.map((f) => [f.path, f]));
}

/** Case-insensitive path filter; blank query keeps every file. */
export function filterGitFiles(
  files: readonly GitPanelFileRow[],
  fileFilter: string,
): readonly GitPanelFileRow[] {
  const q = fileFilter.trim().toLowerCase();
  if (q === '') return files;
  return files.filter((f) => f.path.toLowerCase().includes(q));
}

/** Scope for the current mode; commit mode without a selected sha has no scope yet. */
export function gitPanelScope(
  sessionId: string | undefined,
  mode: GitPanelMode,
  commitSha: string | null,
): GitPanelScope | null {
  if (sessionId === undefined) return null;
  if (mode === 'uncommitted') return { sessionId, mode: 'uncommitted' };
  if (commitSha === null) return null;
  return { sessionId, mode: 'commit', commit: commitSha };
}

/** First commit sha to adopt when entering/refreshing Past Commits, or null to keep current. */
export function nextCommitSha(commits: readonly GitPanelCommit[], commitSha: string | null): string | null {
  if (commitSha === null || !commits.some((c) => c.sha === commitSha)) {
    return commits[0]?.sha ?? null;
  }
  return null;
}

/** Auto-switch from an empty uncommitted view to Past Commits when commits exist. */
export function shouldAutoSwitchToCommit(input: {
  readonly mode: GitPanelMode;
  readonly filesCount: number;
  readonly commitsCount: number;
  readonly message: string | null;
  readonly snapshotLoading: boolean;
  readonly historyLoading: boolean;
}): boolean {
  if (input.snapshotLoading || input.historyLoading) return false;
  return (
    input.mode === 'uncommitted' && input.filesCount === 0 && input.commitsCount > 0 && input.message === null
  );
}

/** Merge an on-demand patch response into the snapshot (ok or error). */
export function mergeOnDemandPatch(
  prev: { readonly patches: string; readonly fragments: readonly GitPanelPatchFragment[] },
  targetPath: string,
  res: GitPanelPatchesOutcome,
): { readonly patches: string; readonly fragments: readonly GitPanelPatchFragment[] } {
  if (res.state === 'ok') {
    return {
      patches:
        res.patches === ''
          ? prev.patches
          : prev.patches === ''
            ? res.patches
            : `${prev.patches}\n${res.patches}`,
      fragments: [...prev.fragments.filter((f) => f.path !== targetPath), ...res.fragments],
    };
  }
  return {
    patches: prev.patches,
    fragments: [
      ...prev.fragments.filter((f) => f.path !== targetPath),
      { path: targetPath, state: 'error', reason: res.message },
    ],
  };
}

/** Active commit row for commit mode; null/undefined falls back to the first commit. */
export function activeCommitFor(
  mode: GitPanelMode,
  commits: readonly GitPanelCommit[],
  commitSha: string | null,
): GitPanelCommit | undefined {
  return mode === 'commit' ? (commits.find((c) => c.sha === commitSha) ?? commits[0]) : undefined;
}
