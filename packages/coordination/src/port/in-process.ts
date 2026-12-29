/**
 * `CoordinationPort` over a live `CoordService`, for hosts, tests and plugins
 * that run in the same process as the coordination service.
 */

import type { CoordService } from '../service.ts';
import { CoordError, type LeaseClaims, type Participant, type ParticipantId } from '../types.ts';
import { COORDINATION_PORT_VERSION, type CoordinationPort } from './contract.ts';
import { joinParticipants } from './join.ts';

export interface InProcessCoordinationOptions {
  /**
   * Claims to spawn under. Without them a spawn runs with host authority; give a driver
   * (plugin, script) claims so catalog and cap rules bind it like an agent.
   */
  readonly spawnClaims?: (rootId: ParticipantId) => LeaseClaims;
}

export function createInProcessCoordination(
  service: CoordService,
  options: InProcessCoordinationOptions = {},
): CoordinationPort {
  const load = (ids: readonly ParticipantId[]): Participant[] =>
    ids.flatMap((id) => service.store.getParticipant(id) ?? []);

  return {
    version: COORDINATION_PORT_VERSION,
    openRun: (input) => service.runs.create(input),
    closeRun: (id, state = 'completed') => service.runs.close(id, state),
    spawn(input) {
      if (options.spawnClaims === undefined) return service.participants.spawn(input);
      if (input.rootId === undefined) {
        throw new CoordError('INVALID_STATE', 'spawn needs a `rootId` when it runs under driver claims');
      }
      return service.participants.spawn(input, options.spawnClaims(input.rootId));
    },
    send: (input) => service.mailbox.send(input),
    async ask(input) {
      if (input.from === undefined) {
        throw new CoordError('INVALID_STATE', 'ask needs a `from` address when used in process');
      }
      const question = await service.mailbox.send({
        from: input.from,
        to: input.to,
        kind: 'question',
        body: input.body,
        ...(input.options !== undefined ? { options: input.options } : {}),
        ...(input.rootId !== undefined ? { rootId: input.rootId } : {}),
      });
      return service.mailbox.waitForMessage({
        to: input.from,
        kind: ['answer'],
        replyToId: question.id,
        ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
      });
    },
    receive(input) {
      if (input.to === undefined) {
        throw new CoordError('INVALID_STATE', 'receive needs a `to` address when used in process');
      }
      return service.mailbox.waitForMessage({
        to: input.to,
        ...(input.rootId !== undefined ? { rootId: input.rootId } : {}),
        ...(input.afterSeq !== undefined ? { afterSeq: input.afterSeq } : {}),
        ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
        ...(input.signal !== undefined ? { signal: input.signal } : {}),
      });
    },
    join: (ids, opts) =>
      joinParticipants(
        {
          async snapshot(wanted) {
            const headSeq = await service.journal.head();
            return { headSeq, participants: load(wanted) };
          },
          async waitForChange(afterSeq, wanted, timeoutMs, waitOpts) {
            await service.journal.wait({
              afterSeq,
              subjectIds: wanted,
              types: ['participant.settled', 'participant.cancelled'],
              timeoutMs,
              ...(waitOpts.signal !== undefined ? { signal: waitOpts.signal } : {}),
            });
          },
        },
        ids,
        opts,
      ),
    report(input) {
      if (input.participantId === undefined) {
        throw new CoordError('INVALID_STATE', 'report needs a `participantId` when used in process');
      }
      return service.watch.recordReport({
        participantId: input.participantId,
        outcome: input.outcome,
        summary: input.summary,
        ...(input.artifacts !== undefined ? { artifacts: input.artifacts } : {}),
      });
    },
    state: service.state,
  };
}
