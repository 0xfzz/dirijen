import { errorMessage } from '@dirijen/protocol';
import { attenuateChildCaps, attenuateChildScopes, isDescendant } from '../authority.ts';
import { agentPayer } from '../budget/service.ts';
import { buildAgentEnv, leaseLaunchEnv, sanitizeChildEnv } from '../config/env-contract.ts';
import { newParticipantId, participantAddress } from '../ids.ts';
import { isActiveWorkerSlot, isTerminalParticipantState, transitionParticipant } from '../participant/fsm.ts';
import type { CoordCaps, LeaseClaims, Participant, SpawnParticipantInput, WorkspaceLease } from '../types.ts';
import {
  ALL_COORD_SCOPES,
  COORDINATOR_DEFAULT_SCOPES,
  CoordError,
  DEFAULT_COORD_CAPS,
  PARTICIPANT_DEFAULT_SCOPES,
} from '../types.ts';
import type { createParticipantOperations } from './operations.ts';
import type { ParticipantService, ParticipantServiceOptions } from './shared.ts';
import { buildDispatchEnvelope } from './shared.ts';

type Ops = ReturnType<typeof createParticipantOperations>;

export interface SpawnDeps {
  readonly now: () => number;
  readonly endpointResolver: () => string | undefined;
  readonly sessionTokenCache: Map<string, { token: string; participant: Participant }>;
  readonly store: ParticipantServiceOptions['store'];
  readonly journal: ParticipantServiceOptions['journal'];
  readonly authority: ParticipantServiceOptions['authority'];
  readonly catalog: ParticipantServiceOptions['catalog'];
  readonly dirijen: ParticipantServiceOptions['dirijen'];
  readonly workspace: ParticipantServiceOptions['workspace'];
  readonly hooks: ParticipantServiceOptions['hooks'];
  readonly stateDir: ParticipantServiceOptions['stateDir'];
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly cleanupCreatedSession: Ops['cleanupCreatedSession'];
  readonly ensureRootCoordinator: Ops['ensureRootCoordinator'];
  readonly assertWithinRunBudgets: Ops['assertWithinRunBudgets'];
  readonly budget: ParticipantServiceOptions['budget'];
  readonly uniqueNameInRoot: Ops['uniqueNameInRoot'];
  readonly dispatchTurnAsync: Ops['dispatchTurnAsync'];
  readonly markFailed: ParticipantServiceOptions['watch']['markFailed'];
}

export function createSpawn(deps: SpawnDeps): ParticipantService['spawn'] {
  const {
    now,
    endpointResolver,
    sessionTokenCache,
    store,
    journal,
    authority,
    catalog,
    dirijen,
    workspace,
    hooks,
    stateDir,
    env,
    cleanupCreatedSession,
    ensureRootCoordinator,
    assertWithinRunBudgets,
    budget,
    uniqueNameInRoot,
    dispatchTurnAsync,
    markFailed,
  } = deps;
  return async (input: SpawnParticipantInput, callerClaims?: LeaseClaims) => {
    if (callerClaims !== undefined && callerClaims.kind !== 'coordinator') {
      if (input.rootId !== undefined && input.rootId !== callerClaims.rootId) {
        throw new CoordError('UNAUTHORISED', 'non-coordinator cannot spawn into another root');
      }
      if (
        input.parentId !== undefined &&
        input.parentId !== callerClaims.subjectId &&
        !isDescendant(store, callerClaims.subjectId, input.parentId)
      ) {
        throw new CoordError('UNAUTHORISED', 'non-coordinator cannot spoof parentId');
      }
    }

    // An agent's own run must be open, whatever run it spawns into.
    const payerId = agentPayer(budget, callerClaims);

    const requestedRootId =
      callerClaims !== undefined && callerClaims.kind !== 'coordinator'
        ? callerClaims.rootId
        : (input.rootId ?? callerClaims?.rootId);
    const rootCoord = ensureRootCoordinator(input.cwd, requestedRootId, payerId);
    const rootId = rootCoord.id;
    const idempotencyKey =
      input.idempotencyKey !== undefined && input.idempotencyKey.trim() !== ''
        ? input.idempotencyKey.trim()
        : undefined;
    if (idempotencyKey !== undefined) {
      const existing = store.getParticipantByIdempotencyKey(rootId, idempotencyKey);
      if (existing !== null) return existing;
    }

    const deferPrompt = input.deferPrompt === true;
    const brief = input.brief ?? '';
    if (!deferPrompt && brief.trim() === '') {
      throw new CoordError('INVALID_STATE', 'spawn brief is required unless deferPrompt is true');
    }
    // A coordinator spawning into a run it just created has no seat there: that run's own
    // coordinator is the parent.
    const callerSeat =
      callerClaims !== undefined && callerClaims.rootId === rootId ? callerClaims.subjectId : rootId;
    const parentId = input.parentId ?? callerSeat;
    const parent = store.getParticipant(parentId) ?? rootCoord;
    if (parent.rootId !== rootId) {
      throw new CoordError(
        'UNAUTHORISED',
        'parentId belongs to a different root',
        undefined,
        'Pass the rootId of the run that parentId is in, or leave parentId out.',
      );
    }
    const depth = parent.depth + 1;

    const effectiveClaims: LeaseClaims = callerClaims ?? {
      leaseId: 'lse_coord' as LeaseClaims['leaseId'],
      subjectId: rootId,
      kind: 'coordinator',
      rootId,
      parentId: null,
      depth: 0,
      scopes: COORDINATOR_DEFAULT_SCOPES,
      caps: DEFAULT_COORD_CAPS,
    };

    const childCaps: CoordCaps = attenuateChildCaps(effectiveClaims.caps, input.caps);
    const requestedScopes =
      input.inspectParticipantIds !== undefined && input.inspectParticipantIds.length > 0
        ? [...new Set([...(input.scopes ?? PARTICIPANT_DEFAULT_SCOPES), 'workspace-diff' as const])]
        : input.scopes;
    const childScopes = attenuateChildScopes(effectiveClaims.scopes, requestedScopes);

    const dependsOn = input.dependsOn?.filter((depId) => depId.trim() !== '');
    if (dependsOn !== undefined && dependsOn.length > 0) {
      for (const depId of dependsOn) {
        const dep = store.getParticipant(depId);
        if (dep === null) {
          throw new CoordError('PARTICIPANT_NOT_FOUND', `dependency participant '${depId}' not found`);
        }
        if (dep.rootId !== rootId) {
          throw new CoordError(
            'TARGET_IN_OTHER_RUN',
            `dependency participant '${depId}' belongs to another root`,
          );
        }
        if ((dep.state === 'failed' || dep.state === 'cancelled') && input.onDepFailure !== 'run_anyway') {
          throw new CoordError(
            'INVALID_STATE',
            `dependency participant '${depId}' already ended in state '${dep.state}'`,
          );
        }
      }
    }
    if (input.fromParticipantId !== undefined) {
      const src = store.getParticipant(input.fromParticipantId);
      if (src === null || src.rootId !== rootId) {
        throw new CoordError(
          'PARTICIPANT_NOT_FOUND',
          `fromParticipantId '${input.fromParticipantId}' not found in run '${rootId}'`,
        );
      }
    }
    if (input.inspectParticipantIds !== undefined) {
      for (const inspectId of input.inspectParticipantIds) {
        const target = store.getParticipant(inspectId);
        if (target === null || target.rootId !== rootId) {
          throw new CoordError(
            'PARTICIPANT_NOT_FOUND',
            `inspectParticipantId '${inspectId}' not found in run '${rootId}'`,
          );
        }
      }
    }

    if (depth > childCaps.maxDepth) {
      throw new CoordError(
        'MAX_DEPTH_EXCEEDED',
        `spawn depth ${depth} exceeds maxDepth ${childCaps.maxDepth}`,
      );
    }
    if (store.countParticipantsByRoot(rootId) >= childCaps.maxParticipants) {
      throw new CoordError(
        'CAP_EXCEEDED',
        `root '${rootId}' reached maxParticipants (${childCaps.maxParticipants})`,
      );
    }
    assertWithinRunBudgets(rootId, childCaps, deferPrompt ? 0 : 1);

    const resolved = await catalog.resolveSpawnTarget({
      ...(input.profileId !== undefined ? { profileId: input.profileId } : {}),
      ...(input.match !== undefined ? { match: input.match } : {}),
      ...(input.adapterId !== undefined ? { adapterId: input.adapterId } : {}),
      ...(input.model !== undefined ? { model: input.model } : {}),
      ...(input.maxCostTier !== undefined ? { maxCostTier: input.maxCostTier } : {}),
      cwd: input.cwd,
      // Only broker-dispatched agent leases are catalog consumers; internal
      // host/recipe calls without callerClaims act with host catalog authority.
      claims: callerClaims ?? { ...effectiveClaims, scopes: ALL_COORD_SCOPES },
    });

    if (hooks?.beforeSpawn !== undefined) {
      const decision = await hooks.beforeSpawn({ input, resolved, rootId });
      if (decision?.cancel === true) {
        throw new CoordError('UNAUTHORISED', decision.reason ?? 'spawn cancelled by hook');
      }
    }

    // A plugin may rewrite the brief's wording; it cannot change who the child is or what it may do.
    let dispatchBrief = brief;
    if (!deferPrompt && hooks?.beforeDispatch !== undefined) {
      const decision = await hooks.beforeDispatch({ input, brief });
      if (decision?.cancel === true) {
        throw new CoordError('UNAUTHORISED', decision.reason ?? 'dispatch cancelled by hook');
      }
      if (decision?.brief !== undefined && decision.brief.trim() !== '') dispatchBrief = decision.brief;
    }

    const participantId = newParticipantId();
    const effort = input.effort ?? resolved.effort;
    const permissionMode = input.permissionMode ?? resolved.permissionMode;

    let workspaceLease: WorkspaceLease | undefined;
    let issuedLeaseToken: string | undefined;
    let createdSessionId: string | null = null;
    let persistedParticipant: Participant | null = null;

    try {
      if (input.workspaceMode === 'isolated' || input.workspaceMode === 'readonly') {
        if (!workspace) {
          throw new CoordError(
            'WORKTREE_UNAVAILABLE',
            `${input.workspaceMode} workspace requested but WorkspacePort is not configured`,
          );
        }
        const initialSlug = uniqueNameInRoot(rootId, input.name) ?? participantId;
        workspaceLease = await workspace.create({
          rootCwd: input.cwd,
          participantId,
          rootId,
          slug: initialSlug,
          ...(input.includeDirty !== undefined ? { includeDirty: input.includeDirty } : {}),
          ...(input.baseRef !== undefined ? { baseRef: input.baseRef } : {}),
          ...(input.fromParticipantId !== undefined ? { fromParticipantId: input.fromParticipantId } : {}),
          ...(input.workspaceMode === 'readonly' ? { readonly: true } : {}),
        });
      }

      const lease = await authority.issue({
        subjectId: participantId,
        kind: 'participant',
        rootId,
        parentId: parent.id,
        depth,
        scopes: childScopes,
        caps: childCaps,
      });
      issuedLeaseToken = lease.token;

      const resolvedEndpoint = endpointResolver();
      const baseEnv = buildAgentEnv({
        participant: {
          id: participantId,
          rootId,
          role: input.role,
          parentId: parent.id,
          depth,
        },
        token: lease.token,
        ...(resolvedEndpoint !== undefined ? { endpoint: resolvedEndpoint } : {}),
        ...(stateDir !== undefined ? { stateDir } : {}),
      });
      // Passed as agent env so a caller-supplied PORT cannot collide with another lease.
      const childEnv = sanitizeChildEnv(env, { ...baseEnv, ...leaseLaunchEnv(workspaceLease) }, input.env);

      if (dirijen) {
        const session = await dirijen.sessions.create({
          adapterId: resolved.adapterId,
          ...(resolved.model !== null ? { model: resolved.model } : {}),
          ...(effort !== undefined ? { effort } : {}),
          ...(permissionMode !== undefined ? { permissionMode } : {}),
          onNoAnswer: 'deny',
          cwd: workspaceLease?.worktreePath ?? input.cwd,
          ...(parent.sessionId !== null ? { parentSessionId: parent.sessionId } : {}),
          env: childEnv,
          ...(workspaceLease !== undefined ? { addDirs: [input.cwd] } : {}),
        });
        createdSessionId = session.id;
      }

      const commitOutcome = store.transaction(() => {
        if (idempotencyKey !== undefined) {
          const racedExisting = store.getParticipantByIdempotencyKey(rootId, idempotencyKey);
          if (racedExisting !== null) {
            return {
              participant: racedExisting,
              shouldQueue: false,
              envelope: undefined,
              deduplicated: true,
            };
          }
        }
        const currentInRoot = store.listParticipants({ rootId });
        if (currentInRoot.length >= childCaps.maxParticipants) {
          throw new CoordError(
            'CAP_EXCEEDED',
            `root '${rootId}' reached maxParticipants (${childCaps.maxParticipants})`,
          );
        }
        const name = uniqueNameInRoot(rootId, input.name);
        const activeCount = currentInRoot.filter((p) => isActiveWorkerSlot(p)).length;
        const byId = new Map(currentInRoot.map((p) => [p.id, p]));
        const hasPendingDep =
          dependsOn?.some((depId) => {
            const st = byId.get(depId)?.state;
            return st !== undefined && !isTerminalParticipantState(st);
          }) ?? false;
        const shouldQueue = !deferPrompt && (hasPendingDep || activeCount >= childCaps.maxConcurrent);
        if (!deferPrompt && !shouldQueue) {
          assertWithinRunBudgets(rootId, childCaps, 1);
        }
        const ts = now();

        const participant: Participant = {
          id: participantId,
          address: participantAddress(participantId),
          rootId,
          parentId: parent.id,
          depth,
          role: input.role,
          ...(name !== undefined ? { name } : {}),
          sessionId: createdSessionId,
          ...(resolved.profileId !== undefined ? { profileId: resolved.profileId } : {}),
          adapterId: resolved.adapterId,
          model: resolved.model,
          ...(effort !== undefined ? { effort } : {}),
          costTier: resolved.costTier,
          cwd: workspaceLease?.worktreePath ?? input.cwd,
          state: deferPrompt ? 'waiting' : shouldQueue ? 'queued' : 'running',
          turnCount: deferPrompt || shouldQueue ? 0 : 1,
          caps: childCaps,
          ...(input.autoSettle !== undefined ? { autoSettle: input.autoSettle } : {}),
          ...(input.wakeParentOnEvent !== undefined ? { wakeParentOnEvent: input.wakeParentOnEvent } : {}),
          ...(workspaceLease !== undefined ? { workspace: workspaceLease } : {}),
          ...(dependsOn !== undefined && dependsOn.length > 0 ? { dependsOn } : {}),
          ...(input.onDepFailure !== undefined ? { onDepFailure: input.onDepFailure } : {}),
          ...(input.inspectParticipantIds !== undefined && input.inspectParticipantIds.length > 0
            ? { inspectParticipantIds: input.inspectParticipantIds }
            : {}),
          ...(input.meta !== undefined ? { meta: input.meta } : {}),
          createdAt: ts,
          updatedAt: ts,
        };
        store.putParticipant(participant, idempotencyKey);
        const envelope = !deferPrompt
          ? buildDispatchEnvelope(participant, dispatchBrief, childCaps.maxCostTier)
          : undefined;
        if (shouldQueue && envelope !== undefined) {
          store.setQueuedBrief(participant.id, { brief: envelope, timeoutMs: childCaps.turnTimeoutMs });
        }
        return { participant, shouldQueue, envelope, deduplicated: false };
      });

      if (commitOutcome.deduplicated) {
        await cleanupCreatedSession(createdSessionId);
        if (issuedLeaseToken !== undefined) await authority.revoke(participantId);
        if (workspaceLease !== undefined && workspace) await workspace.discard(workspaceLease);
        return commitOutcome.participant;
      }

      const { participant, shouldQueue, envelope } = commitOutcome;
      persistedParticipant = participant;
      if (createdSessionId !== null && issuedLeaseToken !== undefined) {
        sessionTokenCache.set(createdSessionId, { token: issuedLeaseToken, participant });
      }

      await journal.append({
        type: 'participant.spawned',
        rootId: participant.rootId,
        subjectId: participant.id,
        data: {
          participantId: participant.id,
          address: participant.address,
          role: participant.role,
          ...(participant.name !== undefined ? { name: participant.name } : {}),
          ...(participant.profileId !== undefined ? { profileId: participant.profileId } : {}),
          adapterId: participant.adapterId,
          model: participant.model,
          costTier: participant.costTier,
          sessionId: participant.sessionId,
          cwd: participant.cwd,
          state: participant.state,
          ...(deferPrompt ? { deferred: true } : {}),
        },
      });

      if (!deferPrompt && envelope !== undefined && !shouldQueue) {
        await dispatchTurnAsync(participant, envelope, childCaps.turnTimeoutMs);
        await journal.append({
          type: 'participant.prompted',
          rootId: participant.rootId,
          subjectId: participant.id,
          data: { participantId: participant.id, turnCount: participant.turnCount },
        });
      }

      if (hooks?.afterSpawn !== undefined) {
        await hooks.afterSpawn({ participant });
      }

      return participant;
    } catch (error) {
      if (persistedParticipant !== null) {
        const participant = persistedParticipant;
        const message = errorMessage(error);
        if (createdSessionId !== null) sessionTokenCache.delete(createdSessionId);
        try {
          store.setQueuedBrief(participant.id, null);
        } catch {
          // Preserve the original spawn failure; the terminal state below remains authoritative.
        }
        try {
          await markFailed(participant.id, message, 'spawn_post_commit');
        } catch {
          // A journal or secondary settlement side effect may be the original failure.
        }
        const current = store.getParticipant(participant.id);
        if (current !== null && !isTerminalParticipantState(current.state)) {
          transitionParticipant(
            store,
            participant.id,
            'failed',
            () => ({ error: message, updatedAt: now() }),
            { skipIfTerminal: true },
          );
        }
        if (issuedLeaseToken !== undefined) {
          try {
            await authority.revoke(participantId);
          } catch {
            // The persisted terminal participant and retained evidence take precedence over cleanup.
          }
        }
        if (createdSessionId !== null && dirijen) {
          try {
            await dirijen.sessions.interrupt(createdSessionId);
          } catch {
            // Keep the session record: the participant may fail before its first turn starts.
          }
        }
        // The participant is already durable. Retain its session and workspace so operators can
        // inspect or recover the failed spawn; deleting either would make the persisted receipt lie.
        throw error;
      }

      await cleanupCreatedSession(createdSessionId);
      if (issuedLeaseToken !== undefined) {
        try {
          await authority.revoke(participantId);
        } catch {
          // Best-effort lease cleanup.
        }
      }
      if (workspaceLease !== undefined && workspace) {
        try {
          await workspace.discard(workspaceLease);
        } catch {
          // Best-effort worktree cleanup.
        }
      }
      throw error;
    }
  };
}
