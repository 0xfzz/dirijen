import { isTerminalParticipantState } from '../participant-fsm.ts';
import type { CatalogMatchInput, CostTier, Participant, ParticipantId } from '../types.ts';
import { cleanupRecipeFailure } from './cleanup.ts';
import type { RecipePorts } from './types.ts';

export interface WorkflowStep {
  readonly id: string;
  readonly role: string;
  readonly profileId?: string;
  readonly match?: CatalogMatchInput;
  readonly maxCostTier?: CostTier;
  readonly dependsOn?: readonly string[];
  readonly workspaceMode?: 'shared' | 'isolated' | 'readonly';
  readonly stackOnStep?: string;
  readonly onFailure?: 'stop' | 'continue';
  readonly buildBrief: (priorOutputs: Readonly<Record<string, string>>) => string;
}

export interface WorkflowInput {
  readonly cwd: string;
  readonly workflowId: string;
  readonly rootId?: ParticipantId;
  readonly steps: readonly WorkflowStep[];
  readonly timeoutMs?: number;
}

export interface WorkflowStepRecord {
  readonly stepId: string;
  readonly status: 'succeeded' | 'failed';
  readonly participantId: ParticipantId;
  readonly summary: string;
}

export interface WorkflowResult {
  readonly rootId: ParticipantId;
  readonly outputs: Readonly<Record<string, string>>;
  readonly stepResults: Readonly<Record<string, WorkflowStepRecord>>;
  readonly resumedSteps: readonly string[];
}

export async function runWorkflow(ports: RecipePorts, input: WorkflowInput): Promise<WorkflowResult> {
  let rootId: ParticipantId;
  let ownedRunId: ParticipantId | undefined;
  if (input.rootId !== undefined) {
    rootId = input.rootId;
  } else if (ports.runs !== undefined) {
    const run = await ports.runs.create({
      cwd: input.cwd,
      kind: 'workflow',
      title: input.workflowId,
    });
    rootId = run.id;
    ownedRunId = run.id;
  } else {
    const rootCoord = await ports.participants.attach({ cwd: input.cwd, role: 'coordinator' });
    rootId = rootCoord.rootId;
  }

  const statePrefix = `wf:${input.workflowId}:step:`;
  const outputs: Record<string, string> = {};
  const stepResults: Record<string, WorkflowStepRecord> = {};
  const resumedSteps: string[] = [];
  const spawned: Participant[] = [];

  try {
    if (ports.state !== undefined) {
      const stored = await ports.state.list(rootId, { prefix: statePrefix });
      for (const entry of stored) {
        const rec = entry.value as Partial<WorkflowStepRecord> | null;
        if (rec && typeof rec.stepId === 'string' && rec.status === 'succeeded') {
          const summary = typeof rec.summary === 'string' ? rec.summary : '';
          outputs[rec.stepId] = summary;
          stepResults[rec.stepId] = {
            stepId: rec.stepId,
            status: 'succeeded',
            participantId: rec.participantId as ParticipantId,
            summary,
          };
          resumedSteps.push(rec.stepId);
        }
      }
    } else {
      const priorEvents = await ports.journal.read({
        rootId,
        types: ['recipe.workflow.step.completed'],
      });
      for (const ev of priorEvents.events) {
        if (ev.data['workflowId'] === input.workflowId && typeof ev.data['stepId'] === 'string') {
          const stepId = ev.data['stepId'];
          const summary = typeof ev.data['summary'] === 'string' ? ev.data['summary'] : '';
          outputs[stepId] = summary;
          stepResults[stepId] = {
            stepId,
            status: 'succeeded',
            participantId: (ev.subjectId ?? rootId) as ParticipantId,
            summary,
          };
          resumedSteps.push(stepId);
        }
      }
    }

    const stepById = new Map(input.steps.map((s) => [s.id, s]));
    const inFlight = new Map<string, { readonly step: WorkflowStep; readonly participant: Participant }>();
    const deadline = Date.now() + (input.timeoutMs ?? 15_000);

    const stepsReady = (): WorkflowStep[] => {
      const ready: WorkflowStep[] = [];
      for (let idx = 0; idx < input.steps.length; idx += 1) {
        const step = input.steps[idx];
        if (!step) continue;
        if (Object.hasOwn(stepResults, step.id) || inFlight.has(step.id)) continue;
        // If `dependsOn` omitted cleanly in a legacy linear step list, preserve implicit linear order when no step defines dependsOn.
        const anyExplicitDeps = input.steps.some((s) => s.dependsOn !== undefined);
        const prevStep = idx > 0 ? input.steps[idx - 1] : undefined;
        const deps = step.dependsOn ?? (anyExplicitDeps || prevStep === undefined ? [] : [prevStep.id]);
        if (deps.length === 0) {
          ready.push(step);
          continue;
        }
        const unmet = deps.some((depId) => {
          const depRes = stepResults[depId];
          if (!depRes) return true;
          if (depRes.status === 'failed' && stepById.get(depId)?.onFailure !== 'continue') {
            throw new Error(`workflow step '${step.id}' blocked by failed dependency '${depId}'`);
          }
          return false;
        });
        if (!unmet) ready.push(step);
      }
      return ready;
    };

    while (Object.keys(stepResults).length < input.steps.length) {
      const readyBatch = stepsReady();
      // Capture journal head before spawning so fast settlements are never missed.
      const waitCursor = await ports.journal.head();
      for (const step of readyBatch) {
        await ports.journal.append({
          type: 'recipe.workflow.step.started',
          rootId,
          data: { workflowId: input.workflowId, stepId: step.id },
        });

        const stackedSourceId =
          step.stackOnStep !== undefined ? stepResults[step.stackOnStep]?.participantId : undefined;
        const depParticipants = (step.dependsOn ?? [])
          .map((depId) => stepResults[depId]?.participantId)
          .filter((id): id is ParticipantId => id !== undefined);

        const participant = await ports.participants.spawn({
          ...(step.profileId !== undefined ? { profileId: step.profileId } : {}),
          ...(step.match !== undefined ? { match: step.match } : {}),
          ...(step.maxCostTier !== undefined ? { maxCostTier: step.maxCostTier } : {}),
          cwd: input.cwd,
          rootId,
          role: step.role,
          name: `${input.workflowId}-${step.id}`,
          brief: step.buildBrief(outputs),
          ...(step.workspaceMode !== undefined ? { workspaceMode: step.workspaceMode } : {}),
          ...(stackedSourceId !== undefined ? { fromParticipantId: stackedSourceId } : {}),
          ...(depParticipants.length > 0 ? { dependsOn: depParticipants } : {}),
          idempotencyKey: `wf:${input.workflowId}:${step.id}`,
        });
        spawned.push(participant);
        inFlight.set(step.id, { step, participant });
      }

      if (inFlight.size === 0) {
        throw new Error(`workflow '${input.workflowId}' has cyclic or unsatisfiable dependencies`);
      }

      const activeIds = [...inFlight.values()].map((entry) => entry.participant.id);
      let settledAny = false;
      for (const [stepId, entry] of [...inFlight.entries()]) {
        const current = await ports.participants.get(entry.participant.id);
        if (current && isTerminalParticipantState(current.state)) {
          inFlight.delete(stepId);
          settledAny = true;
          const summary = current.report?.summary ?? current.error ?? '';
          const status: 'succeeded' | 'failed' = current.state === 'completed' ? 'succeeded' : 'failed';
          const record: WorkflowStepRecord = {
            stepId,
            status,
            participantId: current.id,
            summary,
          };
          stepResults[stepId] = record;
          if (status === 'succeeded') {
            outputs[stepId] = summary;
            if (ports.state !== undefined) {
              await ports.state.put(rootId, `${statePrefix}${stepId}`, record, {
                updatedBy: `agent:${rootId}`,
              });
            }
            await ports.journal.append({
              type: 'recipe.workflow.step.completed',
              rootId,
              subjectId: current.id,
              data: { workflowId: input.workflowId, stepId, summary },
            });
          } else {
            if (ports.state !== undefined) {
              await ports.state.put(rootId, `${statePrefix}${stepId}`, record, {
                updatedBy: `agent:${rootId}`,
              });
            }
            await ports.journal.append({
              type: 'recipe.workflow.step.failed',
              rootId,
              subjectId: current.id,
              data: { workflowId: input.workflowId, stepId, error: summary },
            });
            if (entry.step.onFailure !== 'continue') {
              throw new Error(`workflow step '${stepId}' failed: ${summary || current.state}`);
            }
          }
        }
      }

      if (!settledAny) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) {
          throw new Error(`workflow '${input.workflowId}' timed out`);
        }
        const res = await ports.wait.wait({
          afterSeq: waitCursor,
          rootId,
          types: ['participant.settled'],
          subjectIds: activeIds,
          mode: 'any',
          timeoutMs: remaining,
        });
        if (!res.settled) {
          throw new Error(`workflow '${input.workflowId}' timed out`);
        }
      }
    }

    if (ownedRunId !== undefined && ports.runs !== undefined) {
      await ports.runs.close(ownedRunId, 'completed');
    }

    return { rootId, outputs, stepResults, resumedSteps };
  } catch (error) {
    await cleanupRecipeFailure(ports, ownedRunId, spawned, 'workflow_aborted');
    throw error;
  }
}
