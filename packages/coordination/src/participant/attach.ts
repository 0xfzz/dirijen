/**
 * `participants.attach`: bind an existing session (or a virtual root) to a run,
 * with caps and scopes attenuated from the caller's lease.
 */

import type { Dirijen } from '@dirijen/protocol';
import { attenuateChildCaps, attenuateChildScopes, isDescendant } from '../authority.ts';
import { agentPayer, type RunBudgetGate } from '../budget/service.ts';
import { newParticipantId, participantAddress } from '../ids.ts';
import type { JournalService } from '../journal.ts';
import type { CoordStore } from '../store.ts';
import type {
  AttachParticipantInput,
  AuthorityPort,
  CoordCaps,
  CoordScope,
  LeaseClaims,
  Participant,
  ParticipantId,
} from '../types.ts';
import { CoordError, PARTICIPANT_DEFAULT_CAPS, PARTICIPANT_DEFAULT_SCOPES } from '../types.ts';
import type { WatchService } from '../watch.ts';
import type { ParticipantService } from './shared.ts';

export interface AttachDeps {
  readonly store: CoordStore;
  readonly journal: JournalService;
  readonly authority: AuthorityPort;
  readonly watch: WatchService;
  readonly dirijen: Dirijen | undefined;
  readonly now: () => number;
  readonly resolveCwd: () => string;
  readonly sessionTokenCache: Map<string, { token: string; participant: Participant }>;
  readonly ensureRootCoordinator: (
    cwd: string,
    explicitRootId?: ParticipantId,
    payerId?: ParticipantId,
  ) => Participant;
  readonly budget?: RunBudgetGate | undefined;
  readonly recycleIdleHandleForEnv: (sessionId: string, allowWorkingSession?: boolean) => Promise<void>;
  readonly ensureSessionTokenCached: (participant: Participant) => Promise<void>;
  readonly uniqueNameInRoot: (rootId: ParticipantId, requestedName: string | undefined) => string | undefined;
}

interface AttachPreparation {
  readonly rootCoord: Participant;
  readonly parent: Participant;
  readonly caps: CoordCaps;
  readonly scopes: readonly CoordScope[];
}

interface SessionDetails {
  readonly adapterId: string | null;
  readonly model: string | null;
  readonly cwd: string;
}

interface PersistedAttachment {
  readonly participant: Participant;
  readonly created: boolean;
}

function assertCallerRoot(input: AttachParticipantInput, callerClaims?: LeaseClaims): void {
  if (
    callerClaims !== undefined &&
    callerClaims.kind !== 'coordinator' &&
    input.rootId !== undefined &&
    input.rootId !== callerClaims.rootId
  ) {
    throw new CoordError('UNAUTHORISED', 'non-coordinator cannot attach into another root');
  }
}

async function attachVirtualRoot(
  deps: AttachDeps,
  input: AttachParticipantInput,
  cwd: string,
  callerClaims?: LeaseClaims,
): Promise<Participant> {
  if (callerClaims !== undefined && callerClaims.kind !== 'coordinator') {
    throw new CoordError('UNAUTHORISED', 'non-coordinator attach requires a sessionId');
  }
  const existingRoot =
    input.rootId !== undefined
      ? deps.store.getParticipant(input.rootId)
      : deps.store.findCoordinatorByCwd(cwd);
  if (existingRoot && existingRoot.sessionId === null) return existingRoot;
  return deps.ensureRootCoordinator(cwd, input.rootId, agentPayer(deps.budget, callerClaims));
}

async function reuseAttachedSession(
  deps: AttachDeps,
  input: AttachParticipantInput & { readonly sessionId: string },
  existing: Participant,
  callerClaims?: LeaseClaims,
): Promise<Participant> {
  const targetRoot =
    callerClaims !== undefined && callerClaims.kind !== 'coordinator' ? callerClaims.rootId : input.rootId;
  if (targetRoot !== undefined && existing.rootId !== targetRoot) {
    throw new CoordError(
      'TARGET_IN_OTHER_RUN',
      `session '${input.sessionId}' is already attached to run '${existing.rootId}'`,
      'Detach it from that run or choose another session.',
    );
  }
  if (!deps.sessionTokenCache.has(input.sessionId)) {
    await deps.recycleIdleHandleForEnv(input.sessionId);
    await deps.ensureSessionTokenCached(existing);
  }
  return existing;
}

function assertAttachCapacity(store: CoordStore, rootCoord: Participant, caps: CoordCaps): void {
  if (store.countParticipantsByRoot(rootCoord.id) >= caps.maxParticipants) {
    throw new CoordError(
      'CAP_EXCEEDED',
      `root '${rootCoord.id}' reached maxParticipants (${caps.maxParticipants})`,
    );
  }
}

function prepareAttachment(
  deps: AttachDeps,
  input: AttachParticipantInput & { readonly sessionId: string },
  cwd: string,
  callerClaims?: LeaseClaims,
): AttachPreparation {
  const isNonCoordCaller = callerClaims !== undefined && callerClaims.kind !== 'coordinator';
  const parentBySession =
    input.parentSessionId !== undefined ? deps.store.getParticipantBySessionId(input.parentSessionId) : null;
  const requestedRootId = isNonCoordCaller ? callerClaims.rootId : (input.rootId ?? parentBySession?.rootId);
  const rootCoord = deps.ensureRootCoordinator(cwd, requestedRootId, agentPayer(deps.budget, callerClaims));
  const parentId = isNonCoordCaller
    ? (input.parentId ?? callerClaims.subjectId)
    : (input.parentId ?? parentBySession?.id ?? rootCoord.id);
  if (
    isNonCoordCaller &&
    parentId !== callerClaims.subjectId &&
    !isDescendant(deps.store, callerClaims.subjectId, parentId)
  ) {
    throw new CoordError('UNAUTHORISED', 'non-coordinator cannot spoof attach parentId');
  }
  const parent = deps.store.getParticipant(parentId) ?? rootCoord;
  if (parent.rootId !== rootCoord.id) {
    throw new CoordError(
      'UNAUTHORISED',
      'parentId belongs to a different root',
      undefined,
      'Pass the rootId of the run that parentId is in, or leave parentId out.',
    );
  }
  const depth = parent.depth + 1;
  const caps = isNonCoordCaller
    ? attenuateChildCaps(callerClaims.caps, PARTICIPANT_DEFAULT_CAPS)
    : PARTICIPANT_DEFAULT_CAPS;
  if (depth > caps.maxDepth) {
    throw new CoordError('MAX_DEPTH_EXCEEDED', `attach depth ${depth} exceeds maxDepth ${caps.maxDepth}`);
  }
  assertAttachCapacity(deps.store, rootCoord, caps);
  const scopes = isNonCoordCaller
    ? attenuateChildScopes(callerClaims.scopes, PARTICIPANT_DEFAULT_SCOPES)
    : PARTICIPANT_DEFAULT_SCOPES;
  return { rootCoord, parent, caps, scopes };
}

async function readSessionDetails(
  dirijen: Dirijen | undefined,
  sessionId: string,
  cwd: string,
): Promise<SessionDetails> {
  if (dirijen === undefined) return { adapterId: null, model: null, cwd };
  const session = await dirijen.sessions.get(sessionId);
  return { adapterId: session.adapterId, model: session.model ?? null, cwd: session.cwd };
}

function persistAttachment(
  deps: AttachDeps,
  input: AttachParticipantInput & { readonly sessionId: string },
  preparation: AttachPreparation,
  session: SessionDetails,
): PersistedAttachment {
  return deps.store.transaction(() => {
    const raced = deps.store.getParticipantBySessionId(input.sessionId);
    if (raced !== null) {
      if (raced.rootId !== preparation.rootCoord.id) {
        throw new CoordError(
          'TARGET_IN_OTHER_RUN',
          `session '${input.sessionId}' is already attached to run '${raced.rootId}'`,
        );
      }
      return { participant: raced, created: false };
    }
    assertAttachCapacity(deps.store, preparation.rootCoord, preparation.caps);
    const id = newParticipantId();
    const name = deps.uniqueNameInRoot(preparation.rootCoord.id, input.name);
    const ts = deps.now();
    const participant: Participant = {
      id,
      address: participantAddress(id),
      rootId: preparation.rootCoord.id,
      parentId: preparation.parent.id,
      depth: preparation.parent.depth + 1,
      role: input.role,
      ...(name !== undefined ? { name } : {}),
      sessionId: input.sessionId,
      adapterId: session.adapterId,
      model: session.model,
      cwd: session.cwd,
      state: 'waiting',
      turnCount: 0,
      caps: preparation.caps,
      ...(input.autoSettle !== undefined ? { autoSettle: input.autoSettle } : {}),
      createdAt: ts,
      updatedAt: ts,
    };
    deps.store.putParticipant(participant);
    return { participant, created: true };
  });
}

/** Startup belongs only to the participant generation inserted by this attachment. */
async function startCreatedAttachment(
  deps: AttachDeps,
  persisted: PersistedAttachment,
  preparation: AttachPreparation,
): Promise<Participant> {
  const { participant } = persisted;
  if (!persisted.created || participant.sessionId === null) return participant;
  const lease = await deps.authority.issue({
    subjectId: participant.id,
    kind: 'participant',
    rootId: participant.rootId,
    parentId: participant.parentId,
    depth: participant.depth,
    scopes: preparation.scopes,
    caps: preparation.caps,
  });
  deps.sessionTokenCache.set(participant.sessionId, { token: lease.token, participant });
  await deps.watch.watch(participant.id);
  await deps.journal.append({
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
}

async function attachNewSession(
  deps: AttachDeps,
  input: AttachParticipantInput & { readonly sessionId: string },
  cwd: string,
  callerClaims?: LeaseClaims,
): Promise<Participant> {
  const preparation = prepareAttachment(deps, input, cwd, callerClaims);
  await deps.recycleIdleHandleForEnv(input.sessionId);
  const session = await readSessionDetails(deps.dirijen, input.sessionId, cwd);
  const persisted = persistAttachment(deps, input, preparation, session);
  return startCreatedAttachment(deps, persisted, preparation);
}

export function createAttach(deps: AttachDeps): ParticipantService['attach'] {
  return async (input: AttachParticipantInput, callerClaims?: LeaseClaims) => {
    assertCallerRoot(input, callerClaims);
    const cwd = input.cwd ?? deps.resolveCwd();
    if (input.sessionId === undefined) {
      return attachVirtualRoot(deps, input, cwd, callerClaims);
    }
    const sessionInput = { ...input, sessionId: input.sessionId };
    const existing = deps.store.getParticipantBySessionId(input.sessionId);
    if (existing !== null) return reuseAttachedSession(deps, sessionInput, existing, callerClaims);
    return attachNewSession(deps, sessionInput, cwd, callerClaims);
  };
}
