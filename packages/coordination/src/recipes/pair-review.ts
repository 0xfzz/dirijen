import { isTerminalParticipantState } from '../participant-fsm.ts';
import type { CostTier, IntegrateStrategy, Participant } from '../types.ts';
import { cleanupRecipeFailure } from './cleanup.ts';
import {
  closeRecipeRun,
  createRecipeDeadline,
  RECIPE_DEFAULT_TIMEOUTS,
  recipeNow,
  startRecipeRun,
  waitWithinDeadline,
} from './run-context.ts';
import type { RecipePorts } from './types.ts';

export const DEFAULT_PAIR_REVIEW_PATCH_CHARS = 4_000;

export interface PairReviewInput {
  readonly cwd: string;
  readonly task: string;
  readonly maxCostTier?: CostTier;
  readonly maxRounds?: number;
  readonly integrateStrategy?: IntegrateStrategy;
  readonly timeoutMs?: number;
  readonly deadlineAt?: number;
  readonly now?: () => number;
  /** Truncation cap for the patch embedded in the reviewer brief. Default 4000. */
  readonly patchMaxChars?: number;
}

export interface PairReviewResult {
  readonly coder: Participant;
  readonly reviewer: Participant;
  readonly rounds: number;
  readonly approved: boolean;
  readonly diffStat: string;
}

export async function runPairReview(ports: RecipePorts, input: PairReviewInput): Promise<PairReviewResult> {
  const now = recipeNow(input);
  const { ownedRunId: runId } = await startRecipeRun(ports, {
    cwd: input.cwd,
    kind: 'pair-review',
    title: input.task.slice(0, 120),
    attachFallback: false,
  });
  const maxRounds = Math.max(1, input.maxRounds ?? 1);
  const timeoutMs = input.timeoutMs ?? RECIPE_DEFAULT_TIMEOUTS.pairReview;
  const patchMaxChars = Math.max(0, Math.floor(input.patchMaxChars ?? DEFAULT_PAIR_REVIEW_PATCH_CHARS));
  const spawned: Participant[] = [];

  try {
    let coder = await ports.participants.spawn({
      match: {
        capabilities: ['implement'],
        ...(input.maxCostTier ? { maxCostTier: input.maxCostTier } : {}),
      },
      ...(input.maxCostTier !== undefined ? { maxCostTier: input.maxCostTier } : {}),
      cwd: input.cwd,
      ...(runId !== undefined ? { rootId: runId } : {}),
      role: 'implementer',
      name: 'coder',
      workspaceMode: 'isolated',
      brief: input.task,
    });
    spawned.push(coder);

    const waitUntilTerminal = async (subject: Participant, label: string): Promise<Participant> => {
      let cursor = await ports.journal.head();
      const deadline = createRecipeDeadline(now, timeoutMs, input.deadlineAt);
      for (;;) {
        const current = await ports.participants.get(subject.id);
        if (current && isTerminalParticipantState(current.state)) return current;
        const res = await waitWithinDeadline(deadline, `pair-review ${label} timed out`, (remaining) =>
          ports.wait.wait({
            afterSeq: cursor,
            rootId: subject.rootId,
            subjectId: subject.id,
            timeoutMs: remaining,
          }),
        );
        cursor = res.headSeq;
      }
    };

    let reviewer!: Participant;
    let diffStat = '';
    let approved = true;
    let roundsRun = 0;

    for (let round = 1; round <= maxRounds; round += 1) {
      roundsRun = round;
      coder = await waitUntilTerminal(coder, `coder round ${round}`);
      const diffResult =
        coder.workspace && ports.workspace
          ? await ports.workspace.diff(coder.workspace, { stat: false })
          : { stat: '', patch: '', untracked: [] };
      diffStat = diffResult.stat;

      reviewer = await ports.participants.spawn({
        match: {
          capabilities: ['code-review'],
          ...(input.maxCostTier ? { maxCostTier: input.maxCostTier } : {}),
          ...(coder.profileId ? { excludeProfiles: [coder.profileId] } : {}),
        },
        ...(input.maxCostTier !== undefined ? { maxCostTier: input.maxCostTier } : {}),
        cwd: input.cwd,
        rootId: coder.rootId,
        role: 'reviewer',
        name: round === 1 ? 'reviewer' : `reviewer-r${round}`,
        inspectParticipantIds: [coder.id],
        ...(coder.workspace ? { workspaceMode: 'readonly', fromParticipantId: coder.id } : {}),
        brief: [
          `Review implementation (Round ${round}/${maxRounds}) by ${coder.address}.`,
          `You have sibling diff access: \`dirijen agent diff ${coder.id}\`.`,
          `Store verdict in run state: \`dirijen agent state put pair:verdict:round-${round} --value '{"approved":true,"notes":"..."}'\`.`,
          diffResult.stat ? `Diff stat:\n${diffResult.stat}` : '',
          diffResult.patch ? `Patch:\n${diffResult.patch.slice(0, patchMaxChars)}` : '',
        ]
          .filter(Boolean)
          .join('\n\n'),
      });
      spawned.push(reviewer);

      reviewer = await waitUntilTerminal(reviewer, `reviewer round ${round}`);
      const storedVerdict =
        ports.state !== undefined ? await ports.state.get(coder.rootId, `pair:verdict:round-${round}`) : null;
      const verdictObj =
        storedVerdict?.value !== null && typeof storedVerdict?.value === 'object'
          ? (storedVerdict.value as Record<string, unknown>)
          : null;
      if (verdictObj !== null && verdictObj['approved'] === false) {
        approved = false;
        if (round < maxRounds) {
          const notes =
            typeof verdictObj['notes'] === 'string'
              ? verdictObj['notes']
              : (reviewer.report?.summary ?? 'Address review feedback');
          await ports.participants.prompt(coder.id, `Revision round ${round + 1}: ${notes}`, {
            onBusy: 'queue',
          });
        }
      } else {
        approved = true;
        break;
      }
    }

    if (input.integrateStrategy !== undefined && coder.workspace) {
      const strategy = approved ? input.integrateStrategy : 'discard';
      if (ports.integrateWorkspace) {
        await ports.integrateWorkspace(coder.id, { strategy });
      } else if (ports.workspace) {
        await ports.workspace.integrate(coder.workspace, { strategy });
      }
    }
    await closeRecipeRun(ports, runId, approved ? 'completed' : 'failed');

    return { coder, reviewer, rounds: roundsRun, approved, diffStat };
  } catch (error) {
    await cleanupRecipeFailure(ports, runId, spawned, 'pair-review_aborted');
    throw error;
  }
}
