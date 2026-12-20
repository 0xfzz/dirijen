import type { CoordParticipantDto } from '@dirijen/web-sdk/client';
import {
  buildView,
  compareViews,
  crewHasSubagents,
  deriveBudgetCue,
  deriveChannelPulses,
  deriveDependencyEdges,
  derivePhaseLabel,
  deriveRunLabel,
  deriveTransfers,
  messageLikes,
  summarize,
} from './model-core.ts';
import {
  ARC_WINDOW_MS,
  type BuildCrewModelInput,
  type CrewLifecycleState,
  type CrewModel,
  type CrewParticipantView,
  type CrewSettledDisposition,
  type CrewSettledPreference,
  lifecycleStateLabel,
  SETTLE_CLEAR_MS,
  SETTLE_FOLD_MS,
  sanitizeCrewText,
  TERMINAL_PARTICIPANT_STATES,
} from './model-format.ts';

export * from './model-core.ts';
export * from './model-format.ts';

export function buildCrewModel(input: BuildCrewModelInput): CrewModel {
  const now = input.now ?? Date.now();
  const selfParticipant = input.selfParticipant ?? null;
  const run = input.run ?? null;
  const stateEntries = input.stateEntries ?? [];
  const hasCrew = crewHasSubagents(input.participants, selfParticipant);
  if (!hasCrew) {
    return {
      hasCrew: false,
      views: [],
      byId: new Map(),
      summary: {
        total: 0,
        working: 0,
        done: 0,
        needsYou: 0,
        active: 0,
        label: '',
        pillLabel: '',
      },
      arcs: [],
      transferHistory: [],
      settled: false,
      latestAt: 0,
      run,
      stateCount: stateEntries.length,
      runLabel: deriveRunLabel(run),
      phaseLabel: null,
      budgetCue: null,
      dependencyEdges: [],
      channelPulses: [],
    };
  }
  const likes = messageLikes(input.messages, input.events);
  const participantsById = new Map(input.participants.map((entry) => [entry.id, entry]));
  const participantsByAddress = new Map(input.participants.map((entry) => [entry.address, entry]));
  const built = input.participants.map((participant) =>
    buildView(
      participant,
      participantsById,
      participantsByAddress,
      input.messages,
      likes,
      input.events,
      stateEntries,
      selfParticipant,
      now,
    ),
  );
  const views = [...built].sort(compareViews);
  const byId = new Map(views.map((view) => [view.id, view]));
  const transfers = deriveTransfers(input.participants, input.messages, input.events);
  const recentArcs = transfers
    .filter((arc) => now - arc.at >= -5_000 && now - arc.at <= ARC_WINDOW_MS)
    .filter((arc) => byId.has(arc.fromId) && byId.has(arc.toId))
    .slice(-4);
  const workerViews = views.filter((view) => !view.isCoordinator);
  const workersSettled =
    workerViews.length > 0 &&
    workerViews.every((view) => view.state === 'completed' || view.state === 'failed');
  const settled =
    workersSettled &&
    views.every((view) => view.state !== 'needs-you' && !(view.isCoordinator && view.state === 'failed'));
  const latestAt = views.reduce((max, view) => Math.max(max, view.participant.updatedAt), 0);
  const dependencyEdges = deriveDependencyEdges(input.participants);
  const channelPulses = deriveChannelPulses(input.participants, input.messages, input.events, now);
  return {
    hasCrew: true,
    views,
    byId,
    summary: summarize(views),
    arcs: recentArcs,
    transferHistory: transfers.slice(-24),
    settled,
    latestAt,
    run,
    stateCount: stateEntries.length,
    runLabel: deriveRunLabel(run),
    phaseLabel: derivePhaseLabel(input.events),
    budgetCue: deriveBudgetCue(run, input.participants, input.caps ?? selfParticipant?.caps, settled, now),
    dependencyEdges,
    channelPulses,
  };
}

export function splitCrewOverflow(
  views: readonly CrewParticipantView[],
  limit: number,
): { readonly visible: readonly CrewParticipantView[]; readonly overflow: readonly CrewParticipantView[] } {
  if (limit <= 0) return { visible: [], overflow: views };
  const coordinator = views.find((view) => view.isCoordinator);
  if (coordinator === undefined) {
    return {
      visible: views.slice(0, limit),
      overflow: views.slice(limit),
    };
  }
  const others = views.filter((view) => view.id !== coordinator.id);
  const visible = [coordinator, ...others.slice(0, Math.max(0, limit - 1))];
  const visibleIds = new Set(visible.map((view) => view.id));
  return {
    visible,
    overflow: views.filter((view) => !visibleIds.has(view.id)),
  };
}

export function settledDisposition(
  participant: CoordParticipantDto,
  preference: CrewSettledPreference,
  now: number,
): CrewSettledDisposition {
  if (preference === 'dim' || !TERMINAL_PARTICIPANT_STATES.has(participant.state)) return 'visible';
  const settledAt = Math.max(participant.updatedAt, participant.createdAt);
  const age = now - settledAt;
  if (preference === 'fold' && age >= SETTLE_FOLD_MS) return 'fold';
  if (preference === 'hide' && age >= SETTLE_CLEAR_MS) return 'hide';
  return 'visible';
}

export function filterSettledViews(
  views: readonly CrewParticipantView[],
  preference: CrewSettledPreference,
  now: number,
): {
  readonly visible: readonly CrewParticipantView[];
  readonly folded: readonly CrewParticipantView[];
  readonly hidden: readonly CrewParticipantView[];
} {
  const visible: CrewParticipantView[] = [];
  const folded: CrewParticipantView[] = [];
  const hidden: CrewParticipantView[] = [];
  for (const view of views) {
    const disposition = settledDisposition(view.participant, preference, now);
    if (disposition === 'fold') folded.push(view);
    else if (disposition === 'hide') hidden.push(view);
    else visible.push(view);
  }
  return { visible, folded, hidden };
}

export interface CrewStoryWorker {
  readonly id: string;
  readonly avatarId: string;
  readonly name: string;
  readonly roleLabel: string;
  readonly state: CrewLifecycleState;
  readonly stateLabel: string;
  readonly elapsedLabel: string;
  readonly needsYou: boolean;
  readonly prompt: string | undefined;
  readonly sessionId: string | null;
}

export interface CrewStoryModel {
  readonly leadId: string;
  readonly leadAvatarId: string;
  readonly leadName: string;
  readonly title: string;
  readonly meta: string | null;
  readonly workers: readonly CrewStoryWorker[];
  readonly workingCount: number;
  readonly doneCount: number;
  readonly needsCount: number;
  readonly latestAt: number;
}

export interface BuildCrewStoryInput extends BuildCrewModelInput {
  readonly wakeup?:
    | {
        readonly kind: 'ask' | 'lifecycle';
        readonly events: readonly {
          readonly kind?: string | undefined;
          readonly messageId?: string | undefined;
          readonly from?: string | undefined;
          readonly text: string;
        }[];
      }
    | undefined;
  readonly at?: number | undefined;
}

function storyWorkerFromWakeup(
  event: { readonly from?: string | undefined; readonly text: string; readonly kind?: string | undefined },
  index: number,
  eventCount: number,
  wakeupKind: 'ask' | 'lifecycle',
  model: CrewModel,
): CrewStoryWorker {
  const cleaned = sanitizeCrewText(
    event.text.replace(
      /^(?:question|escalation|report|answer|instruction|lifecycle|event)\s+\S+\s+from\s+\S+:\s*/i,
      '',
    ),
  );
  const fromText = sanitizeCrewText(event.from ?? undefined, 48);
  const matched =
    event.from !== undefined
      ? model.views.find(
          (view) =>
            view.participant.address === event.from ||
            view.id === event.from ||
            view.name === event.from ||
            view.role === event.from ||
            view.roleLabel.toLowerCase() === event.from?.toLowerCase(),
        )
      : undefined;
  const eventKind = event.kind?.toLowerCase();
  const textForState = event.text.toLowerCase();
  const explicitNotAsk = eventKind === 'report' || eventKind === 'lifecycle' || eventKind === 'notice';
  const needsYou = wakeupKind === 'ask' && !explicitNotAsk;
  const failed =
    !needsYou && (eventKind === 'failed' || /\b(failed|error|stopped|blocked)\b/.test(textForState));
  const completed =
    !needsYou &&
    !failed &&
    (eventKind === 'report' ||
      eventKind === 'settled' ||
      /\b(completed|settled|succeeded|finished|done)\b/.test(textForState));
  const state: CrewLifecycleState = needsYou
    ? 'needs-you'
    : failed
      ? 'failed'
      : completed
        ? 'completed'
        : 'reporting';
  const stateLabel = needsYou
    ? eventKind === 'question' || /\bquestion\b/.test(textForState)
      ? 'Needs reply'
      : 'Needs approval'
    : lifecycleStateLabel(state);
  return {
    id: matched?.id ?? event.from ?? `wakeup-${index}`,
    avatarId: matched?.avatarId ?? event.from ?? 'agent',
    name: matched?.name ?? fromText ?? (eventCount === 1 ? 'Agent' : `Agent ${index + 1}`),
    roleLabel: matched?.roleLabel ?? 'Agent',
    state,
    stateLabel,
    elapsedLabel: '',
    needsYou,
    prompt: cleaned,
    sessionId: matched?.participant.sessionId ?? null,
  };
}

export function buildCrewStory(input: BuildCrewStoryInput): CrewStoryModel | null {
  const now = input.now ?? Date.now();
  const model = buildCrewModel({ ...input, now });
  if (input.wakeup !== undefined) {
    const events = input.wakeup.events;
    const workers: CrewStoryWorker[] = events.map((event, index) =>
      storyWorkerFromWakeup(event, index, events.length, input.wakeup?.kind ?? 'lifecycle', model),
    );
    const needsCount = workers.filter((worker) => worker.needsYou).length;
    const doneCount = workers.filter((worker) => worker.state === 'completed').length;
    const workingCount = workers.filter(
      (worker) =>
        !worker.needsYou &&
        (worker.state === 'reporting' ||
          worker.state === 'working' ||
          worker.state === 'delegating' ||
          worker.state === 'spawning'),
    ).length;
    const effectiveNeeds = input.wakeup.kind === 'ask' && workers.length === 0 ? 1 : needsCount;
    const lead =
      model.views.find((view) => view.isCoordinator) ??
      model.views.find((view) => view.id === input.selfParticipant?.id) ??
      null;
    const hasQuestionAsk = model.views.some((view) => view.pendingAsk?.message.kind === 'question');
    const needsLabel = (count: number): string =>
      count === 1
        ? hasQuestionAsk
          ? 'An agent has a question'
          : 'An agent needs approval'
        : hasQuestionAsk
          ? `${count} agents need your input`
          : `${count} agents need approval`;
    const title =
      effectiveNeeds > 0
        ? needsLabel(effectiveNeeds)
        : doneCount > 0
          ? `${doneCount} agent${doneCount === 1 ? '' : 's'} finished`
          : workingCount > 0
            ? `${workingCount} agent${workingCount === 1 ? '' : 's'} on it`
            : 'Agents shared an update';
    return {
      leadId: lead?.id ?? 'coordinator',
      leadAvatarId: lead?.avatarId ?? 'coordinator',
      leadName: lead?.name ?? 'Coordinator',
      title,
      meta: null,
      workers,
      workingCount,
      doneCount,
      needsCount: effectiveNeeds,
      latestAt: input.at ?? now,
    };
  }
  if (model.hasCrew && model.views.length > 0) {
    const lead =
      model.views.find((view) => view.id === input.selfParticipant?.id) ??
      model.views.find((view) => view.isCoordinator) ??
      model.views[0];
    if (lead === undefined) return null;
    const workers = model.views.filter((view) => view.id !== lead.id);
    const workingCount = model.summary.working;
    const doneCount = model.summary.done;
    const needsCount = model.summary.needsYou;
    const channelSpeakers = new Set(model.channelPulses.map((pulse) => pulse.speakerId));
    const hasQuestionAsk = workers.some((view) => view.pendingAsk?.message.kind === 'question');
    const baseTitle =
      needsCount > 0
        ? needsCount === 1
          ? hasQuestionAsk
            ? 'An agent has a question'
            : 'An agent needs approval'
          : hasQuestionAsk
            ? `${needsCount} agents need your input`
            : `${needsCount} agents need approval`
        : model.settled
          ? `Run finished · ${workers.length} agent${workers.length === 1 ? '' : 's'}`
          : channelSpeakers.size >= 2 && workingCount > 0
            ? `${channelSpeakers.size} agents compared notes`
            : `${lead.name} started ${workers.length} agent${workers.length === 1 ? '' : 's'}`;
    const titlePrefix = [model.runLabel, model.phaseLabel].filter(Boolean).join(' · ');
    const meta =
      titlePrefix !== '' &&
      needsCount === 0 &&
      !model.settled &&
      !(channelSpeakers.size >= 2 && workingCount > 0)
        ? titlePrefix
        : null;
    return {
      leadId: lead.id,
      leadAvatarId: lead.avatarId,
      leadName: lead.name,
      title: baseTitle,
      meta,
      workers: workers.map((view) => ({
        id: view.id,
        avatarId: view.avatarId,
        name: view.name,
        roleLabel: view.roleLabel,
        state: view.state,
        stateLabel: view.stateLabel,
        elapsedLabel: view.elapsedLabel,
        needsYou: view.state === 'needs-you',
        prompt: view.pendingAsk?.prompt ?? (view.state === 'needs-you' ? view.intent : undefined),
        sessionId: view.participant.sessionId,
      })),
      workingCount,
      doneCount,
      needsCount,
      latestAt: Math.max(model.latestAt, input.at ?? 0),
    };
  }
  return null;
}
