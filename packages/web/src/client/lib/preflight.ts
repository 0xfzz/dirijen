/**
 * Advisory client-side preflight for composer delegation mentions.
 *
 * The coordination CLI/service is authoritative when the coordinator executes
 * `<dirijen_coordination_mentions>`; this function catches obvious mistakes from
 * read-only catalog/run snapshots and maps them to actionable copy.
 */

import type {
  AgentAttachOptions,
  AgentCostTier,
  AgentSpawnOptions,
  MessageCoordinationTarget,
  PromptReference,
} from '@dirijen/web-sdk';
import type { CatalogProfileDto, CoordCapsDto, CoordParticipantDto } from '@dirijen/web-sdk/client';

export type CoordinationTargetIssueCode =
  | 'PROFILE_NOT_READY'
  | 'CATALOG_NO_MATCH'
  | 'FRONTIER_NOT_AUTHORIZED'
  | 'COST_TIER_EXCEEDED'
  | 'CAP_EXCEEDED'
  | 'CURRENT_SESSION'
  | 'TARGET_IN_OTHER_RUN'
  | 'WORKTREE_UNAVAILABLE'
  | 'DUPLICATE_NAME';

export interface CoordinationTargetIssue {
  readonly code: CoordinationTargetIssueCode;
  readonly severity: 'blocking' | 'warning';
  readonly referenceId: string;
  readonly message: string;
  readonly fix?: 'open-catalog' | 'ack-frontier' | 'remove';
}

export interface CoordinationPreflightContext {
  readonly activeSessionId?: string | undefined;
  readonly rootId?: string | null | undefined;
  readonly catalogEntries?: readonly CatalogProfileDto[] | undefined;
  readonly participants?: readonly CoordParticipantDto[] | undefined;
  readonly caps?: CoordCapsDto | undefined;
  readonly isGitRepo?: boolean | undefined;
}

const COST_RANK: Readonly<Record<AgentCostTier, number>> = {
  free: 0,
  economy: 1,
  standard: 2,
  frontier: 3,
};

function effectiveName(reference: PromptReference): string {
  const options = reference.agentOptions;
  const optionName = options !== undefined && 'name' in options ? options.name : undefined;
  return (optionName?.trim() || reference.name.trim() || reference.id).toLowerCase();
}

function minCostTier(a: AgentCostTier, b: AgentCostTier): AgentCostTier {
  return COST_RANK[a] <= COST_RANK[b] ? a : b;
}

export function preflightCoordinationTargets(
  references: readonly PromptReference[],
  ctx: CoordinationPreflightContext = {},
): readonly CoordinationTargetIssue[] {
  const targets = references.filter(
    (ref): ref is PromptReference & { kind: 'agent-session' | 'agent-profile' } =>
      ref.kind === 'agent-session' || ref.kind === 'agent-profile',
  );
  if (targets.length === 0) return [];

  const issues: CoordinationTargetIssue[] = [];
  const catalogById = new Map((ctx.catalogEntries ?? []).map((entry) => [entry.id, entry]));
  const participantsBySession = new Map<string, CoordParticipantDto>();
  for (const participant of ctx.participants ?? []) {
    if (participant.sessionId !== null) participantsBySession.set(participant.sessionId, participant);
  }
  const nameCounts = new Map<string, number>();
  for (const ref of targets) {
    const name = effectiveName(ref);
    nameCounts.set(name, (nameCounts.get(name) ?? 0) + 1);
  }

  let spawnCount = 0;
  for (const ref of targets) {
    if (ref.kind === 'agent-profile') {
      spawnCount += 1;
      const profileId = ref.profileId ?? (ref.path || '').trim();
      if (ctx.catalogEntries !== undefined) {
        const profile = catalogById.get(profileId);
        if (profile === undefined) {
          issues.push({
            code: 'CATALOG_NO_MATCH',
            severity: 'blocking',
            referenceId: ref.id,
            message: `Profile "${profileId}" is not in the Agent Catalog.`,
            fix: 'open-catalog',
          });
        } else if (!profile.ready) {
          issues.push({
            code: 'PROFILE_NOT_READY',
            severity: 'blocking',
            referenceId: ref.id,
            message: `Profile "${profileId}" is not ready: ${profile.unavailableReason ?? 'unavailable'}.`,
            fix: 'open-catalog',
          });
        }
      }
      const options = ref.agentOptions as AgentSpawnOptions | undefined;
      const profileCost =
        (ctx.catalogEntries !== undefined ? catalogById.get(profileId)?.costTier : ref.costTier) ??
        ref.costTier ??
        'standard';
      const requestedMax = options?.maxCostTier;
      const frontierAuthorized = requestedMax === 'frontier';
      if (profileCost === 'frontier' && !frontierAuthorized) {
        issues.push({
          code: 'FRONTIER_NOT_AUTHORIZED',
          severity: 'blocking',
          referenceId: ref.id,
          message: `Profile "${profileId}" uses the frontier cost tier. Allow frontier cost tier for this spawn.`,
          fix: 'ack-frontier',
        });
      } else {
        const maxCeiling = minCostTier(requestedMax ?? 'standard', ctx.caps?.maxCostTier ?? 'frontier');
        if (COST_RANK[profileCost] > COST_RANK[maxCeiling]) {
          issues.push({
            code: 'COST_TIER_EXCEEDED',
            severity: 'blocking',
            referenceId: ref.id,
            message: `Profile "${profileId}" (${profileCost}) exceeds the allowed ceiling (${maxCeiling}).`,
            fix: 'open-catalog',
          });
        }
      }
      if (options?.workspaceMode === 'isolated' && ctx.isGitRepo === false) {
        issues.push({
          code: 'WORKTREE_UNAVAILABLE',
          severity: 'blocking',
          referenceId: ref.id,
          message: 'Isolated workspace needs a git repository; choose Shared folder or open a git folder.',
        });
      }
      continue;
    }

    const sessionId = ref.sessionId ?? '';
    if (ctx.activeSessionId !== undefined && sessionId === ctx.activeSessionId) {
      issues.push({
        code: 'CURRENT_SESSION',
        severity: 'blocking',
        referenceId: ref.id,
        message: 'This is already the current chat; remove the attach mention.',
        fix: 'remove',
      });
      continue;
    }
    const existing = participantsBySession.get(sessionId);
    if (existing !== undefined && existing.rootId !== ctx.rootId) {
      issues.push({
        code: 'TARGET_IN_OTHER_RUN',
        severity: 'blocking',
        referenceId: ref.id,
        message: `Session "${ref.name}" is already part of another run.`,
        fix: 'remove',
      });
    }
  }

  if (
    ctx.caps !== undefined &&
    ctx.participants !== undefined &&
    spawnCount > 0 &&
    ctx.participants.length + spawnCount > ctx.caps.maxParticipants
  ) {
    const firstSpawn = targets.find((ref) => ref.kind === 'agent-profile');
    if (firstSpawn !== undefined) {
      issues.push({
        code: 'CAP_EXCEEDED',
        severity: 'blocking',
        referenceId: firstSpawn.id,
        message: `This run allows at most ${ctx.caps.maxParticipants} participants.`,
        fix: 'remove',
      });
    }
  }

  for (const ref of targets) {
    const name = effectiveName(ref);
    if ((nameCounts.get(name) ?? 0) > 1 && !issues.some((issue) => issue.referenceId === ref.id)) {
      issues.push({
        code: 'DUPLICATE_NAME',
        severity: 'warning',
        referenceId: ref.id,
        message: `Name "${name}" is duplicated; the coordinator CLI will uniquify it.`,
      });
    }
  }

  return issues;
}

export function hasBlockingCoordinationIssue(issues: readonly CoordinationTargetIssue[]): boolean {
  return issues.some((issue) => issue.severity === 'blocking');
}

/** Map mention-intent references to optimistic transcript metadata. */
export function extractCoordinationTargets(
  references: readonly PromptReference[],
): MessageCoordinationTarget[] {
  const out: MessageCoordinationTarget[] = [];
  for (const ref of references) {
    if (ref.kind === 'agent-session') {
      const options = (ref.agentOptions ?? {}) as AgentAttachOptions;
      out.push({
        referenceId: ref.id,
        kind: ref.kind,
        label: ref.name,
        name: options.name?.trim() || ref.name,
        ...(options.role?.trim() ? { role: options.role.trim() } : {}),
        ...(ref.sessionId ? { sessionId: ref.sessionId } : {}),
        ...(ref.adapterId ? { adapterId: ref.adapterId } : {}),
        ...(Object.keys(options).some((key) => options[key as keyof typeof options] !== undefined)
          ? { agentOptions: options }
          : {}),
      });
      continue;
    }
    if (ref.kind === 'agent-profile') {
      const options = (ref.agentOptions ?? {}) as AgentSpawnOptions;
      out.push({
        referenceId: ref.id,
        kind: ref.kind,
        label: ref.name,
        name: options.name?.trim() || ref.name,
        ...(options.role?.trim() ? { role: options.role.trim() } : {}),
        ...(ref.profileId ? { profileId: ref.profileId } : {}),
        ...(ref.adapterId ? { adapterId: ref.adapterId } : {}),
        ...(ref.model !== undefined ? { model: ref.model } : {}),
        ...(ref.costTier !== undefined ? { costTier: ref.costTier } : {}),
        ...(options.workspaceMode !== undefined ? { workspaceMode: options.workspaceMode } : {}),
        ...(Object.keys(options).some((key) => options[key as keyof typeof options] !== undefined)
          ? { agentOptions: options }
          : {}),
      });
    }
  }
  return out;
}
