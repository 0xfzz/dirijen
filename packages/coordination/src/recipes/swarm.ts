import { channelAddress } from '../address.ts';
import { isTerminalParticipantState } from '../participant-fsm.ts';
import type { CatalogMatchInput, CostTier, Participant, ParticipantId } from '../types.ts';
import { cleanupRecipeFailure } from './cleanup.ts';
import type { RecipePorts } from './types.ts';

export interface SwarmTask {
  readonly id: string;
  readonly description: string;
}

export interface SwarmInput {
  readonly cwd: string;
  readonly tasks: readonly SwarmTask[];
  readonly workerCount: number;
  readonly capabilities: readonly string[];
  readonly maxCostTier?: CostTier;
  readonly match?: CatalogMatchInput;
  readonly timeoutMs?: number;
}

export interface SwarmResult {
  readonly rootId: ParticipantId;
  readonly channel: string;
  readonly workers: readonly Participant[];
  readonly claims: Readonly<Record<string, unknown>>;
}

/**
 * Blackboard Swarm recipe:
 * 1. Seeds tasks into P10 Run Store (`swarm:task:<id>`).
 * 2. Spawns worker peers sharing `channel:swarm-board`.
 * 3. Workers atomically claim tasks using optimistic CAS (`expectedVersion: 0` on
 *    `swarm:claim:<taskId>`) and record results in `swarm:result:<taskId>`.
 */
export async function runBlackboardSwarm(ports: RecipePorts, input: SwarmInput): Promise<SwarmResult> {
  const run =
    ports.runs !== undefined
      ? await ports.runs.create({
          cwd: input.cwd,
          kind: 'swarm',
          title: `Swarm (${input.tasks.length} tasks)`,
        })
      : await ports.participants.attach({ cwd: input.cwd, role: 'coordinator' });
  const rootId = 'rootId' in run ? run.rootId : run.id;
  const channel = channelAddress('swarm-board');

  const workers: Participant[] = [];
  try {
    if (ports.state !== undefined) {
      for (const task of input.tasks) {
        await ports.state.put(rootId, `swarm:task:${task.id}`, task);
      }
    }

    for (let i = 0; i < input.workerCount; i += 1) {
      const worker = await ports.participants.spawn({
        match: input.match ?? {
          capabilities: input.capabilities,
          ...(input.maxCostTier !== undefined ? { maxCostTier: input.maxCostTier } : {}),
        },
        ...(input.maxCostTier !== undefined ? { maxCostTier: input.maxCostTier } : {}),
        cwd: input.cwd,
        rootId,
        role: 'swarm-worker',
        name: `swarm-${i + 1}`,
        brief: [
          `Swarm blackboard channel: ${channel}`,
          '1. List tasks: `dirijen agent state list --prefix swarm:task: --json`',
          '2. Claim an unclaimed task atomically: `dirijen agent state cas swarm:claim:<taskId> --create --value \'{"owner":"self"}\'`',
          '3. If VERSION_CONFLICT (exit 5), move to the next task; otherwise complete it, write `swarm:result:<taskId>`, post a short notice to the board, and finish.',
        ].join('\n'),
      });
      workers.push(worker);
    }

    const workerIds = workers.map((w) => w.id);
    const deadline = Date.now() + (input.timeoutMs ?? 10_000);
    let cursor = await ports.journal.head();

    for (;;) {
      const current = (await ports.participants.list({ rootId })).filter((p) => workerIds.includes(p.id));
      if (current.every((p) => isTerminalParticipantState(p.state))) {
        const claims: Record<string, unknown> = {};
        if (ports.state !== undefined) {
          for (const entry of await ports.state.list(rootId, { prefix: 'swarm:claim:' })) {
            claims[entry.key.slice('swarm:claim:'.length)] = entry.value;
          }
        }
        if (ports.runs !== undefined) {
          await ports.runs.close(
            rootId,
            current.some((p) => p.state !== 'completed') ? 'failed' : 'completed',
          );
        }
        return { rootId, channel, workers: current, claims };
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new Error('swarm timed out waiting for workers');
      const waitRes = await ports.wait.wait({
        afterSeq: cursor,
        rootId,
        types: ['participant.settled'],
        subjectIds: workerIds,
        mode: 'any',
        timeoutMs: remaining,
      });
      cursor = waitRes.headSeq;
      if (!waitRes.settled) throw new Error('swarm timed out waiting for workers');
    }
  } catch (error) {
    await cleanupRecipeFailure(ports, rootId, workers, 'swarm_aborted');
    throw error;
  }
}
