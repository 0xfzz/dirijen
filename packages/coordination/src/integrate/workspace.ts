/**
 * Workspace integration: merge, patch, cherry-pick or discard a participant's
 * isolated worktree, serialised per repository and wrapped by the integrate hooks.
 */

import type { JournalService } from '../journal.ts';
import type { KeyedMutex } from '../lock/keyed-mutex.ts';
import type { CoordStore } from '../store.ts';
import type {
  CoordEvent,
  CoordHooksPort,
  IntegrateStrategy,
  Participant,
  ParticipantId,
  WorkspaceLease,
  WorkspacePort,
} from '../types.ts';
import { CoordError } from '../types.ts';

export interface IntegrateOptions {
  readonly strategy: IntegrateStrategy;
  readonly keepConflict?: boolean;
  readonly keepWorktree?: boolean;
  readonly dryRun?: boolean;
}

export interface IntegrateResult {
  readonly status: 'integrated' | 'discarded' | 'conflict';
  readonly dryRun?: boolean;
  readonly message?: string;
}

export interface WorkspaceIntegratorDeps {
  readonly store: CoordStore;
  readonly journal: JournalService;
  readonly workspace: WorkspacePort;
  readonly hooks?: CoordHooksPort | undefined;
  readonly now: () => number;
  /** Serialises integrations per repository root. */
  readonly withLock: KeyedMutex;
}

interface IntegrationTarget {
  readonly target: Participant;
  readonly lease: WorkspaceLease;
}

interface AppliedIntegration extends IntegrationTarget {
  readonly integrateOpts: IntegrateOptions;
  readonly result: IntegrateResult;
}

type AfterIntegrateResult = { readonly ok: true } | { readonly ok: false; readonly error: unknown };

function readTargetAndLease(store: CoordStore, participantId: ParticipantId): IntegrationTarget {
  const target = store.getParticipant(participantId);
  if (!target) {
    throw new CoordError('PARTICIPANT_NOT_FOUND', `no participant '${participantId}'`);
  }
  const lease = target.workspace ?? store.getWorkspaceByParticipant(target.id);
  if (!lease) {
    throw new CoordError('WORKTREE_UNAVAILABLE', `participant '${target.id}' has no isolated workspace`);
  }
  return { target, lease };
}

type NewIntegrationEvent = Omit<Parameters<CoordStore['appendEvent']>[0], 'ts'>;

function integrationEvent(applied: AppliedIntegration): NewIntegrationEvent {
  const { target, lease, integrateOpts, result } = applied;
  return {
    type: integrateOpts.strategy === 'discard' ? 'workspace.discarded' : 'workspace.integrated',
    rootId: target.rootId,
    subjectId: target.id,
    data: { workspaceId: lease.id, strategy: integrateOpts.strategy, status: result.status },
  };
}

/** Atomically commit the durable lease marker and its journal-store event. */
function commitIntegrationRecord(
  deps: WorkspaceIntegratorDeps,
  applied: AppliedIntegration,
): CoordEvent | undefined {
  const { store, journal, now } = deps;
  const { target, lease } = applied;
  const ts = now();
  let committed: CoordEvent | undefined;
  store.transaction(() => {
    store.markWorkspaceIntegrated(lease.id, ts);
    const freshTarget = store.getParticipant(target.id);
    if (freshTarget !== null) {
      store.putParticipant({
        ...freshTarget,
        workspace: { ...(freshTarget.workspace ?? lease), integratedAt: ts },
        updatedAt: ts,
      });
    }
    // Store and event commits share SQLite only through the canonical appendEvent
    // port. Nested transactions become savepoints.
    if (journal.publish !== undefined) {
      committed = store.appendEvent({ ...integrationEvent(applied), ts: now() });
    }
  });
  return committed;
}

/** Persist before publishing; a failed transaction leaves the source worktree retryable. */
async function persistIntegrationOutcome(
  deps: WorkspaceIntegratorDeps,
  applied: AppliedIntegration,
): Promise<void> {
  if (applied.result.status === 'conflict' || applied.integrateOpts.dryRun === true) return;
  const committed = commitIntegrationRecord(deps, applied);
  if (committed !== undefined && deps.journal.publish !== undefined) {
    deps.journal.publish(committed);
    return;
  }
  await deps.journal.append(integrationEvent(applied));
}

async function runAfterIntegrateHook(
  deps: WorkspaceIntegratorDeps,
  applied: AppliedIntegration,
): Promise<AfterIntegrateResult> {
  const { integrateOpts, result, target, lease } = applied;
  if (integrateOpts.dryRun === true || deps.hooks?.afterIntegrate === undefined) return { ok: true };
  try {
    await deps.hooks.afterIntegrate({
      participant: target,
      lease,
      strategy: integrateOpts.strategy,
      status: result.status,
    });
    return { ok: true };
  } catch (error) {
    return { ok: false, error };
  }
}

/** Cleanup follows both the durable record and notification, never a failed commit. */
async function cleanupAppliedIntegration(
  deps: WorkspaceIntegratorDeps,
  applied: AppliedIntegration,
  hookOutcome: AfterIntegrateResult,
): Promise<void> {
  const shouldCleanup =
    applied.result.status !== 'conflict' &&
    applied.integrateOpts.dryRun !== true &&
    applied.integrateOpts.keepWorktree !== true;
  if (!shouldCleanup) {
    if (!hookOutcome.ok) throw hookOutcome.error;
    return;
  }
  try {
    await deps.workspace.discard(applied.lease);
  } catch (error) {
    if (!hookOutcome.ok) {
      throw new AggregateError([hookOutcome.error, error], 'integration cleanup failed', {
        cause: hookOutcome.error,
      });
    }
    throw error;
  }
  if (!hookOutcome.ok) throw hookOutcome.error;
}

/** Apply one source, then commit, notify, and clean up in that order. */
async function finishWorkspaceIntegration(
  deps: WorkspaceIntegratorDeps,
  applied: AppliedIntegration,
): Promise<IntegrateResult> {
  await persistIntegrationOutcome(deps, applied);
  const hookOutcome = await runAfterIntegrateHook(deps, applied);
  await cleanupAppliedIntegration(deps, applied, hookOutcome);
  if (applied.result.status === 'conflict' && applied.integrateOpts.dryRun !== true) {
    throw new CoordError('WORKTREE_CONFLICT', applied.result.message ?? 'worktree integration conflict');
  }
  return applied.result;
}

async function applyIntegrationSource(
  deps: WorkspaceIntegratorDeps,
  target: IntegrationTarget,
  integrateOpts: IntegrateOptions,
): Promise<IntegrateResult> {
  // The integrator owns final cleanup; retain this exact source through the
  // git apply and every durable-record failure path.
  return deps.workspace.integrate(target.lease, { ...integrateOpts, keepWorktree: true });
}

export function createWorkspaceIntegrator(deps: WorkspaceIntegratorDeps) {
  return async function integrateWorkspace(
    participantId: ParticipantId,
    integrateOpts: IntegrateOptions,
  ): Promise<IntegrateResult> {
    const initial = readTargetAndLease(deps.store, participantId);
    return deps.withLock(initial.lease.rootCwd, async () => {
      const target = readTargetAndLease(deps.store, participantId);
      if (target.lease.integratedAt !== null) {
        throw new CoordError(
          'INVALID_STATE',
          `workspace '${target.lease.id}' was already integrated or discarded`,
        );
      }
      if (deps.hooks?.beforeIntegrate !== undefined) {
        const decision = await deps.hooks.beforeIntegrate({
          participant: target.target,
          lease: target.lease,
          strategy: integrateOpts.strategy,
        });
        if (decision?.cancel === true) {
          throw new CoordError('UNAUTHORISED', decision.reason ?? 'integration cancelled by hook');
        }
      }
      const result = await applyIntegrationSource(deps, target, integrateOpts);
      return finishWorkspaceIntegration(deps, { ...target, integrateOpts, result });
    });
  };
}
