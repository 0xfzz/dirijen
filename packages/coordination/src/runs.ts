/**
 * First-class Coordination Run envelope (`coord_runs`).
 *
 * Isolates each multi-agent execution (orchestrator, workflow, council,
 * pair-review, swarm, origin chat) behind an explicit `rootId`, avoiding
 * implicit cwd collisions and carrying run kind, title, metadata, and deadline.
 */

import { newParticipantId, participantAddress } from './ids.ts';
import type { JournalService } from './journal.ts';
import type { CoordStore } from './store.ts';
import {
  CoordError,
  type CoordHooksPort,
  type CoordRun,
  type CoordRunState,
  type CreateRunInput,
  type Participant,
  type ParticipantId,
  type RunPort,
  type UpdateRunInput,
} from './types.ts';

export interface RunServiceOptions {
  readonly store: CoordStore;
  readonly journal: JournalService;
  readonly hooks?: CoordHooksPort;
  readonly onCancelActiveRun?: (run: CoordRun, reason?: string) => Promise<void>;
  readonly now?: () => number;
}

export function createRunService(opts: RunServiceOptions): RunPort {
  const { store, journal, hooks } = opts;
  const now = opts.now ?? (() => Date.now());

  const create: RunPort['create'] = async (input: CreateRunInput): Promise<CoordRun> => {
    const cwd = input.cwd.trim();
    if (cwd === '') {
      throw new CoordError('INVALID_STATE', 'run cwd is required');
    }
    if (hooks?.beforeRunCreate !== undefined) {
      const decision = await hooks.beforeRunCreate({ input });
      if (decision?.cancel === true) {
        throw new CoordError('UNAUTHORISED', decision.reason ?? 'run creation rejected by hook');
      }
    }
    const ts = now();
    const id = input.id ?? newParticipantId();

    const created = store.transaction(() => {
      const existing = store.getRun(id);
      if (existing !== null) {
        return { run: existing, isNew: false };
      }

      const run: CoordRun = {
        id,
        originSessionId: input.originSessionId ?? null,
        cwd,
        ...(input.kind !== undefined && input.kind.trim() !== '' ? { kind: input.kind.trim() } : {}),
        ...(input.title !== undefined && input.title.trim() !== '' ? { title: input.title.trim() } : {}),
        state: 'active',
        ...(input.meta !== undefined ? { meta: input.meta } : {}),
        deadlineAt: input.deadlineAt ?? null,
        createdAt: ts,
        updatedAt: ts,
      };
      store.putRun(run);

      if (store.getParticipant(id) === null) {
        const coord: Participant = {
          id,
          address: participantAddress(id),
          rootId: id,
          parentId: null,
          depth: 0,
          role: 'coordinator',
          sessionId: input.originSessionId ?? null,
          adapterId: null,
          model: null,
          cwd,
          state: 'waiting',
          turnCount: 0,
          autoSettle: 'explicit_only',
          ...(input.meta !== undefined ? { meta: input.meta } : {}),
          createdAt: ts,
          updatedAt: ts,
        };
        store.putParticipant(coord);
      }

      return { run, isNew: true };
    });

    if (created.isNew) {
      await journal.append({
        type: 'run.created',
        rootId: created.run.id,
        subjectId: created.run.id,
        data: {
          runId: created.run.id,
          cwd: created.run.cwd,
          ...(created.run.kind !== undefined ? { kind: created.run.kind } : {}),
          ...(created.run.title !== undefined ? { title: created.run.title } : {}),
          ...(created.run.deadlineAt !== null ? { deadlineAt: created.run.deadlineAt } : {}),
        },
      });
      await hooks?.afterRunCreate?.({ run: created.run });
    }
    return created.run;
  };

  const get: RunPort['get'] = async (id: ParticipantId) => store.getRun(id);

  const list: RunPort['list'] = async (filter) => store.listRuns(filter);

  const update: RunPort['update'] = async (id: ParticipantId, patch: UpdateRunInput): Promise<CoordRun> => {
    const updated = store.transaction(() => {
      const current = store.getRun(id);
      if (current === null) {
        throw new CoordError('PARTICIPANT_NOT_FOUND', `no coordination run '${id}'`);
      }
      const next: CoordRun = {
        ...current,
        ...(patch.kind !== undefined ? { kind: patch.kind } : {}),
        ...(patch.title !== undefined ? { title: patch.title } : {}),
        ...(patch.state !== undefined ? { state: patch.state } : {}),
        ...(patch.meta !== undefined ? { meta: patch.meta } : {}),
        ...(patch.deadlineAt !== undefined ? { deadlineAt: patch.deadlineAt } : {}),
        updatedAt: now(),
      };
      store.putRun(next);
      return next;
    });

    await journal.append({
      type: 'run.updated',
      rootId: updated.id,
      subjectId: updated.id,
      data: {
        runId: updated.id,
        state: updated.state,
        ...(updated.kind !== undefined ? { kind: updated.kind } : {}),
        ...(updated.title !== undefined ? { title: updated.title } : {}),
      },
    });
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

    await journal.append({
      type: 'run.closed',
      rootId: closedRun.id,
      subjectId: closedRun.id,
      data: {
        runId: closedRun.id,
        state: closedRun.state,
        ...(closeOpts?.reason !== undefined ? { reason: closeOpts.reason } : {}),
      },
    });
    await hooks?.onRunClosed?.({ run: closedRun });
    return closedRun;
  };

  return { create, get, list, update, close };
}
