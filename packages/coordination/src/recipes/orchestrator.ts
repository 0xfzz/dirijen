import { isTerminalParticipantState } from '../participant-fsm.ts';
import type { CatalogMatchInput, CostTier, IntegrateStrategy, Participant, ParticipantId } from '../types.ts';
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

export interface OrchestratorTask {
  readonly role: string;
  readonly name?: string;
  readonly brief: string;
  readonly profileId?: string;
  readonly match?: CatalogMatchInput;
  readonly maxCostTier?: CostTier;
  readonly workspaceMode?: 'shared' | 'isolated' | 'readonly';
  readonly dependsOnNames?: readonly string[];
  readonly idempotencyKey?: string;
}

export interface OrchestratorInput extends RecipeAskHandlers {
  readonly cwd: string;
  readonly title?: string;
  readonly rootId?: ParticipantId;
  readonly tasks: readonly OrchestratorTask[];
  readonly integrateStrategy?: IntegrateStrategy;
  readonly dryRunStage?: boolean;
  readonly timeoutMs?: number;
  readonly deadlineAt?: number;
  readonly now?: () => number;
}

export interface OrchestratorResult {
  readonly rootId: ParticipantId;
  readonly participants: readonly Participant[];
  readonly integrated: readonly { participantId: ParticipantId; status: string }[];
}

export async function runOrchestrator(
  ports: RecipePorts,
  input: OrchestratorInput,
): Promise<OrchestratorResult> {
  const now = recipeNow(input);
  const deadline = resolveRecipeDeadline(now, input, RECIPE_DEFAULT_TIMEOUTS.orchestrator);
  const { rootId, ownedRunId } = await startRecipeRun(ports, {
    cwd: input.cwd,
    kind: 'orchestrator',
    deadlineAt: deadline.deadlineAt,
    ...(input.title !== undefined ? { title: input.title } : {}),
    ...(input.rootId !== undefined ? { rootId: input.rootId } : {}),
  });

  const spawned: Participant[] = [];
  const byName = new Map<string, ParticipantId>();

  try {
    let cursor = await ports.journal.head();
    for (let i = 0; i < input.tasks.length; i += 1) {
      const task = input.tasks[i];
      if (task === undefined) continue;
      const dependsOn = task.dependsOnNames
        ?.map((depName) => byName.get(depName))
        .filter((id): id is ParticipantId => id !== undefined);
      const participant = await ports.participants.spawn({
        ...(task.profileId !== undefined ? { profileId: task.profileId } : {}),
        ...(task.match !== undefined ? { match: task.match } : {}),
        ...(task.maxCostTier !== undefined ? { maxCostTier: task.maxCostTier } : {}),
        cwd: input.cwd,
        rootId,
        role: task.role,
        ...(task.name !== undefined ? { name: task.name } : {}),
        brief: task.brief,
        ...(task.workspaceMode !== undefined ? { workspaceMode: task.workspaceMode } : {}),
        ...(dependsOn !== undefined && dependsOn.length > 0 ? { dependsOn } : {}),
        idempotencyKey: task.idempotencyKey ?? `orch:${rootId}:${task.name ?? i}`,
      });
      spawned.push(participant);
      if (participant.name !== undefined) {
        byName.set(participant.name, participant.id);
      }
    }

    const targetIds = spawned.map((p) => p.id);
    const targetIdSet = new Set(targetIds);

    for (;;) {
      const current = await ports.participants.list({ rootId });
      const mine = current.filter((p) => targetIdSet.has(p.id));
      if (mine.every((p) => isTerminalParticipantState(p.state))) {
        const integrated: { participantId: ParticipantId; status: string }[] = [];
        if (
          input.integrateStrategy !== undefined &&
          (ports.integrateWorkspace ?? ports.workspace) !== undefined
        ) {
          const mergeTargets = mine.filter((p) => p.workspace !== undefined && p.state === 'completed');
          if (
            input.dryRunStage === true &&
            input.integrateStrategy !== 'discard' &&
            ports.workspace !== undefined
          ) {
            for (const p of mergeTargets) {
              if (!p.workspace) continue;
              const stageRes = await ports.workspace.integrate(p.workspace, {
                strategy: input.integrateStrategy,
                dryRun: true,
              });
              if (stageRes.status === 'conflict') {
                integrated.push({ participantId: p.id, status: 'conflict' });
                await closeRecipeRun(ports, ownedRunId, 'failed');
                return { rootId, participants: mine, integrated };
              }
            }
          }

          for (const p of mergeTargets) {
            if (!p.workspace) continue;
            const res = ports.integrateWorkspace
              ? await ports.integrateWorkspace(p.id, { strategy: input.integrateStrategy })
              : await ports.workspace?.integrate(p.workspace, { strategy: input.integrateStrategy });
            if (!res) continue;
            integrated.push({ participantId: p.id, status: res.status });
            if (res.status === 'conflict') {
              break;
            }
          }
        }
        const anyFailed =
          mine.some((p) => p.state !== 'completed') ||
          integrated.some((entry) => entry.status === 'conflict');
        await closeRecipeRun(ports, ownedRunId, anyFailed ? 'failed' : 'completed');
        return { rootId, participants: mine, integrated };
      }

      const waitRes = await waitForRecipeEvent(
        ports,
        deadline,
        'orchestrator timed out waiting for participants to settle',
        {
          afterSeq: cursor,
          rootId,
          types: ['participant.settled'],
          ...(targetIds.length > 0 ? { subjectIds: targetIds, mode: 'any' as const } : {}),
        },
        input,
      );
      cursor = waitRes.headSeq;
    }
  } catch (error) {
    await cleanupRecipeFailure(ports, ownedRunId, spawned, 'orchestrator_aborted');
    throw error;
  }
}
