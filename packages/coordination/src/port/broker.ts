/**
 * `CoordinationPort` over the broker: the same workflow code an in-process host
 * runs, driven by a lease token. Every call is authorised by that lease, so a
 * workflow can never do more over the broker than its participant could.
 */

import type { CoordClient } from '../broker/client.ts';
import {
  CoordError,
  type CoordMessage,
  type CoordRun,
  type CoordStateEntry,
  type Participant,
  type ParticipantId,
} from '../types.ts';
import { COORDINATION_PORT_VERSION, type CoordinationPort } from './contract.ts';
import { joinParticipants } from './join.ts';

interface Hello {
  readonly portVersion: number;
  readonly methods: readonly string[];
}

interface WaitResult {
  readonly settled: boolean;
}

interface StatusResult {
  readonly headSeq: number;
  readonly participants: readonly Participant[];
}

/** Fail loudly on a host that speaks an incompatible port version instead of misbehaving later. */
export async function assertCompatibleHost(client: CoordClient): Promise<Hello> {
  const hello = await client.call<Hello>('coord.hello');
  if (hello.portVersion !== COORDINATION_PORT_VERSION) {
    throw new CoordError(
      'INVALID_STATE',
      `coordination host speaks port version ${hello.portVersion}; this client needs ${COORDINATION_PORT_VERSION}`,
      'Update the host or the client so their versions match.',
    );
  }
  return hello;
}

export function createBrokerCoordination(client: CoordClient): CoordinationPort {
  let handshake: Promise<Hello> | null = null;
  const ready = async (): Promise<void> => {
    handshake ??= assertCompatibleHost(client);
    try {
      await handshake;
    } catch (error) {
      handshake = null;
      throw error;
    }
  };
  const call = async <T>(method: string, params: Record<string, unknown> = {}): Promise<T> => {
    await ready();
    return client.call<T>(method, params);
  };

  return {
    version: COORDINATION_PORT_VERSION,
    openRun: (input) => call<CoordRun>('runs.create', { ...input }),
    closeRun: (id, state = 'completed') => call<CoordRun>('runs.close', { id, state }),
    spawn: (input) => call<Participant>('participants.spawn', { ...input }),
    send: (input) => call<CoordMessage>('messages.send', { ...input }),
    async ask(input) {
      const question = await call<CoordMessage>('messages.send', {
        to: input.to,
        kind: 'question',
        body: input.body,
        ...(input.options !== undefined ? { options: input.options } : {}),
        ...(input.rootId !== undefined ? { rootId: input.rootId } : {}),
      });
      return call<CoordMessage | null>('messages.wait', {
        kind: ['answer'],
        replyToId: question.id,
        ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
      });
    },
    receive: (input) =>
      call<CoordMessage | null>('messages.wait', {
        ...(input.rootId !== undefined ? { rootId: input.rootId } : {}),
        ...(input.afterSeq !== undefined ? { afterSeq: input.afterSeq } : {}),
        ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
      }),
    join: (ids, opts) =>
      joinParticipants(
        {
          async snapshot(wanted, snapshotOpts) {
            const status = await call<StatusResult>('coord.status', {
              ...(snapshotOpts.rootId !== undefined ? { rootId: snapshotOpts.rootId } : {}),
            });
            return {
              headSeq: status.headSeq,
              participants: status.participants.filter((p) => wanted.includes(p.id as ParticipantId)),
            };
          },
          async waitForChange(afterSeq, wanted, timeoutMs) {
            await call<WaitResult>('wait', {
              afterSeq,
              subjectIds: [...wanted],
              types: ['participant.settled', 'participant.cancelled'],
              timeoutMs,
            });
          },
        },
        ids,
        opts,
      ),
    report: (input) =>
      call<Participant>('participants.report', {
        outcome: input.outcome,
        summary: input.summary,
        ...(input.artifacts !== undefined ? { artifacts: input.artifacts } : {}),
      }),
    state: {
      get: (rootId, key) => call<CoordStateEntry | null>('state.get', { rootId, key }),
      put: (rootId, key, value, opts = {}) =>
        call<CoordStateEntry>('state.put', { rootId, key, value, ...opts }),
      list: (rootId, opts = {}) => call<CoordStateEntry[]>('state.list', { rootId, ...opts }),
      async delete(rootId, key, opts = {}) {
        const result = await call<{ deleted: boolean }>('state.delete', { rootId, key, ...opts });
        return result.deleted;
      },
    },
  };
}
