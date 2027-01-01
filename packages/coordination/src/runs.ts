/**
 * First-class Coordination Run envelope (`coord_runs`).
 *
 * Isolates each multi-agent execution (workflow, council, pair-review,
 * map-reduce, origin chat) behind an explicit `rootId`, avoiding
 * implicit cwd collisions and carrying run kind, title, metadata, and deadline.
 */

import { newParticipantId } from './ids.ts';
import type { JournalService } from './journal.ts';
import { createRootCoordinator } from './participant/coordinator.ts';
import { transitionParticipant } from './participant/fsm.ts';
import {
  type PreparedRecipeMeta,
  prepareRecipeRunMeta,
  type RecipeGuidanceLookup,
  type RecipeGuidanceLookupForCwd,
  resolveRecipeLookup,
  validateRecipeRunUpdate,
} from './recipes/guidance.ts';
import { persistPreparedRecipeState, syncRecipeStateAfterUpdate } from './recipes/run-guardrails.ts';
import type { CoordStore } from './store.ts';
import {
  CoordError,
  type CoordHooksPort,
  type CoordRun,
  type CoordRunState,
  type CreateRunInput,
  type ParticipantId,
  type RunPort,
  type StateStorePort,
  type UpdateRunInput,
} from './types.ts';

export interface RunServiceOptions {
  readonly store: CoordStore;
  readonly journal: JournalService;
  readonly hooks?: CoordHooksPort;
  /** Optional P10 state store used to persist canonical `recipe:<runId>:meta`. */
  readonly state?: StateStorePort;
  /** Tier-aware recipe lookup (or cwd resolver) for custom recipe validation/pinning. */
  readonly recipes?: RecipeGuidanceLookup | RecipeGuidanceLookupForCwd;
  readonly onCancelActiveRun?: (run: CoordRun, reason?: string) => Promise<void>;
  readonly now?: () => number;
}

async function checkBeforeRunCreate(hooks: CoordHooksPort | undefined, input: CreateRunInput): Promise<void> {
  if (hooks?.beforeRunCreate === undefined) return;
  const decision = await hooks.beforeRunCreate({ input });
  if (decision?.cancel === true) {
    throw new CoordError('UNAUTHORISED', decision.reason ?? 'run creation rejected by hook');
  }
}

interface CreateRunRecordInput {
  readonly store: CoordStore;
  readonly input: CreateRunInput;
  readonly cwd: string;
  readonly effectiveMeta: Readonly<Record<string, unknown>> | undefined;
  readonly ts: number;
  readonly id: ParticipantId;
}

function createRunRecord(record: CreateRunRecordInput): { run: CoordRun; isNew: boolean } {
  const { store, input, cwd, effectiveMeta, ts, id } = record;
  return store.transaction(() => {
    const existing = store.getRun(id);
    if (existing !== null) return { run: existing, isNew: false };
    const run: CoordRun = {
      id,
      originSessionId: input.originSessionId ?? null,
      ...(input.creatorSessionId !== undefined ? { creatorSessionId: input.creatorSessionId } : {}),
      cwd,
      ...(input.kind !== undefined && input.kind.trim() !== '' ? { kind: input.kind.trim() } : {}),
      ...(input.title !== undefined && input.title.trim() !== '' ? { title: input.title.trim() } : {}),
      state: 'active',
      ...(effectiveMeta !== undefined ? { meta: effectiveMeta } : {}),
      deadlineAt: input.deadlineAt ?? null,
      createdAt: ts,
      updatedAt: ts,
    };
    store.putRun(run);
    if (store.getParticipant(id) === null) {
      createRootCoordinator(store, {
        id,
        cwd,
        createdAt: ts,
        sessionId: input.originSessionId ?? null,
        state: 'waiting',
        autoSettle: 'explicit_only',
        ...(effectiveMeta !== undefined ? { meta: effectiveMeta } : {}),
        run: null,
      });
    }
    return { run, isNew: true };
  });
}

function recipeEventFields(meta: Readonly<Record<string, unknown>> | undefined): Record<string, unknown> {
  if (!meta) return {};
  return {
    ...(typeof meta['recipe'] === 'string' ? { recipe: meta['recipe'] } : {}),
    ...(typeof meta['recipeVersion'] === 'string' ? { recipeVersion: meta['recipeVersion'] } : {}),
    ...(typeof meta['skillDigest'] === 'string' ? { skillDigest: meta['skillDigest'] } : {}),
  };
}

async function appendRunCreated(
  journal: JournalService,
  hooks: CoordHooksPort | undefined,
  state: StateStorePort | undefined,
  run: CoordRun,
  preparedRecipe: PreparedRecipeMeta | undefined,
): Promise<void> {
  await journal.append({
    type: 'run.created',
    rootId: run.id,
    subjectId: run.id,
    data: {
      runId: run.id,
      cwd: run.cwd,
      ...(run.kind !== undefined ? { kind: run.kind } : {}),
      ...(run.title !== undefined ? { title: run.title } : {}),
      ...(run.deadlineAt !== null ? { deadlineAt: run.deadlineAt } : {}),
      ...recipeEventFields(preparedRecipe?.meta),
    },
  });
  if (preparedRecipe !== undefined) {
    await persistPreparedRecipeState(state, run, preparedRecipe);
  }
  await hooks?.afterRunCreate?.({ run });
}

function resolveUpdatedMeta(
  current: CoordRun,
  patch: UpdateRunInput,
  lookup: RecipeGuidanceLookup | undefined,
): Readonly<Record<string, unknown>> | undefined {
  if (patch.kind === undefined && patch.meta === undefined) {
    return patch.meta ?? current.meta;
  }
  const normalized = validateRecipeRunUpdate(
    current,
    {
      ...(patch.kind !== undefined ? { kind: patch.kind } : {}),
      ...(patch.meta !== undefined ? { meta: patch.meta } : {}),
    },
    lookup,
  );
  return normalized ?? patch.meta ?? current.meta;
}

function updateRunRecord(
  store: CoordStore,
  id: ParticipantId,
  patch: UpdateRunInput,
  ts: number,
  lookup: RecipeGuidanceLookup | RecipeGuidanceLookupForCwd | undefined,
): CoordRun {
  return store.transaction(() => {
    const current = store.getRun(id);
    if (current === null) {
      throw new CoordError('PARTICIPANT_NOT_FOUND', `no coordination run '${id}'`);
    }
    const nextMeta = resolveUpdatedMeta(current, patch, resolveRecipeLookup(lookup, current.cwd));
    const next: CoordRun = {
      ...current,
      ...(patch.kind !== undefined ? { kind: patch.kind } : {}),
      ...(patch.title !== undefined ? { title: patch.title } : {}),
      ...(patch.state !== undefined ? { state: patch.state } : {}),
      ...(nextMeta !== undefined ? { meta: nextMeta } : {}),
      ...(patch.deadlineAt !== undefined ? { deadlineAt: patch.deadlineAt } : {}),
      updatedAt: ts,
    };
    store.putRun(next);
    return next;
  });
}

/** A coordinator record no chat sits in has nothing left to do once its run closes. */
function settleEmptyCoordinator(
  store: CoordStore,
  id: ParticipantId,
  state: Exclude<CoordRunState, 'active'>,
  ts: number,
): void {
  if (store.getParticipant(id)?.sessionId !== null) return;
  transitionParticipant(store, id, state, () => ({ updatedAt: ts }), { skipIfTerminal: true });
}

export function createRunService(opts: RunServiceOptions): RunPort {
  const { store, journal, hooks, state: statePort } = opts;
  const lookup = opts.recipes;
  const now = opts.now ?? (() => Date.now());

  const create: RunPort['create'] = async (input: CreateRunInput): Promise<CoordRun> => {
    const cwd = input.cwd.trim();
    if (cwd === '') throw new CoordError('INVALID_STATE', 'run cwd is required');
    await checkBeforeRunCreate(hooks, input);
    const preparedRecipe = prepareRecipeRunMeta(input.kind, input.meta, resolveRecipeLookup(lookup, cwd));
    const created = createRunRecord({
      store,
      input,
      cwd,
      effectiveMeta: preparedRecipe?.meta ?? input.meta,
      ts: now(),
      id: input.id ?? newParticipantId(),
    });
    if (created.isNew) {
      await appendRunCreated(journal, hooks, statePort, created.run, preparedRecipe);
    }
    return created.run;
  };

  const get: RunPort['get'] = async (id: ParticipantId) => store.getRun(id);

  const list: RunPort['list'] = async (filter) => store.listRuns(filter);

  const update: RunPort['update'] = async (id: ParticipantId, patch: UpdateRunInput): Promise<CoordRun> => {
    const updated = updateRunRecord(store, id, patch, now(), lookup);
    await journal.append({
      type: 'run.updated',
      rootId: updated.id,
      subjectId: updated.id,
      data: {
        runId: updated.id,
        state: updated.state,
        ...(updated.kind !== undefined ? { kind: updated.kind } : {}),
        ...(updated.title !== undefined ? { title: updated.title } : {}),
        ...recipeEventFields(updated.meta),
      },
    });
    await syncRecipeStateAfterUpdate(
      statePort,
      updated,
      patch.meta,
      patch.meta !== undefined || patch.kind !== undefined,
      resolveRecipeLookup(lookup, updated.cwd),
    );
    return updated;
  };

  const close: RunPort['close'] = async (
    id: ParticipantId,
    state: Exclude<CoordRunState, 'active'> = 'completed',
    closeOpts,
  ): Promise<CoordRun> => {
    const closedRun = store.transaction(() => {
      const current = store.getRun(id);
      if (current === null) {
        throw new CoordError('PARTICIPANT_NOT_FOUND', `no coordination run '${id}'`);
      }
      const next: CoordRun = {
        ...current,
        state,
        updatedAt: now(),
      };
      store.putRun(next);
      return next;
    });

    if ((state === 'cancelled' || state === 'failed') && closeOpts?.cancelActive !== false) {
      await opts.onCancelActiveRun?.(closedRun, closeOpts?.reason);
    }

    settleEmptyCoordinator(store, id, state, now());

    await journal.append({
      type: 'run.closed',
      rootId: closedRun.id,
      subjectId: closedRun.id,
      data: {
        runId: closedRun.id,
        state: closedRun.state,
        ...(closeOpts?.reason !== undefined ? { reason: closeOpts.reason } : {}),
        ...recipeEventFields(closedRun.meta),
      },
    });
    if (typeof closedRun.meta?.['recipe'] === 'string') {
      await syncRecipeStateAfterUpdate(
        statePort,
        closedRun,
        { phase: 'closed' },
        true,
        resolveRecipeLookup(lookup, closedRun.cwd),
      );
    }
    await hooks?.onRunClosed?.({ run: closedRun });
    return closedRun;
  };

  return { create, get, list, update, close };
}
