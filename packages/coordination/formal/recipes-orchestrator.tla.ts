/**
 * DIRECT — exercises the orchestration lifecycle in
 * `packages/coordination/src/recipes/orchestrator.ts` (`runOrchestrator`)
 * with in-memory fake ports, including its failure cleanup through
 * `packages/coordination/src/recipes/cleanup.ts`.
 *
 * State: `scenarioId` selects one bounded orchestrator scenario; `scenarioHolds`
 * records the evaluated result of the real recipe; `timeoutCleanupHolds`,
 * `lookupRejectionCleanupHolds`, and `cleanupCallsBounded` record property
 * observations.
 * Actions: `checkOrchestratorScenario(id)`.
 * Bounds: 8 literal scenarios over at most three tasks/participants, <=2 merge
 * targets with workspaces, fixed fake participant/journal/wait/run/workspace/
 * integrate ports; `Date.now` pinned to 0.
 * Properties: discard strategy skips dry-run staging; staging inspects each
 * merge target (workspace + completed) until a conflict; dry-run conflict
 * closes the run failed and skips real integration; merge targets are only
 * completed participants with workspaces (failed/no-workspace participants are
 * skipped); real integration stops at the first conflict; normal close uses
 * participant completion outcome; missing integration ports/strategy skip the
 * integration block; attach path without a run port closes no run; timeout
 * cancels exactly non-terminal participants and closes the run failed; cleanup
 * still attempts every non-terminal cancel and closes the run when a lookup or
 * cancel rejects; cleanup call counts stay bounded.
 * Exclusions: catalog matching/spawn payloads, mailbox question/escalation
 * replies/events, workspace lock/git execution, run creation idempotency,
 * journal cursors, exact error text beyond checked prefixes; timeout values
 * beyond pinned 0.
 */

import { type OrchestratorResult, runOrchestrator } from '../src/recipes/orchestrator.ts';
import type { RecipePorts } from '../src/recipes/types.ts';
import type { CoordRun, Participant, ParticipantId } from '../src/types.ts';

Date.now = () => 0;

type ScenarioId =
  | 'discard_skips_dry_run'
  | 'dry_run_conflict_closes_failed'
  | 'dry_run_then_real_stop_conflict'
  | 'merge_targets_completed_with_workspace'
  | 'attach_no_runs_no_integrate'
  | 'no_integrate_port'
  | 'wait_timeout_cleanup'
  | 'cleanup_lookup_rejection';

let scenarioId: ScenarioId | 'none' = 'none';
let scenarioHolds = true;
let timeoutCleanupHolds = true;
let lookupRejectionCleanupHolds = true;
let cleanupCallsBounded = true;

const makeParticipant = (
  id: string,
  rootId: string,
  state: Participant['state'],
  withWorkspace: boolean,
  summary?: string,
): Participant => ({
  id: id as ParticipantId,
  address: `agent:${id}` as Participant['address'],
  rootId: rootId as ParticipantId,
  parentId: rootId as ParticipantId,
  depth: 1,
  role: 'worker',
  name: id,
  sessionId: `s_${id}`,
  adapterId: 'a1',
  model: 'm1',
  cwd: '/work',
  state,
  turnCount: 0,
  createdAt: 1,
  updatedAt: 1,
  ...(withWorkspace
    ? {
        workspace: {
          id: `ws_${id}`,
          participantId: id,
          rootCwd: '/work',
          worktreePath: `/tmp/wt_${id}`,
          branch: `b_${id}`,
          baseCommit: 'abc',
          createdAt: 1,
          integratedAt: null,
        } as never,
      }
    : {}),
  ...(summary !== undefined
    ? {
        report: {
          outcome: state === 'completed' ? ('succeeded' as const) : ('failed' as const),
          summary,
        },
      }
    : {}),
});

interface Outcome {
  readonly holds: boolean;
  readonly timeout?: boolean;
  readonly lookup?: boolean;
  readonly cleanupBounded?: boolean;
}

const evaluate = async (id: ScenarioId): Promise<Outcome> => {
  const withRuns = id !== 'attach_no_runs_no_integrate';
  const rootId = withRuns ? 'run_orch' : 'root_attach';
  const taskNames =
    id === 'cleanup_lookup_rejection'
      ? ['p1', 'p2', 'p3']
      : id === 'merge_targets_completed_with_workspace'
        ? ['p1', 'p2', 'p3']
        : id === 'wait_timeout_cleanup'
          ? ['p1', 'p2']
          : id === 'attach_no_runs_no_integrate' || id === 'no_integrate_port'
            ? ['p1']
            : ['p1', 'p2'];

  const hasWorkspacePort =
    id === 'discard_skips_dry_run' ||
    id === 'dry_run_conflict_closes_failed' ||
    id === 'dry_run_then_real_stop_conflict';
  const hasIntegrateWorkspace = id !== 'attach_no_runs_no_integrate' && id !== 'no_integrate_port';
  const integrateStrategy: 'merge' | 'discard' | undefined =
    id === 'discard_skips_dry_run' ? 'discard' : id === 'attach_no_runs_no_integrate' ? undefined : 'merge';
  const dryRunStage = id === 'dry_run_conflict_closes_failed' || id === 'dry_run_then_real_stop_conflict';

  const terminalTargets: Record<string, { readonly state: Participant['state']; readonly ws: boolean }> =
    id === 'merge_targets_completed_with_workspace'
      ? {
          p1: { state: 'completed', ws: true },
          p2: { state: 'failed', ws: true },
          p3: { state: 'completed', ws: false },
        }
      : id === 'wait_timeout_cleanup'
        ? {
            p1: { state: 'running', ws: false },
            p2: { state: 'completed', ws: false },
          }
        : Object.fromEntries(taskNames.map((name) => [name, { state: 'completed', ws: true }]));

  const initialStates: Record<string, Participant['state']> =
    id === 'wait_timeout_cleanup'
      ? { p1: 'running', p2: 'completed' }
      : id === 'cleanup_lookup_rejection'
        ? { p1: 'running', p2: 'running', p3: 'running' }
        : Object.fromEntries(taskNames.map((name) => [name, 'running']));

  const current = new Map<string, Participant>();
  const spawnInputs: Array<Record<string, unknown>> = [];
  const canceled: Array<{ readonly id: string; readonly reason: string; readonly cascade: boolean }> = [];
  const closed: Array<{ readonly id: string; readonly state: string }> = [];
  const created: Array<{
    readonly kind: string;
    readonly title: string;
    readonly deadlineAt?: number | null;
  }> = [];
  const integrations: Array<{ readonly id: string; readonly strategy: string }> = [];
  const workspaceCalls: Array<{
    readonly participantId: string;
    readonly strategy: string;
    readonly dryRun: boolean;
  }> = [];
  const waits: Array<Record<string, unknown>> = [];
  let attachCalls = 0;

  const ports = {
    ...(withRuns
      ? {
          runs: {
            async create(createInput: {
              readonly cwd: string;
              readonly kind: string;
              readonly title?: string;
              readonly deadlineAt?: number | null;
            }) {
              created.push({
                kind: createInput.kind,
                title: createInput.title ?? '',
                ...(createInput.deadlineAt !== undefined ? { deadlineAt: createInput.deadlineAt } : {}),
              });
              return {
                id: rootId as ParticipantId,
                originSessionId: null,
                cwd: createInput.cwd,
                kind: createInput.kind,
                title: createInput.title ?? '',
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
    ...(hasWorkspacePort
      ? {
          workspace: {
            async integrate(
              workspace: { readonly participantId?: string },
              opts: { readonly strategy: string; readonly dryRun?: boolean },
            ) {
              const pid = String(workspace.participantId ?? '');
              workspaceCalls.push({
                participantId: pid,
                strategy: opts.strategy,
                dryRun: opts.dryRun === true,
              });
              if (id === 'dry_run_conflict_closes_failed' && opts.dryRun === true && pid === 'p2') {
                return { status: 'conflict' as const };
              }
              return { status: 'integrated' as const };
            },
            async diff() {
              return { stat: '', patch: '', untracked: [] };
            },
          },
        }
      : {}),
    ...(hasIntegrateWorkspace
      ? {
          integrateWorkspace: async (participantId: ParticipantId, opts: { readonly strategy: string }) => {
            integrations.push({ id: participantId, strategy: opts.strategy });
            if (id === 'dry_run_then_real_stop_conflict' && participantId === 'p2') {
              return { status: 'conflict' as const };
            }
            return { status: 'integrated' as const };
          },
        }
      : {}),
    participants: {
      async attach() {
        attachCalls += 1;
        return makeParticipant('root_coord', rootId, 'running', false);
      },
      async spawn(spawnInput: Record<string, unknown>) {
        spawnInputs.push(spawnInput);
        const name = String(spawnInput['name']);
        if (id === 'cleanup_lookup_rejection' && name === 'p3') {
          throw new Error('spawn failed P3');
        }
        const task = taskNames.indexOf(name);
        const pid = `p${task + 1}`;
        const ws = terminalTargets[name]?.ws === true;
        const p = makeParticipant(
          pid,
          String(spawnInput['rootId'] ?? rootId),
          initialStates[name] ?? 'running',
          ws,
        );
        current.set(p.id, p);
        return p;
      },
      async get(pid: ParticipantId) {
        if (id === 'cleanup_lookup_rejection' && pid === 'p1') {
          throw new Error('lookup rejected');
        }
        return current.get(pid) ?? null;
      },
      async list(input?: { readonly rootId?: string }) {
        return [...current.values()].filter((p) => input?.rootId === undefined || p.rootId === input.rootId);
      },
      async prompt() {},
      async cancel(pid: ParticipantId, reason?: string, opts?: { readonly cascade?: boolean }) {
        canceled.push({ id: pid, reason: reason ?? '', cascade: opts?.cascade === true });
        if (id === 'cleanup_lookup_rejection' && pid === 'p1') {
          throw new Error('cancel rejected');
        }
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
        return null;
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
        return 0;
      },
      async append() {
        return {} as never;
      },
      async read() {
        return { headSeq: 0, events: [], truncated: false } as never;
      },
      async wait() {
        return { settled: false, headSeq: 0, events: [], truncated: false } as never;
      },
      subscribe() {
        return () => {};
      },
    },
    wait: {
      async wait(waitInput: Record<string, unknown>) {
        waits.push(waitInput);
        if (id === 'wait_timeout_cleanup') {
          return { settled: false, headSeq: 1, events: [], truncated: false };
        }
        for (const [pid, entry] of [...current.entries()]) {
          const target = terminalTargets[entry.name ?? ''];
          if (target === undefined) continue;
          current.set(
            pid,
            makeParticipant(
              pid,
              entry.rootId,
              target.state,
              target.ws,
              target.state === 'completed' ? 'done' : 'failed',
            ),
          );
        }
        return { settled: true, headSeq: 1, events: [], truncated: false };
      },
    },
  } as unknown as RecipePorts;

  const input = {
    cwd: '/work',
    title: 'orch-title',
    tasks: taskNames.map((name) => ({ role: 'worker', name, brief: `brief-${name}` })),
    ...(integrateStrategy !== undefined ? { integrateStrategy } : {}),
    ...(dryRunStage ? { dryRunStage: true } : {}),
    timeoutMs: 1000,
  };

  let threw = '';
  let result: OrchestratorResult | null = null;
  try {
    result = await runOrchestrator(ports, input);
  } catch (error) {
    threw = error instanceof Error ? error.message : String(error);
  }

  const cleanupBounded =
    canceled.length <= 3 && closed.length <= 1 && integrations.length <= 2 && workspaceCalls.length <= 2;

  if (id === 'discard_skips_dry_run') {
    const holds =
      threw === '' &&
      result !== null &&
      created.length === 1 &&
      created[0]?.kind === 'orchestrator' &&
      created[0]?.title === 'orch-title' &&
      created[0]?.deadlineAt === 1_000 &&
      spawnInputs.length === 2 &&
      waits.length === 1 &&
      (waits[0]?.['interruptTypes'] as readonly string[] | undefined)?.join(',') ===
        'message.question,attention.escalated' &&
      workspaceCalls.length === 0 &&
      integrations.length === 2 &&
      integrations[0]?.id === 'p1' &&
      integrations[1]?.id === 'p2' &&
      integrations[0]?.strategy === 'discard' &&
      integrations[1]?.strategy === 'discard' &&
      result.integrated.length === 2 &&
      result.integrated[0]?.participantId === 'p1' &&
      result.integrated[0]?.status === 'integrated' &&
      result.integrated[1]?.participantId === 'p2' &&
      closed.length === 1 &&
      closed[0]?.id === 'run_orch' &&
      closed[0]?.state === 'completed' &&
      canceled.length === 0;
    return { holds, timeout: true, lookup: true, cleanupBounded };
  }
  if (id === 'dry_run_conflict_closes_failed') {
    const holds =
      threw === '' &&
      result !== null &&
      workspaceCalls.length === 2 &&
      workspaceCalls[0]?.dryRun === true &&
      workspaceCalls[1]?.dryRun === true &&
      workspaceCalls[0]?.participantId === 'p1' &&
      workspaceCalls[1]?.participantId === 'p2' &&
      integrations.length === 0 &&
      result.integrated.length === 1 &&
      result.integrated[0]?.participantId === 'p2' &&
      result.integrated[0]?.status === 'conflict' &&
      closed.length === 1 &&
      closed[0]?.state === 'failed' &&
      canceled.length === 0;
    return { holds, timeout: true, lookup: true, cleanupBounded };
  }
  if (id === 'dry_run_then_real_stop_conflict') {
    const holds =
      threw === '' &&
      result !== null &&
      workspaceCalls.length === 2 &&
      workspaceCalls.every((call) => call.dryRun) &&
      integrations.length === 2 &&
      integrations[0]?.id === 'p1' &&
      integrations[1]?.id === 'p2' &&
      result.integrated.length === 2 &&
      result.integrated[0]?.status === 'integrated' &&
      result.integrated[1]?.status === 'conflict' &&
      closed.length === 1 &&
      closed[0]?.state === 'completed' &&
      canceled.length === 0;
    return { holds, timeout: true, lookup: true, cleanupBounded };
  }
  if (id === 'merge_targets_completed_with_workspace') {
    const holds =
      threw === '' &&
      result !== null &&
      spawnInputs.length === 3 &&
      workspaceCalls.length === 0 &&
      integrations.length === 1 &&
      integrations[0]?.id === 'p1' &&
      integrations[0]?.strategy === 'merge' &&
      result.integrated.length === 1 &&
      result.integrated[0]?.participantId === 'p1' &&
      result.integrated[0]?.status === 'integrated' &&
      result.participants.length === 3 &&
      closed.length === 1 &&
      closed[0]?.state === 'failed' &&
      canceled.length === 0;
    return { holds, timeout: true, lookup: true, cleanupBounded };
  }
  if (id === 'attach_no_runs_no_integrate') {
    const holds =
      threw === '' &&
      result !== null &&
      attachCalls === 1 &&
      created.length === 0 &&
      spawnInputs.length === 1 &&
      waits.length === 1 &&
      workspaceCalls.length === 0 &&
      integrations.length === 0 &&
      result.rootId === 'root_attach' &&
      result.integrated.length === 0 &&
      closed.length === 0 &&
      canceled.length === 0;
    return { holds, timeout: true, lookup: true, cleanupBounded };
  }
  if (id === 'no_integrate_port') {
    const holds =
      threw === '' &&
      result !== null &&
      created.length === 1 &&
      spawnInputs.length === 1 &&
      waits.length === 1 &&
      workspaceCalls.length === 0 &&
      integrations.length === 0 &&
      result.integrated.length === 0 &&
      closed.length === 1 &&
      closed[0]?.state === 'completed' &&
      canceled.length === 0;
    return { holds, timeout: true, lookup: true, cleanupBounded };
  }
  if (id === 'wait_timeout_cleanup') {
    const holds =
      threw.includes('orchestrator timed out waiting for participants to settle') &&
      result === null &&
      spawnInputs.length === 2 &&
      waits.length === 1 &&
      integrations.length === 0 &&
      canceled.length === 1 &&
      canceled[0]?.id === 'p1' &&
      canceled[0]?.reason === 'orchestrator_aborted' &&
      canceled[0]?.cascade === true &&
      closed.length === 1 &&
      closed[0]?.id === 'run_orch' &&
      closed[0]?.state === 'failed';
    return { holds, timeout: holds, lookup: true, cleanupBounded };
  }
  const holds =
    threw.includes('spawn failed P3') &&
    result === null &&
    spawnInputs.length === 3 &&
    integrations.length === 0 &&
    canceled.length === 2 &&
    canceled[0]?.id === 'p1' &&
    canceled[0]?.reason === 'orchestrator_aborted' &&
    canceled[0]?.cascade === true &&
    canceled[1]?.id === 'p2' &&
    canceled[1]?.reason === 'orchestrator_aborted' &&
    canceled[1]?.cascade === true &&
    closed.length === 1 &&
    closed[0]?.id === 'run_orch' &&
    closed[0]?.state === 'failed';
  return { holds, timeout: true, lookup: holds, cleanupBounded };
};

export const checkOrchestratorScenario = async (id: ScenarioId) => {
  scenarioId = id;
  const outcome = await evaluate(id);
  scenarioHolds = outcome.holds;
  timeoutCleanupHolds = outcome.timeout !== false;
  lookupRejectionCleanupHolds = outcome.lookup !== false;
  cleanupCallsBounded = outcome.cleanupBounded !== false;
};

export const orchestratorScenariosHold = () => scenarioId === 'none' || scenarioHolds;
export const timeoutCancelsNonTerminal = () => timeoutCleanupHolds;
export const cleanupSurvivesLookupRejection = () => lookupRejectionCleanupHolds;
export const orchestratorCleanupBounded = () => cleanupCallsBounded;
