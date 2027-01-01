/**
 * One parameterized root-coordinator constructor shared by all creation paths:
 * virtual root coordinators, origin runs, standalone service coordinators, and
 * run creation. Defaults live here so equivalent inputs always produce the
 * same participant/run shape.
 */
import { participantAddress } from '../ids.ts';
import type { CoordStore } from '../store.ts';
import type { CoordCaps, CoordRun, CoordRunState, Participant, ParticipantId } from '../types.ts';

export interface RootCoordinatorRunOptions {
  readonly originSessionId?: string | null;
  readonly creatorSessionId?: string;
  readonly kind?: string;
  readonly title?: string;
  readonly meta?: Readonly<Record<string, unknown>>;
  readonly state?: CoordRunState;
  readonly deadlineAt?: number | null;
}

export interface RootCoordinatorOptions {
  readonly id: ParticipantId;
  readonly cwd: string;
  readonly createdAt: number;
  readonly sessionId?: string | null;
  readonly name?: string;
  readonly state?: Participant['state'];
  readonly caps?: CoordCaps;
  readonly autoSettle?: Participant['autoSettle'];
  readonly meta?: Readonly<Record<string, unknown>>;
  /** Run row to create when missing; `null` skips run persistence. */
  readonly run?: RootCoordinatorRunOptions | null;
}

export interface CreatedRootCoordinator {
  readonly participant: Participant;
  readonly participantCreated: boolean;
  readonly runCreated: boolean;
}

export function buildRootCoordinator(opts: RootCoordinatorOptions): Participant {
  const name = opts.name?.trim();
  return {
    id: opts.id,
    address: participantAddress(opts.id),
    rootId: opts.id,
    parentId: null,
    depth: 0,
    role: 'coordinator',
    ...(name !== undefined && name !== '' ? { name } : {}),
    sessionId: opts.sessionId ?? null,
    adapterId: null,
    model: null,
    cwd: opts.cwd,
    state: opts.state ?? 'running',
    turnCount: 0,
    ...(opts.caps !== undefined ? { caps: opts.caps } : {}),
    ...(opts.autoSettle !== undefined ? { autoSettle: opts.autoSettle } : {}),
    ...(opts.meta !== undefined ? { meta: opts.meta } : {}),
    createdAt: opts.createdAt,
    updatedAt: opts.createdAt,
  };
}

function buildRootRun(id: ParticipantId, opts: RootCoordinatorOptions): CoordRun {
  const run = opts.run ?? {};
  return {
    id,
    originSessionId: run.originSessionId ?? null,
    ...(run.creatorSessionId !== undefined ? { creatorSessionId: run.creatorSessionId } : {}),
    cwd: opts.cwd,
    ...(run.kind !== undefined ? { kind: run.kind } : {}),
    ...(run.title !== undefined ? { title: run.title } : {}),
    ...(run.meta !== undefined ? { meta: run.meta } : {}),
    state: run.state ?? 'active',
    deadlineAt: run.deadlineAt ?? null,
    createdAt: opts.createdAt,
    updatedAt: opts.createdAt,
  };
}

type CoordinatorStore = Pick<
  CoordStore,
  'transaction' | 'getParticipant' | 'putParticipant' | 'getRun' | 'putRun'
>;

export function createRootCoordinator(
  store: CoordinatorStore,
  opts: RootCoordinatorOptions,
): CreatedRootCoordinator {
  return store.transaction(() => {
    const existing = store.getParticipant(opts.id);
    if (existing !== null) {
      return { participant: existing, participantCreated: false, runCreated: false };
    }
    const participant = buildRootCoordinator(opts);
    store.putParticipant(participant);
    const runCreated = opts.run !== null && store.getRun(participant.id) === null;
    if (runCreated) store.putRun(buildRootRun(participant.id, opts));
    return { participant, participantCreated: true, runCreated };
  });
}
