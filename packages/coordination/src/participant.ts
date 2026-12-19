/**
 * P1 — Participant.
 *
 * Addressable agent identity bound to a Dirijen session and an explicit
 * `(adapterId, model, costTier)` resolved through P9 Agent Catalog.
 */

import type { Dirijen } from '@dirijen/protocol';
import { attenuateChildCaps, attenuateChildScopes, isDescendant, sanitizeChildEnv } from './authority.ts';
import { newParticipantId, participantAddress } from './ids.ts';
import type { JournalService } from './journal.ts';
import type { ParentWakeService } from './parent-wake.ts';
import {
  isActiveWorkerSlot,
  isRootCoordinator,
  isTerminalParticipantState,
  transitionParticipant,
} from './participant-fsm.ts';
import type { CoordStore, QueuedBriefPayload } from './store.ts';
import type {
  AttachParticipantInput,
  AuthorityPort,
  CatalogPort,
  CoordCaps,
  CoordHooksPort,
  LeaseClaims,
  MailboxPort,
  Participant,
  ParticipantId,
  ParticipantPort,
  SpawnParticipantInput,
  WorkspaceLease,
  WorkspacePort,
} from './types.ts';
import {
  ALL_COORD_SCOPES,
  CoordError,
  DEFAULT_COORD_CAPS,
  PARTICIPANT_DEFAULT_CAPS,
  PARTICIPANT_DEFAULT_SCOPES,
} from './types.ts';
import type { WatchService } from './watch.ts';

export interface ParticipantService extends ParticipantPort {
  promoteNextQueued(rootId: ParticipantId): Promise<void>;
  /**
   * Ensure this origin web session owns a unique coordination run root and is
   * attached as its root-scoped coordinator with launch env cached.
   */
  ensureOriginRun(input: {
    readonly sessionId: string;
    readonly cwd?: string;
    readonly name?: string;
    readonly allowWorkingSession?: boolean;
  }): Promise<Participant>;
  rehydrateActiveTokens(): Promise<void>;
  launchOverrideForSession(sessionId: string): { env: Record<string, string> } | undefined;
  setEndpointResolver(fn: () => string | undefined): void;
  shutdown(): void;
}

export interface ParticipantServiceOptions {
  readonly store: CoordStore;
  readonly journal: JournalService;
  readonly mailbox: MailboxPort;
  readonly authority: AuthorityPort;
  readonly catalog: CatalogPort;
  readonly watch: WatchService;
  readonly parentWake?: ParentWakeService;
  readonly dirijen?: Dirijen;
  readonly workspace?: WorkspacePort;
  readonly hooks?: CoordHooksPort;
  readonly stateDir?: string;
  readonly endpoint?: string;
  readonly now?: () => number;
}

function sanitizeSlug(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned || 'agent';
}

function buildDispatchEnvelope(participant: Participant, brief: string, maxCostTier: string): string {
  const label = participant.name ? `${participant.role} (${participant.name})` : participant.role;
  const modelInfo = participant.model
    ? `${participant.adapterId ?? 'adapter'}:${participant.model}`
    : (participant.adapterId ?? 'fixed');
  const profilePart = participant.profileId ? ` profile=${participant.profileId}` : '';
  const costPart = participant.costTier ? ` cost=${participant.costTier}` : '';
  const wsPart = participant.workspace ? ` worktree=${participant.workspace.worktreePath}` : '';

  return [
    `[Dirijen Agent] role="${label}" id=${participant.id} root=${participant.rootId}${profilePart} model=${modelInfo}${costPart}${wsPart}`,
    'CLI verbs: `dirijen agent progress "<msg>"` | `dirijen agent ask "<q>" --wait` | `dirijen agent inbox --unread` | `dirijen agent report --outcome succeeded|failed|blocked --summary "<res>"`',
    `Budget ceiling for child spawns (if allowed): maxCostTier=${maxCostTier}.`,
    '',
    '## Assigned Brief',
    brief,
  ].join('\n');
}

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

  const sessionTokenCache = new Map<string, { token: string; participant: Participant }>();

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
    const endpoint = endpointResolver();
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
        if (closed) return;
        const message = err instanceof Error ? err.message : String(err);
        await watch.markFailed(participant.id, message);
      });
  };

  const promoteNextQueued = async (rootId: ParticipantId): Promise<void> => {
    if (closed) return;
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

  const spawn: ParticipantService['spawn'] = async (
    input: SpawnParticipantInput,
    callerClaims?: LeaseClaims,
  ) => {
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

    const requestedRootId =
      callerClaims !== undefined && callerClaims.kind !== 'coordinator'
        ? callerClaims.rootId
        : (input.rootId ?? callerClaims?.rootId);
    const rootCoord = ensureRootCoordinator(input.cwd, requestedRootId);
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
    const parentId =
      callerClaims !== undefined && callerClaims.kind !== 'coordinator'
        ? (input.parentId ?? callerClaims.subjectId)
        : (input.parentId ?? callerClaims?.subjectId ?? rootId);
    const parent = store.getParticipant(parentId) ?? rootCoord;
    if (parent.rootId !== rootId) {
      throw new CoordError('UNAUTHORISED', 'parentId belongs to a different root');
    }
    const depth = parent.depth + 1;

    const effectiveClaims: LeaseClaims = callerClaims ?? {
      leaseId: 'lse_coord' as LeaseClaims['leaseId'],
      subjectId: rootId,
      kind: 'coordinator',
      rootId,
      parentId: null,
      depth: 0,
      scopes: ALL_COORD_SCOPES,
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
      claims: effectiveClaims,
    });

    if (hooks?.beforeSpawn !== undefined) {
      const decision = await hooks.beforeSpawn({ input, resolved, rootId });
      if (decision?.cancel === true) {
        throw new CoordError('UNAUTHORISED', decision.reason ?? 'spawn cancelled by hook');
      }
    }

    const participantId = newParticipantId();
    const effort = input.effort ?? resolved.effort;
    const permissionMode = input.permissionMode ?? resolved.permissionMode;

    let workspaceLease: WorkspaceLease | undefined;
    let issuedLeaseToken: string | undefined;
    let createdSessionId: string | null = null;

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
      const baseEnv: Record<string, string> = {
        DIRIJEN_AGENT_ID: participantId,
        DIRIJEN_AGENT_ROOT: rootId,
        DIRIJEN_AGENT_ROLE: input.role,
        DIRIJEN_AGENT_PARENT: parent.id,
        DIRIJEN_AGENT_DEPTH: String(depth),
        DIRIJEN_AGENT_TOKEN: lease.token,
        ...(resolvedEndpoint !== undefined && resolvedEndpoint !== ''
          ? { DIRIJEN_AGENT_ENDPOINT: resolvedEndpoint }
          : {}),
        ...(stateDir !== undefined && stateDir !== '' ? { DIRIJEN_STATE_DIR: stateDir } : {}),
      };
      const childEnv = sanitizeChildEnv(process.env, baseEnv, input.env);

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
          ? buildDispatchEnvelope(participant, brief, childCaps.maxCostTier)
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
      await watch.watch(updated.id);
      watch.armTimeout(updated.id, turnTimeoutMs);
      void dirijen.sessions.steer(updated.sessionId, text).catch(async (err: unknown) => {
        if (closed) return;
        const message = err instanceof Error ? err.message : String(err);
        await watch.markFailed(updated.id, message);
      });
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
    const endpoint = endpointResolver();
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
      sessionTokenCache.clear();
    },
  };
}
