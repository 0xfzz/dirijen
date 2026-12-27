/**
 * DIRECT — exercises the pure coordination lifecycle projection modules
 * `packages/web/src/client/coordination/lifecycle/{model-format,model-core,model}.ts`
 * (text sanitization, role/elapsed/state labels, participant resolution,
 * message-like merging, intent/transfer/state derivation, view construction,
 * sorting, handoff arcs, channel pulses, dependency edges, summaries, budget /
 * phase / run labels, crew model assembly, settlement filtering, overflow
 * splitting and the crew story model).
 *
 * State: `lastCase` selects one of 16 contract scenarios; `caseHolds` records
 * the evaluated result. A bounded live-crew timeline explores `workerState`
 * (running/blocked/completed/failed/cancelled; listening/queued states are
 * covered by the case suite), `ask`
 * (none/question/escalation), `settledPref` (dim/fold/hide) and `clock`
 * (0/40000) through `setWorkerState`, `setAsk`, `setSettledPref`,
 * `setClock`.
 * Actions: `checkLifecycleCase`, `setWorkerState`, `setAsk`, `setSettledPref`,
 * `setClock`.
 * Bounds: coordinator + one worker fixtures, fixed message/event/state-entry
 * literals, windows SPAWN 2200ms / TRANSIENT 2600ms / ARC 2800ms / RECENT
 * STATE 6000ms / SETTLE 6000/30000ms, now buckets 0/40000 (thresholds also
 * checked in the case suite); a pending
 * ask is only reachable on non-terminal participant states (core clears asks as
 * a participant settles).
 * Properties: `lifecycleCasesHold`; `lifecycleModelInvariants` — views equal
 * the sorted compareViews order, byId mirrors them, summary counts equal view
 * states and label precedence, dependency edges reference known participants
 * without self loops, arcs/pulses are sorted and bounded, settled implies all
 * workers terminal and no needs-you and budgetCue null; terminal elapsed uses
 * updatedAt-createdAt while active uses now-createdAt; a pending question or
 * blocked worker forces needs-you (priority 0, reply label for question);
 * running maps to working unless asking/spawning; completed maps to success
 * priority 4; settlement filtering partitions visible/folded/hidden by
 * settledDisposition, dim keeps all visible, non-terminal always visible,
 * fold waits 30s and hide waits 6s.
 * Exclusions: React lifecycle stage/dock/story-strip components, the final
 * `localeCompare` id tiebreak in `compareViews` (TLA-ts cannot model the host
 * Intl locale table; other tie levels are covered), preferences
 * persistence (separate model), WebAudio chimes, animation timing, plugin
 * world skins, activity correlation model (separate model).
 */
import type {
  CoordCapsDto,
  CoordJournalEventDto,
  CoordMessageDto,
  CoordParticipantDto,
  CoordRunDto,
  CoordStateEntryDto,
} from '@dirijen/web-sdk/client';
import {
  buildCrewModel,
  buildCrewStory,
  filterSettledViews,
  settledDisposition,
  splitCrewOverflow,
} from '../src/client/coordination/lifecycle/model.ts';
import {
  arcKindForMessageKind,
  arcLabelFor,
  buildView,
  compareViews,
  crewHasSubagents,
  deriveBudgetCue,
  deriveChannelPulses,
  deriveDependencyEdges,
  derivePhaseLabel,
  deriveRunLabel,
  deriveTransfers,
  intentForState,
  latestIntent,
  messageLikes,
  participantHumanName,
  pendingAskFor,
  RECENT_STATE_WINDOW_MS,
  recentStateCueFor,
  recentTransferFor,
  resolveParticipant,
  stateCueLabelForKey,
  stateFor,
  summarize,
} from '../src/client/coordination/lifecycle/model-core.ts';
import {
  ARC_WINDOW_MS,
  backtickReplacement,
  type CrewLifecycleState,
  type CrewParticipantView,
  type CrewSettledPreference,
  crewBubble,
  crewStateLabel,
  formatCrewElapsed,
  humanizeCrewRole,
  lifecyclePriority,
  lifecycleStateLabel,
  lifecycleTone,
  SETTLE_CLEAR_MS,
  SETTLE_FOLD_MS,
  SPAWN_WINDOW_MS,
  sanitizeCrewText,
  stripJsonBlocks,
  workingVerb,
} from '../src/client/coordination/lifecycle/model-format.ts';

type CaseId =
  | 'sanitize_and_backticks'
  | 'sanitize_strip_json'
  | 'format_labels_elapsed'
  | 'format_states_and_bubbles'
  | 'resolve_and_pending'
  | 'message_likes_and_intents'
  | 'transfers_and_state_for'
  | 'intent_and_state_cues'
  | 'run_and_phase_labels'
  | 'budget_cues'
  | 'build_view_fields'
  | 'compare_and_summarize'
  | 'transfers_and_pulses'
  | 'dependency_edges'
  | 'model_assembly'
  | 'settle_overflow_story';

const KINDS: readonly CrewLifecycleState[] = [
  'spawning',
  'listening',
  'working',
  'delegating',
  'needs-you',
  'reporting',
  'completed',
  'failed',
];

let lastCase: CaseId | 'none' = 'none';
let caseHolds = true;

let workerState: WorkerState = 'running';
let askKind: 'none' | 'question' | 'escalation' = 'none';
let settledPref: CrewSettledPreference = 'fold';
let clock: 0 | 40000 = 0;

type WorkerState = 'running' | 'blocked' | 'completed' | 'failed' | 'cancelled';

const participant = (id: string, overrides?: Partial<CoordParticipantDto>): CoordParticipantDto =>
  ({
    id,
    address: `agent:${id}`,
    name: id,
    role: 'worker',
    state: 'running',
    createdAt: 0,
    updatedAt: 0,
    turnCount: 0,
    parentId: null,
    sessionId: `sess_${id}`,
    rootId: 'r1',
    ...overrides,
  }) as unknown as CoordParticipantDto;

const message = (id: string, overrides?: Partial<CoordMessageDto>): CoordMessageDto =>
  ({
    id,
    kind: 'progress',
    from: 'agent:p1',
    to: 'agent:p2',
    body: 'body',
    status: 'delivered',
    createdAt: 0,
    ...overrides,
  }) as unknown as CoordMessageDto;

const event = (seq: number, type: string, overrides?: Partial<CoordJournalEventDto>): CoordJournalEventDto =>
  ({
    seq,
    type,
    ts: seq,
    data: {},
    ...overrides,
  }) as unknown as CoordJournalEventDto;

const entry = (
  key: string,
  updatedBy: string,
  updatedAt: number,
  overrides?: Partial<CoordStateEntryDto>,
): CoordStateEntryDto =>
  ({
    key,
    updatedBy,
    updatedAt,
    value: 1,
    version: 1,
    ...overrides,
  }) as unknown as CoordStateEntryDto;

const must = <T>(value: T | undefined): T => value as T;

const evaluate = (id: CaseId): boolean => {
  if (id === 'sanitize_strip_json') {
    return (
      stripJsonBlocks('a {"x":{"y":1}} b [1,2] c') === 'a   b   c' &&
      stripJsonBlocks('a {"s":"{}"} b') === 'a   b' &&
      stripJsonBlocks('a {"s":"esc\\"\\""} b') === 'a   b' &&
      stripJsonBlocks('unbalanced {x') === 'unbalanced ' &&
      stripJsonBlocks('plain text') === 'plain text' &&
      stripJsonBlocks('a [nested {x}] b') === 'a   b'
    );
  }
  if (id === 'sanitize_and_backticks') {
    const technical = [
      '`rm -rf /`',
      '`bun test`',
      '`ls -la`',
      '`git status`',
      '`a/b`',
      '`x --flag`',
      '`{"a":1}`',
      '`foo;bar`',
    ];
    for (const input of technical) {
      if (backtickReplacement(input.slice(1, -1)) !== 'a command') return false;
    }
    const prose = sanitizeCrewText(
      '  Look at `plain text` and `git status`.\n\n$ rm -rf /\n```js\ncode\n```\n[ref]: x\nchannel:abc agent:p1 msg_123 sessionId: s1 0123456789abcdef #42  ,  , done!  ',
    );
    return (
      backtickReplacement('') === '' &&
      backtickReplacement('  hello  ') === 'hello' &&
      prose !== undefined &&
      !prose.includes('```') &&
      !prose.includes('rm -rf') &&
      !prose.includes('channel:') &&
      !prose.includes('agent:') &&
      !prose.includes('msg_123') &&
      !prose.includes('0123456789abcdef') &&
      !prose.includes('#42') &&
      !prose.includes('  ') &&
      !prose.includes(' ,') &&
      sanitizeCrewText(undefined) === undefined &&
      sanitizeCrewText('   ') === undefined &&
      sanitizeCrewText('$ only command') === undefined &&
      sanitizeCrewText('z'.repeat(20), 10) === `${'z'.repeat(9)}…` &&
      sanitizeCrewText('z'.repeat(10), 10) === 'zzzzzzzzzz' &&
      sanitizeCrewText('a b', 0) !== undefined
    );
  }
  if (id === 'format_labels_elapsed') {
    return (
      humanizeCrewRole('code_reviewer') === 'Code reviewer' &&
      humanizeCrewRole('  ') === 'Agent' &&
      humanizeCrewRole('LEAD') === 'LEAD' &&
      formatCrewElapsed(-10) === '0s' &&
      formatCrewElapsed(59000) === '59s' &&
      formatCrewElapsed(60000) === '1m' &&
      formatCrewElapsed(90000) === '1m 30s' &&
      formatCrewElapsed(600000) === '10m' &&
      formatCrewElapsed(660000) === '11m' &&
      formatCrewElapsed(3600000) === '1h' &&
      formatCrewElapsed(3660000) === '1h 1m' &&
      participantHumanName(participant('p', { name: '  Named  ' })) === 'Named' &&
      participantHumanName(participant('p', { name: '   ', role: 'qa_lead' })) === 'Qa lead' &&
      stateCueLabelForKey('claim_lock') === 'Claimed task' &&
      stateCueLabelForKey('verdict') === 'Posted verdict' &&
      stateCueLabelForKey('notes') === 'Shared notes'
    );
  }
  if (id === 'format_states_and_bubbles') {
    const labels: ReadonlyArray<[CrewLifecycleState, string]> = KINDS.map((state) => [
      state,
      lifecycleStateLabel(state),
    ]);
    const tones: ReadonlyArray<[CrewLifecycleState, string]> = [
      ['needs-you', 'warning'],
      ['working', 'info'],
      ['delegating', 'info'],
      ['reporting', 'info'],
      ['spawning', 'info'],
      ['completed', 'success'],
      ['failed', 'danger'],
      ['listening', 'neutral'],
    ];
    for (const [state, tone] of tones) {
      if (lifecycleTone(state) !== tone) return false;
    }
    for (const state of KINDS) {
      if (lifecycleStateLabel(state).trim() === '') return false;
    }
    return (
      labels[0]?.[1] === 'Joining…' &&
      labels[1]?.[1] === 'Waiting' &&
      labels[2]?.[1] === 'Working' &&
      labels[3]?.[1] === 'Delegating' &&
      labels[4]?.[1] === 'Needs you' &&
      labels[5]?.[1] === 'Reporting' &&
      labels[6]?.[1] === 'Done' &&
      labels[7]?.[1] === 'Failed' &&
      lifecyclePriority('needs-you') === 0 &&
      lifecyclePriority('working') === 1 &&
      lifecyclePriority('delegating') === 1 &&
      lifecyclePriority('reporting') === 1 &&
      lifecyclePriority('spawning') === 2 &&
      lifecyclePriority('listening') === 3 &&
      lifecyclePriority('completed') === 4 &&
      lifecyclePriority('failed') === 5 &&
      workingVerb(participant('p', { role: 'researcher' })) === 'Exploring…' &&
      workingVerb(participant('p', { role: 'reviewer' })) === 'Reviewing…' &&
      workingVerb(participant('p', { role: 'qa' })) === 'Testing…' &&
      workingVerb(participant('p', { role: 'engineer' })) === 'Building…' &&
      workingVerb(participant('p', { role: 'coordinator' })) === 'Coordinating…' &&
      workingVerb(participant('p', { role: 'other' })) === 'Working…' &&
      crewBubble({ state: 'spawning', participant: participant('p') }) === 'Joining…' &&
      crewBubble({ state: 'working', participant: participant('p', { role: 'engineer' }) }) === 'Building…' &&
      crewBubble({ state: 'delegating', participant: participant('p') }) === 'Handing off…' &&
      crewBubble({ state: 'needs-you', participant: participant('p'), askKind: 'question' }) ===
        'Needs reply!' &&
      crewBubble({ state: 'needs-you', participant: participant('p'), askKind: 'escalation' }) ===
        'Needs approval!' &&
      crewBubble({ state: 'reporting', participant: participant('p') }) === 'Reporting ✓' &&
      crewBubble({ state: 'listening', participant: participant('p') }) === undefined &&
      crewBubble({ state: 'completed', participant: participant('p') }) === undefined &&
      crewBubble({ state: 'failed', participant: participant('p') }) === undefined &&
      crewStateLabel({ state: 'needs-you', participant: participant('p') }) === 'Needs approval' &&
      crewStateLabel({
        state: 'needs-you',
        participant: participant('p'),
        pendingAsk: {
          message: message('q', { kind: 'question' }),
          prompt: 'x',
        },
      }) === 'Needs reply' &&
      crewStateLabel({
        state: 'failed',
        participant: participant('p', { state: 'cancelled' }),
      }) === 'Stopped' &&
      crewStateLabel({ state: 'failed', participant: participant('p', { state: 'failed' }) }) === 'Failed' &&
      crewStateLabel({
        state: 'listening',
        participant: participant('p', { dependsOn: ['x'] }),
      }) === 'Waiting' &&
      crewStateLabel({ state: 'listening', participant: participant('p') }) === 'Ready' &&
      crewStateLabel({ state: 'working', participant: participant('p') }) === 'Working'
    );
  }
  if (id === 'resolve_and_pending') {
    const byId = new Map([
      ['p1', participant('p1')],
      ['p2', participant('p2', { address: 'agent:p2', name: 'Two' })],
    ]);
    const byAddress = new Map([
      ['agent:p1', participant('p1')],
      ['agent:p2', participant('p2', { address: 'agent:p2', name: 'Two' })],
    ]);
    const pending = pendingAskFor(
      participant('p1'),
      [
        message('m2', { kind: 'question', status: 'pending', from: 'agent:p2', createdAt: 20 }),
        message('m1', {
          kind: 'escalation',
          status: 'delivered',
          from: 'agent:p1',
          createdAt: 10,
          body: '  ok  ',
        }),
        message('m3', { kind: 'question', status: 'answered', from: 'agent:p1', createdAt: 5 }),
        message('m4', { kind: 'report', status: 'pending', from: 'agent:p1', createdAt: 1 }),
        message('m5', {
          kind: 'escalation',
          status: 'pending',
          from: 'agent:p1',
          createdAt: 30,
          body: '$ rm',
        }),
        message('m6', { kind: 'question', status: 'expired', from: 'agent:p1', createdAt: 0 }),
      ],
      byAddress,
    );
    const fallback = pendingAskFor(
      participant('p1'),
      [message('m7', { kind: 'question', status: 'pending', from: 'agent:p1', createdAt: 0, body: ' ' })],
      byAddress,
    );
    return (
      resolveParticipant('  p1  ', byId, byAddress)?.id === 'p1' &&
      resolveParticipant('agent:p2', byId, byAddress)?.id === 'p2' &&
      resolveParticipant('agent:p1', byId, byAddress)?.id === 'p1' &&
      resolveParticipant('agent:', byId, byAddress) === undefined &&
      resolveParticipant('', byId, byAddress) === undefined &&
      pending !== undefined &&
      pending.message.id === 'm1' &&
      pending.prompt === 'ok' &&
      fallback !== undefined &&
      fallback.message.id === 'm7' &&
      fallback.prompt === 'Has a quick question for you.'
    );
  }
  if (id === 'message_likes_and_intents') {
    const participants = [
      participant('p1', { address: 'agent:p1' }),
      participant('p2', { address: 'agent:p2', name: 'Two' }),
    ];
    const byId = new Map(participants.map((p) => [p.id, p]));
    const byAddress = new Map(participants.map((p) => [p.address, p]));
    const messages = [
      message('m1', { kind: 'instruction', from: 'agent:p1', to: 'agent:p2', body: 'do A', createdAt: 30 }),
      message('m2', { kind: 'report', from: 'agent:p2', to: 'agent:p1', body: '  done A  ', createdAt: 20 }),
    ];
    const events = [
      event(1, 'message.sent', {
        ts: 10,
        data: { messageId: 'm3', from: 'agent:p1', to: 'agent:p2', kind: 'question', body: 'why?' },
      }),
      event(2, 'message.sent', {
        ts: 40,
        data: { messageId: 'm1', from: 'agent:p2', to: 'agent:p1', kind: 'answer', body: 'dup' },
      }),
      event(3, 'message.sent', {
        ts: 50,
        data: { from: 'agent:p2', to: 'agent:p1', kind: 'progress', body: 'newest' },
      }),
      event(4, 'message.sent', { ts: 60, data: { from: '', to: 'agent:p1', body: 'skip' } }),
      event(5, 'other.event', { ts: 1 }),
    ];
    const likes = messageLikes(messages, events);
    const latest = latestIntent(must(participants[0]), likes, byAddress);
    return (
      likes.length === 4 &&
      likes[0]?.id === 'm3' &&
      likes[1]?.id === 'm2' &&
      likes[2]?.id === 'm1' &&
      likes[3]?.id === 'event-3' &&
      likes[3]?.body === 'newest' &&
      latest === 'newest' &&
      latestIntent(must(participants[1]), likes, byAddress) === 'newest' &&
      latestIntent(participant('p9'), likes, byAddress) === undefined &&
      (() => {
        const transfer = recentTransferFor(must(participants[0]), likes, byId, byAddress, 100);
        return transfer !== undefined && transfer.kind === 'delegating' && transfer.targetId === 'p2';
      })() &&
      (() => {
        const stale = recentTransferFor(must(participants[0]), likes, byId, byAddress, 10000);
        return stale === undefined;
      })()
    );
  }
  if (id === 'transfers_and_state_for') {
    const p = participant('p', { createdAt: 0 });
    const pendingAsk = { message: message('q'), prompt: 'x' };
    return (
      stateFor(p, pendingAsk, undefined, 0) === 'needs-you' &&
      stateFor(participant('p', { state: 'blocked' }), undefined, undefined, 0) === 'needs-you' &&
      stateFor(p, undefined, { kind: 'reporting', targetId: 'x' }, 0) === 'reporting' &&
      stateFor(p, undefined, { kind: 'delegating', targetId: 'x' }, 0) === 'delegating' &&
      stateFor(participant('p', { state: 'failed' }), undefined, { kind: 'delegating', targetId: 'x' }, 0) ===
        'failed' &&
      stateFor(p, undefined, undefined, SPAWN_WINDOW_MS - 1) === 'spawning' &&
      stateFor(p, undefined, undefined, SPAWN_WINDOW_MS) === 'working' &&
      stateFor(participant('p', { state: 'completed' }), undefined, undefined, 100) === 'completed' &&
      stateFor(participant('p', { state: 'completed' }), undefined, undefined, 100) === 'completed' &&
      stateFor(participant('p', { state: 'completed' }), undefined, undefined, 0) === 'completed' &&
      stateFor(participant('p', { state: 'failed' }), undefined, undefined, 5000) === 'failed' &&
      stateFor(participant('p', { state: 'cancelled' }), undefined, undefined, 5000) === 'failed' &&
      stateFor(participant('p', { state: 'waiting' }), undefined, undefined, 5000) === 'listening' &&
      stateFor(participant('p', { state: 'queued' }), undefined, undefined, 5000) === 'listening' &&
      stateFor(p, undefined, { kind: 'delegating', targetId: 'x' }, -1) === 'delegating'
    );
  }
  if (id === 'intent_and_state_cues') {
    const p = participant('p', { role: 'worker', report: { summary: '  report  ' } } as never);
    const failed = participant('p', { state: 'failed', error: '  boom  ' });
    const cancelled = participant('p', { state: 'cancelled' });
    const cues = recentStateCueFor(
      participant('p'),
      [
        event(1, 'state.updated', { ts: 1000, data: { updatedBy: 'agent:p', key: 'verdict' } }),
        event(2, 'state.updated', { ts: 2000, data: { updatedBy: 'p', key: 'claim_lock' } }),
        event(3, 'state.updated', { ts: 4000, data: { updatedBy: 'other', key: 'ignored' } }),
      ],
      [entry('notes_key', 'agent:p', 3000)],
      5000,
    );
    return (
      intentForState(p, 'working', { message: message('q'), prompt: 'ask' }, 'latest') === 'ask' &&
      intentForState(p, 'working', undefined, 'latest') === 'report' &&
      intentForState(participant('p'), 'working', undefined, 'latest') === 'latest' &&
      intentForState(failed, 'failed', undefined, 'latest') === 'boom' &&
      intentForState(cancelled, 'failed', undefined, undefined) === 'Stopped before finishing.' &&
      intentForState(participant('p', { state: 'failed' }), 'failed', undefined, undefined) ===
        'Stopped after running into a problem.' &&
      intentForState(participant('p'), 'needs-you', undefined, undefined) === 'Waiting for your go-ahead.' &&
      intentForState(participant('p'), 'spawning', undefined, undefined) === 'Joining the run.' &&
      intentForState(participant('p'), 'listening', undefined, undefined) === 'Ready for the next handoff.' &&
      intentForState(participant('p'), 'working', undefined, undefined) === 'Focused on the assigned task.' &&
      intentForState(participant('p'), 'delegating', undefined, undefined) ===
        'Sharing a handoff with another agent.' &&
      intentForState(participant('p'), 'reporting', undefined, undefined) ===
        'Wrapping up and reporting back.' &&
      intentForState(participant('p'), 'completed', undefined, undefined) === 'Finished the assigned task.' &&
      cues === 'Shared notes' &&
      recentStateCueFor(participant('p'), [], [], 5000) === null &&
      recentStateCueFor(
        participant('p'),
        [event(1, 'state.updated', { ts: 0, data: { updatedBy: 'p', key: 'claim' } })],
        [],
        5000 + RECENT_STATE_WINDOW_MS,
      ) === null &&
      recentStateCueFor(
        participant('p'),
        [event(1, 'state.updated', { ts: 5000, data: { updatedBy: 'p', key: 'claim' } })],
        [],
        5000 - 5001,
      ) === null
    );
  }
  if (id === 'run_and_phase_labels') {
    const run = (overrides: Record<string, unknown>) =>
      ({ id: 'r', title: '', kind: '', createdAt: 0, ...overrides }) as unknown as CoordRunDto;
    return (
      deriveRunLabel(null) === null &&
      deriveRunLabel(undefined) === null &&
      deriveRunLabel(run({ title: '  Sprint  ' })) === 'Sprint' &&
      deriveRunLabel(run({ title: '', kind: 'swarm' })) === 'Agent swarm' &&
      deriveRunLabel(run({ title: '', kind: 'security-audit' })) === 'Security audit' &&
      deriveRunLabel(run({ title: '', kind: ' PAIR-REVIEW ' })) === 'Pair Review' &&
      deriveRunLabel(run({ title: '', kind: 'custom_kind' })) === 'Custom_kind' &&
      deriveRunLabel(run({ title: '', kind: '' })) === null &&
      derivePhaseLabel([]) === null &&
      derivePhaseLabel([event(1, 'recipe.council.started', { data: { round: 2 } })]) === 'Round 2' &&
      derivePhaseLabel([event(1, 'recipe.council.vote')]) === 'Deliberating' &&
      derivePhaseLabel([event(1, 'recipe.review.pass', { data: { round: 3 } })]) === 'Review pass 3' &&
      derivePhaseLabel([event(1, 'recipe.review.started')]) === 'Reviewing' &&
      derivePhaseLabel([event(1, 'recipe.workflow.step', { data: { wave: 4 } })]) === 'Wave 4' &&
      derivePhaseLabel([event(1, 'recipe.workflow.step', { data: { phase: '  build  ' } })]) === 'build' &&
      derivePhaseLabel([event(1, 'recipe.custom-step.done')]) === 'Custom step done' &&
      derivePhaseLabel([
        event(1, 'recipe.council.started', { data: { round: 1 } }),
        event(2, 'other.event'),
      ]) === 'Round 1' &&
      derivePhaseLabel([event(1, 'other.event')]) === null
    );
  }
  if (id === 'budget_cues') {
    const run = (overrides: Record<string, unknown>) =>
      ({ id: 'r', title: '', kind: '', createdAt: 0, ...overrides }) as unknown as CoordRunDto;
    const caps = (maxTotalTurns: number): CoordCapsDto => ({ maxTotalTurns }) as unknown as CoordCapsDto;
    const workers = [participant('p1', { turnCount: 4 }), participant('p2', { turnCount: 5 })];
    return (
      deriveBudgetCue(run({ deadlineAt: 1000, createdAt: 0 }), workers, undefined, true, 0) === null &&
      deriveBudgetCue(run({ deadlineAt: 0, createdAt: 0 }), workers, undefined, false, 1000)?.label ===
        'Wrapping up · time due' &&
      deriveBudgetCue(run({ deadlineAt: 0, createdAt: 0 }), workers, undefined, false, 1000)?.urgent ===
        true &&
      deriveBudgetCue(run({ deadlineAt: 500000, createdAt: 0 }), workers, undefined, false, 1000) === null &&
      deriveBudgetCue(run({ deadlineAt: 300000, createdAt: 0 }), workers, undefined, false, 250000)
        ?.urgent === false &&
      deriveBudgetCue(run({ deadlineAt: 300000, createdAt: 0 }), workers, undefined, false, 250000)?.label ===
        'Wrapping up · 50s left' &&
      deriveBudgetCue(run({ deadlineAt: 410000, createdAt: 0 }), workers, undefined, false, 250000) ===
        null &&
      deriveBudgetCue(run({ deadlineAt: 400000, createdAt: 0 }), workers, undefined, false, 390000)
        ?.urgent === true &&
      deriveBudgetCue(null, workers, caps(10), false, 0)?.label === 'Near turn limit' &&
      deriveBudgetCue(null, workers, caps(10), false, 0)?.urgent === false &&
      deriveBudgetCue(null, workers, caps(20), false, 0) === null &&
      deriveBudgetCue(null, workers, caps(11), false, 0)?.urgent === false &&
      deriveBudgetCue(null, workers, caps(0), false, 0) === null
    );
  }
  if (id === 'build_view_fields') {
    const self = participant('lead', { role: 'coordinator', parentId: null });
    const worker = participant('w1', {
      role: 'builder',
      name: '  Worker One  ',
      createdAt: 100,
      updatedAt: 500,
      state: 'completed',
      dependsOn: ['lead', 'missing', 'doneDep'],
      inspectParticipantIds: ['lead', 'missing'],
      report: { summary: 'done', artifacts: [{ id: 'a' }] } as never,
      parentId: null,
    });
    const doneDep = participant('doneDep', { state: 'completed' });
    const ids = [self, worker, doneDep];
    const byId = new Map(ids.map((p) => [p.id, p]));
    const byAddress = new Map(ids.map((p) => [p.address, p]));
    const view = buildView(worker, byId, byAddress, [], [], [], [], self, 1000);
    const activeFixture = participant('w2', {
      role: 'builder',
      createdAt: -10000,
      updatedAt: -500,
    });
    const activeView = buildView(
      activeFixture,
      new Map([['w2', activeFixture]]),
      new Map(),
      [],
      [],
      [],
      [],
      self,
      1000,
    );
    const coordinatorView = buildView(self, byId, byAddress, [], [], [], [], self, 1000);
    return (
      view.id === 'w1' &&
      view.name === 'Worker One' &&
      view.roleLabel === 'Builder' &&
      view.avatarId === 'builder' &&
      view.isCoordinator === false &&
      view.state === 'completed' &&
      view.stateLabel === 'Done' &&
      view.tone === 'success' &&
      view.elapsedMs === 400 &&
      view.elapsedLabel === '0s' &&
      view.hasDeliverable === true &&
      view.waitingOnNames.join(',') === 'lead' &&
      view.inspectingNames.join(',') === 'lead' &&
      view.priorityRank === 4 &&
      view.intent === 'done' &&
      view.bubble === undefined &&
      activeView.state === 'working' &&
      activeView.elapsedMs === 11000 &&
      coordinatorView.isCoordinator === true &&
      coordinatorView.name === 'lead'
    );
  }
  if (id === 'compare_and_summarize') {
    const baseView = buildView(participant('p'), new Map(), new Map(), [], [], [], [], null, 0);
    const views: CrewParticipantView[] = [
      {
        ...baseView,
        id: 'b',
        priorityRank: 1,
        isCoordinator: false,
        participant: participant('b', { createdAt: 5 }),
      },
      {
        ...baseView,
        id: 'a',
        priorityRank: 0,
        isCoordinator: false,
        participant: participant('a', { createdAt: 9 }),
      },
      {
        ...baseView,
        id: 'c',
        priorityRank: 1,
        isCoordinator: true,
        participant: participant('c', { createdAt: 9 }),
      },
      {
        ...baseView,
        id: 'd',
        priorityRank: 1,
        isCoordinator: false,
        participant: participant('d', { createdAt: 1 }),
      },
      {
        ...baseView,
        id: 'e',
        priorityRank: 1,
        isCoordinator: false,
        participant: participant('e', { createdAt: 2 }),
      },
    ];
    const sorted = [...views].sort(compareViews).map((view) => view.id);
    const summary = summarize([
      buildView(participant('n', { state: 'blocked' }), new Map(), new Map(), [], [], [], [], null, 5000),
      buildView(participant('w', { state: 'running' }), new Map(), new Map(), [], [], [], [], null, 5000),
      buildView(participant('d', { state: 'completed' }), new Map(), new Map(), [], [], [], [], null, 5000),
      buildView(participant('f', { state: 'failed' }), new Map(), new Map(), [], [], [], [], null, 5000),
    ]);
    const singular = summarize([
      buildView(participant('a', { state: 'waiting' }), new Map(), new Map(), [], [], [], [], null, 5000),
    ]);
    const doneOnly = summarize([
      buildView(participant('d', { state: 'completed' }), new Map(), new Map(), [], [], [], [], null, 5000),
    ]);
    return (
      sorted.join(',') === 'a,c,d,e,b' &&
      summarize([]).total === 0 &&
      summary.total === 4 &&
      summary.needsYou === 1 &&
      summary.working === 1 &&
      summary.done === 1 &&
      summary.active === 2 &&
      summary.label === '1 needs you' &&
      summary.pillLabel === '1 needs you' &&
      singular.label === '1 agent' &&
      singular.pillLabel === '1 active' &&
      doneOnly.label === '1 done' &&
      doneOnly.pillLabel === '1 done'
    );
  }
  if (id === 'transfers_and_pulses') {
    const participants = [
      participant('p1', { address: 'agent:p1' }),
      participant('p2', { address: 'agent:p2' }),
      participant('p3', { address: 'agent:p3' }),
    ];
    const messages = [
      message('m1', { kind: 'instruction', from: 'agent:p1', to: 'agent:p2', createdAt: 10 }),
      message('m2', { kind: 'report', from: 'agent:p2', to: 'agent:p1', createdAt: 20 }),
      message('m3', { kind: 'progress', from: 'agent:p1', to: 'agent:p1', createdAt: 30 }),
      message('m4', { kind: 'question', from: 'agent:p1', to: 'missing', createdAt: 40 }),
      message('m5', {
        kind: 'answer',
        from: 'agent:p2',
        to: 'channel:team-room',
        createdAt: 50,
      }),
    ];
    const events = [
      event(1, 'message.sent', {
        ts: 15,
        data: { messageId: 'm1', from: 'agent:p2', to: 'agent:p1', kind: 'report' },
      }),
      event(2, 'message.sent', {
        ts: 25,
        data: { messageId: 'e1', from: 'agent:p1', to: 'agent:p3', kind: 'question' },
      }),
      event(3, 'participant.spawned', {
        ts: 35,
        subjectId: 'p2',
        data: { participantId: 'p2' },
      }),
      event(4, 'participant.spawned', {
        ts: 36,
        subjectId: 'p1',
        data: {},
      }),
    ];
    const child = participant('p2', { parentId: 'p1' });
    const withChild = [must(participants[0]), child, must(participants[2])];
    const transfers = deriveTransfers(participants, messages, events);
    const withSpawn = deriveTransfers(withChild, [], events);
    const pulses = deriveChannelPulses(participants, messages, events, 100);
    return (
      arcKindForMessageKind('report') === 'report' &&
      arcKindForMessageKind('instruction') === 'delegate' &&
      arcKindForMessageKind('question') === 'delegate' &&
      arcKindForMessageKind('escalation') === 'delegate' &&
      arcKindForMessageKind('answer') === 'message' &&
      arcLabelFor('report') === 'Report' &&
      arcLabelFor('delegate') === 'Handoff' &&
      arcLabelFor('message') === 'Note' &&
      transfers.length === 3 &&
      transfers.map((arc) => arc.id).join(',') === 'msg:m1,msg:m2,msg:e1' &&
      transfers[0]?.kind === 'delegate' &&
      transfers[1]?.kind === 'report' &&
      transfers[2]?.kind === 'delegate' &&
      withSpawn.some((arc) => arc.id === 'spawn:p2' && arc.fromId === 'p1' && arc.toId === 'p2') &&
      !withSpawn.some((arc) => arc.id === 'spawn:p1') &&
      crewHasSubagents([]) === false &&
      crewHasSubagents([participant('only', { role: 'coordinator', parentId: null })]) === false &&
      crewHasSubagents([must(participants[0])]) === true &&
      crewHasSubagents(participants) === true &&
      crewHasSubagents(participants, participants[0]) === true &&
      pulses.length === 1 &&
      pulses[0]?.id === 'msg:m5' &&
      pulses[0]?.speakerId === 'p2' &&
      pulses[0]?.roomLabel === 'team room' &&
      pulses[0]?.active === true
    );
  }
  if (id === 'dependency_edges') {
    const participants = [
      participant('p1', { state: 'completed' }),
      participant('p2', { state: 'running', dependsOn: ['p1', 'p2', 'missing'] }),
      participant('p3', {
        state: 'running',
        workspace: { fromParticipantId: 'p2' },
      } as never),
      participant('p4', {
        state: 'running',
        workspace: { fromParticipantId: 'p1' },
      } as never),
      participant('p5', {
        state: 'completed',
        workspace: { fromParticipantId: 'p5' },
      } as never),
    ];
    const edges = deriveDependencyEdges(participants);
    return (
      edges.length === 3 &&
      edges.some(
        (edge) =>
          edge.id === 'dep:p1->p2' &&
          edge.fromId === 'p1' &&
          edge.toId === 'p2' &&
          edge.satisfied === true &&
          edge.kind === 'depends',
      ) &&
      !edges.some((edge) => edge.id === 'dep:p1->p4') &&
      !edges.some((edge) => edge.id === 'dep:p2->p3') &&
      edges.some((edge) => edge.id === 'stack:p2->p3' && edge.satisfied === false && edge.kind === 'stack') &&
      edges.some((edge) => edge.id === 'stack:p1->p4' && edge.satisfied === true) &&
      edges.every((edge) => edge.fromId !== edge.toId) &&
      edges.length === new Set(edges.map((edge) => edge.id)).size
    );
  }
  if (id === 'model_assembly') {
    const coordinator = participant('p1', {
      role: 'coordinator',
      parentId: null,
      state: 'completed',
      updatedAt: 30,
    });
    const worker = participant('p2', {
      parentId: 'p1',
      state: 'completed',
      createdAt: 5,
      updatedAt: 20,
      dependsOn: ['p1'],
    });
    const run = {
      id: 'r',
      title: 'Sprint',
      kind: 'workflow',
      createdAt: 0,
      deadlineAt: 1000,
    } as unknown as CoordRunDto;
    const model = buildCrewModel({
      participants: [coordinator, worker],
      messages: [message('m1', { from: 'agent:p1', to: 'agent:p2', kind: 'instruction', createdAt: 10 })],
      events: [
        event(1, 'message.sent', {
          ts: 10,
          data: { messageId: 'm1', from: 'agent:p1', to: 'agent:p2', kind: 'instruction' },
        }),
        event(2, 'recipe.workflow.step', { ts: 11, data: { wave: 2 } }),
        event(3, 'participant.spawned', { ts: 12, subjectId: 'p2', data: {} }),
      ],
      selfParticipant: coordinator,
      run,
      stateEntries: [entry('k1', 'p1', 10), entry('k2', 'p2', 11)],
      now: 100,
    });
    const empty = buildCrewModel({
      participants: [],
      messages: [],
      events: [],
      now: 100,
    });
    const solo = buildCrewModel({
      participants: [coordinator],
      messages: [],
      events: [],
      selfParticipant: coordinator,
      now: 100,
    });
    return (
      empty.hasCrew === false &&
      empty.views.length === 0 &&
      empty.summary.total === 0 &&
      empty.runLabel === null &&
      solo.hasCrew === false &&
      model.hasCrew === true &&
      model.views.length === 2 &&
      model.views[0]?.id === 'p1' &&
      model.views[1]?.id === 'p2' &&
      model.byId.get('p2') !== undefined &&
      model.summary.total === 2 &&
      model.summary.done === 1 &&
      model.summary.working === 1 &&
      model.settled === true &&
      model.latestAt === 30 &&
      model.stateCount === 2 &&
      model.runLabel === 'Sprint' &&
      model.phaseLabel === 'Wave 2' &&
      model.budgetCue === null &&
      model.arcs.length === 2 &&
      model.arcs[0]?.id === 'msg:m1' &&
      model.arcs[1]?.id === 'spawn:p2' &&
      model.transferHistory.length >= 1 &&
      model.dependencyEdges.some((edge) => edge.id === 'dep:p1->p2') &&
      model.channelPulses.every((pulse) => typeof pulse.roomLabel === 'string')
    );
  }
  if (id === 'settle_overflow_story') {
    const views = [
      buildView(
        participant('coord', { role: 'coordinator', state: 'running' }),
        new Map(),
        new Map(),
        [],
        [],
        [],
        [],
        null,
        1000,
      ),
      buildView(
        participant('done', { state: 'completed', updatedAt: 0 }),
        new Map(),
        new Map(),
        [],
        [],
        [],
        [],
        null,
        1000,
      ),
      buildView(participant('run', { state: 'running' }), new Map(), new Map(), [], [], [], [], null, 1000),
    ];
    const overflow0 = splitCrewOverflow(views, 0);
    const overflow1 = splitCrewOverflow(views, 1);
    const overflow2 = splitCrewOverflow(views, 2);
    const noCoord = splitCrewOverflow(
      views.filter((view) => !view.isCoordinator),
      1,
    );
    const dispositions: ReadonlyArray<[CrewSettledPreference, number, string]> = [
      ['dim', 999999, 'visible'],
      ['fold', SETTLE_FOLD_MS - 1, 'visible'],
      ['fold', SETTLE_FOLD_MS, 'fold'],
      ['hide', SETTLE_CLEAR_MS - 1, 'visible'],
      ['hide', SETTLE_CLEAR_MS, 'hide'],
    ];
    const completed = participant('c', { state: 'completed', createdAt: 0, updatedAt: 0 });
    for (const [preference, age, expected] of dispositions) {
      if (settledDisposition(completed, preference, age) !== expected) return false;
    }
    if (
      settledDisposition(participant('a', { state: 'running', updatedAt: 0 }), 'hide', 100000) !== 'visible'
    ) {
      return false;
    }
    const filtered = filterSettledViews([must(views[1]), must(views[2])], 'hide', SETTLE_CLEAR_MS);
    const story = buildCrewStory({
      participants: [
        participant('p1', {
          role: 'coordinator',
          parentId: null,
          state: 'running',
          name: 'Lead',
          address: 'agent:p1',
        }),
        participant('p2', {
          parentId: 'p1',
          state: 'running',
          name: 'Worker',
          role: 'builder',
          address: 'agent:p2',
        }),
      ],
      messages: [],
      events: [],
      selfParticipant: participant('p1'),
      now: 5000,
      wakeup: {
        kind: 'ask',
        events: [
          { kind: 'question', from: 'agent:p2', text: 'question msg_1 from agent:p2: Need input?' },
          { kind: 'report', from: 'agent:p2', text: 'report msg_2 from agent:p2: All done' },
        ],
      },
      at: 5000,
    });
    const lifecycleStory = buildCrewStory({
      participants: [
        participant('p1', { role: 'coordinator', parentId: null, state: 'running', address: 'agent:p1' }),
        participant('p2', { parentId: 'p1', state: 'running', address: 'agent:p2' }),
      ],
      messages: [],
      events: [],
      selfParticipant: participant('p1'),
      now: 5000,
      wakeup: {
        kind: 'lifecycle',
        events: [
          { kind: 'lifecycle', text: 'lifecycle evt from agent:p2: failed hard' },
          { kind: 'settled', text: 'settled: completed ok' },
        ],
      },
    });
    const crewStory = buildCrewStory({
      participants: [
        participant('p1', {
          role: 'coordinator',
          parentId: null,
          state: 'running',
          name: 'Lead',
          address: 'agent:p1',
        }),
        participant('p2', { parentId: 'p1', state: 'completed', name: 'Worker', address: 'agent:p2' }),
      ],
      messages: [],
      events: [],
      selfParticipant: participant('p1'),
      now: 5000,
    });
    const emptyStory = buildCrewStory({ participants: [], messages: [], events: [], now: 1 });
    return (
      overflow0.visible.length === 0 &&
      overflow0.overflow.length === 3 &&
      overflow1.visible.length === 1 &&
      overflow1.visible[0]?.id === 'coord' &&
      overflow2.visible.length === 2 &&
      overflow2.overflow.length === 1 &&
      noCoord.visible.length === 1 &&
      filtered.visible.length === 1 &&
      filtered.visible[0]?.id === 'run' &&
      filtered.hidden.length === 1 &&
      filtered.hidden[0]?.id === 'done' &&
      filtered.folded.length === 0 &&
      story !== null &&
      story.workers.length === 2 &&
      story.needsCount === 1 &&
      story.doneCount === 1 &&
      story.title === 'An agent needs approval' &&
      story.leadName === 'Lead' &&
      lifecycleStory !== null &&
      lifecycleStory.workers[0]?.state === 'failed' &&
      lifecycleStory.workers[1]?.state === 'completed' &&
      lifecycleStory.needsCount === 0 &&
      crewStory !== null &&
      crewStory.title === 'Run finished · 1 agent' &&
      crewStory.meta === null &&
      emptyStory === null
    );
  }
  return false;
};

export const checkLifecycleCase = (id: CaseId) => {
  if (lastCase !== 'none') return;
  lastCase = id;
  caseHolds = evaluate(id);
};

const terminalState = (state: WorkerState): boolean =>
  state === 'completed' || state === 'failed' || state === 'cancelled';

export const setWorkerState = (next: WorkerState) => {
  if (lastCase !== 'none') return;
  if (askKind !== 'none' && terminalState(next)) return;
  workerState = next;
};

export const setAsk = (next: 'none' | 'question' | 'escalation') => {
  if (lastCase !== 'none') return;
  if (next !== 'none' && terminalState(workerState)) return;
  askKind = next;
};

export const setSettledPref = (next: CrewSettledPreference) => {
  if (lastCase !== 'none') return;
  settledPref = next;
};

export const setClock = (next: 0 | 40000) => {
  if (lastCase !== 'none') return;
  clock = next;
};

const liveInput = () => {
  const coordinator = participant('lead', {
    role: 'coordinator',
    parentId: null,
    name: 'Lead',
    address: 'agent:lead',
    state: 'running',
    createdAt: -10000,
    updatedAt: 0,
  });
  const worker = participant('worker', {
    parentId: 'lead',
    name: 'Worker',
    role: 'builder',
    address: 'agent:worker',
    state: workerState,
    createdAt: -10000,
    updatedAt: -5000,
    turnCount: 1,
  });
  const messages =
    askKind === 'none'
      ? []
      : [
          message('ask1', {
            kind: askKind,
            status: 'pending',
            from: 'agent:worker',
            to: 'agent:lead',
            body: 'Need decision',
            createdAt: clock,
          }),
        ];
  const now = clock;
  return {
    participants: [coordinator, worker],
    messages,
    events: [],
    selfParticipant: coordinator,
    now,
  };
};

export const lifecycleModelInvariants = () => {
  const input = liveInput();
  const model = buildCrewModel(input);
  if (model.views.length !== 2) return false;
  for (let index = 1; index < model.views.length; index += 1) {
    const previous = model.views[index - 1];
    const current = model.views[index];
    if (previous === undefined || current === undefined) return false;
    if (compareViews(previous, current) > 0) return false;
  }
  for (const view of model.views) {
    if (model.byId.get(view.id) !== view) return false;
  }
  const summary = model.summary;
  if (summary.total !== model.views.length) return false;
  if (summary.needsYou !== model.views.filter((view) => view.state === 'needs-you').length) return false;
  if (summary.done !== model.views.filter((view) => view.state === 'completed').length) return false;
  if (
    summary.active !==
    model.views.filter((view) => view.state !== 'completed' && view.state !== 'failed').length
  ) {
    return false;
  }
  if (model.settled) {
    if (!model.views.every((view) => view.state !== 'needs-you')) return false;
    if (
      !model.views
        .filter((view) => !view.isCoordinator)
        .every((view) => view.state === 'completed' || view.state === 'failed')
    ) {
      return false;
    }
    if (model.budgetCue !== null) return false;
  }
  for (const edge of model.dependencyEdges) {
    if (!model.byId.has(edge.fromId) || !model.byId.has(edge.toId)) return false;
    if (edge.fromId === edge.toId) return false;
  }
  for (let index = 1; index < model.arcs.length; index += 1) {
    if ((model.arcs[index - 1]?.at ?? 0) > (model.arcs[index]?.at ?? 0)) return false;
  }
  for (const arc of model.arcs) {
    if (!model.byId.has(arc.fromId) || !model.byId.has(arc.toId)) return false;
    if (input.now - arc.at < -5000 || input.now - arc.at > ARC_WINDOW_MS) return false;
  }
  for (const arc of model.transferHistory) {
    if (!model.byId.has(arc.fromId) || !model.byId.has(arc.toId)) return false;
  }
  for (const pulse of model.channelPulses) {
    if (!model.byId.has(pulse.speakerId)) return false;
    const age = input.now - pulse.at;
    if (pulse.active !== (age >= -5000 && age <= ARC_WINDOW_MS)) return false;
  }
  const workerView = model.byId.get('worker');
  if (workerView === undefined) return false;
  if (askKind !== 'none') {
    if (workerView.state !== 'needs-you') return false;
    if (workerView.priorityRank !== 0) return false;
    if (workerView.stateLabel !== (askKind === 'question' ? 'Needs reply' : 'Needs approval')) {
      return false;
    }
  }
  if (workerState === 'blocked') {
    if (workerView.state !== 'needs-you') return false;
  }
  if (askKind === 'none' && workerState === 'running') {
    if (workerView.state !== 'working') return false;
    if (workerView.priorityRank !== 1) return false;
  }
  if (workerState === 'completed' && askKind === 'none') {
    if (workerView.state !== 'completed') return false;
    if (workerView.tone !== 'success') return false;
    if (workerView.priorityRank !== 4) return false;
    if (workerView.elapsedMs !== 5000) return false;
  }
  if (workerState === 'running' && askKind === 'none') {
    if (workerView.elapsedMs !== input.now + 10000) return false;
  }
  const filtered = filterSettledViews(model.views, settledPref, input.now);
  const total = filtered.visible.length + filtered.folded.length + filtered.hidden.length;
  if (total !== model.views.length) return false;
  for (const view of model.views) {
    const disposition = settledDisposition(view.participant, settledPref, input.now);
    if (disposition === 'visible' && !filtered.visible.includes(view)) return false;
    if (disposition === 'fold' && !filtered.folded.includes(view)) return false;
    if (disposition === 'hide' && !filtered.hidden.includes(view)) return false;
    if (view.state !== 'completed' && view.state !== 'failed' && disposition !== 'visible') return false;
  }
  if (settledPref === 'dim' && (filtered.folded.length > 0 || filtered.hidden.length > 0)) return false;
  for (const view of model.views) {
    if (view.state !== 'completed' && view.state !== 'failed') continue;
    const age = input.now - Math.max(view.participant.updatedAt, view.participant.createdAt);
    if (settledPref === 'fold' && age >= SETTLE_FOLD_MS && !filtered.folded.includes(view)) return false;
    if (settledPref === 'hide' && age >= SETTLE_CLEAR_MS && !filtered.hidden.includes(view)) return false;
  }
  return true;
};

export const lifecycleCasesHold = () => lastCase === 'none' || caseHolds;
