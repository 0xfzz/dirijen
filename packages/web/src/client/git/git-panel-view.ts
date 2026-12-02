/** Pure display helpers for the Git Changes panel. */
import type { GitPanelCommit, GitPanelFileRow, GitPanelPatchFragment } from '../../shared/git-types.ts';

export interface GitPanelSummary {
  files: number;
  additions: number;
  deletions: number;
  binary: number;
  hidden: number;
}

export function gitPanelSummary(files: readonly GitPanelFileRow[]): GitPanelSummary {
  let additions = 0;
  let deletions = 0;
  let binary = 0;
  let hidden = 0;
  for (const file of files) {
    additions += file.additions;
    deletions += file.deletions;
    if (file.binary) binary += 1;
    if (file.hiddenBy !== undefined) hidden += 1;
  }
  return { files: files.length, additions, deletions, binary, hidden };
}

export type GitPanelFileTone =
  | 'added'
  | 'deleted'
  | 'modified'
  | 'renamed'
  | 'conflict'
  | 'hidden'
  | 'binary'
  | 'untracked';

export interface GitPanelFileBadge {
  readonly mark: string;
  readonly tone: GitPanelFileTone;
  readonly label: string;
}

export type GitToneBadgeVariant =
  | 'success-subtle'
  | 'destructive-subtle'
  | 'info-subtle'
  | 'warning-subtle'
  | 'secondary';

const BADGE_VARIANT_BY_TONE: Readonly<Record<GitPanelFileTone, GitToneBadgeVariant>> = {
  added: 'success-subtle',
  untracked: 'success-subtle',
  deleted: 'destructive-subtle',
  conflict: 'destructive-subtle',
  renamed: 'info-subtle',
  hidden: 'warning-subtle',
  modified: 'secondary',
  binary: 'secondary',
};

export function gitToneBadgeVariant(tone: GitPanelFileTone): GitToneBadgeVariant {
  return BADGE_VARIANT_BY_TONE[tone];
}

export function gitPanelFileBadge(file: GitPanelFileRow): GitPanelFileBadge {
  if (file.hiddenBy !== undefined) return { mark: 'H', tone: 'hidden', label: 'Hidden' };
  if (file.untracked) return { mark: '?', tone: 'untracked', label: 'Untracked' };
  if (file.binary) return { mark: 'B', tone: 'binary', label: 'Binary' };
  switch (file.status) {
    case 'A':
      return { mark: 'A', tone: 'added', label: 'Added' };
    case 'D':
      return { mark: 'D', tone: 'deleted', label: 'Deleted' };
    case 'R':
      return { mark: 'R', tone: 'renamed', label: 'Renamed' };
    case 'C':
      return { mark: 'C', tone: 'renamed', label: 'Copied' };
    case 'U':
      return { mark: '!', tone: 'conflict', label: 'Conflict' };
    case 'M':
      return { mark: 'M', tone: 'modified', label: 'Modified' };
    default:
      return { mark: file.status.slice(0, 1) || '?', tone: 'modified', label: file.status };
  }
}

export function gitPanelPatchNote(fragment: GitPanelPatchFragment): string {
  if (fragment.state === 'binary') return 'This file is binary, so its lines are not shown.';
  if (fragment.state === 'vetoed') return 'This file is hidden by workspace settings.';
  if (fragment.state === 'over-cap') return 'Only the beginning of this large diff is shown.';
  if (fragment.state === 'empty') return 'This file has no line diff to display.';
  if (fragment.state === 'error') return fragment.reason || 'This file’s changes could not be read.';
  if (fragment.state === 'ok') return '';
  return 'This file’s changes are unavailable.';
}

export interface GitPanelFileGroup {
  readonly directory: string;
  readonly files: readonly GitPanelFileRow[];
}

export function groupGitPanelFiles(files: readonly GitPanelFileRow[]): readonly GitPanelFileGroup[] {
  const groups = new Map<string, GitPanelFileRow[]>();
  for (const file of files) {
    const slash = file.path.lastIndexOf('/');
    const directory = slash === -1 ? '' : file.path.slice(0, slash);
    const bucket = groups.get(directory) ?? [];
    bucket.push(file);
    groups.set(directory, bucket);
  }
  return [...groups].map(([directory, bucket]) => ({ directory, files: bucket }));
}

export function gitFileName(path: string): string {
  const slash = path.lastIndexOf('/');
  return slash === -1 ? path : path.slice(slash + 1);
}

export function gitShortPath(path: string): string {
  const segs = path.split('/');
  return segs.length <= 2 ? path : segs.slice(-2).join('/');
}

export function commitDateLabel(date: string): string {
  return date.slice(0, 10);
}

export function gitCommitMeta(commit: GitPanelCommit): string {
  return `${commit.author} · ${commitDateLabel(commit.date)}`;
}
