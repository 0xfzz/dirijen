/**
 * Read-only git blob content queries for the web Changes panel.
 */

import { type FileSystem, nodeFileSystem } from '@dirijen/platform/fs';
import type { GitPanelBlobOutcome, GitPanelScope, GitPanelSide } from '@dirijen/web-sdk';
import { readBoundedFile } from '../files/fs-safety.ts';
import {
  commitRevision,
  GIT_PANEL_MAX_BLOB_BYTES,
  GIT_PANEL_SAFETY_ARGS,
  GLOBAL_SAFETY_ARGS,
  resolveContained,
  revisionArgs,
  runGit,
} from './git-panel-exec.ts';
import { capPatch } from './git-panel-parsers.ts';
import { defaultGitRunner, type GitRunner } from './git-runner.ts';

const utf8Decoder = new TextDecoder('utf-8');

export async function readGitBlobUncached(
  root: string,
  side: GitPanelSide,
  path: string,
  scope: GitPanelScope,
  runner: GitRunner = defaultGitRunner,
  fs: FileSystem = nodeFileSystem,
): Promise<GitPanelBlobOutcome> {
  const commit = commitRevision(scope);
  if (scope.mode === 'commit' && commit === undefined) {
    return { state: 'error', code: 'invalid_commit', message: 'a valid commit is required' };
  }
  const contained = await resolveContained(root, path, fs);
  if (contained === undefined) {
    return { state: 'error', code: 'unsafe-path', message: 'path is outside the session root' };
  }

  if (side === 'new' && scope.mode === 'uncommitted') {
    const read = await readBoundedFile(contained, GIT_PANEL_MAX_BLOB_BYTES, { probeOverflow: true }, fs);
    if (!read.ok) {
      return read.code === 'symlink'
        ? { state: 'error', code: 'unsafe-path', message: read.message }
        : { state: 'error', code: 'unreadable', message: 'blob could not be read' };
    }
    return {
      state: 'ok',
      text: utf8Decoder.decode(read.buffer.subarray(0, GIT_PANEL_MAX_BLOB_BYTES)),
      truncated: read.size > GIT_PANEL_MAX_BLOB_BYTES,
    };
  }

  let rev: string;
  if (commit !== undefined && scope.mode === 'commit') {
    rev = side === 'old' ? `${commit}^` : commit;
  } else {
    rev = side === 'old' ? 'HEAD' : ':';
  }

  const res = await runGit(
    runner,
    root,
    [...GLOBAL_SAFETY_ARGS, 'show', ...GIT_PANEL_SAFETY_ARGS, ...revisionArgs(`${rev}:${path}`)],
    GIT_PANEL_MAX_BLOB_BYTES,
  );
  if (!res.ok) return { state: 'error', code: res.code, message: res.message };
  if (res.exitCode !== 0) {
    if (side === 'old') return { state: 'ok', text: '', truncated: false };
    return { state: 'error', code: 'git-failed', message: res.stderr.trim() || 'blob could not be read' };
  }
  const capped = capPatch(res.stdout, GIT_PANEL_MAX_BLOB_BYTES);
  return {
    state: 'ok',
    text: capped.text,
    truncated: capped.state === 'over-cap',
  };
}
