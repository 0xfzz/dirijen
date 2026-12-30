/**
 * Commits made on a person's behalf: their configured identity and signing
 * settings, their hooks, and a trailer crediting the participant.
 */
import { CommitRejectedError, type CommitRejectionReason } from '../errors/index.ts';
import type { WorkspaceGitIdentity } from './config.ts';
import { type GitRunResult, gitMessage, type WorkspaceGit } from './git.ts';

const MAX_TRAILER_NAME_LENGTH = 72;
const MAX_FAILURE_OUTPUT = 2_000;
const TRAILER_EMAIL_DOMAIN = 'dirijen.invalid';

export function identityConfigArgs(identity: WorkspaceGitIdentity): readonly string[] {
  const args: string[] = [];
  if (identity.name !== undefined) args.push('-c', `user.name=${identity.name}`);
  if (identity.email !== undefined) args.push('-c', `user.email=${identity.email}`);
  if (identity.gpgSign !== undefined) args.push('-c', `commit.gpgsign=${identity.gpgSign}`);
  return args;
}

/** Participant names and roles are agent-supplied; keep them to one inert line. */
function trailerToken(value: string, fallback: string): string {
  const clean = value
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}<>]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_TRAILER_NAME_LENGTH)
    .trim();
  return clean === '' ? fallback : clean;
}

export function coAuthorTrailer(participantId: string, label: string): string {
  const mailbox = trailerToken(participantId, 'agent').replace(/[^A-Za-z0-9._-]/g, '-');
  return `Co-Authored-By: ${trailerToken(label, 'agent')} <${mailbox}@${TRAILER_EMAIL_DOMAIN}>`;
}

/** Refuse before touching anything when git would have to guess who is committing. */
export async function assertCommitIdentity(
  git: WorkspaceGit,
  cwd: string,
  identityArgs: readonly string[],
): Promise<void> {
  for (const ident of ['GIT_AUTHOR_IDENT', 'GIT_COMMITTER_IDENT']) {
    const result = await git(cwd, [...identityArgs, '-c', 'user.useConfigOnly=true', 'var', ident]);
    if (result.exitCode !== 0) {
      throw new CommitRejectedError(
        'identity_missing',
        `no git identity is configured for '${cwd}'.`,
        'Set `git config user.name` and `git config user.email`, then retry.',
      );
    }
  }
}

export function classifyCommitFailure(output: string, hooksRan: boolean): CommitRejectionReason {
  if (/failed to sign|signing failed|failed to write commit object/i.test(output)) return 'signing_failed';
  return hooksRan ? 'hook_failed' : 'commit_failed';
}

const FAILURE_SUMMARY: Readonly<Partial<Record<CommitRejectionReason, string>>> = {
  signing_failed: 'the commit could not be signed',
  hook_failed: 'a git hook rejected the commit',
  commit_failed: 'git could not commit',
};

export interface CommitRequest {
  readonly cwd: string;
  /** Arguments after `git commit`. */
  readonly args: readonly string[];
  /** Arguments before `commit`: identity and signing overrides. */
  readonly configArgs: readonly string[];
  readonly hooks: boolean;
  /** Whether a commit hook is installed, which decides how a failure is reported. */
  readonly hooksInstalled: boolean;
  readonly timeoutMs: number;
}

export async function commit(git: WorkspaceGit, request: CommitRequest): Promise<void> {
  let result: GitRunResult;
  try {
    result = await git(request.cwd, [...request.configArgs, 'commit', ...request.args], {
      hooks: request.hooks,
      timeoutMs: request.timeoutMs,
    });
  } catch (error) {
    // Timeouts land here; an installed hook is what usually outlasts the deadline.
    const message = error instanceof Error ? error.message : String(error);
    throw new CommitRejectedError(
      classifyCommitFailure(message, request.hooks && request.hooksInstalled),
      message,
    );
  }
  if (result.exitCode === 0) return;
  const output = gitMessage(result);
  const reason = classifyCommitFailure(output, request.hooks && request.hooksInstalled);
  throw new CommitRejectedError(reason, `${FAILURE_SUMMARY[reason]}: ${output.slice(-MAX_FAILURE_OUTPUT)}`);
}
