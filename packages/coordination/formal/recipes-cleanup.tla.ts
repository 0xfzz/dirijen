/**
 * DIRECT — exercises `packages/coordination/src/recipes/cleanup.ts`
 * (`cleanupRecipeFailure`) and types the fake ports against the type-only
 * `RecipePorts` contract in `packages/coordination/src/recipes/types.ts`
 * (which has no runtime behavior of its own).
 *
 * State: `caseId` selects one cleanup scenario; `caseHolds` records the
 * evaluated outcome of the real async cleanup function.
 * Actions: `checkCleanupCase`.
 * Bounds: 6 literal scenarios over <=2 participants and one optional run.
 * Properties: only non-terminal freshly-fetched participants are cancelled,
 * with `cascade: true` and the supplied reason; lookup failures fall back to
 * the supplied participant snapshot; `null` lookups and terminal states are
 * skipped; per-participant lookup/cancel failures are best-effort and never
 * stop later participants; an owned run is closed `failed` once only when a
 * run id and run port exist; a failing close is swallowed; no-run/missing-port
 * paths never invent a close.
 * Exclusions: real store/mailbox/workspace cleanup, journal events, error
 * propagation from hooks, participant state transitions inside cancel.
 * @covers packages/coordination/src/recipes/cleanup.ts packages/coordination/src/recipes/types.ts
 */
import { cleanupRecipeFailure } from '../src/recipes/cleanup.ts';
import type { RecipePorts } from '../src/recipes/types.ts';
import type { Participant, ParticipantId } from '../src/types.ts';

type CaseId =
  | 'cancel_active_and_close'
  | 'terminal_and_null_skipped'
  | 'lookup_cancel_and_close_failures_are_best_effort'
  | 'missing_runs_port'
  | 'no_participants'
  | 'sync_throw_failures_are_best_effort';

let caseId: CaseId | 'none' = 'none';
let caseHolds = true;

const participant = (id: string, state: Participant['state']): Participant => ({
  id: id as ParticipantId,
  address: `agent:${id}` as Participant['address'],
  rootId: 'r1' as ParticipantId,
  parentId: 'r1' as ParticipantId,
  depth: 1,
  role: 'worker',
  sessionId: null,
  adapterId: null,
  model: null,
  cwd: '/work',
  state,
  turnCount: 0,
  createdAt: 1,
  updatedAt: 1,
});

interface Recorder {
  readonly canceled: string[];
  readonly reasons: string[];
  readonly cascades: boolean[];
  readonly closed: string[];
  readonly closeStates: string[];
}

const makePorts = (
  opts: {
    readonly get?: (id: ParticipantId) => Promise<Participant | null>;
    readonly cancelFailsFor?: string;
    readonly closeFails?: boolean;
    readonly withRuns?: boolean;
    readonly syncThrow?: boolean;
  } = {},
): { readonly ports: RecipePorts; readonly rec: Recorder } => {
  const rec: Recorder = { canceled: [], reasons: [], cascades: [], closed: [], closeStates: [] };
  const getFn = opts.get ?? (async (id: ParticipantId) => participant(id, 'running'));
  const participants = {
    get: (id: ParticipantId) => {
      if (opts.syncThrow === true) throw new Error('sync lookup failed');
      return getFn(id);
    },
    cancel: (id: ParticipantId, reason?: string, cancelOpts?: { readonly cascade?: boolean }) => {
      if (opts.syncThrow === true) throw new Error('sync cancel failed');
      if (opts.cancelFailsFor === id) return Promise.reject(new Error('cancel failed'));
      rec.canceled.push(id);
      rec.reasons.push(reason ?? '');
      rec.cascades.push(cancelOpts?.cascade === true);
      return Promise.resolve();
    },
  };
  const runs =
    opts.withRuns === false
      ? undefined
      : {
          close: (id: ParticipantId, state?: string) => {
            if (opts.syncThrow === true) throw new Error('sync close failed');
            if (opts.closeFails === true) return Promise.reject(new Error('close failed'));
            rec.closed.push(id);
            rec.closeStates.push(state ?? '');
            return Promise.resolve({} as never);
          },
        };
  return { ports: { participants, runs } as unknown as RecipePorts, rec };
};

const evaluate = async (id: CaseId): Promise<boolean> => {
  if (id === 'cancel_active_and_close') {
    const p1 = participant('p1', 'running');
    const p2 = participant('p2', 'completed');
    const p3 = participant('p3', 'queued');
    const { ports, rec } = makePorts({
      get: async (pid) => {
        if (pid === 'p1') return { ...p1, state: 'running' };
        if (pid === 'p2') return { ...p2, state: 'completed' };
        return null;
      },
    });
    await cleanupRecipeFailure(ports, 'r1' as ParticipantId, [p1, p2, p3], 'recipe_aborted');
    return (
      rec.canceled.length === 1 &&
      rec.canceled[0] === 'p1' &&
      rec.reasons[0] === 'recipe_aborted' &&
      rec.cascades[0] === true &&
      rec.closed.length === 1 &&
      rec.closed[0] === 'r1' &&
      rec.closeStates[0] === 'failed'
    );
  }
  if (id === 'terminal_and_null_skipped') {
    const p1 = participant('p1', 'running');
    const p2 = participant('p2', 'failed');
    const p3 = participant('p3', 'cancelled');
    const { ports, rec } = makePorts({
      get: async (pid) => {
        if (pid === 'p1') return { ...p1, state: 'completed' };
        if (pid === 'p2') return p2;
        return p3;
      },
    });
    await cleanupRecipeFailure(ports, 'r1' as ParticipantId, [p1, p2, p3], 'why');
    return rec.canceled.length === 0 && rec.closed.length === 1 && rec.closeStates[0] === 'failed';
  }
  if (id === 'lookup_cancel_and_close_failures_are_best_effort') {
    const p1 = participant('p1', 'running');
    const p2 = participant('p2', 'blocked');
    const { ports, rec } = makePorts({
      get: async (pid) => {
        if (pid === 'p1') throw new Error('lookup failed');
        return { ...p2, state: 'blocked' };
      },
      cancelFailsFor: 'p1',
      closeFails: true,
    });
    let threw = false;
    try {
      await cleanupRecipeFailure(ports, 'r1' as ParticipantId, [p1, p2], 'best_effort');
    } catch {
      threw = true;
    }
    return (
      !threw &&
      rec.canceled.length === 1 &&
      rec.canceled[0] === 'p2' &&
      rec.reasons[0] === 'best_effort' &&
      rec.cascades[0] === true &&
      rec.closed.length === 0
    );
  }
  if (id === 'missing_runs_port') {
    const p1 = participant('p1', 'running');
    const { ports, rec } = makePorts({ withRuns: false, get: async () => p1 });
    await cleanupRecipeFailure(ports, 'r1' as ParticipantId, [p1], 'reason');
    return rec.canceled.length === 1 && rec.closed.length === 0;
  }
  if (id === 'sync_throw_failures_are_best_effort') {
    const p1 = participant('p1', 'running');
    const p2 = participant('p2', 'running');
    const { ports, rec } = makePorts({ syncThrow: true });
    let threw = false;
    try {
      await cleanupRecipeFailure(ports, 'r1' as ParticipantId, [p1, p2], 'sync_throw');
    } catch {
      threw = true;
    }
    return !threw && rec.canceled.length === 0 && rec.closed.length === 0;
  }
  const { ports, rec } = makePorts();
  await cleanupRecipeFailure(ports, undefined, [], 'reason');
  return rec.canceled.length === 0 && rec.closed.length === 0;
};

export const checkCleanupCase = async (id: CaseId) => {
  caseId = id;
  caseHolds = await evaluate(id);
};

export const cleanupCasesHold = () => caseId === 'none' || caseHolds;

export const cleanupCancelIsCascading = () => {
  const p1 = participant('p1', 'running');
  const { ports, rec } = makePorts({ get: async () => p1 });
  return cleanupRecipeFailure(ports, undefined, [p1], 'cascade_check').then(
    () => rec.cascades.length === 1 && rec.cascades[0] === true,
  );
};
