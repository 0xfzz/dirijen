import { channelAddress } from '../address.ts';
import { isTerminalParticipantState } from '../participant-fsm.ts';
import type { CatalogMatchInput, CostTier, Participant, ParticipantId } from '../types.ts';
import { cleanupRecipeFailure } from './cleanup.ts';
import {
  closeRecipeRun,
  RECIPE_DEFAULT_TIMEOUTS,
  type RecipeAskHandlers,
  recipeNow,
  resolveRecipeDeadline,
  startRecipeRun,
  waitForRecipeEvent,
} from './run-context.ts';
import type { RecipePorts } from './types.ts';

export interface SwarmTask {
  readonly id: string;
  readonly description: string;
}

export interface SwarmInput extends RecipeAskHandlers {
  readonly cwd: string;
  readonly tasks: readonly SwarmTask[];
  readonly workerCount: number;
  readonly capabilities: readonly string[];
  readonly maxCostTier?: CostTier;
  readonly match?: CatalogMatchInput;
  readonly timeoutMs?: number;
  readonly deadlineAt?: number;
  readonly now?: () => number;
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
  const now = recipeNow(input);
  const deadline = resolveRecipeDeadline(now, input, RECIPE_DEFAULT_TIMEOUTS.swarm);
  const { rootId, ownedRunId } = await startRecipeRun(ports, {
    cwd: input.cwd,
    kind: 'swarm',
    title: `Swarm (${input.tasks.length} tasks)`,
    deadlineAt: deadline.deadlineAt,
  });
  const channel = channelAddress('swarm-board');

  const workers: Participant[] = [];
  try {
    // Capture journal head before spawning so early asks during sibling spawns are never skipped.
    let cursor = await ports.journal.head();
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
          '1. List tasks: MCP `agent_state({ action: "list", prefix: "swarm:task:" })` (CLI fallback: `dirijen agent state list --prefix swarm:task: --json`)',
          '2. Claim an unclaimed task atomically: MCP `agent_state({ action: "put", key: "swarm:claim:<taskId>", expectedVersion: 0, value: {"owner":"self"} })` (CLI fallback: `dirijen agent state cas swarm:claim:<taskId> --create --value \'{"owner":"self"}\'`)',
          `3. If a VERSION_CONFLICT error payload arrives (CLI exit 5), move to the next task; otherwise complete it, write \`swarm:result:<taskId>\` via \`agent_state({ action: "put", key: "swarm:result:<taskId>", value: <json> })\`, post a short notice with \`agent_channel({ action: "post", channel: "${channel}", body: "<notice>" })\`, and finish.`,
        ].join('\n'),
      });
      workers.push(worker);
    }

    const workerIds = workers.map((w) => w.id);

    for (;;) {
      const current = (await ports.participants.list({ rootId })).filter((p) => workerIds.includes(p.id));
      if (current.every((p) => isTerminalParticipantState(p.state))) {
        const claims: Record<string, unknown> = {};
        if (ports.state !== undefined) {
          for (const entry of await ports.state.list(rootId, { prefix: 'swarm:claim:' })) {
            claims[entry.key.slice('swarm:claim:'.length)] = entry.value;
          }
        }
        await closeRecipeRun(
          ports,
          ownedRunId,
          current.some((p) => p.state !== 'completed') ? 'failed' : 'completed',
        );
        return { rootId, channel, workers: current, claims };
      }
      const waitRes = await waitForRecipeEvent(
        ports,
        deadline,
        'swarm timed out waiting for workers',
        {
          afterSeq: cursor,
          rootId,
          types: ['participant.settled'],
          subjectIds: workerIds,
          mode: 'any',
        },
        input,
      );
      cursor = waitRes.headSeq;
    }
  } catch (error) {
    await cleanupRecipeFailure(ports, ownedRunId, workers, 'swarm_aborted');
    throw error;
  }
}
