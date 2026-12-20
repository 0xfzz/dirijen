/**
 * P1 — Participant.
 *
 * Addressable agent identity bound to a Dirijen session and an explicit
 * `(adapterId, model, costTier)` resolved through P9 Agent Catalog.
 */

import { errorMessage } from '@dirijen/protocol';
import { Cause, Effect, Fiber } from 'effect';
import { attenuateChildCaps, attenuateChildScopes, isDescendant } from './authority.ts';
import { newParticipantId, participantAddress } from './ids.ts';
import { createParticipantOperations } from './participant/operations.ts';
import type { ParticipantService, ParticipantServiceOptions } from './participant/shared.ts';
import { createSpawn } from './participant/spawn.ts';
import {
  isActiveWorkerSlot,
  isRootCoordinator,
  isTerminalParticipantState,
  transitionParticipant,
} from './participant-fsm.ts';

export type { ParticipantService, ParticipantServiceOptions };

import type { AttachParticipantInput, LeaseClaims, Participant } from './types.ts';
import {
  ALL_COORD_SCOPES,
  CoordError,
  DEFAULT_COORD_CAPS,
  PARTICIPANT_DEFAULT_CAPS,
  PARTICIPANT_DEFAULT_SCOPES,
} from './types.ts';
export function createParticipantService(opts: ParticipantServiceOptions): ParticipantService {
  const {
    store,
    journal,
    mailbox,
    authority,
    catalog,
    watch,
    parentWake,
    dirijen,
    workspace,
    hooks,
    stateDir,
  } = opts;
  const now = opts.now ?? (() => Date.now());
  let endpointResolver: () => string | undefined = () => opts.endpoint;
  let closed = false;
  const background = new Set<Fiber.Fiber<void>>();

  const sessionTokenCache = new Map<string, { token: string; participant: Participant }>();

  const {
    ensureSessionTokenCached,
    cleanupCreatedSession,
    recycleIdleHandleForEnv,
    ensureRootCoordinator,
    assertWithinRunBudgets,
    uniqueNameInRoot,
    dispatchTurnAsync,
    promoteNextQueued,
    get,
    resolve,
    list,
    close,
    launchOverrideForSession,
  } = createParticipantOperations({
    store,
    journal,
    authority,
    watch,
    ...(parentWake !== undefined ? { parentWake } : {}),
    ...(hooks !== undefined ? { hooks } : {}),
    ...(dirijen !== undefined ? { dirijen } : {}),
    ...(stateDir !== undefined ? { stateDir } : {}),
    now,
    isClosed: () => closed,
    getEndpoint: () => endpointResolver(),
    sessionTokenCache,
  });

  const spawn = createSpawn({
    now,
    endpointResolver: () => endpointResolver(),
    sessionTokenCache,
    store,
    journal,
    authority,
    catalog,
    dirijen,
    workspace,
    hooks,
    stateDir,
    cleanupCreatedSession,
    ensureRootCoordinator,
    assertWithinRunBudgets,
    uniqueNameInRoot,
    dispatchTurnAsync,
  });
  const attach: ParticipantService['attach'] = async (
    input: AttachParticipantInput,
    callerClaims?: LeaseClaims,
  ) => {
    const cwd = input.cwd ?? process.cwd();
    const isNonCoordCaller = callerClaims !== undefined && callerClaims.kind !== 'coordinator';
    if (isNonCoordCaller && input.rootId !== undefined && input.rootId !== callerClaims.rootId) {
      throw new CoordError('UNAUTHORISED', 'non-coordinator cannot attach into another root');
    }

    if (input.sessionId === undefined) {
      if (isNonCoordCaller) {
        throw new CoordError('UNAUTHORISED', 'non-coordinator attach requires a sessionId');
      }
      const existingRoot =
        input.rootId !== undefined ? store.getParticipant(input.rootId) : store.findCoordinatorByCwd(cwd);
      if (existingRoot && existingRoot.sessionId === null) {
        return existingRoot;
      }
      return ensureRootCoordinator(cwd, input.rootId);
    }

    const existingBySession = store.getParticipantBySessionId(input.sessionId);
    if (existingBySession !== null) {
      const targetRoot = isNonCoordCaller ? callerClaims.rootId : input.rootId;
      if (targetRoot !== undefined && existingBySession.rootId !== targetRoot) {
        throw new CoordError(
          'TARGET_IN_OTHER_RUN',
          `session '${input.sessionId}' is already attached to run '${existingBySession.rootId}'`,
          'Detach it from that run or choose another session.',
        );
      }
      if (!sessionTokenCache.has(input.sessionId)) {
        await recycleIdleHandleForEnv(input.sessionId);
        await ensureSessionTokenCached(existingBySession);
      }
      return existingBySession;
    }

    const parentBySession =
      input.parentSessionId !== undefined ? store.getParticipantBySessionId(input.parentSessionId) : null;
    const requestedRootId = isNonCoordCaller
      ? callerClaims.rootId
      : (input.rootId ?? parentBySession?.rootId);
    const rootCoord = ensureRootCoordinator(cwd, requestedRootId);
    const parentId = isNonCoordCaller
      ? (input.parentId ?? callerClaims.subjectId)
      : (input.parentId ?? parentBySession?.id ?? rootCoord.id);
    if (
      isNonCoordCaller &&
      parentId !== callerClaims.subjectId &&
      !isDescendant(store, callerClaims.subjectId, parentId)
    ) {
      throw new CoordError('UNAUTHORISED', 'non-coordinator cannot spoof attach parentId');
    }
    const parent = store.getParticipant(parentId) ?? rootCoord;
    if (parent.rootId !== rootCoord.id) {
      throw new CoordError('UNAUTHORISED', 'parentId belongs to a different root');
    }
    const depth = parent.depth + 1;
    const caps = isNonCoordCaller
      ? attenuateChildCaps(callerClaims.caps, PARTICIPANT_DEFAULT_CAPS)
      : PARTICIPANT_DEFAULT_CAPS;
    const scopes = isNonCoordCaller
      ? attenuateChildScopes(callerClaims.scopes, PARTICIPANT_DEFAULT_SCOPES)
      : PARTICIPANT_DEFAULT_SCOPES;
    if (depth > caps.maxDepth) {
      throw new CoordError('MAX_DEPTH_EXCEEDED', `attach depth ${depth} exceeds maxDepth ${caps.maxDepth}`);
    }
    if (store.countParticipantsByRoot(rootCoord.id) >= caps.maxParticipants) {
      throw new CoordError(
        'CAP_EXCEEDED',
        `root '${rootCoord.id}' reached maxParticipants (${caps.maxParticipants})`,
      );
    }

    await recycleIdleHandleForEnv(input.sessionId);

    let adapterId: string | null = null;
    let model: string | null = null;
    let sessionCwd = cwd;
    if (dirijen) {
      const session = await dirijen.sessions.get(input.sessionId);
      adapterId = session.adapterId;
      model = session.model ?? null;
      sessionCwd = session.cwd;
    }

    const attachSessionId = input.sessionId;
    const participant = store.transaction(() => {
      const raced = store.getParticipantBySessionId(attachSessionId);
      if (raced !== null) {
        if (raced.rootId !== rootCoord.id) {
          throw new CoordError(
            'TARGET_IN_OTHER_RUN',
            `session '${attachSessionId}' is already attached to run '${raced.rootId}'`,
          );
        }
        return raced;
      }
      if (store.countParticipantsByRoot(rootCoord.id) >= caps.maxParticipants) {
        throw new CoordError(
          'CAP_EXCEEDED',
          `root '${rootCoord.id}' reached maxParticipants (${caps.maxParticipants})`,
        );
      }
      const id = newParticipantId();
      const name = uniqueNameInRoot(rootCoord.id, input.name);
      const ts = now();
      const created: Participant = {
        id,
        address: participantAddress(id),
        rootId: rootCoord.id,
        parentId: parent.id,
        depth,
        role: input.role,
        ...(name !== undefined ? { name } : {}),
        sessionId: attachSessionId,
        adapterId,
        model,
        cwd: sessionCwd,
        state: 'waiting',
        turnCount: 0,
        caps,
        ...(input.autoSettle !== undefined ? { autoSettle: input.autoSettle } : {}),
        createdAt: ts,
        updatedAt: ts,
      };
      store.putParticipant(created);
      return created;
    });

    const lease = await authority.issue({
      subjectId: participant.id,
      kind: 'participant',
      rootId: participant.rootId,
      parentId: participant.parentId,
      depth: participant.depth,
      scopes,
      caps,
    });
    sessionTokenCache.set(input.sessionId, { token: lease.token, participant });
    await watch.watch(participant.id);

    await journal.append({
      type: 'participant.spawned',
      rootId: participant.rootId,
      subjectId: participant.id,
      data: {
        participantId: participant.id,
        address: participant.address,
        role: participant.role,
        sessionId: participant.sessionId,
        attached: true,
      },
    });
    return participant;
  };

  const ensureOriginRun: ParticipantService['ensureOriginRun'] = async (input) => {
    const sessionId = input.sessionId.trim();
    if (sessionId === '') {
      throw new CoordError('INVALID_STATE', 'originSessionId is required');
    }
    const existing = store.getParticipantBySessionId(sessionId);
    if (existing !== null) {
      if (existing.role === 'coordinator' && existing.parentId === null && existing.rootId === existing.id) {
        if (!sessionTokenCache.has(sessionId)) {
          await recycleIdleHandleForEnv(sessionId, input.allowWorkingSession === true);
          await ensureSessionTokenCached(existing);
        }
        await watch.watch(existing.id);
        return existing;
      }
      throw new CoordError(
        'TARGET_IN_OTHER_RUN',
        `session '${sessionId}' is already attached to run '${existing.rootId}'`,
        'Use a session that is not already part of another coordination run as the origin chat.',
      );
    }

    let cwd = input.cwd;
    if ((cwd === undefined || cwd === '') && dirijen) {
      try {
        cwd = (await dirijen.sessions.get(sessionId)).cwd;
      } catch {
        // Fall back to process cwd when the session cannot be looked up.
      }
    }
    const resolvedCwd = cwd !== undefined && cwd !== '' ? cwd : process.cwd();
    await recycleIdleHandleForEnv(sessionId, input.allowWorkingSession === true);

    const ts = now();
    const id = newParticipantId();
    const coordinator: Participant = {
      id,
      address: participantAddress(id),
      rootId: id,
      parentId: null,
      depth: 0,
      role: 'coordinator',
      ...(input.name !== undefined && input.name.trim() !== '' ? { name: input.name.trim() } : {}),
      sessionId,
      adapterId: null,
      model: null,
      cwd: resolvedCwd,
      state: 'running',
      turnCount: 0,
      caps: DEFAULT_COORD_CAPS,
      autoSettle: 'explicit_only',
      createdAt: ts,
      updatedAt: ts,
    };
    store.transaction(() => {
      store.putParticipant(coordinator);
      if (store.getRun(coordinator.id) === null) {
        store.putRun({
          id: coordinator.id,
          originSessionId: sessionId,
          cwd: resolvedCwd,
          kind: 'origin',
          ...(input.name !== undefined && input.name.trim() !== '' ? { title: input.name.trim() } : {}),
          state: 'active',
          deadlineAt: null,
          createdAt: ts,
          updatedAt: ts,
        });
      }
    });
    const lease = await authority.issue({
      subjectId: coordinator.id,
      kind: 'coordinator',
      rootId: coordinator.rootId,
      depth: 0,
      scopes: ALL_COORD_SCOPES,
      caps: DEFAULT_COORD_CAPS,
    });
    sessionTokenCache.set(sessionId, { token: lease.token, participant: coordinator });
    await journal.append({
      type: 'participant.spawned',
      rootId: coordinator.rootId,
      subjectId: coordinator.id,
      data: {
        participantId: coordinator.id,
        address: coordinator.address,
        role: coordinator.role,
        sessionId,
        state: coordinator.state,
        attached: true,
        origin: true,
      },
    });
    await watch.watch(coordinator.id);
    return coordinator;
  };

  const rehydrateActiveTokens: ParticipantService['rehydrateActiveTokens'] = async () => {
    const all = store.listParticipants();
    for (const p of all) {
      if (p.sessionId !== null && !isTerminalParticipantState(p.state)) {
        await ensureSessionTokenCached(p);
      }
    }
  };

  const prompt: ParticipantService['prompt'] = async (id, text, promptOpts = {}) => {
    const tx = transitionParticipant(
      store,
      id,
      'running',
      (participant) => {
        if (participant.sessionId === null) {
          throw new CoordError('INVALID_STATE', `participant '${id}' is virtual and has no session`);
        }
        const maxTurns =
          participant.caps?.maxTurnsPerParticipant ?? DEFAULT_COORD_CAPS.maxTurnsPerParticipant;
        if (participant.parentId !== null && participant.turnCount >= maxTurns) {
          throw new CoordError(
            'CAP_EXCEEDED',
            `participant '${id}' reached maxTurnsPerParticipant (${maxTurns})`,
          );
        }
        assertWithinRunBudgets(participant.rootId, participant.caps, 1);
        if (participant.state === 'queued' && !isRootCoordinator(participant)) {
          const maxConcurrent = participant.caps?.maxConcurrent ?? DEFAULT_COORD_CAPS.maxConcurrent;
          const activeCount = store
            .listParticipants({ rootId: participant.rootId })
            .filter((p) => isActiveWorkerSlot(p)).length;
          if (activeCount >= maxConcurrent) {
            throw new CoordError(
              'CAP_EXCEEDED',
              `root '${participant.rootId}' reached maxConcurrent (${maxConcurrent})`,
            );
          }
        }
        return {
          turnCount: participant.turnCount + 1,
          clearTerminalMetadata: true,
          updatedAt: now(),
        };
      },
      { throwIfMissing: true },
    );
    if (tx === null) return;
    const { previous, updated } = tx;
    store.setQueuedBrief(updated.id, null);
    if (previous.state === 'cancelled' && updated.sessionId !== null) {
      sessionTokenCache.delete(updated.sessionId);
    }
    await ensureSessionTokenCached(updated);

    const turnTimeoutMs = updated.caps?.turnTimeoutMs ?? DEFAULT_COORD_CAPS.turnTimeoutMs;
    if (dirijen && promptOpts.onBusy === 'steer' && updated.sessionId !== null) {
      const steerSessionId = updated.sessionId;
      await watch.watch(updated.id);
      watch.armTimeout(updated.id, turnTimeoutMs);
      const steerFiber = Effect.runFork(
        Effect.promise(() => dirijen.sessions.steer(steerSessionId, text)).pipe(
          Effect.asVoid,
          Effect.catchCause((cause) =>
            Effect.gen(function* () {
              if (closed || Cause.hasInterruptsOnly(cause)) return;
              const message = errorMessage(Cause.squash(cause));
              yield* Effect.promise(() => watch.markFailed(updated.id, message));
            }),
          ),
        ),
      );
      background.add(steerFiber);
      void Effect.runPromise(Fiber.await(steerFiber)).then(
        () => background.delete(steerFiber),
        () => background.delete(steerFiber),
      );
    } else {
      await dispatchTurnAsync(updated, text, turnTimeoutMs, {
        onBusy: promptOpts.onBusy ?? 'queue',
      });
    }

    await journal.append({
      type: 'participant.prompted',
      rootId: updated.rootId,
      subjectId: updated.id,
      data: { participantId: updated.id, turnCount: updated.turnCount },
    });
  };

  const cancel: ParticipantService['cancel'] = async (id, reason, cancelOpts = {}) => {
    const participant = store.getParticipant(id);
    if (!participant) {
      throw new CoordError('PARTICIPANT_NOT_FOUND', `no participant '${id}'`);
    }
    if (hooks?.beforeCancel !== undefined) {
      const decision = await hooks.beforeCancel({
        participant,
        ...(reason !== undefined ? { reason } : {}),
        ...(cancelOpts.cascade !== undefined ? { cascade: cancelOpts.cascade } : {}),
      });
      if (decision?.cancel === true) {
        throw new CoordError('UNAUTHORISED', decision.reason ?? 'cancel rejected by hook');
      }
    }

    store.setQueuedBrief(id, null);
    watch.evictParticipant(id, participant.sessionId);
    if (participant.sessionId !== null) {
      sessionTokenCache.delete(participant.sessionId);
    }

    if (dirijen && participant.sessionId !== null) {
      try {
        await dirijen.sessions.interrupt(participant.sessionId);
      } catch {
        // Already idle.
      }
    }

    const pendingAsks = store.listMessages({
      from: participant.address,
      rootId: participant.rootId,
      status: ['pending', 'delivered'],
      kind: ['question', 'escalation'],
    });
    for (const msg of pendingAsks) {
      await mailbox.expire(msg.id);
    }

    await authority.revoke(participant.id);

    const tx = transitionParticipant(
      store,
      id,
      'cancelled',
      () => ({
        ...(reason !== undefined ? { error: reason } : {}),
        updatedAt: now(),
      }),
      { skipIfTerminal: true },
    );
    if (tx !== null) {
      const cancelled = tx.updated;
      await journal.append({
        type: 'participant.cancelled',
        rootId: cancelled.rootId,
        subjectId: cancelled.id,
        data: { participantId: cancelled.id, ...(reason !== undefined ? { reason } : {}) },
      });
      await journal.append({
        type: 'participant.settled',
        rootId: cancelled.rootId,
        subjectId: cancelled.id,
        data: { participantId: cancelled.id, state: 'cancelled', outcome: 'failed' },
      });
      await hooks?.onSettled?.({ participant: cancelled, source: 'cancel' });
      if (hooks?.afterCancel !== undefined) {
        await hooks.afterCancel({
          participant: cancelled,
          ...(reason !== undefined ? { reason } : {}),
        });
      }
    }

    if (cancelOpts.cascade === true) {
      const children = store.listParticipants({ rootId: participant.rootId, parentId: participant.id });
      for (const child of children) {
        if (!isTerminalParticipantState(child.state)) {
          await cancel(child.id, reason ?? 'parent_cancelled', { cascade: true });
        }
      }
    }

    await promoteNextQueued(participant.rootId);
  };

  return {
    spawn,
    attach,
    get,
    resolve,
    list,
    prompt,
    cancel,
    close,
    promoteNextQueued,
    ensureOriginRun,
    rehydrateActiveTokens,
    launchOverrideForSession,
    setEndpointResolver(fn) {
      endpointResolver = fn;
    },
    shutdown() {
      closed = true;
      for (const fiber of background) fiber.interruptUnsafe();
      background.clear();
      sessionTokenCache.clear();
    },
  };
}
