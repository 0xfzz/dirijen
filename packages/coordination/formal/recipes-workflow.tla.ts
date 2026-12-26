/**
 * DIRECT — exercises `runWorkflow` from
 * `packages/coordination/src/recipes/workflow.ts` with in-memory fake ports,
 * including its failure cleanup through
 * `packages/coordination/src/recipes/cleanup.ts` (`cleanupRecipeFailure`).
 *
 * State: `scenarioId` selects one bounded workflow scenario; `scenarioHolds`
 * records the evaluated result of the real recipe; `resumedNeverSpawned`,
 * `timeoutCleanupHolds`, and `cleanupCallsBounded` record the corresponding
 * property observations.
 * Actions: `checkWorkflowScenario(id)`.
 * Bounds: 12 literal scenarios over at most two steps A -> B, one run, and
 * fixed fake participant/journal/wait/state/run ports; deadline/timeout clock
 * pinned to 0 or an injected fake clock. States: pending/running/completed/
 * failed/cancelled transitions occur only through fake ports driven by the
 * scenario.
 * Properties: implicit linear deps and explicit `dependsOn: []`; resumed
 * successful steps from state or journal are never spawned; B runs after A
 * succeeds or after a failed A whose `onFailure` is `continue`; failed steps
 * contribute no outputs; successful finishes publish output records/journal
 * events; step failure with default `stop` throws and closes an owned run
 * failed; timeout/spawn/cyclic failures cancel spawned non-terminal
 * participants with `workflow_aborted` cascade and close only an owned run
 * failed; normal completion closes an owned run completed; external roots are
 * neither created nor closed; wait requests carry ask interrupt types; an
 * unanswered question fails fast and cleans up; owned runs receive the resolved
 * `deadlineAt`; cleanup call counts stay bounded.
 * Exclusions: real catalog matching/spawn, workspace/state-store SQL, journal
 * wait timing/fiber clocks, participant brief/workspace/stack payload details,
 * real error text beyond the checked prefixes, timeout values beyond pinned 0.
 */
import type { RecipePorts } from '../src/recipes/types.ts';
import { runWorkflow, type WorkflowResult, type WorkflowStep } from '../src/recipes/workflow.ts';
import type { CoordRun, Participant, ParticipantId } from '../src/types.ts';

Date.now = () => 0;

type ScenarioId =
  | 'linear_success'
  | 'explicit_no_dep'
  | 'resume_state'
  | 'resume_journal'
  | 'a_failure_stop'
  | 'a_failure_continue'
  | 'timeout_cleanup'
  | 'deadline_expired'
  | 'spawn_failure_cleanup'
  | 'cyclic_cleanup'
  | 'external_root'
  | 'question_interrupt_cleanup';

let scenarioId: ScenarioId | 'none' = 'none';
let scenarioHolds = true;
let resumedNeverSpawned = true;
let timeoutCleanupHolds = true;
let cleanupCallsBounded = true;

const participant = (
  id: string,
  rootId: string,
  role: string,
  name: string,
  state: Participant['state'],
  summary?: string,
): Participant => ({
  id: id as ParticipantId,
  address: `agent:${id}` as Participant['address'],
  rootId: rootId as ParticipantId,
  parentId: rootId as ParticipantId,
  depth: 1,
  role,
  name,
  sessionId: `s_${id}`,
  adapterId: 'a1',
  model: 'm1',
  cwd: '/work',
  state,
  turnCount: 0,
  createdAt: 1,
  updatedAt: 1,
  ...(summary !== undefined
    ? {
        report: {
          outcome: state === 'completed' ? ('succeeded' as const) : ('failed' as const),
          summary,
        },
      }
    : {}),
});

const makeStep = (
  id: 'A' | 'B',
  opts: { readonly dependsOn?: readonly string[]; readonly onFailure?: 'stop' | 'continue' } = {},
): WorkflowStep => ({
  id,
  role: id,
  ...(opts.dependsOn !== undefined ? { dependsOn: opts.dependsOn } : {}),
  ...(opts.onFailure !== undefined ? { onFailure: opts.onFailure } : {}),
  buildBrief: (priorOutputs) => `brief-${id}:${JSON.stringify(priorOutputs)}`,
});

interface Outcome {
  readonly holds: boolean;
  readonly resumed?: boolean;
  readonly timeout?: boolean;
  readonly cleanupBounded?: boolean;
}

const evaluate = async (id: ScenarioId): Promise<Outcome> => {
  const withRuns = id !== 'explicit_no_dep';
  const rootId = id === 'external_root' ? 'ext1' : withRuns ? 'run_wf' : 'root_attach';
  const workflowId = 'wf1';

  const steps: readonly WorkflowStep[] =
    id === 'cyclic_cleanup'
      ? [makeStep('A', { dependsOn: ['B'] }), makeStep('B', { dependsOn: ['A'] })]
      : id === 'external_root'
        ? [makeStep('A')]
        : id === 'explicit_no_dep' || id === 'spawn_failure_cleanup'
          ? [makeStep('A', { dependsOn: [] }), makeStep('B', { dependsOn: [] })]
          : id === 'a_failure_continue'
            ? [makeStep('A', { onFailure: 'continue' }), makeStep('B')]
            : [makeStep('A'), makeStep('B')];

  const spawned: Participant[] = [];
  const current = new Map<string, Participant>();
  const spawnInputs: Array<Record<string, unknown>> = [];
  const canceled: Array<{ readonly id: string; readonly reason: string; readonly cascade: boolean }> = [];
  const closed: Array<{ readonly id: string; readonly state: string }> = [];
  const journalEvents: Array<Record<string, unknown>> = [];
  const waits: Array<Record<string, unknown>> = [];
  const statePuts: Array<{ readonly rootId: string; readonly key: string; readonly value: unknown }> = [];
  let journalHead = 0;
  let attachCalls = 0;
  let createCalls = 0;
  let createdDeadlineAt: number | null | undefined;

  const seedResume =
    id === 'resume_state' || id === 'resume_journal'
      ? {
          stepId: 'A',
          status: 'succeeded' as const,
          participantId: 'p0' as ParticipantId,
          summary: id === 'resume_state' ? 'prior-state' : 'prior-journal',
        }
      : undefined;

  const ports = {
    ...(withRuns
      ? {
          runs: {
            async create(createInput: {
              readonly cwd: string;
              readonly kind: string;
              readonly title: string;
              readonly deadlineAt?: number | null;
            }) {
              createCalls += 1;
              createdDeadlineAt = createInput.deadlineAt;
              return {
                id: rootId as ParticipantId,
                originSessionId: null,
                cwd: createInput.cwd,
                kind: createInput.kind,
                title: createInput.title,
                state: 'active',
                deadlineAt: null,
                createdAt: 1,
                updatedAt: 1,
              } as CoordRun;
            },
            async close(closeId: ParticipantId, state?: string) {
              closed.push({ id: closeId, state: state ?? '' });
              return {} as never;
            },
            get: async () => null,
            list: async () => [],
            update: async () => ({}) as never,
          },
        }
      : {}),
    ...(id === 'resume_state'
      ? {
          state: {
            async put(putRoot: ParticipantId, key: string, value: unknown) {
              statePuts.push({ rootId: putRoot, key, value });
              return {} as never;
            },
            async get() {
              return null;
            },
            async list() {
              return [{ key: `wf:${workflowId}:step:A`, value: seedResume, version: 1 }] as never;
            },
            async delete() {
              return true;
            },
          },
        }
      : {}),
    participants: {
      async attach() {
        attachCalls += 1;
        return participant(rootId, rootId, 'coordinator', 'root', 'running');
      },
      async spawn(spawnInput: Record<string, unknown>) {
        spawnInputs.push(spawnInput);
        const role = String(spawnInput['role']);
        if (id === 'spawn_failure_cleanup' && role === 'B') throw new Error('spawn failed B');
        const p = participant(
          `p${role}`,
          String(spawnInput['rootId'] ?? rootId),
          role,
          String(spawnInput['name'] ?? role),
          'running',
        );
        spawned.push(p);
        current.set(p.id, p);
        return p;
      },
      async get(pid: ParticipantId) {
        return current.get(pid) ?? null;
      },
      async list() {
        return [...current.values()];
      },
      async prompt() {},
      async cancel(pid: ParticipantId, reason?: string, opts?: { readonly cascade?: boolean }) {
        canceled.push({ id: pid, reason: reason ?? '', cascade: opts?.cascade === true });
        const existing = current.get(pid);
        if (existing !== undefined) current.set(pid, { ...existing, state: 'cancelled' });
      },
    },
    catalog: {
      async recommend() {
        return {} as never;
      },
    },
    mailbox: {
      async send() {
        return {} as never;
      },
      async reply() {
        return {} as never;
      },
      async get() {
        if (id !== 'question_interrupt_cleanup') return null;
        return {
          id: 'msg_q',
          seq: 1,
          from: 'agent:pA',
          to: 'agent:run_wf',
          kind: 'question',
          status: 'pending',
          body: 'Proceed?',
          createdAt: 1,
          resolvedAt: null,
        } as never;
      },
      async inbox() {
        return [];
      },
      async ack() {
        return 0;
      },
      async waitForMessage() {
        return null;
      },
      async expire() {},
    },
    journal: {
      async head() {
        return journalHead;
      },
      async append(input: Record<string, unknown>) {
        journalEvents.push(input);
        journalHead += 1;
        return { seq: journalHead, ...input } as never;
      },
      async read() {
        if (id === 'resume_journal' && seedResume !== undefined) {
          return {
            headSeq: journalHead,
            events: [
              {
                seq: 1,
                type: 'recipe.workflow.step.completed',
                rootId,
                subjectId: 'p0',
                data: { workflowId, stepId: 'A', summary: seedResume.summary },
              },
            ],
            truncated: false,
          } as never;
        }
        return { headSeq: journalHead, events: [], truncated: false } as never;
      },
      async wait() {
        return { settled: false, headSeq: journalHead, events: [], truncated: false } as never;
      },
      subscribe() {
        return () => {};
      },
    },
    wait: {
      async wait(waitInput: Record<string, unknown>) {
        waits.push(waitInput);
        if (id === 'timeout_cleanup' || id === 'deadline_expired') {
          return { settled: false, headSeq: journalHead, events: [], truncated: false };
        }
        if (id === 'question_interrupt_cleanup') {
          return {
            settled: true,
            headSeq: journalHead + 1,
            events: [
              {
                seq: journalHead + 1,
                type: 'message.question',
                rootId,
                subjectId: 'agent:pA',
                data: { messageId: 'msg_q' },
                ts: 1,
              },
            ],
            truncated: false,
          };
        }
        const aFailed = id === 'a_failure_stop' || id === 'a_failure_continue';
        for (const [pid, entry] of [...current.entries()]) {
          if (entry.state !== 'running') continue;
          if (entry.role === 'A' && aFailed) {
            current.set(pid, participant(pid, entry.rootId, 'A', entry.name ?? 'A', 'failed', 'boom-A'));
          } else {
            current.set(
              pid,
              participant(
                pid,
                entry.rootId,
                entry.role,
                entry.name ?? entry.role,
                'completed',
                `done-${entry.role}`,
              ),
            );
          }
        }
        return { settled: true, headSeq: journalHead, events: [], truncated: false };
      },
    },
  } as unknown as RecipePorts;

  const input = {
    cwd: '/work',
    workflowId,
    ...(id === 'external_root' ? { rootId: 'ext1' as ParticipantId } : {}),
    steps,
    ...(id === 'deadline_expired' ? { now: () => 1_000, deadlineAt: 900 } : { timeoutMs: 1000 }),
  };

  let threw = '';
  let result: WorkflowResult | null = null;
  try {
    result = await runWorkflow(ports, input);
  } catch (error) {
    threw = error instanceof Error ? error.message : String(error);
  }

  const cleanupBounded = canceled.length <= 2 && closed.length <= 1 && spawnInputs.length <= 2;
  const resumedSpawned = spawnInputs.some((entry) => entry['role'] === 'A' && seedResume !== undefined);
  const resumedOk = !resumedSpawned;

  if (id === 'linear_success') {
    const holds =
      threw === '' &&
      result !== null &&
      createCalls === 1 &&
      createdDeadlineAt === 1_000 &&
      attachCalls === 0 &&
      spawnInputs.length === 2 &&
      spawnInputs[0]?.['role'] === 'A' &&
      spawnInputs[1]?.['role'] === 'B' &&
      String(spawnInputs[1]?.['brief']).includes('done-A') &&
      waits.length === 2 &&
      journalEvents.map((event) => event['type']).join('|') ===
        'recipe.workflow.step.started|recipe.workflow.step.completed|recipe.workflow.step.started|recipe.workflow.step.completed' &&
      closed.length === 1 &&
      closed[0]?.id === 'run_wf' &&
      closed[0]?.state === 'completed' &&
      canceled.length === 0 &&
      result.rootId === 'run_wf' &&
      result.outputs['A'] === 'done-A' &&
      result.outputs['B'] === 'done-B' &&
      result.stepResults['A']?.status === 'succeeded' &&
      result.stepResults['B']?.status === 'succeeded' &&
      result.resumedSteps.length === 0;
    return { holds, resumed: resumedOk, timeout: true, cleanupBounded };
  }
  if (id === 'explicit_no_dep') {
    const holds =
      threw === '' &&
      result !== null &&
      createCalls === 0 &&
      attachCalls === 1 &&
      spawnInputs.length === 2 &&
      waits.length === 1 &&
      String(spawnInputs[1]?.['brief']).includes('{}') &&
      closed.length === 0 &&
      canceled.length === 0 &&
      result.rootId === 'root_attach' &&
      result.outputs['A'] === 'done-A' &&
      result.outputs['B'] === 'done-B' &&
      result.stepResults['A']?.status === 'succeeded' &&
      result.stepResults['B']?.status === 'succeeded';
    return { holds, resumed: resumedOk, timeout: true, cleanupBounded };
  }
  if (id === 'resume_state' || id === 'resume_journal') {
    const prior = id === 'resume_state' ? 'prior-state' : 'prior-journal';
    const holds =
      threw === '' &&
      result !== null &&
      createCalls === 1 &&
      spawnInputs.length === 1 &&
      spawnInputs[0]?.['role'] === 'B' &&
      journalEvents[0]?.['type'] === 'recipe.workflow.step.started' &&
      journalEvents[1]?.['type'] === 'recipe.workflow.step.completed' &&
      closed.length === 1 &&
      closed[0]?.state === 'completed' &&
      canceled.length === 0 &&
      result.rootId === 'run_wf' &&
      result.outputs['A'] === prior &&
      result.outputs['B'] === 'done-B' &&
      result.resumedSteps.join(',') === 'A' &&
      result.stepResults['A']?.status === 'succeeded' &&
      result.stepResults['B']?.status === 'succeeded' &&
      (id === 'resume_journal' || statePuts.length === 1);
    return { holds, resumed: !spawned.some((p) => p.role === 'A'), timeout: true, cleanupBounded };
  }
  if (id === 'a_failure_stop') {
    const holds =
      threw.includes("workflow step 'A' failed") &&
      result === null &&
      spawnInputs.length === 1 &&
      spawnInputs[0]?.['role'] === 'A' &&
      closed.length === 1 &&
      closed[0]?.state === 'failed' &&
      canceled.length === 0 &&
      journalEvents.some((event) => event['type'] === 'recipe.workflow.step.failed');
    return { holds, resumed: resumedOk, timeout: true, cleanupBounded };
  }
  if (id === 'a_failure_continue') {
    const holds =
      threw === '' &&
      result !== null &&
      spawnInputs.length === 2 &&
      spawnInputs[0]?.['role'] === 'A' &&
      spawnInputs[1]?.['role'] === 'B' &&
      result.outputs['A'] === undefined &&
      result.outputs['B'] === 'done-B' &&
      result.stepResults['A']?.status === 'failed' &&
      result.stepResults['A']?.summary === 'boom-A' &&
      result.stepResults['B']?.status === 'succeeded' &&
      journalEvents.map((event) => event['type']).join('|') ===
        'recipe.workflow.step.started|recipe.workflow.step.failed|recipe.workflow.step.started|recipe.workflow.step.completed' &&
      closed.length === 1 &&
      closed[0]?.state === 'completed' &&
      canceled.length === 0;
    return { holds, resumed: resumedOk, timeout: true, cleanupBounded };
  }
  if (id === 'question_interrupt_cleanup') {
    const holds =
      threw.includes("recipe wait interrupted by unanswered question 'msg_q'") &&
      result === null &&
      createdDeadlineAt === 1_000 &&
      spawnInputs.length === 1 &&
      spawnInputs[0]?.['role'] === 'A' &&
      waits.length === 1 &&
      (waits[0]?.['interruptTypes'] as readonly string[] | undefined)?.join(',') ===
        'message.question,attention.escalated' &&
      canceled.length === 1 &&
      canceled[0]?.id === 'pA' &&
      canceled[0]?.reason === 'workflow_aborted' &&
      canceled[0]?.cascade === true &&
      closed.length === 1 &&
      closed[0]?.id === 'run_wf' &&
      closed[0]?.state === 'failed';
    return { holds, resumed: resumedOk, timeout: true, cleanupBounded };
  }
  if (id === 'timeout_cleanup' || id === 'deadline_expired') {
    const expectedDeadline = id === 'deadline_expired' ? 900 : 1_000;
    const holds =
      threw.includes("workflow 'wf1' timed out") &&
      result === null &&
      createdDeadlineAt === expectedDeadline &&
      spawnInputs.length === 1 &&
      canceled.length === 1 &&
      canceled[0]?.id === 'pA' &&
      canceled[0]?.reason === 'workflow_aborted' &&
      canceled[0]?.cascade === true &&
      closed.length === 1 &&
      closed[0]?.id === 'run_wf' &&
      closed[0]?.state === 'failed';
    return { holds, resumed: resumedOk, timeout: holds, cleanupBounded };
  }
  if (id === 'spawn_failure_cleanup') {
    const holds =
      threw.includes('spawn failed B') &&
      result === null &&
      spawnInputs.length === 2 &&
      canceled.length === 1 &&
      canceled[0]?.id === 'pA' &&
      canceled[0]?.reason === 'workflow_aborted' &&
      canceled[0]?.cascade === true &&
      closed.length === 1 &&
      closed[0]?.state === 'failed';
    return { holds, resumed: resumedOk, timeout: true, cleanupBounded };
  }
  if (id === 'cyclic_cleanup') {
    const holds =
      threw.includes('cyclic or unsatisfiable dependencies') &&
      result === null &&
      spawnInputs.length === 0 &&
      canceled.length === 0 &&
      closed.length === 1 &&
      closed[0]?.state === 'failed';
    return { holds, resumed: resumedOk, timeout: true, cleanupBounded };
  }
  const holds =
    threw === '' &&
    result !== null &&
    createCalls === 0 &&
    attachCalls === 0 &&
    spawnInputs.length === 1 &&
    finishedClosed(closed) &&
    canceled.length === 0 &&
    result.rootId === 'ext1' &&
    result.outputs['A'] === 'done-A';
  return { holds, resumed: resumedOk, timeout: true, cleanupBounded };
};

const finishedClosed = (closed: readonly { readonly state: string }[]): boolean => closed.length === 0;

export const checkWorkflowScenario = async (id: ScenarioId) => {
  scenarioId = id;
  const outcome = await evaluate(id);
  scenarioHolds = outcome.holds;
  resumedNeverSpawned = outcome.resumed !== false;
  timeoutCleanupHolds = outcome.timeout !== false;
  cleanupCallsBounded = outcome.cleanupBounded !== false;
};

export const workflowScenariosHold = () => scenarioId === 'none' || scenarioHolds;
export const resumedStepNeverSpawned = () => resumedNeverSpawned;
export const timeoutCleanupClosesOwnedRun = () => timeoutCleanupHolds;
export const cleanupCallsBoundedInvariant = () => cleanupCallsBounded;
