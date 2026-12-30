/**
 * Loading the config from the main checkout, behind a content-pinned operator
 * approval. The bytes that are digested are the bytes that are parsed.
 */
import { type ApprovalPins, readContainedFile, sha256Hex } from '@dirijen/platform';
import { nodeFileSystem } from '@dirijen/platform/fs';
import { CoordError } from '../../types.ts';
import { gitMessage, type WorkspaceGit } from '../git.ts';
import { parseWorktreeConfig, WORKTREE_CONFIG_PATH, type WorktreeConfig } from './worktree-config.ts';

const MAX_CONFIG_BYTES = 64 * 1024;

/**
 * The repository's own checkout. Linked worktrees, including the ones agents
 * work in, are never a source of configuration. `null` for a bare repository.
 */
export async function mainCheckout(git: WorkspaceGit, cwd: string): Promise<string | null> {
  const result = await git(cwd, ['worktree', 'list', '--porcelain']);
  if (result.exitCode !== 0) {
    throw new CoordError('WORKTREE_UNAVAILABLE', `could not list worktrees: ${gitMessage(result)}`);
  }
  const [first = ''] = result.stdout.split('\n\n');
  const lines = first.split('\n');
  const path = lines.find((line) => line.startsWith('worktree '))?.slice('worktree '.length);
  return path === undefined || lines.includes('bare') ? null : path;
}

interface ConfigFile {
  readonly key: string;
  readonly digest: string;
  readonly text: string;
}

async function readConfigFile(checkout: string): Promise<ConfigFile | null> {
  const bytes = await readContainedFile(checkout, WORKTREE_CONFIG_PATH, MAX_CONFIG_BYTES).catch(
    (error: unknown) => {
      throw new CoordError('INVALID_STATE', error instanceof Error ? error.message : String(error));
    },
  );
  if (bytes === null) return null;
  return {
    key: `${await nodeFileSystem.realpath(checkout)}/${WORKTREE_CONFIG_PATH}`,
    digest: sha256Hex(bytes),
    text: bytes.toString('utf8'),
  };
}

/** The checkout's config if it has one, only when the operator approved these bytes. */
export async function loadWorktreeConfig(
  checkout: string,
  approvals: ApprovalPins | undefined,
): Promise<WorktreeConfig | null> {
  const file = await readConfigFile(checkout);
  if (file === null) return null;
  const config = parseWorktreeConfig(file.text);
  const verdict = (await approvals?.verdict(file.key, file.digest)) ?? 'unapproved';
  if (verdict !== 'approved') {
    throw new CoordError(
      'UNAUTHORISED',
      `${WORKTREE_CONFIG_PATH} in '${checkout}' is not approved (${verdict === 'changed' ? 'changed since approval' : 'never approved'}).`,
      'A person must review it and restart the host from that repository with --trust-local-code.',
    );
  }
  return config;
}

/**
 * Operator action: pin the config of the repository containing `cwd` at its
 * current content. `null` when there is nothing to approve.
 */
export async function pinWorktreeConfig(
  git: WorkspaceGit,
  cwd: string,
  approvals: ApprovalPins,
): Promise<{ readonly checkout: string; readonly config: WorktreeConfig } | null> {
  const inside = await git(cwd, ['rev-parse', '--git-common-dir']);
  if (inside.exitCode !== 0) return null;
  const checkout = await mainCheckout(git, cwd);
  if (checkout === null) return null;
  const file = await readConfigFile(checkout);
  if (file === null) return null;
  const config = parseWorktreeConfig(file.text);
  await approvals.approve(file.key, file.digest);
  return { checkout, config };
}
