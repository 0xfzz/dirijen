import type { FileKind } from './file-kind.ts';

export interface SessionDirEntry {
  name: string;
  path: string;
  kind: 'directory' | 'file' | 'symlink' | 'other';
  fileKind?: FileKind | undefined;
  size?: number | undefined;
  mtimeMs?: number | undefined;
}

export interface SessionFilesListData {
  kind: 'directory';
  path: string;
  entries: SessionDirEntry[];
  truncated: boolean;
  total: number;
}

export interface SessionFilesTextData {
  kind: 'text';
  path: string;
  fileKind: FileKind;
  text: string;
  size: number;
  mtimeMs: number;
  truncated: boolean;
  binary: boolean;
}

export interface SessionFilesSearchData {
  kind: 'search';
  query: string;
  matches: Array<{ path: string; name: string }>;
  truncated: boolean;
}

export type GitPanelMode = 'uncommitted' | 'commit';
export type GitPanelSide = 'old' | 'new';
export type GitPanelViewMode = 'unified' | 'split';

export interface GitPanelScope {
  readonly sessionId: string;
  readonly mode: GitPanelMode;
  readonly commit?: string | undefined;
}

export interface GitPanelCommit {
  readonly sha: string;
  readonly shortSha: string;
  readonly subject: string;
  readonly author: string;
  readonly date: string;
}

export type GitPanelHistoryOutcome =
  | { readonly state: 'ok'; readonly commits: readonly GitPanelCommit[] }
  | { readonly state: 'error'; readonly code: string; readonly message: string };

export interface GitPanelFileRow {
  readonly path: string;
  readonly oldPath?: string | undefined;
  readonly status: string;
  readonly additions: number;
  readonly deletions: number;
  readonly binary: boolean;
  readonly untracked: boolean;
  readonly hiddenBy?: string | undefined;
}

export type GitPanelStatusOutcome =
  | { readonly state: 'ok'; readonly files: readonly GitPanelFileRow[]; readonly omittedFiles: number }
  | { readonly state: 'error'; readonly code: string; readonly message: string };

export type GitPanelPatchOutcome =
  | { readonly state: 'ok'; readonly patch: string }
  | { readonly state: 'empty' }
  | { readonly state: 'binary' }
  | { readonly state: 'vetoed'; readonly reason: string }
  | { readonly state: 'over-cap'; readonly patch: string; readonly omittedBytes: number }
  | { readonly state: 'error'; readonly code: string; readonly message: string };

export interface GitPanelPatchFragment {
  readonly path: string;
  readonly state: GitPanelPatchOutcome['state'];
  readonly patch?: string | undefined;
  readonly reason?: string | undefined;
  readonly omittedBytes?: number | undefined;
}

export type GitPanelPatchesOutcome =
  | { readonly state: 'ok'; readonly patches: string; readonly fragments: readonly GitPanelPatchFragment[] }
  | { readonly state: 'error'; readonly code: string; readonly message: string };

export type GitPanelBlobOutcome =
  | { readonly state: 'ok'; readonly text: string; readonly truncated: boolean }
  | { readonly state: 'vetoed'; readonly reason: string }
  | { readonly state: 'error'; readonly code: string; readonly message: string };

/** Detailed working-directory and git branch summary for a session's `cwd`. */
export interface SessionGitContext {
  readonly cwd: string;
  readonly isGitRepo: boolean;
  readonly repoRoot?: string | undefined;
  readonly relativeSubdir?: string | undefined;
  readonly branch?: string | null | undefined;
  readonly detached?: boolean | undefined;
  readonly unborn?: boolean | undefined;
  readonly headShortSha?: string | undefined;
  readonly upstream?: string | undefined;
  readonly ahead?: number | undefined;
  readonly behind?: number | undefined;
  readonly changedCount?: number | undefined;
  readonly isLinkedWorktree?: boolean | undefined;
}

/** Repo-relative path check: rejects traversal, NULs, backslashes, and absolute paths. */
export function isRepoPath(path: string): boolean {
  return (
    path.length > 0 &&
    path !== '.' &&
    !path.includes('\0') &&
    !path.includes('\\') &&
    !path.startsWith('/') &&
    !/^[A-Za-z]:/.test(path) &&
    !path.split('/').some((part) => part === '' || part === '..' || part === '.')
  );
}

const COMMIT_SHA_RE = /^[0-9a-f]{7,64}$/i;

export function isCommitSha(value: string): boolean {
  return COMMIT_SHA_RE.test(value);
}
