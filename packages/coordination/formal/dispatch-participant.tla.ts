/**
 * DIRECT — exercises `packages/coordination/src/broker/dispatch-participant-methods.ts`
 * (`COORD_PARTICIPANT_METHODS` handler guards and the exported method/scope
 * registry) with fake service/store/authority/mailbox/participants depending
 * on the scenario. `authority-descendant.ts` is exercised separately in
 * `authority-descendant.tla.ts`; handler authorization uses the same seam.
 *
 * State: `caseId` selects one handler scenario; `caseHolds` records the
 * evaluated result of the real async handlers.
 * Actions: `checkDispatchCase`.
 * Bounds: 8 literal scenario groups over fixed participants `root/p1/p2`,
 * claims coordinator/participant, one message fixture, one workspace fixture;
 * optional params and error paths enumerated per scenario.
 * Properties: method/scope table exact for all 15 participant methods; attach
 * requires non-empty role, applies coordinator-only root override, forwards
 * optional fields and only accepts `explicit_only`; cancel resolves
 * id/name, distinguishes cancel-self/cancel-child scopes, defaults cascade
 * false and forwards reason; progress/report validate body/outcome/summary,
 * filter malformed artifacts, route to parent or root and call mailbox/watch;
 * messages.send defaults kind (instruction direct, notice channel), requires
 * body, blocks non-coordinator forged escalation/report/answer, blocks those
 * kinds to shared channels, enforces maxMessagesPerRoot against effective root,
 * blocks waking cancelled targets unless wake=false, restricts steer to
 * coordinator/parent/ancestor, wakes questions via wakeForMessage and
 * instructions via participants.prompt with onBusy; messages.reply validates
 * message/option/answer, enforces escalation self-reply/delegation and
 * addressed/descendant/thread authorization, resolves escalation attention
 * outcomes or replies through mailbox; state.* guards missing keys and root
 * override and refuse an agent a run it has no tie to; coord.status forwards
 * filters and returns headSeq/participants/pending questions; workspace.diff/integrate requires workspace/lease/strategy,
 * coordinator bypasses authorize while non-coordinator gets scoped target
 * authorize or inspect grant, and forwards optional flags.
 * Exclusions: dispatcher-level token/scope checks (`broker.tla.ts`),
 * resolveRecipient name lookup beyond one name, actual mailbox/journal/store
 * persistence, workspace git operations, attention resolve side effects, exact
 * error message text, `coord.status` unfiltered defaults.
 * @covers packages/coordination/src/broker/dispatch-participant-methods.ts
 */
import { COORD_PARTICIPANT_METHODS } from '../src/broker/dispatch-participant-methods.ts';
import {
  CoordError,
  type CoordMessage,
  type CoordScope,
  type LeaseClaims,
  type Participant,
  type ParticipantId,
  type WorkspaceLease,
} from '../src/types.ts';

type CaseId =
  | 'attach_progress_report'
  | 'cancel_authorization'
  | 'messages_send_allowed'
  | 'messages_send_rejections'
  | 'messages_reply_guards'
  | 'messages_reply_attention'
  | 'state_and_status'
  | 'workspace_diff_integrate';

let caseId: CaseId | 'none' = 'none';
let caseHolds = true;

const pid = (value: string): ParticipantId => value as ParticipantId;

const participant = (
  id: string,
  rootId: string,
  opts: {
    readonly parentId?: string | null;
    readonly role?: string;
    readonly name?: string;
    readonly sessionId?: string | null;
    readonly state?: Participant['state'];
    readonly workspace?: WorkspaceLease;
    readonly inspectParticipantIds?: readonly string[];
  } = {},
): Participant => ({
  id: pid(id),
  address: `agent:${id}` as Participant['address'],
  rootId: pid(rootId),
  parentId: (opts.parentId === undefined ? rootId : opts.parentId) as ParticipantId | null,
  depth: 1,
  role: opts.role ?? 'worker',
  ...(opts.name !== undefined ? { name: opts.name } : {}),
  sessionId: opts.sessionId === undefined ? null : opts.sessionId,
  adapterId: 'a1',
  model: 'm1',
  cwd: '/work',
  state: opts.state ?? 'waiting',
  turnCount: 0,
  ...(opts.workspace !== undefined ? { workspace: opts.workspace } : {}),
  ...(opts.inspectParticipantIds !== undefined
    ? { inspectParticipantIds: opts.inspectParticipantIds.map(pid) }
    : {}),
  createdAt: 1,
  updatedAt: 1,
});

const claims = (
  kind: 'coordinator' | 'participant',
  opts: {
    readonly subjectId?: string;
    readonly rootId?: string;
    readonly parentId?: string | null;
    readonly maxMessagesPerRoot?: number;
    readonly scopes?: readonly CoordScope[];
  } = {},
): LeaseClaims => ({
  leaseId: 'lease1' as LeaseClaims['leaseId'],
  subjectId: pid(opts.subjectId ?? (kind === 'coordinator' ? 'root' : 'p1')),
  kind,
  rootId: pid(opts.rootId ?? 'r1'),
  parentId: (opts.parentId === undefined ? null : opts.parentId) as ParticipantId | null,
  depth: kind === 'coordinator' ? 0 : 1,
  scopes:
    (opts.scopes ?? kind === 'coordinator')
      ? ([
          'spawn',
          'message',
          'inbox',
          'report',
          'state-read',
          'state-write',
          'workspace-diff',
          'workspace-integrate',
          'journal-read',
        ] as readonly CoordScope[])
      : (['message', 'inbox', 'report', 'state-read', 'state-write'] as readonly CoordScope[]),
  caps: {
    maxDepth: 2,
    maxConcurrent: 4,
    maxParticipants: 24,
    maxTurnsPerParticipant: 12,
    maxMessagesPerRoot: opts.maxMessagesPerRoot ?? 200,
    turnTimeoutMs: 600000,
    maxCostTier: 'standard',
    allowUncatalogedModels: false,
  },
});

const message = (
  id: string,
  opts: {
    readonly kind?: CoordMessage['kind'];
    readonly from?: string;
    readonly to?: string;
    readonly rootId?: string;
    readonly threadId?: string;
    readonly status?: CoordMessage['status'];
    readonly meta?: Record<string, unknown>;
    readonly body?: string;
  } = {},
): CoordMessage => ({
  id: id as CoordMessage['id'],
  seq: 1,
  rootId: pid(opts.rootId ?? 'r1'),
  from: `agent:${opts.from ?? 'root'}` as CoordMessage['from'],
  to: `agent:${opts.to ?? 'root'}` as CoordMessage['to'],
  ...(opts.threadId !== undefined ? { threadId: opts.threadId } : {}),
  kind: opts.kind ?? 'question',
  status: opts.status ?? 'pending',
  body: opts.body ?? 'question body',
  ...(opts.meta !== undefined ? { meta: opts.meta } : {}),
  createdAt: 1,
  resolvedAt: null,
});

interface InvocationResult {
  readonly ok: boolean;
  readonly result?: unknown;
  readonly code?: string;
  readonly message?: string;
}

const invoke = async (
  method: keyof typeof COORD_PARTICIPANT_METHODS,
  params: Record<string, unknown>,
  callerClaims: LeaseClaims,
  service: unknown,
): Promise<InvocationResult> => {
  const def = COORD_PARTICIPANT_METHODS[method];
  if (def === undefined) return { ok: false, code: 'NO_METHOD' };
  try {
    const result = await def.handle(params, callerClaims, { service, now: () => 0 } as never);
    return { ok: true, result };
  } catch (error) {
    if (error instanceof CoordError) return { ok: false, code: error.code, message: error.message };
    return { ok: false, code: 'UNKNOWN', message: error instanceof Error ? error.message : String(error) };
  }
};

const expectedScopes: Readonly<Record<string, CoordScope | null>> = {
  'participants.attach': 'spawn',
  'participants.cancel': null,
  'participants.progress': 'report',
  'participants.report': 'report',
  'messages.send': 'message',
  'messages.reply': 'message',
  'messages.inbox': 'inbox',
  'messages.wait': 'inbox',
  'state.get': 'state-read',
  'state.put': 'state-write',
  'state.list': 'state-read',
  'state.delete': 'state-write',
  'workspace.diff': 'workspace-diff',
  'workspace.integrate': 'workspace-integrate',
  'coord.status': 'journal-read',
};

const evaluate = async (id: CaseId): Promise<boolean> => {
  if (id === 'attach_progress_report') {
    const attachInputs: Array<Record<string, unknown>> = [];
    const sent: Array<Record<string, unknown>> = [];
    const reports: Array<Record<string, unknown>> = [];
    const service = {
      participants: {
        async attach(input: Record<string, unknown>) {
          attachInputs.push(input);
          return participant('new', 'r1');
        },
      },
      mailbox: {
        async send(input: Record<string, unknown>) {
          sent.push(input);
          return message(`m${sent.length}`, {
            kind: input['kind'] as CoordMessage['kind'],
            body: String(input['body']),
          });
        },
      },
      watch: {
        async recordReport(input: Record<string, unknown>) {
          reports.push(input);
          return participant(String(input['participantId']), 'r1', { state: 'completed' });
        },
      },
    };
    const coordinator = claims('coordinator', { subjectId: 'root', rootId: 'r1', parentId: null });
    const worker = claims('participant', { subjectId: 'p1', rootId: 'r1', parentId: 'r0' });

    const attachFull = await invoke(
      'participants.attach',
      {
        role: 'worker',
        sessionId: 's1',
        cwd: '/w',
        name: 'n',
        rootId: 'r2',
        parentId: 'pX',
        parentSessionId: 'ps',
        autoSettle: 'on_turn_end',
      },
      coordinator,
      service,
    );
    const attachExplicit = await invoke(
      'participants.attach',
      { role: 'worker', autoSettle: 'explicit_only' },
      coordinator,
      service,
    );
    const attachNonCoord = await invoke(
      'participants.attach',
      { role: 'worker', rootId: 'r9', sessionId: 's2' },
      worker,
      service,
    );
    const attachMissingRole = await invoke('participants.attach', {}, coordinator, service);
    const attachEmptyRole = await invoke('participants.attach', { role: '   ' }, coordinator, service);

    const progressRoot = await invoke('participants.progress', { body: 'hello' }, coordinator, service);
    const progressParent = await invoke('participants.progress', { body: 'child msg' }, worker, service);
    const progressMissing = await invoke('participants.progress', {}, coordinator, service);
    const progressEmpty = await invoke('participants.progress', { body: '  ' }, coordinator, service);

    const reportOk = await invoke(
      'participants.report',
      {
        outcome: 'succeeded',
        summary: 'done',
        artifacts: [
          { label: 'diff', path: 'a.patch' },
          { label: 1, path: 'x' },
          null,
          { label: 'x', path: 2 },
        ],
      },
      worker,
      service,
    );
    const reportNoArtifacts = await invoke(
      'participants.report',
      { outcome: 'blocked', summary: 'waiting' },
      worker,
      service,
    );
    const reportBadOutcome = await invoke(
      'participants.report',
      { outcome: 'maybe', summary: 'x' },
      worker,
      service,
    );
    const reportMissingSummary = await invoke('participants.report', { outcome: 'failed' }, worker, service);

    return (
      attachFull.ok &&
      attachInputs[0]?.['rootId'] === 'r2' &&
      attachInputs[0]?.['sessionId'] === 's1' &&
      attachInputs[0]?.['cwd'] === '/w' &&
      attachInputs[0]?.['name'] === 'n' &&
      attachInputs[0]?.['parentId'] === 'pX' &&
      attachInputs[0]?.['parentSessionId'] === 'ps' &&
      !('autoSettle' in (attachInputs[0] ?? {})) &&
      attachExplicit.ok &&
      attachInputs[1]?.['autoSettle'] === 'explicit_only' &&
      attachInputs[1]?.['rootId'] === 'r1' &&
      attachNonCoord.ok &&
      attachInputs[2]?.['rootId'] === 'r1' &&
      !attachMissingRole.ok &&
      attachMissingRole.code === 'INVALID_STATE' &&
      !attachEmptyRole.ok &&
      attachEmptyRole.code === 'INVALID_STATE' &&
      progressRoot.ok &&
      sent[0]?.['to'] === 'agent:r1' &&
      sent[0]?.['from'] === 'agent:root' &&
      sent[0]?.['kind'] === 'progress' &&
      sent[0]?.['rootId'] === 'r1' &&
      progressParent.ok &&
      sent[1]?.['to'] === 'agent:r0' &&
      sent[1]?.['from'] === 'agent:p1' &&
      !progressMissing.ok &&
      progressMissing.code === 'INVALID_STATE' &&
      !progressEmpty.ok &&
      progressEmpty.code === 'INVALID_STATE' &&
      reportOk.ok &&
      sent[2]?.['kind'] === 'report' &&
      sent[2]?.['body'] === 'done' &&
      sent[2]?.['to'] === 'agent:r0' &&
      reports[0]?.['participantId'] === 'p1' &&
      reports[0]?.['outcome'] === 'succeeded' &&
      reports[0]?.['summary'] === 'done' &&
      Array.isArray(reports[0]?.['artifacts']) &&
      ((reports[0]?.['artifacts'] as unknown[] | undefined)?.length ?? 0) === 1 &&
      reportNoArtifacts.ok &&
      !('artifacts' in (reports[1] ?? {})) &&
      !reportBadOutcome.ok &&
      reportBadOutcome.code === 'INVALID_STATE' &&
      !reportMissingSummary.ok &&
      reportMissingSummary.code === 'INVALID_STATE'
    );
  }
  if (id === 'cancel_authorization') {
    const targets: Record<string, Participant> = {
      p1: participant('p1', 'r1', { parentId: 'r1', state: 'running' }),
      p2: participant('p2', 'r1', { parentId: 'p1', state: 'waiting' }),
    };
    const authorized: Array<Record<string, unknown>> = [];
    const canceled: Array<Record<string, unknown>> = [];
    const service = {
      participants: {
        async resolve(nameOrId: string) {
          return targets[nameOrId] ?? null;
        },
        async cancel(targetId: ParticipantId, reason: string | undefined, opts: Record<string, unknown>) {
          canceled.push({ targetId, reason, opts });
        },
      },
      authority: {
        authorize(_claims: LeaseClaims, action: Record<string, unknown>) {
          authorized.push(action);
        },
      },
      store: {
        getParticipant(targetId: string) {
          return targets[targetId] === undefined
            ? null
            : { ...targets[targetId], state: targetId === 'p1' ? 'cancelled' : 'running' };
        },
      },
    };
    const caller = claims('participant', { subjectId: 'p1', rootId: 'r1', parentId: 'r1' });
    const missingId = await invoke('participants.cancel', {}, caller, service);
    const notFound = await invoke('participants.cancel', { participantId: 'ghost' }, caller, service);
    const self = await invoke(
      'participants.cancel',
      { participantId: 'p1', reason: 'stop', cascade: true },
      caller,
      service,
    );
    const child = await invoke('participants.cancel', { id: 'p2' }, caller, service);
    return (
      !missingId.ok &&
      missingId.code === 'INVALID_STATE' &&
      !notFound.ok &&
      notFound.code === 'PARTICIPANT_NOT_FOUND' &&
      self.ok &&
      authorized[0]?.['scope'] === 'cancel-self' &&
      (authorized[0]?.['target'] as Record<string, unknown> | undefined)?.['participantId'] === 'p1' &&
      canceled[0]?.['targetId'] === 'p1' &&
      canceled[0]?.['reason'] === 'stop' &&
      (canceled[0]?.['opts'] as Record<string, unknown> | undefined)?.['cascade'] === true &&
      child.ok &&
      authorized[1]?.['scope'] === 'cancel-child' &&
      (authorized[1]?.['target'] as Record<string, unknown> | undefined)?.['parentId'] === 'p1' &&
      canceled[1]?.['targetId'] === 'p2' &&
      canceled[1]?.['reason'] === undefined &&
      (canceled[1]?.['opts'] as Record<string, unknown> | undefined)?.['cascade'] === false &&
      (self.result as Record<string, unknown> | undefined)?.['state'] === 'cancelled' &&
      (child.result as Record<string, unknown> | undefined)?.['state'] === 'running'
    );
  }
  if (id === 'messages_send_allowed') {
    const p1 = participant('p1', 'r1', { parentId: 'r1', role: 'worker', sessionId: 's1', state: 'waiting' });
    const p2 = participant('p2', 'r1', {
      parentId: 'p1',
      role: 'worker',
      name: 'worker',
      sessionId: 's2',
      state: 'waiting',
    });
    const sent: Array<Record<string, unknown>> = [];
    const prompts: Array<Record<string, unknown>> = [];
    const wakes: Array<Record<string, unknown>> = [];
    const service = {
      store: {
        getParticipantByName(_rootId: string, name: string) {
          return name === 'worker' ? p2 : null;
        },
        getParticipantByAddress(address: string) {
          if (address === 'agent:p2') return p2;
          if (address === 'agent:p1') return p1;
          return null;
        },
        getParticipant(targetId: string) {
          if (targetId === 'p1') return p1;
          if (targetId === 'p2') return p2;
          return null;
        },
        countMessagesByRoot() {
          return 0;
        },
      },
      mailbox: {
        async send(input: Record<string, unknown>) {
          sent.push(input);
          return message(`msg_${sent.length}`, {
            kind: input['kind'] as CoordMessage['kind'],
            from: String(input['from']).replace('agent:', ''),
            to: String(input['to']).replace('agent:', ''),
            body: String(input['body']),
          });
        },
      },
      participants: {
        async prompt(targetId: ParticipantId, text: string, opts: Record<string, unknown>) {
          prompts.push({ targetId, text, opts });
        },
      },
      wakeForMessage(wakeMessage: CoordMessage) {
        wakes.push({ id: wakeMessage.id });
      },
    };
    const coordinator = claims('coordinator', { subjectId: 'root', rootId: 'r1', parentId: null });
    const worker = claims('participant', { subjectId: 'p1', rootId: 'r1', parentId: 'r1' });

    const basic = await invoke('messages.send', { to: 'worker', body: 'do it' }, coordinator, service);
    const channelCoord = await invoke(
      'messages.send',
      { to: 'channel:team', body: 'note', rootId: 'r3' },
      coordinator,
      service,
    );
    const channelWorker = await invoke(
      'messages.send',
      { to: 'channel:team', body: 'note 2', rootId: 'r9' },
      worker,
      service,
    );
    const steerChild = await invoke(
      'messages.send',
      { to: 'agent:p2', body: 'steer', onBusy: 'steer' },
      worker,
      service,
    );
    const question = await invoke(
      'messages.send',
      { to: 'agent:p2', kind: 'question', body: 'why?' },
      coordinator,
      service,
    );
    const noWake = await invoke(
      'messages.send',
      { to: 'agent:p2', body: 'quiet', wake: false },
      coordinator,
      service,
    );
    return (
      basic.ok &&
      sent[0]?.['to'] === 'agent:p2' &&
      sent[0]?.['from'] === 'agent:root' &&
      sent[0]?.['rootId'] === 'r1' &&
      sent[0]?.['kind'] === 'instruction' &&
      sent[0]?.['body'] === 'do it' &&
      // The handler no longer wakes: it hands the wake flag and any `steer` request to the
      // messaging service, which tracks delivery and wakes per the policy.
      sent[0]?.['wake'] === true &&
      (sent[0]?.['meta'] as Record<string, unknown> | undefined)?.['onBusy'] === undefined &&
      channelCoord.ok &&
      sent[1]?.['to'] === 'channel:team' &&
      sent[1]?.['rootId'] === 'r3' &&
      sent[1]?.['kind'] === 'notice' &&
      channelWorker.ok &&
      sent[2]?.['rootId'] === 'r1' &&
      sent[2]?.['kind'] === 'notice' &&
      steerChild.ok &&
      sent[3]?.['to'] === 'agent:p2' &&
      (sent[3]?.['meta'] as Record<string, unknown> | undefined)?.['onBusy'] === 'steer' &&
      question.ok &&
      sent[4]?.['kind'] === 'question' &&
      sent[4]?.['wake'] === true &&
      noWake.ok &&
      sent[5]?.['wake'] === false &&
      prompts.length === 0 &&
      wakes.length === 0
    );
  }
  if (id === 'messages_send_rejections') {
    const baseTarget = participant('p2', 'r1', {
      parentId: 'r1',
      role: 'worker',
      sessionId: 's2',
      state: 'waiting',
    });
    let targetOverride: Participant = baseTarget;
    let countResult = 0;
    const countRoots: string[] = [];
    const sent: Array<Record<string, unknown>> = [];
    const service = {
      store: {
        getParticipantByAddress(address: string) {
          return address === 'agent:p2' ? targetOverride : null;
        },
        getParticipant(targetId: string) {
          if (targetId === 'p1') return participant('p1', 'r1', { parentId: 'r1' });
          if (targetId === 'p2') return targetOverride;
          return null;
        },
        countMessagesByRoot(rootId: string) {
          countRoots.push(rootId);
          return countResult;
        },
        getParticipantByName() {
          return null;
        },
      },
      mailbox: {
        async send(input: Record<string, unknown>) {
          sent.push(input);
          return message('msg_ok', { kind: input['kind'] as CoordMessage['kind'] });
        },
      },
      participants: { async prompt() {} },
      wakeForMessage() {},
    };
    const coordinator = claims('coordinator', { subjectId: 'root', rootId: 'r1', parentId: null });
    const worker = claims('participant', {
      subjectId: 'p1',
      rootId: 'r1',
      parentId: 'r1',
      maxMessagesPerRoot: 1,
    });

    const forgeEscalation = await invoke(
      'messages.send',
      { to: 'agent:p2', kind: 'escalation', body: 'x' },
      worker,
      service,
    );
    const forgeReport = await invoke(
      'messages.send',
      { to: 'agent:p2', kind: 'report', body: 'x' },
      worker,
      service,
    );
    const forgeAnswer = await invoke(
      'messages.send',
      { to: 'agent:p2', kind: 'answer', body: 'x' },
      worker,
      service,
    );
    const channelEscalation = await invoke(
      'messages.send',
      { to: 'channel:team', kind: 'escalation', body: 'x' },
      coordinator,
      service,
    );
    const channelInstruction = await invoke(
      'messages.send',
      { to: 'channel:team', kind: 'instruction', body: 'x' },
      coordinator,
      service,
    );
    const missingBody = await invoke('messages.send', { to: 'agent:p2' }, coordinator, service);
    const missingTo = await invoke('messages.send', { body: 'x' }, coordinator, service);

    countResult = 1;
    const capExceeded = await invoke('messages.send', { to: 'agent:p2', body: 'x' }, worker, service);

    targetOverride = { ...baseTarget, state: 'cancelled', sessionId: 's2' };
    const wakeCancelled = await invoke('messages.send', { to: 'agent:p2', body: 'x' }, coordinator, service);
    const noWakeCancelled = await invoke(
      'messages.send',
      { to: 'agent:p2', body: 'x', wake: false },
      coordinator,
      service,
    );

    targetOverride = baseTarget;
    countResult = 0;
    const unauthorizedSteer = await invoke(
      'messages.send',
      { to: 'agent:p2', body: 'x', onBusy: 'steer' },
      worker,
      service,
    );
    const crossRoot = await invoke(
      'messages.send',
      { to: 'agent:p2', body: 'x' },
      claims('participant', { subjectId: 'p1', rootId: 'r2', parentId: 'r2' }),
      service,
    );
    return (
      !forgeEscalation.ok &&
      forgeEscalation.code === 'UNAUTHORISED' &&
      !forgeReport.ok &&
      forgeReport.code === 'UNAUTHORISED' &&
      !forgeAnswer.ok &&
      forgeAnswer.code === 'UNAUTHORISED' &&
      !channelEscalation.ok &&
      channelEscalation.code === 'INVALID_STATE' &&
      channelInstruction.ok &&
      sent[0]?.['kind'] === 'instruction' &&
      !missingBody.ok &&
      missingBody.code === 'INVALID_STATE' &&
      !missingTo.ok &&
      missingTo.code === 'INVALID_STATE' &&
      !capExceeded.ok &&
      capExceeded.code === 'CAP_EXCEEDED' &&
      countRoots[0] === 'r1' &&
      !wakeCancelled.ok &&
      wakeCancelled.code === 'INVALID_STATE' &&
      noWakeCancelled.ok &&
      !unauthorizedSteer.ok &&
      unauthorizedSteer.code === 'UNAUTHORISED' &&
      !crossRoot.ok &&
      crossRoot.code === 'UNAUTHORISED'
    );
  }
  if (id === 'messages_reply_guards') {
    const questions: Record<string, CoordMessage> = {};
    const replies: Array<Record<string, unknown>> = [];
    const p1 = participant('p1', 'r1', { parentId: 'r1', role: 'worker' });
    const rootP = participant('root', 'r1', { parentId: null, role: 'coordinator' });
    let threadMatches = 0;
    const service = {
      store: {
        getMessage(id: string) {
          return questions[id] ?? null;
        },
        getParticipantByAddress(address: string) {
          if (address === 'agent:p1') return p1;
          if (address === 'agent:root') return rootP;
          return null;
        },
        getParticipant(id: string) {
          if (id === 'p1') return p1;
          if (id === 'root') return rootP;
          return null;
        },
        listMessages() {
          threadMatches += 1;
          return threadMatches === 1 ? [message('thread_m', {})] : [];
        },
        listParticipants() {
          return [];
        },
        getParticipantByName() {
          return null;
        },
      },
      mailbox: {
        async reply(id: string, input: Record<string, unknown>) {
          replies.push({ id, ...input });
          return { ...(questions[id] ?? message(id)), answer: String(input['answer']) };
        },
      },
      attention: undefined,
    };
    const coordinator = claims('coordinator', { subjectId: 'root', rootId: 'r1', parentId: null });
    const worker = claims('participant', { subjectId: 'p1', rootId: 'r1', parentId: 'r1' });

    const missingId = await invoke('messages.reply', { answer: 'x' }, coordinator, service);
    const missingAnswer = await invoke('messages.reply', { messageId: 'q1' }, coordinator, service);
    const blankAnswer = await invoke(
      'messages.reply',
      { messageId: 'q1', answer: '   ' },
      coordinator,
      service,
    );
    const notFound = await invoke(
      'messages.reply',
      { messageId: 'ghost', answer: 'x' },
      coordinator,
      service,
    );

    questions['q1'] = message('q1', {
      kind: 'question',
      from: 'root',
      to: 'root',
      meta: { optionIds: ['a', 'b'] },
    });
    const badOption = await invoke('messages.reply', { messageId: 'q1', option: 'c' }, coordinator, service);
    const optionReply = await invoke(
      'messages.reply',
      { messageId: 'q1', option: 'a' },
      coordinator,
      service,
    );
    const answerReply = await invoke(
      'messages.reply',
      { messageId: 'q1', answer: 'yes', detail: 'why' },
      coordinator,
      service,
    );

    questions['q_self'] = message('q_self', { kind: 'question', from: 'root', to: 'p1' });
    const selfQuestion = await invoke(
      'messages.reply',
      { messageId: 'q_self', answer: 'ok' },
      worker,
      service,
    );

    questions['q_other'] = message('q_other', { kind: 'question', from: 'root', to: 'root' });
    const unauthorized = await invoke(
      'messages.reply',
      { messageId: 'q_other', answer: 'ok' },
      worker,
      service,
    );

    questions['q_thread'] = message('q_thread', {
      kind: 'question',
      from: 'root',
      to: 'root',
      threadId: 't1',
      rootId: 'r1',
    });
    threadMatches = 0;
    const threadReply = await invoke(
      'messages.reply',
      { messageId: 'q_thread', answer: 'thread' },
      worker,
      service,
    );

    questions['q_esc_self'] = message('q_esc_self', {
      kind: 'escalation',
      from: 'p1',
      to: 'p1',
      meta: { delegatedAllowed: true },
    });
    const selfEscalation = await invoke(
      'messages.reply',
      { messageId: 'q_esc_self', answer: 'ok' },
      worker,
      service,
    );

    questions['q_esc_deleg'] = message('q_esc_deleg', {
      kind: 'escalation',
      from: 'root',
      to: 'p1',
      meta: { delegatedAllowed: false },
    });
    const delegatedEscalation = await invoke(
      'messages.reply',
      { messageId: 'q_esc_deleg', answer: 'ok' },
      worker,
      service,
    );
    return (
      !missingId.ok &&
      missingId.code === 'INVALID_STATE' &&
      !missingAnswer.ok &&
      missingAnswer.code === 'INVALID_STATE' &&
      !blankAnswer.ok &&
      blankAnswer.code === 'INVALID_STATE' &&
      !notFound.ok &&
      notFound.code === 'MESSAGE_NOT_FOUND' &&
      !badOption.ok &&
      badOption.code === 'INVALID_STATE' &&
      optionReply.ok &&
      replies[0]?.['id'] === 'q1' &&
      replies[0]?.['answer'] === 'a' &&
      answerReply.ok &&
      replies[1]?.['answer'] === 'yes' &&
      replies[1]?.['detail'] === 'why' &&
      replies[1]?.['from'] === 'agent:root' &&
      selfQuestion.ok &&
      replies[2]?.['from'] === 'agent:p1' &&
      !unauthorized.ok &&
      unauthorized.code === 'UNAUTHORISED' &&
      threadReply.ok &&
      replies[3]?.['answer'] === 'thread' &&
      !selfEscalation.ok &&
      selfEscalation.code === 'UNAUTHORISED' &&
      !delegatedEscalation.ok &&
      delegatedEscalation.code === 'UNAUTHORISED'
    );
  }
  if (id === 'messages_reply_attention') {
    const questions: Record<string, CoordMessage> = {};
    const resolutions: Array<Record<string, unknown>> = [];
    let resolved = false;
    const service = {
      store: {
        getMessage(id: string) {
          if (id === 'esc_sel') {
            return resolved
              ? { ...(questions[id] as CoordMessage), status: 'answered' as const }
              : (questions[id] ?? null);
          }
          return questions[id] ?? null;
        },
        getParticipantByAddress(address: string) {
          if (address === 'agent:p1') return participant('p1', 'r1', { parentId: 'r1' });
          if (address === 'agent:p2') return participant('p2', 'r1', { parentId: 'p1' });
          return null;
        },
        getParticipant(id: string) {
          if (id === 'p1') return participant('p1', 'r1', { parentId: 'r1' });
          if (id === 'p2') return participant('p2', 'r1', { parentId: 'p1' });
          return null;
        },
        listMessages() {
          return [];
        },
      },
      mailbox: {
        async reply() {
          throw new Error('mailbox.reply should not run for attention escalations');
        },
      },
      attention: {
        async resolve(id: string, outcome: Record<string, unknown>) {
          resolutions.push({ id, outcome });
          resolved = true;
        },
      },
    };
    const worker = claims('participant', { subjectId: 'p1', rootId: 'r1', parentId: 'r1' });
    const coordinator = claims('coordinator', { subjectId: 'root', rootId: 'r1', parentId: null });
    questions['esc_sel'] = message('esc_sel', {
      kind: 'escalation',
      from: 'p2',
      to: 'p1',
      meta: { attentionKind: 'permission', delegatedAllowed: true, optionIds: ['allow', 'deny'] },
    });
    const selected = await invoke(
      'messages.reply',
      { messageId: 'esc_sel', option: 'allow' },
      worker,
      service,
    );
    const selectedResult = selected.result as CoordMessage | undefined;
    questions['esc_ans'] = message('esc_ans', {
      kind: 'escalation',
      from: 'p2',
      to: 'p1',
      meta: { attentionKind: 'question', delegatedAllowed: true },
    });
    const answers = await invoke('messages.reply', { messageId: 'esc_ans', answer: 'yes' }, worker, service);
    questions['esc_auto'] = message('esc_auto', {
      kind: 'escalation',
      from: 'root',
      to: 'p1',
      meta: { attentionKind: 'permission', delegatedAllowed: true },
    });
    const coordinatorAuto = await invoke(
      'messages.reply',
      { messageId: 'esc_auto', answer: 'allow' },
      coordinator,
      service,
    );
    return (
      selected.ok &&
      selectedResult?.status === 'answered' &&
      resolutions[0]?.['id'] === 'esc_sel' &&
      (resolutions[0]?.['outcome'] as Record<string, unknown> | undefined)?.['type'] === 'selected' &&
      (resolutions[0]?.['outcome'] as Record<string, unknown> | undefined)?.['optionId'] === 'allow' &&
      answers.ok &&
      resolutions[1]?.['id'] === 'esc_ans' &&
      (resolutions[1]?.['outcome'] as Record<string, unknown> | undefined)?.['type'] === 'answers' &&
      (resolutions[1]?.['outcome'] as Record<string, unknown> | undefined)?.['values'] !== undefined &&
      coordinatorAuto.ok &&
      resolutions[2]?.['id'] === 'esc_auto' &&
      (resolutions[2]?.['outcome'] as Record<string, unknown> | undefined)?.['type'] === 'selected' &&
      (resolutions[2]?.['outcome'] as Record<string, unknown> | undefined)?.['optionId'] === 'allow'
    );
  }
  if (id === 'state_and_status') {
    const stateGets: Array<Record<string, unknown>> = [];
    const statePuts: Array<Record<string, unknown>> = [];
    const stateLists: Array<Record<string, unknown>> = [];
    const stateDeletes: Array<Record<string, unknown>> = [];
    const participantLists: Array<Record<string, unknown>> = [];
    const messageLists: Array<Record<string, unknown>> = [];
    const statusEntries = [participant('p1', 'r1')];
    const pending = [message('q1', { kind: 'question' })];
    const service = {
      state: {
        async get(rootId: ParticipantId, key: string) {
          stateGets.push({ rootId, key });
          return key === 'present' ? { key, value: 1 } : null;
        },
        async put(rootId: ParticipantId, key: string, value: unknown, opts: Record<string, unknown>) {
          statePuts.push({ rootId, key, value, opts });
          return { key, version: 1 };
        },
        async list(rootId: ParticipantId, opts: Record<string, unknown>) {
          stateLists.push({ rootId, opts });
          return [];
        },
        async delete(rootId: ParticipantId, key: string, opts: Record<string, unknown>) {
          stateDeletes.push({ rootId, key, opts });
          return key !== 'missing';
        },
      },
      store: {
        // The coordinator opened every run here except r8, which another chat opened.
        getRun(id: string) {
          return { id, originSessionId: null, creatorSessionId: id === 'r8' ? 'ses_other' : 'ses_root' };
        },
        getParticipant() {
          return { sessionId: 'ses_root' };
        },
        listParticipants(filter?: Record<string, unknown>) {
          // Unfiltered is the seat lookup of the access check, not a status read.
          if (filter === undefined) return [];
          participantLists.push(filter);
          return statusEntries;
        },
        listMessages(filter: Record<string, unknown>) {
          messageLists.push(filter);
          return pending;
        },
        headSeq() {
          return 17;
        },
      },
    };
    const coordinator = claims('coordinator', { subjectId: 'root', rootId: 'r1', parentId: null });
    const worker = claims('participant', { subjectId: 'p1', rootId: 'r1', parentId: 'r1' });
    const missingKey = await invoke('state.get', {}, coordinator, service);
    const getWorker = await invoke('state.get', { key: 'present', rootId: 'r9' }, worker, service);
    const putCoord = await invoke(
      'state.put',
      { key: 'k2', value: { a: 1 }, expectedVersion: 2, rootId: 'r7' },
      coordinator,
      service,
    );
    const putWorker = await invoke('state.put', { key: 'k3', value: 7 }, worker, service);
    const list = await invoke('state.list', { prefix: 'wf:', limit: 5 }, worker, service);
    const remove = await invoke('state.delete', { key: 'present', expectedVersion: 1 }, worker, service);
    const removeMissing = await invoke('state.delete', { key: 'missing' }, worker, service);
    const statusCoord = await invoke(
      'coord.status',
      { rootId: 'r2', role: 'worker', state: 'running' },
      coordinator,
      service,
    );
    const statusWorker = await invoke('coord.status', { rootId: 'r9' }, worker, service);
    const statusForeign = await invoke('coord.status', { rootId: 'r8' }, coordinator, service);
    const stateForeign = await invoke('state.get', { key: 'present', rootId: 'r8' }, coordinator, service);
    const statusCoordResult = statusCoord.result as {
      headSeq: number;
      participants: unknown[];
      pendingQuestions: unknown[];
    };
    return (
      !statusForeign.ok &&
      statusForeign.code === 'UNAUTHORISED' &&
      !stateForeign.ok &&
      stateForeign.code === 'UNAUTHORISED' &&
      participantLists.length === 2 &&
      stateGets.length === 1 &&
      !missingKey.ok &&
      missingKey.code === 'INVALID_STATE' &&
      getWorker.ok &&
      stateGets[0]?.['rootId'] === 'r1' &&
      putCoord.ok &&
      statePuts[0]?.['rootId'] === 'r7' &&
      statePuts[0]?.['key'] === 'k2' &&
      (statePuts[0]?.['value'] as Record<string, unknown> | undefined)?.['a'] === 1 &&
      (statePuts[0]?.['opts'] as Record<string, unknown> | undefined)?.['expectedVersion'] === 2 &&
      (statePuts[0]?.['opts'] as Record<string, unknown> | undefined)?.['updatedBy'] === 'agent:root' &&
      putWorker.ok &&
      statePuts[1]?.['rootId'] === 'r1' &&
      !('expectedVersion' in ((statePuts[1]?.['opts'] as Record<string, unknown>) ?? {})) &&
      list.ok &&
      (stateLists[0]?.['opts'] as Record<string, unknown> | undefined)?.['prefix'] === 'wf:' &&
      (stateLists[0]?.['opts'] as Record<string, unknown> | undefined)?.['limit'] === 5 &&
      remove.ok &&
      (remove.result as Record<string, unknown>)['deleted'] === true &&
      removeMissing.ok &&
      (removeMissing.result as Record<string, unknown>)['deleted'] === false &&
      stateDeletes[0]?.['rootId'] === 'r1' &&
      (stateDeletes[0]?.['opts'] as Record<string, unknown> | undefined)?.['expectedVersion'] === 1 &&
      statusCoord.ok &&
      participantLists[0]?.['rootId'] === 'r2' &&
      participantLists[0]?.['role'] === 'worker' &&
      participantLists[0]?.['state'] === 'running' &&
      messageLists[0]?.['rootId'] === 'r2' &&
      JSON.stringify(messageLists[0]?.['status']) === JSON.stringify(['pending', 'delivered']) &&
      JSON.stringify(messageLists[0]?.['kind']) === JSON.stringify(['question', 'escalation']) &&
      statusCoordResult.headSeq === 17 &&
      statusCoordResult.participants.length === 1 &&
      statusCoordResult.pendingQuestions.length === 1 &&
      statusWorker.ok &&
      participantLists[1]?.['rootId'] === 'r1' &&
      messageLists[1]?.['rootId'] === 'r1' &&
      !('role' in (participantLists[1] ?? {}))
    );
  }
  if (id === 'workspace_diff_integrate') {
    const lease: WorkspaceLease = {
      id: 'w1' as WorkspaceLease['id'],
      participantId: pid('p2'),
      rootCwd: '/work',
      worktreePath: '/work/.wt/p2',
      branch: 'b',
      baseCommit: 'c',
      createdAt: 1,
      integratedAt: null,
    };
    const leaseTarget = participant('p2', 'r1', { parentId: 'p1' });
    let targetLease: WorkspaceLease | null = lease;
    const authorized: Array<Record<string, unknown>> = [];
    const diffs: Array<Record<string, unknown>> = [];
    const integrates: Array<Record<string, unknown>> = [];
    const resolvedIds: string[] = [];
    let workspacePort: Record<string, unknown> | undefined = {
      async diff(targetLeaseArg: WorkspaceLease, opts: Record<string, unknown>) {
        diffs.push({ lease: targetLeaseArg, opts });
        return { stat: '1 file changed', patch: 'diff', untracked: [] };
      },
    };
    const service = {
      participants: {
        async resolve(nameOrId: string) {
          resolvedIds.push(nameOrId);
          return nameOrId === 'p2' ? { ...leaseTarget, workspace: targetLease ?? undefined } : null;
        },
      },
      store: {
        getParticipant(id: string) {
          if (id === 'p1') {
            return participant('p1', 'r1', { parentId: 'r1', inspectParticipantIds: ['p2'] });
          }
          return null;
        },
        getWorkspaceByParticipant() {
          return targetLease;
        },
      },
      authority: {
        authorize(_claims: LeaseClaims, action: Record<string, unknown>) {
          authorized.push(action);
        },
      },
      get workspace() {
        return workspacePort;
      },
      async integrateWorkspace(targetId: ParticipantId, opts: Record<string, unknown>) {
        integrates.push({ targetId, opts });
        return { status: 'integrated', ...opts };
      },
    };
    const coordinator = claims('coordinator', { subjectId: 'root', rootId: 'r1', parentId: null });
    const worker = claims('participant', { subjectId: 'p1', rootId: 'r1', parentId: 'r1' });

    workspacePort = undefined;
    const diffNoPort = await invoke('workspace.diff', { participantId: 'p2' }, coordinator, service);
    workspacePort = {
      async diff(targetLeaseArg: WorkspaceLease, opts: Record<string, unknown>) {
        diffs.push({ lease: targetLeaseArg, opts });
        return { stat: '1 file changed', patch: 'diff', untracked: [] };
      },
    };
    targetLease = null;
    const diffNoLease = await invoke('workspace.diff', { participantId: 'p2' }, coordinator, service);
    targetLease = lease;
    const diffCoord = await invoke(
      'workspace.diff',
      { participantId: 'p2', stat: true },
      coordinator,
      service,
    );
    const diffWorkerGranted = await invoke('workspace.diff', { participantId: 'p2' }, worker, service);
    const missingTarget = await invoke('workspace.diff', {}, coordinator, service);
    const missingParticipant = await invoke(
      'workspace.diff',
      { participantId: 'ghost' },
      coordinator,
      service,
    );
    const authorizedAfterDiffs = authorized.length;

    const badStrategy = await invoke(
      'workspace.integrate',
      { participantId: 'p2', strategy: 'rebase' },
      coordinator,
      service,
    );
    const noStrategy = await invoke('workspace.integrate', { participantId: 'p2' }, coordinator, service);
    const integrateCoord = await invoke(
      'workspace.integrate',
      { participantId: 'p2', strategy: 'patch', keepConflict: true, dryRun: false },
      coordinator,
      service,
    );
    const integrateWorker = await invoke(
      'workspace.integrate',
      { participantId: 'p2', strategy: 'merge', keepWorktree: true },
      worker,
      service,
    );
    return (
      !diffNoPort.ok &&
      diffNoPort.code === 'WORKTREE_UNAVAILABLE' &&
      !diffNoLease.ok &&
      diffNoLease.code === 'WORKTREE_UNAVAILABLE' &&
      diffCoord.ok &&
      authorizedAfterDiffs === 0 &&
      diffs[0]?.['lease'] === lease &&
      (diffs[0]?.['opts'] as Record<string, unknown> | undefined)?.['stat'] === true &&
      diffWorkerGranted.ok &&
      !missingTarget.ok &&
      missingTarget.code === 'INVALID_STATE' &&
      !missingParticipant.ok &&
      missingParticipant.code === 'PARTICIPANT_NOT_FOUND' &&
      !badStrategy.ok &&
      badStrategy.code === 'INVALID_STATE' &&
      !noStrategy.ok &&
      noStrategy.code === 'INVALID_STATE' &&
      integrateCoord.ok &&
      integrates[0]?.['targetId'] === 'p2' &&
      (integrates[0]?.['opts'] as Record<string, unknown> | undefined)?.['strategy'] === 'patch' &&
      (integrates[0]?.['opts'] as Record<string, unknown> | undefined)?.['keepConflict'] === true &&
      (integrates[0]?.['opts'] as Record<string, unknown> | undefined)?.['dryRun'] === false &&
      !('keepWorktree' in ((integrates[0]?.['opts'] as Record<string, unknown>) ?? {})) &&
      integrateWorker.ok &&
      authorized.length === 1 &&
      authorized[0]?.['scope'] === 'workspace-integrate' &&
      (integrates[1]?.['opts'] as Record<string, unknown> | undefined)?.['keepWorktree'] === true
    );
  }
  return false;
};

export const checkDispatchCase = async (id: CaseId) => {
  caseId = id;
  caseHolds = await evaluate(id);
};

export const dispatchCasesHold = () => caseId === 'none' || caseHolds;

export const participantMethodRegistryIsExact = () => {
  const actualKeys = Object.keys(COORD_PARTICIPANT_METHODS);
  const expectedKeys = Object.keys(expectedScopes);
  if (actualKeys.length !== expectedKeys.length) return false;
  for (const key of expectedKeys) {
    const def = COORD_PARTICIPANT_METHODS[key];
    if (def === undefined) return false;
    if (def.scope !== expectedScopes[key]) return false;
  }
  return true;
};
