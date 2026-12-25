/**
 * Pure parsers and text-capping helpers for the web Changes panel git reads.
 */

import { type GitPanelCommit, type GitPanelFileRow, isCommitSha, isRepoPath } from '@dirijen/web-sdk';

export const HISTORY_LIMIT = 40;

function utf8ByteLength(text: string): number {
  return Buffer.byteLength(text, 'utf8');
}

export function parseHistoryZ(output: string): GitPanelCommit[] {
  const fields = output.split('\0');
  const commits: GitPanelCommit[] = [];
  for (let index = 0; index + 4 < fields.length; index += 5) {
    const sha = fields[index] ?? '';
    const shortSha = fields[index + 1] ?? '';
    const date = fields[index + 2] ?? '';
    const author = fields[index + 3] ?? '';
    const subject = fields[index + 4] ?? '';
    if (!isCommitSha(sha) || !isCommitSha(shortSha) || subject === '') continue;
    commits.push({ sha, shortSha, date, author, subject });
  }
  return commits.slice(0, HISTORY_LIMIT);
}

export interface PorcelainEntry {
  readonly path: string;
  readonly oldPath?: string | undefined;
  readonly status: string;
  readonly staged: boolean;
  readonly worktree: boolean;
  readonly untracked: boolean;
}

function statusCode(xy: string): string {
  if (xy.includes('R')) return 'R';
  if (xy.includes('C')) return 'C';
  if (xy.includes('D')) return 'D';
  if (xy.includes('A')) return 'A';
  if (xy.includes('U')) return 'U';
  return 'M';
}

export function parsePorcelainV2(output: string): PorcelainEntry[] {
  const parts = output.split('\0');
  const entries: PorcelainEntry[] = [];
  let index = 0;
  while (index < parts.length) {
    const head = parts[index];
    if (head === undefined || head === '') {
      index += 1;
      continue;
    }
    if (head.startsWith('? ')) {
      const path = head.slice(2);
      if (isRepoPath(path)) {
        entries.push({ path, status: 'A', staged: false, worktree: true, untracked: true });
      }
      index += 1;
      continue;
    }
    const kind = head[0];
    if ((kind !== '1' && kind !== '2') || head.length < 4) {
      index += 1;
      continue;
    }
    const xy = head.slice(2, 4);
    const fields = head.split(' ');
    const path = fields.slice(kind === '2' ? 9 : 8).join(' ');
    if (!isRepoPath(path)) {
      index += 1;
      continue;
    }
    const oldPath = kind === '2' ? parts[index + 1] : undefined;
    entries.push({
      path,
      ...(oldPath !== undefined && isRepoPath(oldPath) ? { oldPath } : {}),
      status: statusCode(xy),
      staged: xy[0] !== '.' && xy[0] !== undefined,
      worktree: xy[1] !== '.' && xy[1] !== undefined,
      untracked: false,
    });
    index += kind === '2' && oldPath !== undefined ? 2 : 1;
  }
  return entries;
}

export interface Numstat {
  readonly additions: number;
  readonly deletions: number;
  readonly binary: boolean;
}

export function parseNumstatZ(output: string): Map<string, Numstat> {
  const counts = new Map<string, Numstat>();
  let pending: { added: string; deleted: string; paths: string[] } | undefined;
  const finish = (): void => {
    if (pending === undefined) return;
    const { added, deleted, paths } = pending;
    const binary = added.trim() === '-' || deleted.trim() === '-';
    const stat: Numstat = {
      additions: binary ? 0 : Number.parseInt(added, 10) || 0,
      deletions: binary ? 0 : Number.parseInt(deleted, 10) || 0,
      binary,
    };
    for (const path of paths) {
      if (isRepoPath(path)) counts.set(path, stat);
    }
    pending = undefined;
  };

  for (const part of output.split('\0')) {
    if (part === '') {
      finish();
      continue;
    }
    if (part.includes('\t')) {
      finish();
      const fields = part.split('\t');
      const path = fields.slice(2).join('\t');
      pending = {
        added: fields[0] ?? '',
        deleted: fields[1] ?? '',
        paths: path === '' ? [] : [path],
      };
    } else if (pending !== undefined) {
      pending.paths.push(part);
    }
  }
  finish();
  return counts;
}

export interface NameStatusEntry {
  readonly path: string;
  readonly oldPath?: string | undefined;
  readonly status: string;
}

export function parseNameStatusZ(output: string): NameStatusEntry[] {
  const parts = output.split('\0');
  const entries: NameStatusEntry[] = [];
  let index = 0;
  while (index < parts.length) {
    const token = parts[index] ?? '';
    if (token === '') {
      index += 1;
      continue;
    }
    if (!/^[A-Z][0-9]*$/.test(token)) {
      index += 1;
      continue;
    }
    const status = token[0] ?? 'M';
    if (status === 'R' || status === 'C') {
      const oldPath = parts[index + 1];
      const path = parts[index + 2];
      if (path !== undefined && isRepoPath(path)) {
        entries.push({
          path,
          ...(oldPath !== undefined && isRepoPath(oldPath) ? { oldPath } : {}),
          status,
        });
      }
      index += 3;
      continue;
    }
    const path = parts[index + 1];
    if (path !== undefined && isRepoPath(path)) entries.push({ path, status });
    index += 2;
  }
  return entries;
}

export function withCounts(
  entry: PorcelainEntry | NameStatusEntry,
  counts: Map<string, Numstat>,
): GitPanelFileRow {
  const count = counts.get(entry.path);
  return {
    path: entry.path,
    ...('oldPath' in entry && entry.oldPath !== undefined ? { oldPath: entry.oldPath } : {}),
    status: entry.status,
    additions: count?.additions ?? 0,
    deletions: count?.deletions ?? 0,
    binary: count?.binary ?? false,
    untracked: 'untracked' in entry ? entry.untracked : false,
  };
}

export function capPatch(
  text: string,
  maxBytes: number,
): { state: 'ok' | 'over-cap'; text: string; omittedBytes: number } {
  const bytes = utf8ByteLength(text);
  if (bytes <= maxBytes) return { state: 'ok', text, omittedBytes: 0 };
  let lo = 0;
  let hi = Math.min(text.length, maxBytes);
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (utf8ByteLength(text.slice(0, mid)) <= maxBytes) lo = mid;
    else hi = mid - 1;
  }
  const kept = text.slice(0, lo);
  return {
    state: 'over-cap',
    text: kept,
    omittedBytes: bytes - utf8ByteLength(kept),
  };
}

export interface ParsedBranchHeaders {
  readonly branch: string | null;
  readonly detached: boolean;
  readonly unborn: boolean;
  readonly headShortSha?: string | undefined;
  readonly upstream?: string | undefined;
  readonly ahead?: number | undefined;
  readonly behind?: number | undefined;
}

export function parsePorcelainBranchHeadersZ(output: string): ParsedBranchHeaders {
  let branch: string | null = null;
  let detached = false;
  let unborn = false;
  let headShortSha: string | undefined;
  let upstream: string | undefined;
  let ahead: number | undefined;
  let behind: number | undefined;

  for (const record of output.split('\0')) {
    if (!record.startsWith('# ')) continue;
    if (record.startsWith('# branch.oid ')) {
      const oid = record.slice('# branch.oid '.length).trim();
      if (oid === '(initial)') {
        unborn = true;
      } else if (isCommitSha(oid)) {
        headShortSha = oid.slice(0, 7);
      }
    } else if (record.startsWith('# branch.head ')) {
      const head = record.slice('# branch.head '.length).trim();
      if (head === '(detached)') {
        detached = true;
        branch = null;
      } else if (head !== '') {
        branch = head;
      }
    } else if (record.startsWith('# branch.upstream ')) {
      const up = record.slice('# branch.upstream '.length).trim();
      if (up !== '') upstream = up;
    } else if (record.startsWith('# branch.ab ')) {
      const match = /^\+(\d+)\s+-(\d+)$/.exec(record.slice('# branch.ab '.length).trim());
      if (match) {
        ahead = Number(match[1]);
        behind = Number(match[2]);
      }
    }
  }

  return {
    branch,
    detached,
    unborn,
    ...(headShortSha !== undefined ? { headShortSha } : {}),
    ...(upstream !== undefined ? { upstream } : {}),
    ...(ahead !== undefined ? { ahead } : {}),
    ...(behind !== undefined ? { behind } : {}),
  };
}
