/**
 * Reusable participant lifecycle operations shared by the participant service.
 */
import type { Dirijen } from '@dirijen/protocol';
import { errorMessage } from '@dirijen/protocol';
import { newParticipantId, participantAddress } from '../ids.ts';
import type { JournalService } from '../journal.ts';
import type { ParentWakeService } from '../parent-wake.ts';
import {
  isActiveWorkerSlot,
  isRootCoordinator,
  isTerminalParticipantState,
  transitionParticipant,
} from '../participant-fsm.ts';
import type { CoordStore, QueuedBriefPayload } from '../store.ts';
import type { AuthorityPort, CoordCaps, CoordHooksPort, Participant, ParticipantId } from '../types.ts';
import {
  ALL_COORD_SCOPES,
  CoordError,
  DEFAULT_COORD_CAPS,
  PARTICIPANT_DEFAULT_CAPS,
  PARTICIPANT_DEFAULT_SCOPES,
} from '../types.ts';
import type { WatchService } from '../watch.ts';
import { type ParticipantService, sanitizeSlug } from './shared.ts';

export interface ParticipantOperationDeps {
  readonly store: CoordStore;
  readonly journal: JournalService;
  readonly authority: AuthorityPort;
  readonly watch: WatchService;
  readonly parentWake?: ParentWakeService;
  readonly hooks?: CoordHooksPort;
  readonly dirijen?: Dirijen;
  readonly stateDir?: string;
  readonly now: () => number;
  readonly isClosed: () => boolean;
  readonly getEndpoint: () => string | undefined;
  readonly sessionTokenCache: Map<string, { token: string; participant: Participant }>;
}

export function createParticipantOperations(deps: ParticipantOperationDeps) {
  const {
    store,
    journal,
    authority,
    watch,
    parentWake,
    hooks,
    dirijen,
    stateDir,
    now,
    isClosed,
    getEndpoint,
    sessionTokenCache,
  } = deps;

  const cleanupCreatedSession = async (sessionId: string | null): Promise<void> => {
    if (sessionId === null || !dirijen) return;
    sessionTokenCache.delete(sessionId);
    try {
      await dirijen.sessions.interrupt(sessionId);
    } catch {
      // Best-effort interrupt before deleting an unattached session.
    }
    try {
      await dirijen.sessions.delete(sessionId);
    } catch {
      try {
        await dirijen.sessions.close(sessionId);
      } catch {
        // Best-effort cleanup if delete/close fails.
      }
    }
  };

  const buildAgentEnv = (participant: Participant, token: string): Record<string, string> => {
    const endpoint = getEndpoint();
    return {
      DIRIJEN_AGENT_ID: participant.id,
      DIRIJEN_AGENT_ROOT: participant.rootId,
      DIRIJEN_AGENT_ROLE: participant.role,
      ...(participant.parentId !== null ? { DIRIJEN_AGENT_PARENT: participant.parentId } : {}),
      DIRIJEN_AGENT_DEPTH: String(participant.depth),
      DIRIJEN_AGENT_TOKEN: token,
      ...(endpoint !== undefined && endpoint !== '' ? { DIRIJEN_AGENT_ENDPOINT: endpoint } : {}),
      ...(stateDir !== undefined && stateDir !== '' ? { DIRIJEN_STATE_DIR: stateDir } : {}),
    };
  };

  /**
   * Close a cached idle harness handle before a session gains `DIRIJEN_AGENT_*`
   * env, so the next turn opens a fresh process with the launch override. A busy
   * session with a live handle cannot be recycled; fail closed rather than run
   * the coordinator/attached peer without coordination credentials.
   */
  const recycleIdleHandleForEnv = async (sessionId: string, allowWorkingSession = false): Promise<void> => {
    if (!dirijen) return;
    let session: Awaited<ReturnType<Dirijen['sessions']['get']>>;
    try {
      session = await dirijen.sessions.get(sessionId);
    } catch {
      return;
    }
    if (session.state === 'starting' || session.state === 'working' || session.state === 'blocked') {
      if (allowWorkingSession) return;
      throw new CoordError(
        'INVALID_STATE',
        `session '${sessionId}' is ${session.state}; its live harness cannot receive coordination env`,
        'Wait for the current turn to finish, then retry.',
      );
    }
    try {
      if (typeof dirijen.sessions.resume === 'function') {
        await dirijen.sessions.resume(sessionId);
      }
    } catch {
      // Adapters without resume cannot proactively recycle an idle handle; the
      // next fresh launch still picks up launchOverrides.
    }
  };

  const ensureRootCoordinator = (cwd: string, explicitRootId?: ParticipantId): Participant => {
    if (explicitRootId !== undefined) {
      const existing = store.getParticipant(explicitRootId);
      if (existing !== null) return existing;
    }
    const byCwd = store.findCoordinatorByCwd(cwd);
    if (byCwd !== null) return byCwd;

    const ts = now();
    const id = explicitRootId ?? newParticipantId();
    const coord: Participant = {
      id,
      address: participantAddress(id),
      rootId: id,
      parentId: null,
      depth: 0,
      role: 'coordinator',
      sessionId: null,
      adapterId: null,
      model: null,
      cwd,
      state: 'running',
      turnCount: 0,
      createdAt: ts,
      updatedAt: ts,
    };
    store.transaction(() => {
      store.putParticipant(coord);
      if (store.getRun(id) === null) {
        store.putRun({
          id,
          originSessionId: null,
          cwd,
          state: 'active',
          deadlineAt: null,
          createdAt: ts,
          updatedAt: ts,
        });
      }
    });
    return coord;
  };

  const assertWithinRunBudgets = (
    rootId: ParticipantId,
    caps: CoordCaps | undefined,
    additionalTurns: number,
  ): void => {
    const run = store.getRun(rootId);
    if (run !== null) {
      if (run.state !== 'active') {
        throw new CoordError('INVALID_STATE', `run '${rootId}' is ${run.state}`);
      }
      if (run.deadlineAt !== null && now() >= run.deadlineAt) {
        throw new CoordError('CAP_EXCEEDED', `run '${rootId}' exceeded deadlineAt`);
      }
      if (caps?.maxRunDurationMs !== undefined && now() >= run.createdAt + caps.maxRunDurationMs) {
        throw new CoordError(
          'CAP_EXCEEDED',
          `run '${rootId}' exceeded maxRunDurationMs (${caps.maxRunDurationMs})`,
        );
      }
    }
    if (caps?.maxTotalTurns !== undefined && additionalTurns > 0) {
      const totalTurns = store.sumTurnsByRoot(rootId);
      if (totalTurns + additionalTurns > caps.maxTotalTurns) {
        throw new CoordError('CAP_EXCEEDED', `run '${rootId}' reached maxTotalTurns (${caps.maxTotalTurns})`);
      }
    }
  };

  const uniqueNameInRoot = (rootId: ParticipantId, requestedName: string | undefined): string | undefined => {
    if (requestedName === undefined || requestedName.trim() === '') return undefined;
    const base = sanitizeSlug(requestedName);
    if (store.getParticipantByName(rootId, base) === null) return base;
    for (let i = 2; i < 1000; i += 1) {
      const candidate = `${base}-${i}`;
      if (store.getParticipantByName(rootId, candidate) === null) return candidate;
    }
    return `${base}-${Date.now().toString(36)}`;
  };

  const dispatchTurnAsync = async (
    participant: Participant,
    text: string,
    turnTimeoutMs: number,
    promptOpts?: { onBusy?: 'queue' | 'steer' },
  ): Promise<void> => {
    if (!dirijen || !participant.sessionId) return;
    await watch.watch(participant.id);
    watch.armTimeout(participant.id, turnTimeoutMs);
    void dirijen.sessions
      .prompt(participant.sessionId, text, {
        await: false,
        ...(promptOpts?.onBusy !== undefined ? { onBusy: promptOpts.onBusy } : {}),
      })
      .catch(async (err: unknown) => {
        if (isClosed()) return;
        const message = errorMessage(err);
        await watch.markFailed(participant.id, message);
      });
  };

  const promoteNextQueued = async (rootId: ParticipantId): Promise<void> => {
    if (isClosed()) return;
    const depCancelled: Participant[] = [];
    const promoted: { running: Participant; pending: QueuedBriefPayload | null }[] = store.transaction(() => {
      const results: { running: Participant; pending: QueuedBriefPayload | null }[] = [];
      const allInRoot = store.listParticipants({ rootId });
      const byId = new Map(allInRoot.map((p) => [p.id, p]));
      let changed = true;
      while (changed) {
        changed = false;
        for (let i = 0; i < allInRoot.length; i += 1) {
          const candidate = allInRoot[i];
          if (candidate === undefined || candidate.state !== 'queued') continue;
          const deps = candidate.dependsOn ?? [];
          if (deps.length === 0) continue;
          const depStates = deps.map((depId) => byId.get(depId)?.state ?? 'failed');
          const failedDep = depStates.some((s) => s === 'failed' || s === 'cancelled');
          if (failedDep && candidate.onDepFailure !== 'run_anyway') {
            const targetState = candidate.onDepFailure === 'cancel' ? 'cancelled' : 'failed';
            const tx = transitionParticipant(
              store,
              candidate.id,
              targetState === 'cancelled' ? 'cancelled' : 'failed',
              () => ({ error: 'dependency_failed', updatedAt: now() }),
              { skipIfTerminal: true },
            );
            if (tx !== null) {
              store.setQueuedBrief(candidate.id, null);
              depCancelled.push(tx.updated);
              allInRoot[i] = tx.updated;
              byId.set(tx.updated.id, tx.updated);
              changed = true;
            }
          }
        }
      }

      let activeCount = allInRoot.filter((p) => isActiveWorkerSlot(p)).length;
      for (const candidate of allInRoot) {
        if (candidate.state !== 'queued') continue;
        const deps = candidate.dependsOn ?? [];
        const allDepsMet = deps.every((depId) => {
          const depState = byId.get(depId)?.state;
          if (depState === undefined) return true;
          return isTerminalParticipantState(depState);
        });
        if (!allDepsMet) continue;

        const maxConcurrent = candidate.caps?.maxConcurrent ?? DEFAULT_COORD_CAPS.maxConcurrent;
        if (activeCount >= maxConcurrent) continue;

        const pending = store.getQueuedBrief(candidate.id);
        const tx = transitionParticipant(
          store,
          candidate.id,
          'running',
          (cur) => {
            if (cur.state !== 'queued') return null;
            return {
              turnCount: cur.turnCount + 1,
              updatedAt: now(),
              clearTerminalMetadata: true,
            };
          },
          { skipIfTerminal: true },
        );
        if (tx === null) continue;
        store.setQueuedBrief(candidate.id, null);
        activeCount += 1;
        results.push({ running: tx.updated, pending });
      }
      return results;
    });

    for (const cancelled of depCancelled) {
      await authority.revoke(cancelled.id);
      if (cancelled.state === 'cancelled') {
        await journal.append({
          type: 'participant.cancelled',
          rootId: cancelled.rootId,
          subjectId: cancelled.id,
          data: { participantId: cancelled.id, reason: 'dependency_failed' },
        });
      }
      const settledEvent = await journal.append({
        type: 'participant.settled',
        rootId: cancelled.rootId,
        subjectId: cancelled.id,
        data: {
          participantId: cancelled.id,
          state: cancelled.state,
          outcome: 'failed',
          reason: 'dependency_failed',
        },
      });
      await hooks?.onSettled?.({
        participant: cancelled,
        source: cancelled.state === 'cancelled' ? 'cancel' : 'error',
      });
      if (parentWake !== undefined && cancelled.wakeParentOnEvent !== false && cancelled.parentId !== null) {
        const parent = store.getParticipant(cancelled.parentId);
        if (parent !== null) {
          parentWake.wakeForParticipant(
            parent,
            `- ${cancelled.name ?? cancelled.id} (${cancelled.role}) ${cancelled.state}: dependency_failed`,
            settledEvent.seq,
          );
        }
      }
    }

    for (const item of promoted) {
      if (item.pending !== null) {
        await dispatchTurnAsync(item.running, item.pending.brief, item.pending.timeoutMs);
        await journal.append({
          type: 'participant.prompted',
          rootId: item.running.rootId,
          subjectId: item.running.id,
          data: { participantId: item.running.id, turnCount: item.running.turnCount },
        });
      }
    }
  };

  const get: ParticipantService['get'] = async (id) => store.getParticipant(id);

  const resolve: ParticipantService['resolve'] = async (idOrName, rootId) => {
    const trimmed = idOrName.trim();
    if (trimmed.startsWith('agent:')) {
      return store.getParticipantByAddress(trimmed as Participant['address']);
    }
    const byId = store.getParticipant(trimmed as ParticipantId);
    if (byId !== null) return byId;
    if (rootId !== undefined) {
      return store.getParticipantByName(rootId, trimmed);
    }
    const matches = store.listParticipants().filter((p) => p.name === trimmed);
    return matches.length === 1 ? (matches[0] ?? null) : null;
  };

  const list: ParticipantService['list'] = async (filter) => store.listParticipants(filter);

  const close: ParticipantService['close'] = async (id, closeOpts) => {
    const existing = store.getParticipant(id);
    if (existing?.sessionId !== null && existing?.sessionId !== undefined) {
      sessionTokenCache.delete(existing.sessionId);
    }
    watch.evictParticipant(id, existing?.sessionId);
    await authority.revoke(id);
    if (closeOpts?.closeSession === true && dirijen && existing?.sessionId) {
      try {
        await dirijen.sessions.close(existing.sessionId);
      } catch {
        // Best-effort session close on participant teardown.
      }
    }
  };

  const launchOverrideForSession = (sessionId: string): { env: Record<string, string> } | undefined => {
    const cached = sessionTokenCache.get(sessionId);
    if (cached !== undefined) {
      return { env: buildAgentEnv(cached.participant, cached.token) };
    }
    const participant = store.getParticipantBySessionId(sessionId);
    if (!participant || participant.sessionId === null) return undefined;
    // Note: if host restarted, `launchOverrides` is synchronous, so pre-warming
    // or lazily issuing on attach/boot is preferred; return non-secret env
    // if no token is cached yet (token re-issuance happens in async boot).
    const endpoint = getEndpoint();
    return {
      env: {
        DIRIJEN_AGENT_ID: participant.id,
        DIRIJEN_AGENT_ROOT: participant.rootId,
        DIRIJEN_AGENT_ROLE: participant.role,
        ...(participant.parentId !== null ? { DIRIJEN_AGENT_PARENT: participant.parentId } : {}),
        DIRIJEN_AGENT_DEPTH: String(participant.depth),
        ...(endpoint !== undefined && endpoint !== '' ? { DIRIJEN_AGENT_ENDPOINT: endpoint } : {}),
        ...(stateDir !== undefined && stateDir !== '' ? { DIRIJEN_STATE_DIR: stateDir } : {}),
      },
    };
  };

  const ensureSessionTokenCached = async (participant: Participant): Promise<void> => {
    if (participant.sessionId === null || sessionTokenCache.has(participant.sessionId)) return;
    const isCoordinator = isRootCoordinator(participant);
    const priorLease = store.getLatestLeaseBySubject(participant.id);
    const expiresAt =
      priorLease?.expiresAt !== null && priorLease?.expiresAt !== undefined
        ? priorLease.expiresAt
        : undefined;
    if (expiresAt !== undefined && expiresAt <= now()) {
      await authority.revoke(participant.id);
    }
    const lease = await authority.issue({
      subjectId: participant.id,
      kind: isCoordinator ? 'coordinator' : 'participant',
      rootId: participant.rootId,
      parentId: participant.parentId,
      depth: participant.depth,
      scopes: isCoordinator ? ALL_COORD_SCOPES : (priorLease?.scopes ?? PARTICIPANT_DEFAULT_SCOPES),
      caps: isCoordinator
        ? DEFAULT_COORD_CAPS
        : (priorLease?.caps ?? participant.caps ?? PARTICIPANT_DEFAULT_CAPS),
      ...(expiresAt !== undefined && expiresAt > now() ? { expiresAt } : {}),
    });
    sessionTokenCache.set(participant.sessionId, { token: lease.token, participant });
  };

  return {
    ensureSessionTokenCached,
    get,
    resolve,
    list,
    close,
    launchOverrideForSession,
    cleanupCreatedSession,
    buildAgentEnv,
    recycleIdleHandleForEnv,
    ensureRootCoordinator,
    assertWithinRunBudgets,
    uniqueNameInRoot,
    dispatchTurnAsync,
    promoteNextQueued,
  };
}
