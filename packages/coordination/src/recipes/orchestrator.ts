import type { AttentionOutcome } from '@dirijen/protocol';
import { COORD_ASK_EVENT_TYPES } from '../events.ts';
import { isTerminalParticipantState } from '../participant-fsm.ts';
import type {
  CatalogMatchInput,
  CoordMessage,
  CostTier,
  IntegrateStrategy,
  Participant,
  ParticipantId,
} from '../types.ts';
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

export interface OrchestratorInput {
  readonly cwd: string;
  readonly title?: string;
  readonly rootId?: ParticipantId;
  readonly tasks: readonly OrchestratorTask[];
  readonly integrateStrategy?: IntegrateStrategy;
  readonly dryRunStage?: boolean;
  readonly onQuestion?: (question: CoordMessage) => Promise<{ answer: string; detail?: string }>;
  readonly onEscalation?: (escalation: CoordMessage) => Promise<AttentionOutcome | null>;
  readonly timeoutMs?: number;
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
  const run =
    input.rootId !== undefined
      ? { id: input.rootId }
      : ports.runs !== undefined
        ? await ports.runs.create({
            cwd: input.cwd,
            kind: 'orchestrator',
            ...(input.title !== undefined ? { title: input.title } : {}),
            deadlineAt: input.timeoutMs !== undefined ? Date.now() + input.timeoutMs : null,
          })
        : await ports.participants.attach({ cwd: input.cwd, role: 'coordinator' });
  const rootId = 'rootId' in run ? run.rootId : run.id;

  let cursor = await ports.journal.head();
  const spawned: Participant[] = [];
  const byName = new Map<string, ParticipantId>();
  const totalBudgetMs = input.timeoutMs ?? 5_000;
  const deadlineAt = Date.now() + totalBudgetMs;

  try {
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
                if (ports.runs !== undefined) await ports.runs.close(rootId, 'failed');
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
        if (ports.runs !== undefined) {
          const anyFailed = mine.some((p) => p.state !== 'completed');
          await ports.runs.close(rootId, anyFailed ? 'failed' : 'completed');
        }
        return { rootId, participants: mine, integrated };
      }

      const remainingMs = deadlineAt - Date.now();
      if (remainingMs <= 0) {
        throw new Error('orchestrator timed out waiting for participants to settle');
      }

      const waitRes = await ports.wait.wait({
        afterSeq: cursor,
        rootId,
        types: ['participant.settled'],
        ...(targetIds.length > 0 ? { subjectIds: targetIds, mode: 'any' as const } : {}),
        interruptTypes: COORD_ASK_EVENT_TYPES,
        timeoutMs: remainingMs,
      });
      cursor = waitRes.headSeq;
      if (!waitRes.settled) {
        throw new Error('orchestrator timed out waiting for participants to settle');
      }

      for (const ev of waitRes.events) {
        if (ev.type === 'message.question' && input.onQuestion !== undefined) {
          const msgId = ev.data['messageId'];
          if (typeof msgId === 'string') {
            const msg = await ports.mailbox.get(msgId as CoordMessage['id']);
            if (msg && (msg.status === 'pending' || msg.status === 'delivered')) {
              const reply = await input.onQuestion(msg);
              await ports.mailbox.reply(msg.id, reply);
            }
          }
        } else if (
          ev.type === 'attention.escalated' &&
          ports.attention !== undefined &&
          input.onEscalation !== undefined
        ) {
          const msgId = ev.data['messageId'];
          if (typeof msgId === 'string') {
            const msg = await ports.mailbox.get(msgId as CoordMessage['id']);
            if (msg && (msg.status === 'pending' || msg.status === 'delivered')) {
              const outcome = await input.onEscalation(msg);
              if (outcome !== null) {
                await ports.attention.resolve(msg.id, outcome);
              }
            }
          }
        }
      }
    }
  } catch (error) {
    for (const p of spawned) {
      const latest = await ports.participants.get(p.id);
      if (latest && !isTerminalParticipantState(latest.state)) {
        await ports.participants.cancel(latest.id, 'orchestrator_aborted', { cascade: true }).catch(() => {});
      }
    }
    if (ports.runs !== undefined) {
      await ports.runs.close(rootId, 'failed').catch(() => {});
    }
    throw error;
  }
}
