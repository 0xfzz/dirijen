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
  CoordinationRecipeDto,
  MessageCoordinationTarget,
  PluginAgentToolInfoDto,
  PluginAgentToolPluginDto,
  PromptReference,
} from '@dirijen/web-sdk';
import type {
  CatalogProfileDto,
  CoordCapsDto,
  CoordMessageDto,
  CoordParticipantDto,
  CoordRunDto,
} from '@dirijen/web-sdk/client';

export type CoordinationTargetIssueCode =
  | 'PROFILE_NOT_READY'
  | 'CATALOG_NO_MATCH'
  | 'FRONTIER_NOT_AUTHORIZED'
  | 'COST_TIER_EXCEEDED'
  | 'CAP_EXCEEDED'
  | 'CURRENT_SESSION'
  | 'TARGET_IN_OTHER_RUN'
  | 'WORKTREE_UNAVAILABLE'
  | 'DUPLICATE_NAME'
  | 'RECIPE_NOT_FOUND'
  | 'RECIPE_WORKSPACE_SOURCE'
  | 'RECIPE_RUN_CONFLICT'
  | 'RECIPE_MULTIPLE'
  | 'PLUGIN_NOT_FOUND'
  | 'PLUGIN_READ_ONLY_MODE';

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

export interface RecipeMentionPreflightContext {
  readonly recipes?: readonly CoordinationRecipeDto[] | undefined;
  readonly run?: CoordRunDto | null | undefined;
  readonly participants?: readonly CoordParticipantDto[] | undefined;
  readonly messages?: readonly CoordMessageDto[] | undefined;
}

export interface PluginMentionPreflightContext {
  readonly plugins?: readonly PluginAgentToolPluginDto[] | undefined;
  /** Optional direct tool metadata when the caller has it outside the plugin DTO. */
  readonly pluginAgentTools?: readonly PluginAgentToolInfoDto[] | undefined;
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

function recipeIdOf(reference: PromptReference): string {
  const raw = reference.data?.['recipeId'];
  return typeof raw === 'string' && raw.trim() !== '' ? raw.trim() : reference.path.trim();
}

function pluginIdOf(reference: PromptReference): string {
  const raw = reference.data?.['pluginId'];
  return typeof raw === 'string' && raw.trim() !== '' ? raw.trim() : reference.path.trim();
}

function pluginToolsOf(reference: PromptReference): string[] {
  const raw = reference.data?.['tools'];
  if (!Array.isArray(raw)) return [];
  return raw.filter((entry): entry is string => typeof entry === 'string' && entry.trim() !== '');
}

const TERMINAL_PARTICIPANT_STATES = new Set(['completed', 'failed', 'cancelled']);

/** Advisory recipe preflight: availability, one-recipe limit, workspace warning, active-run conflict. */
export function preflightRecipeMentions(
  references: readonly PromptReference[],
  ctx: RecipeMentionPreflightContext = {},
): CoordinationTargetIssue[] {
  const recipes = references.filter((ref) => ref.kind === 'recipe');
  if (recipes.length === 0) return [];
  const issues: CoordinationTargetIssue[] = [];
  const activeRecipe =
    typeof ctx.run?.meta?.['recipe'] === 'string' && ctx.run.meta['recipe'].trim() !== ''
      ? ctx.run.meta['recipe'].trim()
      : typeof ctx.run?.kind === 'string' && ctx.run.kind !== 'origin'
        ? ctx.run.kind.trim()
        : undefined;
  const liveWorker = (ctx.participants ?? []).some(
    (participant) =>
      participant.role !== 'coordinator' &&
      (participant.depth ?? 1) > 0 &&
      !TERMINAL_PARTICIPANT_STATES.has(participant.state),
  );
  const pendingAsk = (ctx.messages ?? []).some(
    (message) =>
      (message.kind === 'question' || message.kind === 'escalation') &&
      (message.status === 'pending' || message.status === 'delivered'),
  );
  if (recipes.length > 1) {
    const first = recipes[0];
    if (first !== undefined) {
      issues.push({
        code: 'RECIPE_MULTIPLE',
        severity: 'blocking',
        referenceId: first.id,
        message: 'Only one coordination recipe can be mentioned per prompt.',
        fix: 'remove',
      });
    }
  }
  const byId = new Map((ctx.recipes ?? []).map((recipe) => [recipe.id, recipe]));
  for (const ref of recipes) {
    const recipeId = recipeIdOf(ref);
    const recipe = byId.get(recipeId);
    if (ctx.recipes !== undefined && recipe === undefined) {
      issues.push({
        code: 'RECIPE_NOT_FOUND',
        severity: 'blocking',
        referenceId: ref.id,
        message: `Recipe "${recipeId}" is not available in any recipe tier.`,
        fix: 'remove',
      });
      continue;
    }
    if (recipe?.source === 'workspace') {
      issues.push({
        code: 'RECIPE_WORKSPACE_SOURCE',
        severity: 'warning',
        referenceId: ref.id,
        message: `Workspace recipe "${recipeId}" is repo-controlled; review its phases and body before running.`,
      });
    }
    if (activeRecipe !== undefined && activeRecipe !== recipeId && (liveWorker || pendingAsk)) {
      issues.push({
        code: 'RECIPE_RUN_CONFLICT',
        severity: 'blocking',
        referenceId: ref.id,
        message: `Active recipe run "${activeRecipe}" still has running agents or pending asks; finish or close it before switching to "${recipeId}".`,
        fix: 'remove',
      });
    }
  }
  return issues;
}

/** Advisory plugin preflight: active agent-tools availability and read-only mode warnings. */
export function preflightPluginMentions(
  references: readonly PromptReference[],
  ctx: PluginMentionPreflightContext = {},
): CoordinationTargetIssue[] {
  const plugins = references.filter((ref) => ref.kind === 'plugin');
  if (plugins.length === 0) return [];
  const issues: CoordinationTargetIssue[] = [];
  const byId = new Map((ctx.plugins ?? []).map((plugin) => [plugin.id, plugin]));
  for (const ref of plugins) {
    const pluginId = pluginIdOf(ref);
    const plugin = byId.get(pluginId);
    if (ctx.plugins !== undefined && plugin === undefined) {
      issues.push({
        code: 'PLUGIN_NOT_FOUND',
        severity: 'blocking',
        referenceId: ref.id,
        message: `Plugin "${pluginId}" is not an active agent-tools plugin.`,
        fix: 'remove',
      });
      continue;
    }
    if (plugin === undefined) continue;
    const mode = ref.data?.['mode'];
    if (mode !== 'read-only') continue;
    const selected = pluginToolsOf(ref);
    const toolInfo = [...plugin.tools, ...(ctx.pluginAgentTools ?? [])];
    const readOnlyNames = new Set(toolInfo.filter((tool) => tool.readOnly).map((tool) => tool.name));
    // An empty tool list on an inline `@plugin:<id>` grants all plugin tools.
    const availableNames = plugin.toolNames.length > 0 ? plugin.toolNames : toolInfo.map((tool) => tool.name);
    const effectiveTools = selected.length > 0 ? selected : availableNames;
    const mutating = effectiveTools.filter((tool) => !readOnlyNames.has(tool));
    if (mutating.length > 0) {
      issues.push({
        code: 'PLUGIN_READ_ONLY_MODE',
        severity: 'warning',
        referenceId: ref.id,
        message: `Read-only mode will reject mutating plugin tools: ${mutating.join(', ')}.`,
      });
    } else if (effectiveTools.length === 0) {
      issues.push({
        code: 'PLUGIN_READ_ONLY_MODE',
        severity: 'warning',
        referenceId: ref.id,
        message:
          'Read-only mode will reject mutating plugin tools; all tools are granted when none are selected.',
      });
    }
  }
  return issues;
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
