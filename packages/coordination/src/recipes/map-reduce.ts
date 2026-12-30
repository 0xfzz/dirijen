import { isTerminalParticipantState } from '../participant/fsm.ts';
import type { CostTier, Participant, ParticipantId } from '../types.ts';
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

export interface MapReduceInput extends RecipeAskHandlers {
  readonly cwd: string;
  readonly shards: readonly { readonly id: string; readonly brief: string }[];
  readonly mapperCapabilities: readonly string[];
  readonly reducerCapabilities: readonly string[];
  readonly reducerBrief: (shardKeys: readonly string[]) => string;
  readonly maxCostTier?: CostTier;
  readonly timeoutMs?: number;
  readonly deadlineAt?: number;
  readonly now?: () => number;
}

export interface MapReduceResult {
  readonly rootId: ParticipantId;
  readonly mappers: readonly Participant[];
  readonly reducer: Participant;
}

/**
 * Map-Reduce recipe:
 * Fans out shard mappers in parallel, spawns a Reducer with declarative
 * `dependsOn: mapperIds` so it automatically queues until every mapper settles,
 * and waits on the Reducer settlement.
 */
export async function runMapReduce(ports: RecipePorts, input: MapReduceInput): Promise<MapReduceResult> {
  const now = recipeNow(input);
  const deadline = resolveRecipeDeadline(now, input, RECIPE_DEFAULT_TIMEOUTS.mapReduce);
  const { rootId, ownedRunId } = await startRecipeRun(ports, {
    cwd: input.cwd,
    kind: 'map-reduce',
    title: `MapReduce (${input.shards.length})`,
    deadlineAt: deadline.deadlineAt,
  });

  const mappers: Participant[] = [];
  const spawned: Participant[] = [];
  try {
    // Capture journal head before spawning so early asks during sibling spawns are never skipped.
    let cursor = await ports.journal.head();
    const shardKeys: string[] = [];
    for (const shard of input.shards) {
      const key = `mr:shard:${shard.id}`;
      shardKeys.push(key);
      const mapper = await ports.participants.spawn({
        match: {
          capabilities: input.mapperCapabilities,
          ...(input.maxCostTier !== undefined ? { maxCostTier: input.maxCostTier } : {}),
        },
        ...(input.maxCostTier !== undefined ? { maxCostTier: input.maxCostTier } : {}),
        cwd: input.cwd,
        rootId,
        role: 'mapper',
        name: `map-${shard.id}`,
        brief: `${shard.brief}\nWrite structured output to run state key '${key}' via MCP \`agent_state({ action: "put", key: "${key}", value: <json> })\`. CLI fallback: \`dirijen agent state put ${key} --value '<json>'\`.`,
      });
      mappers.push(mapper);
      spawned.push(mapper);
    }

    const mapperIds = mappers.map((m) => m.id);
    const reducer = await ports.participants.spawn({
      match: {
        capabilities: input.reducerCapabilities,
        ...(input.maxCostTier !== undefined ? { maxCostTier: input.maxCostTier } : {}),
      },
      ...(input.maxCostTier !== undefined ? { maxCostTier: input.maxCostTier } : {}),
      cwd: input.cwd,
      rootId,
      role: 'reducer',
      name: 'reducer',
      dependsOn: mapperIds,
      onDepFailure: 'fail',
      brief: input.reducerBrief(shardKeys),
    });
    spawned.push(reducer);

    for (;;) {
      const latestReducer = await ports.participants.get(reducer.id);
      if (latestReducer && isTerminalParticipantState(latestReducer.state)) {
        const latestMappers = await Promise.all(
          mappers.map(async (m) => (await ports.participants.get(m.id)) ?? m),
        );
        await closeRecipeRun(ports, ownedRunId, latestReducer.state === 'completed' ? 'completed' : 'failed');
        return { rootId, mappers: latestMappers, reducer: latestReducer };
      }
      const res = await waitForRecipeEvent(
        ports,
        deadline,
        'map-reduce timed out waiting for reducer',
        {
          afterSeq: cursor,
          rootId,
          types: ['participant.settled'],
          subjectId: reducer.id,
        },
        input,
      );
      cursor = res.headSeq;
    }
  } catch (error) {
    await cleanupRecipeFailure(ports, ownedRunId, spawned, 'map-reduce_aborted', error);
    throw error;
  }
}
