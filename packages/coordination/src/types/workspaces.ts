/**
 * Workspace lease and integration contracts.
 *
 * Re-exported from `../types.ts` so the public surface is unchanged.
 */
import type { ParticipantId, WorkspaceId } from './primitives.ts';

export interface WorkspaceLease {
  readonly id: WorkspaceId;
  readonly participantId: ParticipantId;
  readonly rootCwd: string;
  readonly worktreePath: string;
  readonly branch: string;
  readonly baseCommit: string;
  readonly seededSkillPath?: string;
  readonly createdAt: number;
  readonly integratedAt: number | null;
}

export type IntegrateStrategy = 'merge' | 'patch' | 'cherry-pick' | 'discard';

export interface WorkspacePort {
  create(input: {
    readonly rootCwd: string;
    readonly participantId: ParticipantId;
    readonly rootId: ParticipantId;
    readonly slug: string;
    readonly includeDirty?: boolean;
    readonly baseRef?: string;
    readonly fromParticipantId?: ParticipantId;
    readonly readonly?: boolean;
  }): Promise<WorkspaceLease>;
  diff(
    lease: WorkspaceLease,
    opts?: { readonly stat?: boolean },
  ): Promise<{ readonly stat: string; readonly patch: string; readonly untracked: readonly string[] }>;
  integrate(
    lease: WorkspaceLease,
    opts: {
      readonly strategy: IntegrateStrategy;
      readonly keepConflict?: boolean;
      readonly keepWorktree?: boolean;
      readonly dryRun?: boolean;
    },
  ): Promise<{
    readonly status: 'integrated' | 'discarded' | 'conflict';
    readonly dryRun?: boolean;
    readonly message?: string;
  }>;
  discard(lease: WorkspaceLease): Promise<void>;
}
