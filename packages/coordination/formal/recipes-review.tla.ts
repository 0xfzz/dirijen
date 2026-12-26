/**
 * DIRECT — exercises the pair-review round loop in
 * `packages/coordination/src/recipes/pair-review.ts` (`runPairReview`) with
 * in-memory fake ports, including failure cleanup through
 * `packages/coordination/src/recipes/cleanup.ts`.
 *
 * State: `scenarioId` selects one bounded pair-review scenario; `scenarioHolds`
 * records the evaluated result of the real recipe; `timeoutCleanupHolds` and
 * `cleanupCallsBounded` record property observations.
 * Actions: `checkReviewScenario(id)`.
 * Bounds: 10 literal scenarios over max 2 review rounds, one coder, one reviewer
 * per round, fixed fake participant/journal/wait/state/run/workspace/integrate
 * ports; `Date.now` pinned to 0.
 * Properties: approval stops further rounds; rejection prompts only before the
 * last round with `onBusy: 'queue'`; missing/approved verdicts approve;
 * last-round rejection is unapproved; integration uses the requested strategy
 * only when approved and `discard` otherwise (via `integrateWorkspace` or the
 * `workspace.integrate` fallback); successful close matches approval; rounds
 * stay bounded; timeout/spawn failure cancels non-terminal spawned participants
 * with `pair-review_aborted` cascade and closes the owned run failed (never
 * cancelling terminal participants); no-run-port path doesn't create/close a
 * run; cleanup call counts stay bounded; waits carry ask interrupt types,
 * unanswered questions fail fast and clean up, and owned runs receive the
 * resolved `deadlineAt`.
 * Exclusions: spawn briefs beyond round/diff markers, diff/patch details,
 * mailbox/state SQL, journal wait timing, workspace/git execution, exact error
 * text beyond checked prefixes, timeout values beyond pinned 0.
 */

import { type PairReviewResult, runPairReview } from '../src/recipes/pair-review.ts';
import type { RecipePorts } from '../src/recipes/types.ts';
import type { CoordRun, IntegrateStrategy, Participant, ParticipantId } from '../src/types.ts';

Date.now = () => 0;

type ScenarioId =
  | 'approved_first_round'
  | 'missing_verdict_approves'
  | 'rejected_then_approved'
  | 'rejected_last_round_discard'
  | 'rejected_both_rounds'
  | 'coder_timeout_cleanup'
  | 'reviewer_timeout_cleanup'
  | 'no_run_port'
  | 'reviewer_spawn_failure_cleanup'
  | 'question_interrupt_cleanup';

let scenarioId: ScenarioId | 'none' = 'none';
let scenarioHolds = true;
let timeoutCleanupHolds = true;
let cleanupCallsBounded = true;

const makeCoder = (rootId: string): Participant => ({
  id: 'p_coder' as ParticipantId,
  address: 'agent:p_coder' as Participant['address'],
  rootId: rootId as ParticipantId,
  parentId: rootId as ParticipantId,
  depth: 1,
  role: 'implementer',
  name: 'coder',
  sessionId: 's_coder',
  adapterId: 'a1',
  model: 'm1',
  cwd: '/work',
  state: 'running',
  turnCount: 0,
  createdAt: 1,
  updatedAt: 1,
  workspace: {
    id: 'ws1',
    participantId: 'p_coder',
    rootCwd: '/work',
    worktreePath: '/tmp/wt',
    branch: 'b1',
    baseCommit: 'abc',
    createdAt: 1,
    integratedAt: null,
  } as never,
});

const makeReviewer = (id: string, rootId: string, name: string): Participant => ({
  id: id as ParticipantId,
  address: `agent:${id}` as Participant['address'],
  rootId: rootId as ParticipantId,
  parentId: rootId as ParticipantId,
  depth: 1,
  role: 'reviewer',
  name,
  sessionId: `s_${id}`,
  adapterId: 'a1',
  model: 'm1',
  cwd: '/work',
  state: 'running',
  turnCount: 0,
  createdAt: 1,
  updatedAt: 1,
});

interface Outcome {
  readonly holds: boolean;
  readonly timeout?: boolean;
  readonly cleanupBounded?: boolean;
}

const evaluate = async (id: ScenarioId): Promise<Outcome> => {
  const withRuns = id !== 'no_run_port';
  const rootId = withRuns ? 'run_review' : 'root_attach';
  const maxRounds =
    id === 'approved_first_round' ||
    id === 'rejected_then_approved' ||
    id === 'rejected_both_rounds' ||
    id === 'coder_timeout_cleanup'
      ? 2
      : 1;

  const current = new Map<string, Participant>();
  const spawnInputs: Array<Record<string, unknown>> = [];
  const prompts: Array<{ readonly id: string; readonly text: string; readonly onBusy: string }> = [];
  const canceled: Array<{ readonly id: string; readonly reason: string; readonly cascade: boolean }> = [];
  const closed: Array<{ readonly id: string; readonly state: string }> = [];
  const integrations: Array<{ readonly id: string; readonly strategy: string }> = [];
  const workspaceIntegrations: Array<{ readonly strategy: string; readonly workspace: unknown }> = [];
  const waits: Array<Record<string, unknown>> = [];
  let createCalls = 0;
  let headCalls = 0;
  let diffCalls = 0;
  let createdDeadlineAt: number | null | undefined;

  const settle = (pid: string, summary: string) => {
    const existing = current.get(pid);
    if (existing === undefined) return;
    current.set(pid, {
      ...existing,
      state: 'completed',
      report: { outcome: 'succeeded', summary },
    });
  };

  const verdictForRound = (round: 1 | 2): Record<string, unknown> | null => {
    if (id === 'approved_first_round') return { approved: true };
    if (id === 'missing_verdict_approves') return null;
    if (id === 'rejected_then_approved')
      return round === 1 ? { approved: false, notes: 'fix it' } : { approved: true };
    if (id === 'rejected_last_round_discard') return { approved: false, notes: 'nope' };
    if (id === 'rejected_both_rounds') return { approved: false, notes: `again-${round}` };
    if (id === 'no_run_port') return { approved: true };
    return { approved: true };
  };

  const integrateStrategy: IntegrateStrategy | undefined =
    id === 'approved_first_round'
      ? 'merge'
      : id === 'missing_verdict_approves'
        ? 'patch'
        : id === 'rejected_then_approved'
          ? 'cherry-pick'
          : id === 'rejected_last_round_discard'
            ? 'merge'
            : id === 'rejected_both_rounds'
              ? 'patch'
              : id === 'coder_timeout_cleanup' || id === 'reviewer_timeout_cleanup'
                ? 'merge'
                : id === 'reviewer_spawn_failure_cleanup'
                  ? 'merge'
                  : undefined;

  const hasWorkspacePort = id !== 'no_run_port';
  const hasIntegrateWorkspace = id !== 'missing_verdict_approves';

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
    state: {
      async get(_root: ParticipantId, key: string) {
        const round = key.endsWith('round-2') ? 2 : 1;
        const verdict = verdictForRound(round);
        return verdict === null ? null : ({ key, value: verdict, version: 1 } as never);
      },
      async put() {
        return {} as never;
      },
      async list() {
        return [];
      },
      async delete() {
        return true;
      },
    },
    ...(hasWorkspacePort
      ? {
          workspace: {
            async diff(_workspace: unknown, _opts: { readonly stat?: boolean }) {
              diffCalls += 1;
              return { stat: '1 file changed', patch: 'diff --git a b', untracked: [] };
            },
            async integrate(workspace: unknown, opts: { readonly strategy: string }) {
              workspaceIntegrations.push({ strategy: opts.strategy, workspace });
              return { status: 'integrated' as const };
            },
          },
        }
      : {}),
    ...(hasIntegrateWorkspace
      ? {
          integrateWorkspace: async (participantId: ParticipantId, opts: { readonly strategy: string }) => {
            integrations.push({ id: participantId, strategy: opts.strategy });
            return { status: 'integrated' as const };
          },
        }
      : {}),
    participants: {
      async spawn(spawnInput: Record<string, unknown>) {
        spawnInputs.push(spawnInput);
        const role = String(spawnInput['role']);
        if (id === 'reviewer_spawn_failure_cleanup' && role === 'reviewer') {
          throw new Error('reviewer spawn failed');
        }
        if (role === 'implementer') {
          const coder = makeCoder(rootId);
          current.set(coder.id, coder);
          return coder;
        }
        const name = String(spawnInput['name']);
        const reviewer = makeReviewer(`p_${name}`, String(spawnInput['rootId'] ?? rootId), name);
        current.set(reviewer.id, reviewer);
        return reviewer;
      },
      async get(pid: ParticipantId) {
        return current.get(pid) ?? null;
      },
      async list() {
        return [...current.values()];
      },
      async prompt(pid: ParticipantId, text: string, opts?: { readonly onBusy?: string }) {
        prompts.push({ id: pid, text, onBusy: opts?.onBusy ?? '' });
        const existing = current.get(pid);
        if (existing !== undefined) current.set(pid, { ...existing, state: 'running' });
      },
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
          from: 'agent:p_coder',
          to: 'agent:run_review',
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
        headCalls += 1;
        return headCalls;
      },
      async append() {
        return {} as never;
      },
      async read() {
        return { headSeq: headCalls, events: [], truncated: false } as never;
      },
      async wait() {
        return { settled: false, headSeq: headCalls, events: [], truncated: false } as never;
      },
      subscribe() {
        return () => {};
      },
    },
    wait: {
      async wait(waitInput: Record<string, unknown>) {
        waits.push(waitInput);
        const subject = String(waitInput['subjectId']);
        if (id === 'question_interrupt_cleanup') {
          return {
            settled: true,
            headSeq: headCalls + 1,
            events: [
              {
                seq: headCalls + 1,
                type: 'message.question',
                rootId,
                subjectId: 'agent:p_coder',
                data: { messageId: 'msg_q' },
                ts: 1,
              },
            ],
            truncated: false,
          };
        }
        if (id === 'coder_timeout_cleanup' || id === 'reviewer_timeout_cleanup') {
          const coderWait = subject === 'p_coder';
          if (id === 'coder_timeout_cleanup' && coderWait) {
            return { settled: false, headSeq: headCalls, events: [], truncated: false };
          }
          if (id === 'reviewer_timeout_cleanup' && !coderWait) {
            return { settled: false, headSeq: headCalls, events: [], truncated: false };
          }
        }
        settle(subject, subject === 'p_coder' ? 'coder-done' : 'review-done');
        return { settled: true, headSeq: headCalls + 1, events: [], truncated: false };
      },
    },
  } as unknown as RecipePorts;

  const input = {
    cwd: '/work',
    task: 'implement feature',
    maxRounds,
    ...(integrateStrategy !== undefined ? { integrateStrategy } : {}),
    timeoutMs: 1000,
  };

  let threw = '';
  let result: PairReviewResult | null = null;
  try {
    result = await runPairReview(ports, input);
  } catch (error) {
    threw = error instanceof Error ? error.message : String(error);
  }

  const cleanupBounded =
    canceled.length <= 2 && closed.length <= 1 && spawnInputs.length <= 3 && prompts.length <= 2;
  const reviewers = spawnInputs.filter((entry) => entry['role'] === 'reviewer').map((entry) => entry['name']);

  if (id === 'approved_first_round') {
    const holds =
      threw === '' &&
      result !== null &&
      result.approved === true &&
      result.rounds === 1 &&
      result.diffStat === '1 file changed' &&
      createCalls === 1 &&
      createdDeadlineAt === 1_000 &&
      spawnInputs.length === 2 &&
      reviewers.join(',') === 'reviewer' &&
      String(spawnInputs[1]?.['brief']).includes('Review implementation (Round 1/2)') &&
      String(spawnInputs[1]?.['brief']).includes('1 file changed') &&
      String(spawnInputs[1]?.['brief']).includes('agent_diff') &&
      String(spawnInputs[1]?.['brief']).includes('agent_state') &&
      prompts.length === 0 &&
      diffCalls === 1 &&
      integrations.length === 1 &&
      integrations[0]?.id === 'p_coder' &&
      integrations[0]?.strategy === 'merge' &&
      workspaceIntegrations.length === 0 &&
      closed.length === 1 &&
      closed[0]?.id === 'run_review' &&
      closed[0]?.state === 'completed' &&
      canceled.length === 0 &&
      waits.length === 2;
    return { holds, timeout: true, cleanupBounded };
  }
  if (id === 'missing_verdict_approves') {
    const holds =
      threw === '' &&
      result !== null &&
      result.approved === true &&
      result.rounds === 1 &&
      result.diffStat === '1 file changed' &&
      spawnInputs.length === 2 &&
      prompts.length === 0 &&
      diffCalls === 1 &&
      integrations.length === 0 &&
      workspaceIntegrations.length === 1 &&
      workspaceIntegrations[0]?.strategy === 'patch' &&
      closed.length === 1 &&
      closed[0]?.state === 'completed' &&
      canceled.length === 0;
    return { holds, timeout: true, cleanupBounded };
  }
  if (id === 'rejected_then_approved') {
    const holds =
      threw === '' &&
      result !== null &&
      result.approved === true &&
      result.rounds === 2 &&
      spawnInputs.length === 3 &&
      reviewers.join(',') === 'reviewer,reviewer-r2' &&
      prompts.length === 1 &&
      prompts[0]?.id === 'p_coder' &&
      prompts[0]?.text === 'Revision round 2: fix it' &&
      prompts[0]?.onBusy === 'queue' &&
      integrations.length === 1 &&
      integrations[0]?.strategy === 'cherry-pick' &&
      closed.length === 1 &&
      closed[0]?.state === 'completed' &&
      canceled.length === 0 &&
      waits.length === 4;
    return { holds, timeout: true, cleanupBounded };
  }
  if (id === 'rejected_last_round_discard') {
    const holds =
      threw === '' &&
      result !== null &&
      result.approved === false &&
      result.rounds === 1 &&
      spawnInputs.length === 2 &&
      prompts.length === 0 &&
      integrations.length === 1 &&
      integrations[0]?.strategy === 'discard' &&
      closed.length === 1 &&
      closed[0]?.state === 'failed' &&
      canceled.length === 0;
    return { holds, timeout: true, cleanupBounded };
  }
  if (id === 'rejected_both_rounds') {
    const holds =
      threw === '' &&
      result !== null &&
      result.approved === false &&
      result.rounds === 2 &&
      spawnInputs.length === 3 &&
      reviewers.join(',') === 'reviewer,reviewer-r2' &&
      prompts.length === 1 &&
      prompts[0]?.text === 'Revision round 2: again-1' &&
      integrations.length === 1 &&
      integrations[0]?.strategy === 'discard' &&
      closed.length === 1 &&
      closed[0]?.state === 'failed' &&
      canceled.length === 0;
    return { holds, timeout: true, cleanupBounded };
  }
  if (id === 'coder_timeout_cleanup') {
    const holds =
      threw.includes('pair-review coder round 1 timed out') &&
      result === null &&
      spawnInputs.length === 1 &&
      prompts.length === 0 &&
      integrations.length === 0 &&
      workspaceIntegrations.length === 0 &&
      canceled.length === 1 &&
      canceled[0]?.id === 'p_coder' &&
      canceled[0]?.reason === 'pair-review_aborted' &&
      canceled[0]?.cascade === true &&
      closed.length === 1 &&
      closed[0]?.id === 'run_review' &&
      closed[0]?.state === 'failed';
    return { holds, timeout: holds, cleanupBounded };
  }
  if (id === 'reviewer_timeout_cleanup') {
    const holds =
      threw.includes('pair-review reviewer round 1 timed out') &&
      result === null &&
      spawnInputs.length === 2 &&
      prompts.length === 0 &&
      integrations.length === 0 &&
      canceled.length === 1 &&
      canceled[0]?.id === 'p_reviewer' &&
      canceled[0]?.reason === 'pair-review_aborted' &&
      canceled[0]?.cascade === true &&
      closed.length === 1 &&
      closed[0]?.state === 'failed';
    return { holds, timeout: holds, cleanupBounded };
  }
  if (id === 'no_run_port') {
    const holds =
      threw === '' &&
      result !== null &&
      result.approved === true &&
      result.rounds === 1 &&
      createCalls === 0 &&
      spawnInputs.length === 2 &&
      spawnInputs[0]?.['rootId'] === undefined &&
      prompts.length === 0 &&
      integrations.length === 0 &&
      workspaceIntegrations.length === 0 &&
      closed.length === 0 &&
      canceled.length === 0 &&
      result.diffStat === '';
    return { holds, timeout: true, cleanupBounded };
  }
  if (id === 'question_interrupt_cleanup') {
    const holds =
      threw.includes("recipe wait interrupted by unanswered question 'msg_q'") &&
      result === null &&
      createdDeadlineAt === 1_000 &&
      spawnInputs.length === 1 &&
      prompts.length === 0 &&
      integrations.length === 0 &&
      waits.length === 1 &&
      (waits[0]?.['interruptTypes'] as readonly string[] | undefined)?.join(',') ===
        'message.question,attention.escalated' &&
      canceled.length === 1 &&
      canceled[0]?.id === 'p_coder' &&
      canceled[0]?.reason === 'pair-review_aborted' &&
      canceled[0]?.cascade === true &&
      closed.length === 1 &&
      closed[0]?.id === 'run_review' &&
      closed[0]?.state === 'failed';
    return { holds, timeout: true, cleanupBounded };
  }
  const holds =
    threw.includes('reviewer spawn failed') &&
    result === null &&
    spawnInputs.length === 2 &&
    prompts.length === 0 &&
    integrations.length === 0 &&
    canceled.length === 0 &&
    closed.length === 1 &&
    closed[0]?.id === 'run_review' &&
    closed[0]?.state === 'failed';
  return { holds, timeout: true, cleanupBounded };
};

export const checkReviewScenario = async (id: ScenarioId) => {
  scenarioId = id;
  const outcome = await evaluate(id);
  scenarioHolds = outcome.holds;
  timeoutCleanupHolds = outcome.timeout !== false;
  cleanupCallsBounded = outcome.cleanupBounded !== false;
};

export const reviewScenariosHold = () => scenarioId === 'none' || scenarioHolds;
export const timeoutClosesRunFailed = () => timeoutCleanupHolds;
export const reviewCleanupBounded = () => cleanupCallsBounded;
