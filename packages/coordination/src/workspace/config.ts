/**
 * Workspace lease layout, limits and integration policy.
 */
import {
  DEFAULT_COORDINATION_WORKSPACE_GIT_MAX_BYTES,
  DEFAULT_COORDINATION_WORKSPACE_GIT_TIMEOUT_MS,
} from '@dirijen/platform';
import { WORKSPACE_DIR_NAME } from '@dirijen/platform/config';
import { resolveTimeoutMs } from '@dirijen/platform/timeouts';

/** Overrides of the repository's git identity; unset fields come from git config. */
export interface WorkspaceGitIdentity {
  readonly name?: string;
  readonly email?: string;
  readonly gpgSign?: boolean;
}

export interface WorkspaceConfig {
  /** Directory (relative to repo root) holding coordination worktrees/staging and excluded from git status. */
  readonly metadataDir: string;
  readonly worktreeSubdir: string;
  readonly stagingSubdir: string;
  /** Branch prefix for isolated participant worktrees. */
  readonly branchPrefix: string;
  /** Branch/label prefix for readonly inspection worktrees. */
  readonly readonlyBranchPrefix: string;
  /** Repo-relative seeded skill path copied into new worktrees, or null to disable seeding (default). */
  readonly seededSkillRel: string | null;
  readonly gitTimeoutMs: number;
  readonly gitMaxOutputBytes: number;
  /** Collision-suffix search ceiling for worktree slugs and participant names. */
  readonly maxSlugAttempts: number;
  readonly gitIdentity: WorkspaceGitIdentity;
  /** Run the repository's git hooks on integration commits. Only the operator turns this off. */
  readonly integrationHooks: boolean;
  /** Deadline of a commit, including the hooks and signing it triggers. */
  readonly commitTimeoutMs: number;
  /** Deadline of each approved worktree setup command. */
  readonly setupTimeoutMs: number;
}

export const COORD_BRANCH_PREFIX = 'dirijen/coord';
export const COORD_READONLY_BRANCH_PREFIX = 'dirijen/readonly';
export const DEFAULT_SEEDED_SKILL_REL: string | null = null;
export const DEFAULT_WORKSPACE_SLUG_ATTEMPTS = 1000;
export const DEFAULT_WORKSPACE_COMMAND_TIMEOUT_MS = 10 * 60_000;
export const DEFAULT_WORKSPACE_CONFIG: WorkspaceConfig = Object.freeze({
  metadataDir: WORKSPACE_DIR_NAME,
  worktreeSubdir: 'worktrees',
  stagingSubdir: 'staging',
  branchPrefix: COORD_BRANCH_PREFIX,
  readonlyBranchPrefix: COORD_READONLY_BRANCH_PREFIX,
  seededSkillRel: DEFAULT_SEEDED_SKILL_REL,
  gitTimeoutMs: DEFAULT_COORDINATION_WORKSPACE_GIT_TIMEOUT_MS,
  gitMaxOutputBytes: DEFAULT_COORDINATION_WORKSPACE_GIT_MAX_BYTES,
  maxSlugAttempts: DEFAULT_WORKSPACE_SLUG_ATTEMPTS,
  gitIdentity: Object.freeze({}),
  integrationHooks: true,
  commitTimeoutMs: DEFAULT_WORKSPACE_COMMAND_TIMEOUT_MS,
  setupTimeoutMs: DEFAULT_WORKSPACE_COMMAND_TIMEOUT_MS,
});

export interface WorkspaceConfigOptions {
  /** Complete or partial workspace layout/timeout configuration. */
  readonly config?: Partial<WorkspaceConfig>;
  /** Convenience overrides (take precedence over `config`). */
  readonly metadataDir?: string;
  readonly worktreeSubdir?: string;
  readonly stagingSubdir?: string;
  readonly branchPrefix?: string;
  readonly readonlyBranchPrefix?: string;
  readonly seededSkillRel?: string | null;
  readonly gitTimeoutMs?: number;
  readonly gitMaxOutputBytes?: number;
  readonly maxSlugAttempts?: number;
  readonly gitIdentity?: WorkspaceGitIdentity;
}

export function resolveWorkspaceConfig(opts: WorkspaceConfigOptions = {}): WorkspaceConfig {
  const base = { ...DEFAULT_WORKSPACE_CONFIG, ...(opts.config ?? {}) };
  return {
    metadataDir: opts.metadataDir ?? base.metadataDir,
    worktreeSubdir: opts.worktreeSubdir ?? base.worktreeSubdir,
    stagingSubdir: opts.stagingSubdir ?? base.stagingSubdir,
    branchPrefix: opts.branchPrefix ?? base.branchPrefix,
    readonlyBranchPrefix: opts.readonlyBranchPrefix ?? base.readonlyBranchPrefix,
    seededSkillRel: opts.seededSkillRel !== undefined ? opts.seededSkillRel : base.seededSkillRel,
    gitTimeoutMs: resolveTimeoutMs(
      opts.gitTimeoutMs ?? base.gitTimeoutMs,
      DEFAULT_COORDINATION_WORKSPACE_GIT_TIMEOUT_MS,
    ),
    gitMaxOutputBytes: Math.max(1, Math.floor(opts.gitMaxOutputBytes ?? base.gitMaxOutputBytes)),
    maxSlugAttempts: Math.max(1, Math.floor(opts.maxSlugAttempts ?? base.maxSlugAttempts)),
    gitIdentity: { ...base.gitIdentity, ...(opts.gitIdentity ?? {}) },
    integrationHooks: base.integrationHooks,
    commitTimeoutMs: resolveTimeoutMs(base.commitTimeoutMs, DEFAULT_WORKSPACE_COMMAND_TIMEOUT_MS),
    setupTimeoutMs: resolveTimeoutMs(base.setupTimeoutMs, DEFAULT_WORKSPACE_COMMAND_TIMEOUT_MS),
  };
}
