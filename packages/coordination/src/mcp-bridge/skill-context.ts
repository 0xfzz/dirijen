/**
 * Default skill-context dispatch for the loopback MCP bridge.
 *
 * Loads canonical bundled skill assets through `@dirijen/runtime` and renders
 * builtin/static skills or dynamic recipe skills against live coordination
 * session/run/role/workspace context. Rendered text is never persisted.
 */

import { nodeFileSystem } from '@dirijen/platform';
import type { FileSystem } from '@dirijen/protocol';
import { isRecord } from '@dirijen/protocol';
import {
  createCompositeSkillAssetLoader,
  createSkillAssetLoader,
  createSkillRegistry,
  type RenderedSkill,
  recipeIdFromSkillName,
  type SkillAssetLoader,
  type SkillRegistry,
  type SkillRenderContext,
  type SkillResourceRead,
  type SkillSummary,
  selectRecipeId,
} from '@dirijen/runtime';
import type { CoordService } from '../service.ts';
import { COORD_READONLY_BRANCH_PREFIX } from '../workspace.ts';
import type { SkillContextPort } from './contracts.ts';

export interface CreateSkillContextOptions {
  readonly service: CoordService;
  /** Override the bundled asset loader (tests/embedding). */
  readonly loader?: SkillAssetLoader;
  /** Override the skill registry directly. */
  readonly registry?: SkillRegistry;
  /** Filesystem port for the default bundled loader; defaults to `nodeFileSystem`. */
  readonly fs?: Pick<FileSystem, 'readFile' | 'readdir' | 'lstat'>;
  /** Override the bundled assets directory (tests/embedding). */
  readonly assetsRoot?: string;
  /** Dynamic list of skill names hidden from discovery, preload, and MCP loading. */
  readonly disabledSkills?: () => readonly string[];
}

/**
 * Derive live skill render context from the coordination store for a session.
 * When the session has no attached participant yet, only session identity and
 * the MCP tool surface are known.
 */
function trimmedNonEmpty(raw: unknown): string | undefined {
  return typeof raw === 'string' && raw.trim() !== '' ? raw.trim() : undefined;
}

function workspaceModeFor(
  participantMeta: Readonly<Record<string, unknown>> | undefined,
  workspace: NonNullable<ReturnType<CoordService['store']['getWorkspaceByParticipant']>> | undefined,
): string {
  const explicit = trimmedNonEmpty(participantMeta?.['workspaceMode']);
  if (explicit !== undefined) return explicit;
  if (workspace === undefined) return 'shared';
  const readonly =
    workspace.branch.startsWith(`${COORD_READONLY_BRANCH_PREFIX}/`) ||
    workspace.branch === COORD_READONLY_BRANCH_PREFIX;
  return readonly ? 'readonly' : 'isolated';
}

function recipeForRun(run: ReturnType<CoordService['store']['getRun']>): SkillRenderContext['recipe'] {
  if (run === null) return undefined;
  return selectRecipeId({
    context: {
      ...(run.kind !== undefined ? { runKind: run.kind } : {}),
      ...(run.meta !== undefined ? { meta: run.meta } : {}),
    },
  });
}

export function buildLiveSkillContext(service: CoordService, sessionId: string): SkillRenderContext {
  const base: SkillRenderContext = { sessionId, toolSurface: 'mcp' };
  const participant = service.store.getParticipantBySessionId(sessionId);
  if (participant === null) return base;
  const run = service.store.getRun(participant.rootId);
  const workspace =
    participant.workspace ?? service.store.getWorkspaceByParticipant(participant.id) ?? undefined;
  const meta = run?.meta;
  const recipe = recipeForRun(run);
  const participantMeta = participant.meta;
  const channelRaw = participantMeta?.['channel'] ?? run?.meta?.['channel'];
  const worktreePath = workspace?.worktreePath ?? trimmedNonEmpty(participantMeta?.['worktreePath']);
  return {
    ...base,
    rootId: participant.rootId,
    runId: run?.id ?? participant.rootId,
    role: participant.role,
    participantName: participant.name ?? participant.role,
    cwd: participant.cwd,
    workspaceMode: workspaceModeFor(participantMeta, workspace),
    ...(worktreePath !== undefined ? { worktreePath } : {}),
    statePrefix: `recipe:${participant.rootId}`,
    channel: trimmedNonEmpty(channelRaw) ?? 'coord',
    ...(run?.kind !== undefined ? { runKind: run.kind } : {}),
    ...(meta !== undefined ? { meta } : {}),
    ...(recipe !== undefined ? { recipe } : {}),
  };
}

const STRING_HINT_KEYS = [
  'runId',
  'rootId',
  'role',
  'participantName',
  'sessionId',
  'cwd',
  'workspaceMode',
  'worktreePath',
  'statePrefix',
  'channel',
  'runKind',
] as const;

/** Copy only known, safely typed SkillRenderContext fields from caller hints. */
export function normalizeSkillRenderHints(raw: unknown): SkillRenderContext {
  if (!isRecord(raw)) return {};
  const hints: {
    runId?: string;
    rootId?: string;
    role?: string;
    participantName?: string;
    sessionId?: string;
    cwd?: string;
    workspaceMode?: string;
    worktreePath?: string;
    statePrefix?: string;
    channel?: string;
    runKind?: string;
    toolSurface?: 'mcp' | 'cli';
    recipe?: NonNullable<SkillRenderContext['recipe']>;
    meta?: Readonly<Record<string, unknown>>;
    forceSkills?: readonly string[];
  } = {};
  for (const key of STRING_HINT_KEYS) {
    const value = raw[key];
    if (typeof value === 'string' && value.length <= 2_000) hints[key] = value;
  }
  const surface = raw['toolSurface'];
  if (surface === 'mcp' || surface === 'cli') hints.toolSurface = surface;
  const rawRecipe = raw['recipe'];
  if (typeof rawRecipe === 'string') {
    const recipe = recipeIdFromSkillName(
      rawRecipe.startsWith('dirijen-recipe-') ? rawRecipe : `dirijen-recipe-${rawRecipe}`,
    );
    if (recipe !== undefined) hints.recipe = recipe;
  }
  const rawMeta = raw['meta'];
  if (isRecord(rawMeta)) hints.meta = rawMeta;
  const rawForce = raw['forceSkills'];
  if (Array.isArray(rawForce)) {
    hints.forceSkills = rawForce.filter((entry): entry is string => typeof entry === 'string').slice(0, 16);
  }
  return hints;
}

/**
 * Merge caller narrowing hints with live context. Live values win for
 * session/run/actor identity and the MCP tool surface; hints only fill gaps.
 */
export function mergeSkillRenderContext(
  live: SkillRenderContext,
  hints?: SkillRenderContext,
): SkillRenderContext {
  const base = hints ?? {};
  const mergedMeta =
    live.meta !== undefined || base.meta !== undefined
      ? { ...(base.meta ?? {}), ...(live.meta ?? {}) }
      : undefined;
  const merged: SkillRenderContext = {
    ...base,
    sessionId: live.sessionId ?? base.sessionId ?? '',
    toolSurface: 'mcp',
    ...(live.runId !== undefined ? { runId: live.runId } : {}),
    ...(live.rootId !== undefined ? { rootId: live.rootId } : {}),
    ...(live.role !== undefined ? { role: live.role } : {}),
    ...(live.participantName !== undefined ? { participantName: live.participantName } : {}),
    ...(live.cwd !== undefined ? { cwd: live.cwd } : {}),
    ...(live.workspaceMode !== undefined ? { workspaceMode: live.workspaceMode } : {}),
    ...(live.worktreePath !== undefined ? { worktreePath: live.worktreePath } : {}),
    ...(live.statePrefix !== undefined ? { statePrefix: live.statePrefix } : {}),
    ...(live.channel !== undefined ? { channel: live.channel } : {}),
    ...(live.runKind !== undefined ? { runKind: live.runKind } : {}),
    ...(live.recipe !== undefined ? { recipe: live.recipe } : {}),
    ...(mergedMeta !== undefined ? { meta: mergedMeta } : {}),
    ...(live.disabledSkills !== undefined ? { disabledSkills: live.disabledSkills } : {}),
  };
  return merged;
}

export function createSkillContext(opts: CreateSkillContextOptions): SkillContextPort {
  const baseLoader =
    opts.loader ??
    createSkillAssetLoader({
      fs: opts.fs ?? nodeFileSystem,
      ...(opts.assetsRoot !== undefined ? { root: opts.assetsRoot } : {}),
    });
  const loader = createCompositeSkillAssetLoader({
    base: baseLoader,
    dynamic: opts.service.recipes.asSkillAssetLoader(),
  });
  const registry = opts.registry ?? createSkillRegistry(loader);
  const { service } = opts;

  const liveContext = (sessionId: string): SkillRenderContext => {
    const live = buildLiveSkillContext(service, sessionId);
    const disabled = opts.disabledSkills?.() ?? [];
    // Live host policy always owns `disabledSkills` (caller hints cannot re-enable hidden skills).
    return disabled.length > 0 ? { ...live, disabledSkills: [...disabled] } : { ...live, disabledSkills: [] };
  };

  const mergedContext = (sessionId: string, hints?: SkillRenderContext): SkillRenderContext =>
    mergeSkillRenderContext(liveContext(sessionId), hints);

  return {
    contextFor: liveContext,
    list(sessionId, hints): Promise<readonly SkillSummary[]> {
      return registry.list(mergedContext(sessionId, hints));
    },
    get(sessionId, name, hints): Promise<RenderedSkill | undefined> {
      return registry.get(name, mergedContext(sessionId, hints));
    },
    read(sessionId, uri, hints): Promise<SkillResourceRead | undefined> {
      return registry.readResource(uri, mergedContext(sessionId, hints));
    },
  };
}
