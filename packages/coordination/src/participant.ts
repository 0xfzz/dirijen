/**
 * P1 — Participant.
 *
 * Addressable agent identity bound to a Dirijen session and an explicit
 * `(adapterId, model, costTier)` resolved through P9 Agent Catalog.
 */

import { errorMessage } from '@dirijen/protocol';
import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import { newParticipantId } from './ids.ts';
import { createAdopt } from './participant/adopt.ts';
import { createAttach } from './participant/attach.ts';
import { createRootCoordinator } from './participant/coordinator.ts';
import {
  isActiveWorkerSlot,
  isRootCoordinator,
  isTerminalParticipantState,
  transitionParticipant,
} from './participant/fsm.ts';
import { createParticipantOperations } from './participant/operations.ts';
import { createSessionLeases } from './participant/session-leases.ts';
import type {
  ParticipantService,
  ParticipantServiceOptions,
  SessionActorLease,
} from './participant/shared.ts';
import { createSpawn } from './participant/spawn.ts';
import { type SettlementDeps, settleParticipant } from './settlement.ts';

export { DEFAULT_MAX_NAME_ATTEMPTS } from './participant/shared.ts';
export type { ParticipantService, ParticipantServiceOptions, SessionActorLease };

import type { Participant } from './types.ts';
import { COORDINATOR_DEFAULT_SCOPES, CoordError, DEFAULT_COORD_CAPS } from './types.ts';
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
  const configuredCwd = opts.cwd;
  const resolveCwd = configuredCwd !== undefined ? () => configuredCwd : () => process.cwd();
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
    mailbox,
    authority,
    watch,
    ...(opts.budget !== undefined ? { budget: opts.budget } : {}),
    ...(parentWake !== undefined ? { parentWake } : {}),
    ...(hooks !== undefined ? { hooks } : {}),
    ...(dirijen !== undefined ? { dirijen } : {}),
    ...(stateDir !== undefined ? { stateDir } : {}),
    now,
    ...(opts.maxNameAttempts !== undefined ? { maxNameAttempts: opts.maxNameAttempts } : {}),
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
    env: opts.env ?? process.env,
    cleanupCreatedSession,
    ensureRootCoordinator,
    assertWithinRunBudgets,
    budget: opts.budget,
    uniqueNameInRoot,
    dispatchTurnAsync,
    markFailed: watch.markFailed,
  });
  const settlementDeps: SettlementDeps = {
    store,
    journal,
    mailbox,
    authority,
    ...(hooks !== undefined ? { hooks } : {}),
    ...(parentWake !== undefined ? { parentWake } : {}),
    ...(dirijen !== undefined ? { dirijen } : {}),
    now,
    evictParticipant: (participantId, sessionId) => watch.evictParticipant(participantId, sessionId),
    clearSessionToken: (sessionId) => {
      sessionTokenCache.delete(sessionId);
    },
  };
  const adopt = createAdopt({
    store,
    journal,
    authority,
    watch,
    parentWake,
    dirijen,
    now,
    sessionTokenCache,
    recycleIdleHandleForEnv,
    ensureSessionTokenCached,
  });
  const attach = createAttach({
    store,
    journal,
    authority,
    watch,
    dirijen,
    now,
    resolveCwd,
    sessionTokenCache,
    ensureRootCoordinator,
    budget: opts.budget,
    recycleIdleHandleForEnv,
    ensureSessionTokenCached,
    uniqueNameInRoot,
  });

  const ensureOriginRun: ParticipantService['ensureOriginRun'] = async (input) => {
    const sessionId = input.sessionId.trim();
    if (sessionId === '') {
      throw new CoordError('INVALID_STATE', 'originSessionId is required');
    }
    const existing = store.getParticipantBySessionId(sessionId);
    if (existing !== null) {
      if (isRootCoordinator(existing)) {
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
        // Fall back to default cwd when the session cannot be looked up.
      }
    }
    const resolvedCwd = cwd !== undefined && cwd !== '' ? cwd : resolveCwd();
    await recycleIdleHandleForEnv(sessionId, input.allowWorkingSession === true);

    const ts = now();
    const coordinatorName =
      input.name !== undefined && input.name.trim() !== '' ? input.name.trim() : undefined;
    const { participant: coordinator } = createRootCoordinator(store, {
      id: newParticipantId(),
      cwd: resolvedCwd,
      createdAt: ts,
      sessionId,
      ...(coordinatorName !== undefined ? { name: coordinatorName } : {}),
      caps: DEFAULT_COORD_CAPS,
      autoSettle: 'explicit_only',
      run: {
        originSessionId: sessionId,
        kind: 'origin',
        ...(coordinatorName !== undefined ? { title: coordinatorName } : {}),
      },
    });
    const lease = await authority.issue({
      subjectId: coordinator.id,
      kind: 'coordinator',
      rootId: coordinator.rootId,
      depth: 0,
      scopes: COORDINATOR_DEFAULT_SCOPES,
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
    const active = store
      .listParticipants()
      .filter(
        (participant) => participant.sessionId !== null && !isTerminalParticipantState(participant.state),
      );
    for (let index = 0; index < active.length; index += 1) {
      const participant = active[index];
      if (participant !== undefined) await ensureSessionTokenCached(participant);
    }
  };

  const { requireSessionLease, existingSessionLease } = createSessionLeases({
    store,
    authority,
    sessionTokenCache,
    recycleIdleHandleForEnv,
    ensureSessionTokenCached,
  });

  const resolveSessionActor: ParticipantService['resolveSessionActor'] = async (input) => {
    const sessionId = input.sessionId.trim();
    if (sessionId === '') throw new CoordError('INVALID_STATE', 'sessionId is required');
    const allowWorkingSession = input.allowWorkingSession === true;
    const participant = store.getParticipantBySessionId(sessionId);
    if (participant !== null) {
      return existingSessionLease(sessionId, participant, allowWorkingSession);
    }
    const created = await ensureOriginRun({
      sessionId,
      ...(input.cwd !== undefined && input.cwd !== '' ? { cwd: input.cwd } : {}),
      allowWorkingSession,
    });
    if (!sessionTokenCache.has(sessionId)) await ensureSessionTokenCached(created);
    return requireSessionLease(sessionId);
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
              // The harness cannot steer a running turn (or the turn ended first):
              // deliver the same text after the turn instead of failing the child.
              const fallback = yield* Effect.tryPromise({
                try: () => dispatchTurnAsync(updated, text, turnTimeoutMs, { onBusy: 'queue' }),
                catch: (error) => error,
              }).pipe(Effect.exit);
              if (fallback._tag === 'Success') return;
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

    await settleParticipant(settlementDeps, {
      participantId: id,
      nextState: 'cancelled',
      transform: () => ({
        ...(reason !== undefined ? { error: reason } : {}),
        updatedAt: now(),
      }),
      skipIfTerminal: true,
      cleanup: {
        clearQueuedBrief: 'before',
        evict: { before: 'with-session' },
        clearSessionToken: true,
        interruptSession: {},
        expireAsks: true,
        revokeAuthority: 'before',
      },
      events: {
        cancelled: { ...(reason !== undefined ? { reason } : {}) },
        settled: { outcome: 'failed' },
      },
      hook: {
        source: 'cancel',
        afterCancel: { ...(reason !== undefined ? { reason } : {}) },
      },
    });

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
    adopt,
    get,
    resolve,
    list,
    prompt,
    cancel,
    close,
    promoteNextQueued,
    ensureOriginRun,
    resolveSessionActor,
    rehydrateActiveTokens,
    invalidateSessionCache(sessionId: string) {
      sessionTokenCache.delete(sessionId);
    },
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
