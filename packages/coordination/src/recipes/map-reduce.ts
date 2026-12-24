import { isTerminalParticipantState } from '../participant-fsm.ts';
import type { CostTier, Participant, ParticipantId } from '../types.ts';
import { cleanupRecipeFailure } from './cleanup.ts';
import type { RecipePorts } from './types.ts';

export interface MapReduceInput {
  readonly cwd: string;
  readonly shards: readonly { readonly id: string; readonly brief: string }[];
  readonly mapperCapabilities: readonly string[];
  readonly reducerCapabilities: readonly string[];
  readonly reducerBrief: (shardKeys: readonly string[]) => string;
  readonly maxCostTier?: CostTier;
  readonly timeoutMs?: number;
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
  const run =
    ports.runs !== undefined
      ? await ports.runs.create({
          cwd: input.cwd,
          kind: 'map-reduce',
          title: `MapReduce (${input.shards.length})`,
        })
      : await ports.participants.attach({ cwd: input.cwd, role: 'coordinator' });
  const rootId = 'rootId' in run ? run.rootId : run.id;

  const mappers: Participant[] = [];
  const spawned: Participant[] = [];
  try {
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
        brief: `${shard.brief}\nWrite structured output to run state key '${key}' via \`dirijen agent state put ${key} --value '<json>'\`.`,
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

    const deadline = Date.now() + (input.timeoutMs ?? 10_000);
    let cursor = await ports.journal.head();
    for (;;) {
      const latestReducer = await ports.participants.get(reducer.id);
      if (latestReducer && isTerminalParticipantState(latestReducer.state)) {
        const latestMappers = await Promise.all(
          mappers.map(async (m) => (await ports.participants.get(m.id)) ?? m),
        );
        if (ports.runs !== undefined) {
          await ports.runs.close(rootId, latestReducer.state === 'completed' ? 'completed' : 'failed');
        }
        return { rootId, mappers: latestMappers, reducer: latestReducer };
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new Error('map-reduce timed out waiting for reducer');
      const res = await ports.wait.wait({
        afterSeq: cursor,
        rootId,
        types: ['participant.settled'],
        subjectId: reducer.id,
        timeoutMs: remaining,
      });
      cursor = res.headSeq;
      if (!res.settled) throw new Error('map-reduce timed out waiting for reducer');
    }
  } catch (error) {
    await cleanupRecipeFailure(ports, rootId, spawned, 'map-reduce_aborted');
    throw error;
  }
}
