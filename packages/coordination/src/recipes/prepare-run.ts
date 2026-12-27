import type { Dirijen } from '@dirijen/protocol';
import type { ParticipantService } from '../participant.ts';
import { isRootCoordinator, isTerminalParticipantState } from '../participant-fsm.ts';
import type { CoordStore } from '../store.ts';
import type { RunPort } from '../types.ts';
import { CoordError, type CoordRun, type ParticipantId } from '../types.ts';
import {
  BUILTIN_RECIPE_LOOKUP,
  normalizeRecipeSlug,
  pinnedRecipeGuidance,
  type RecipeGuidanceLookup,
  type RecipeGuidanceLookupForCwd,
  type RecipeGuidanceSpec,
  resolveRecipeLookup,
} from './guidance.ts';
import type { RecipeRegistry, RecipeSource } from './registry.ts';

export interface PreparedRecipeRun {
  readonly runId: ParticipantId;
  readonly recipeId: string;
  readonly guidance: RecipeGuidanceSpec;
  readonly version: string;
  readonly phases: readonly string[];
  readonly initialPhase: string;
  readonly skillDigest: string;
  readonly viewerKind: string;
  readonly source?: RecipeSource;
  readonly created: boolean;
  readonly promoted: boolean;
}

export interface PrepareRecipeRunDeps {
  readonly store: CoordStore;
  readonly runs: RunPort;
  readonly participants: ParticipantService;
  readonly recipes: RecipeRegistry;
  readonly recipeLookup: RecipeGuidanceLookup | RecipeGuidanceLookupForCwd;
  readonly dirijen?: Dirijen | undefined;
  readonly cwd?: string | undefined;
  readonly now?: (() => number) | undefined;
}

export async function prepareRecipeRunFlow(
  deps: PrepareRecipeRunDeps,
  sessionId: string,
  recipeId: string,
  prepareOpts?: { readonly cwd?: string },
): Promise<PreparedRecipeRun> {
  const { store, runs, participants, recipes, recipeLookup, dirijen, now } = deps;
  const sid = sessionId.trim();
  if (sid === '') throw new CoordError('INVALID_STATE', 'sessionId is required');
  const id = normalizeRecipeSlug(recipeId);
  if (id === undefined) throw new CoordError('INVALID_STATE', `invalid recipe id '${recipeId}'`);
  let cwd = prepareOpts?.cwd?.trim() ?? '';
  if (cwd === '' && dirijen !== undefined) {
    try {
      cwd = (await dirijen.sessions.get(sid)).cwd;
    } catch {
      // fall through to configured cwd
    }
  }
  if (cwd === '') cwd = deps.cwd ?? process.cwd();
  const lookup = resolveRecipeLookup(recipeLookup, cwd) ?? BUILTIN_RECIPE_LOOKUP;
  const origin = await participants.ensureOriginRun({ sessionId: sid, cwd });
  const sessionRuns = store.listRunsByOriginSessionId(sid);
  const activeRun = sessionRuns.find((run) => run.state === 'active') ?? null;
  const currentRun = activeRun ?? store.getRun(origin.id) ?? sessionRuns[0] ?? null;
  const requested = recipes.guidanceFor(id, cwd);
  const resultOf = (
    run: CoordRun,
    fallbackWidth: RecipeGuidanceSpec | undefined,
    created: boolean,
    promoted: boolean,
  ): PreparedRecipeRun => {
    const meta = run.meta;
    const kind = run.kind;
    const pinned = pinnedRecipeGuidance(meta, kind, lookup) ?? fallbackWidth;
    if (pinned === undefined) throw new CoordError('INVALID_STATE', `unknown recipe '${id}'`);
    const phases = Array.isArray(meta?.['recipePhases'])
      ? (meta['recipePhases'] as readonly string[])
      : pinned.phases;
    const initialPhase =
      typeof meta?.['recipeInitialPhase'] === 'string' ? meta['recipeInitialPhase'] : pinned.initialPhase;
    const version = typeof meta?.['recipeVersion'] === 'string' ? meta['recipeVersion'] : pinned.version;
    const skillDigest = typeof meta?.['skillDigest'] === 'string' ? meta['skillDigest'] : pinned.skillDigest;
    const viewerKind =
      typeof meta?.['viewerKind'] === 'string' ? meta['viewerKind'] : (pinned.viewerKind ?? 'default');
    return {
      runId: run.id,
      recipeId: id,
      guidance: pinned,
      version,
      phases,
      initialPhase,
      skillDigest,
      viewerKind,
      ...(pinned.source !== undefined ? { source: pinned.source as RecipeSource } : {}),
      created,
      promoted,
    };
  };
  const resolveRequested = (): RecipeGuidanceSpec => {
    if (requested === undefined) throw new CoordError('INVALID_STATE', `unknown recipe '${id}'`);
    return requested;
  };

  if (currentRun !== null && currentRun.state === 'active') {
    const currentPinned = pinnedRecipeGuidance(currentRun.meta, currentRun.kind, lookup);
    const currentRecipe = currentPinned?.id ?? normalizeRecipeSlug(currentRun.meta?.['recipe']);
    if (currentRecipe === id) return resultOf(currentRun, currentPinned ?? requested, false, false);
    if (currentRecipe === undefined) {
      const resolved = resolveRequested();
      const updated = await runs.update(currentRun.id, {
        kind: id,
        meta: { ...(currentRun.meta ?? {}) },
      });
      return resultOf(updated, resolved, false, true);
    }
    const resolved = resolveRequested();
    const liveWorkers = store
      .listParticipants({ rootId: currentRun.id })
      .some(
        (participant) => !isRootCoordinator(participant) && !isTerminalParticipantState(participant.state),
      );
    const pendingAsks =
      store.listMessages({
        rootId: currentRun.id,
        kind: ['question', 'escalation'],
        status: ['pending', 'delivered'],
      }).length > 0;
    if (liveWorkers || pendingAsks) {
      throw new CoordError(
        'ACTIVE_RECIPE_RUN',
        `run '${currentRun.id}' is active with recipe '${currentRecipe}'; close it before mentioning '${id}'`,
      );
    }
    await runs.close(currentRun.id, 'completed', {
      cancelActive: false,
      reason: 'superseded_by_new_recipe',
    });
    const previousCoordinator = store.getParticipant(currentRun.id);
    if (previousCoordinator !== null && previousCoordinator.sessionId === sid) {
      store.putParticipant({ ...previousCoordinator, sessionId: null, updatedAt: (now ?? Date.now)() });
    }
    const created = await runs.create({ cwd, originSessionId: sid, kind: id });
    participants.invalidateSessionCache(sid);
    await participants.ensureOriginRun({ sessionId: sid, cwd });
    return resultOf(created, resolved, true, false);
  }
  const resolved = resolveRequested();
  if (currentRun !== null) {
    const previousCoordinator = store.getParticipant(currentRun.id);
    if (previousCoordinator !== null && previousCoordinator.sessionId === sid) {
      store.putParticipant({ ...previousCoordinator, sessionId: null, updatedAt: (now ?? Date.now)() });
    }
  }
  const created = await runs.create({ cwd, originSessionId: sid, kind: id });
  participants.invalidateSessionCache(sid);
  await participants.ensureOriginRun({ sessionId: sid, cwd });
  return resultOf(created, resolved, true, false);
}
