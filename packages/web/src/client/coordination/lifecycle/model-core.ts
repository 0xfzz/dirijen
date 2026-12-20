/**
 * Pure living-crew projection: turns coordination participants, messages, and
 * journal events into human-readable lifecycle agents, handoff arcs, and story
 * strips. Every string that reaches the stage is sanitized
 * so sequence ids, raw JSON, addresses, and commands never leak into the UI.
 */

import { channelSlug, isChannelAddress } from '@dirijen/web-sdk';
import type {
  CoordCapsDto,
  CoordJournalEventDto,
  CoordMessageDto,
  CoordParticipantDto,
  CoordRunDto,
  CoordStateEntryDto,
} from '@dirijen/web-sdk/client';
import { capitalize } from '@dirijen/web-sdk/ui/format';
import { participantAvatarId } from '../participant-avatar-id.ts';

import {
  ARC_WINDOW_MS,
  type CrewBudgetCue,
  type CrewChannelPulse,
  type CrewDependencyEdge,
  type CrewHandoffArc,
  type CrewHandoffKind,
  type CrewLifecycleState,
  type CrewParticipantView,
  type CrewPendingAsk,
  type CrewSummary,
  crewBubble,
  crewStateLabel,
  formatCrewElapsed,
  humanizeCrewRole,
  lifecyclePriority,
  lifecycleTone,
  SPAWN_WINDOW_MS,
  sanitizeCrewText,
  TERMINAL_PARTICIPANT_STATES,
  TRANSIENT_WINDOW_MS,
} from './model-format.ts';

export function resolveParticipant(
  ref: string | null | undefined,
  byId: ReadonlyMap<string, CoordParticipantDto>,
  byAddress: ReadonlyMap<string, CoordParticipantDto>,
): CoordParticipantDto | undefined {
  const key = ref?.trim();
  if (key === undefined || key === '') return undefined;
  return (
    byId.get(key) ??
    byAddress.get(key) ??
    (key.startsWith('agent:') ? byId.get(key.slice('agent:'.length)) : undefined)
  );
}

export function pendingAskFor(
  participant: CoordParticipantDto,
  messages: readonly CoordMessageDto[],
  byAddress: ReadonlyMap<string, CoordParticipantDto>,
): CrewPendingAsk | undefined {
  const own = messages
    .filter((message) => {
      if (message.kind !== 'question' && message.kind !== 'escalation') return false;
      if (message.status !== 'pending' && message.status !== 'delivered') return false;
      if (message.from === participant.address) return true;
      const from = byAddress.get(message.from);
      return from?.id === participant.id;
    })
    .sort((a, b) => a.createdAt - b.createdAt);
  const message = own[0];
  if (message === undefined) return undefined;
  return {
    message,
    prompt:
      sanitizeCrewText(message.body) ??
      (message.kind === 'escalation' ? 'Wants your approval to continue.' : 'Has a quick question for you.'),
  };
}

export interface MessageLike {
  readonly id: string;
  readonly kind: string;
  readonly from: string;
  readonly to: string;
  readonly at: number;
  readonly body: string;
}

export function messageLikes(
  messages: readonly CoordMessageDto[],
  events: readonly CoordJournalEventDto[],
): MessageLike[] {
  const out: MessageLike[] = [];
  const seen = new Set<string>();
  for (const message of messages) {
    seen.add(message.id);
    out.push({
      id: message.id,
      kind: message.kind,
      from: message.from,
      to: message.to,
      at: message.createdAt,
      body: message.body,
    });
  }
  for (const event of events) {
    if (event.type !== 'message.sent') continue;
    const messageId = typeof event.data['messageId'] === 'string' ? event.data['messageId'] : undefined;
    if (messageId !== undefined && seen.has(messageId)) continue;
    const from = typeof event.data['from'] === 'string' ? event.data['from'] : '';
    const to = typeof event.data['to'] === 'string' ? event.data['to'] : '';
    const kind = typeof event.data['kind'] === 'string' ? event.data['kind'] : 'message';
    const body = typeof event.data['body'] === 'string' ? event.data['body'] : '';
    if (from === '' || to === '') continue;
    const id = messageId ?? `event-${event.seq}`;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({ id, kind, from, to, at: event.ts, body });
  }
  return out.sort((a, b) => a.at - b.at);
}

export function latestIntent(
  participant: CoordParticipantDto,
  likes: readonly MessageLike[],
  byAddress: ReadonlyMap<string, CoordParticipantDto>,
): string | undefined {
  const involving = likes
    .filter((item) => {
      const from = byAddress.get(item.from);
      const to = byAddress.get(item.to);
      return from?.id === participant.id || to?.id === participant.id;
    })
    .sort((a, b) => b.at - a.at);
  for (const item of involving) {
    const cleaned = sanitizeCrewText(item.body);
    if (cleaned !== undefined) return cleaned;
  }
  return undefined;
}

export function recentTransferFor(
  participant: CoordParticipantDto,
  likes: readonly MessageLike[],
  byId: ReadonlyMap<string, CoordParticipantDto>,
  byAddress: ReadonlyMap<string, CoordParticipantDto>,
  now: number,
): { readonly kind: 'delegating' | 'reporting'; readonly targetId: string } | undefined {
  let best:
    | { readonly kind: 'delegating' | 'reporting'; readonly targetId: string; readonly at: number }
    | undefined;
  for (const item of likes) {
    const age = now - item.at;
    if (age < -5_000 || age > TRANSIENT_WINDOW_MS) continue;
    const from = resolveParticipant(item.from, byId, byAddress);
    if (from?.id !== participant.id) continue;
    const to = resolveParticipant(item.to, byId, byAddress);
    if (to === undefined || to.id === participant.id) continue;
    const kind = item.kind === 'report' ? 'reporting' : 'delegating';
    if (best === undefined || item.at >= best.at) {
      best = { kind, targetId: to.id, at: item.at };
    }
  }
  return best === undefined ? undefined : { kind: best.kind, targetId: best.targetId };
}

export function stateFor(
  participant: CoordParticipantDto,
  pendingAsk: CrewPendingAsk | undefined,
  recentTransfer: { readonly kind: 'delegating' | 'reporting'; readonly targetId: string } | undefined,
  now: number,
): CrewLifecycleState {
  if (pendingAsk !== undefined || participant.state === 'blocked') return 'needs-you';
  if (recentTransfer !== undefined) {
    if (recentTransfer.kind === 'reporting') return 'reporting';
    if (participant.state !== 'failed' && participant.state !== 'cancelled') return 'delegating';
  }
  const age = now - participant.createdAt;
  if (age >= 0 && age < SPAWN_WINDOW_MS && !TERMINAL_PARTICIPANT_STATES.has(participant.state)) {
    return 'spawning';
  }
  if (participant.state === 'running') return 'working';
  if (participant.state === 'completed') return 'completed';
  if (participant.state === 'failed' || participant.state === 'cancelled') return 'failed';
  return 'listening';
}

export function intentForState(
  participant: CoordParticipantDto,
  state: CrewLifecycleState,
  pendingAsk: CrewPendingAsk | undefined,
  latest: string | undefined,
): string {
  if (pendingAsk !== undefined) return pendingAsk.prompt;
  if (participant.report?.summary !== undefined) {
    const summary = sanitizeCrewText(participant.report.summary);
    if (summary !== undefined) return summary;
  }
  if (state === 'failed') {
    const error = sanitizeCrewText(participant.error);
    if (error !== undefined) return error;
    return participant.state === 'cancelled'
      ? 'Stopped before finishing.'
      : 'Stopped after running into a problem.';
  }
  if (latest !== undefined) return latest;
  switch (state) {
    case 'needs-you':
      return 'Waiting for your go-ahead.';
    case 'spawning':
      return 'Joining the run.';
    case 'listening':
      return 'Ready for the next handoff.';
    case 'working':
      return 'Focused on the assigned task.';
    case 'delegating':
      return 'Sharing a handoff with another agent.';
    case 'reporting':
      return 'Wrapping up and reporting back.';
    case 'completed':
      return 'Finished the assigned task.';
  }
}

export const RECENT_STATE_WINDOW_MS = 6_000;

export const RUN_KIND_LABELS: Readonly<Record<string, string>> = {
  council: 'Council',
  workflow: 'Workflow',
  'pair-review': 'Pair Review',
  swarm: 'Agent swarm',
  'map-reduce': 'Parallel Run',
  orchestrator: 'Agent run',
};

export function participantHumanName(participant: CoordParticipantDto): string {
  return participant.name?.trim() || humanizeCrewRole(participant.role);
}

export function stateCueLabelForKey(key: string): string {
  const lower = key.toLowerCase();
  if (/(claim|lock|assign|take)/.test(lower)) return 'Claimed task';
  if (/(verdict|vote|approve|review|ballot)/.test(lower)) return 'Posted verdict';
  return 'Shared notes';
}

export function recentStateCueFor(
  participant: CoordParticipantDto,
  events: readonly CoordJournalEventDto[],
  stateEntries: readonly CoordStateEntryDto[],
  now: number,
): string | null {
  let latestAt = -1;
  let latestKey: string | null = null;
  for (const event of events) {
    if (event.type !== 'state.updated') continue;
    const updatedBy = typeof event.data['updatedBy'] === 'string' ? event.data['updatedBy'] : undefined;
    if (updatedBy !== participant.id && updatedBy !== participant.address) continue;
    const age = now - event.ts;
    if (age < -5_000 || age > RECENT_STATE_WINDOW_MS) continue;
    if (event.ts >= latestAt) {
      latestAt = event.ts;
      latestKey = typeof event.data['key'] === 'string' ? event.data['key'] : (event.subjectId ?? '');
    }
  }
  for (const entry of stateEntries) {
    if (entry.updatedBy !== participant.id && entry.updatedBy !== participant.address) continue;
    const age = now - entry.updatedAt;
    if (age < -5_000 || age > RECENT_STATE_WINDOW_MS) continue;
    if (entry.updatedAt >= latestAt) {
      latestAt = entry.updatedAt;
      latestKey = entry.key;
    }
  }
  if (latestKey === null) return null;
  return stateCueLabelForKey(latestKey);
}

export function deriveRunLabel(run: CoordRunDto | null | undefined): string | null {
  if (run == null) return null;
  const cleanTitle = sanitizeCrewText(run.title, 36);
  if (cleanTitle !== undefined) return cleanTitle;
  const kindKey = run.kind?.trim().toLowerCase();
  if (kindKey && RUN_KIND_LABELS[kindKey]) return RUN_KIND_LABELS[kindKey];
  const cleanKind = sanitizeCrewText(run.kind, 24);
  return cleanKind !== undefined ? capitalize(cleanKind) : null;
}

export function derivePhaseLabel(events: readonly CoordJournalEventDto[]): string | null {
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const event = events[i];
    if (event === undefined || !event.type.startsWith('recipe.')) continue;
    const round = typeof event.data['round'] === 'number' ? event.data['round'] : undefined;
    if (event.type.includes('council')) {
      return round !== undefined ? `Round ${round}` : 'Deliberating';
    }
    if (event.type.includes('review')) {
      return round !== undefined ? `Review pass ${round}` : 'Reviewing';
    }
    if (event.type.includes('workflow')) {
      const wave = typeof event.data['wave'] === 'number' ? event.data['wave'] : undefined;
      if (wave !== undefined) return `Wave ${wave}`;
      const phaseRaw = sanitizeCrewText(
        typeof event.data['phase'] === 'string' ? event.data['phase'] : undefined,
        24,
      );
      if (phaseRaw !== undefined) return phaseRaw;
    }
    const label = sanitizeCrewText(
      event.type.slice('recipe.'.length).split('.').slice(-2).join(' ').replace(/[_-]+/g, ' '),
      24,
    );
    if (label !== undefined) return capitalize(label);
  }
  return null;
}

export function deriveBudgetCue(
  run: CoordRunDto | null | undefined,
  participants: readonly CoordParticipantDto[],
  caps: CoordCapsDto | undefined,
  settled: boolean,
  now: number,
): CrewBudgetCue | null {
  if (settled) return null;
  if (run?.deadlineAt != null) {
    const remaining = run.deadlineAt - now;
    const span = Math.max(1, run.deadlineAt - run.createdAt);
    if (remaining < 60_000 || remaining < span * 0.2) {
      if (remaining <= 0) {
        return { label: 'Wrapping up · time due', urgent: true };
      }
      return {
        label: `Wrapping up · ${formatCrewElapsed(remaining)} left`,
        urgent: remaining <= 30_000,
      };
    }
  }
  if (caps?.maxTotalTurns !== undefined && caps.maxTotalTurns > 0) {
    const totalTurns = participants.reduce((acc, p) => acc + p.turnCount, 0);
    if (totalTurns >= Math.ceil(caps.maxTotalTurns * 0.8)) {
      return {
        label: 'Near turn limit',
        urgent: totalTurns >= caps.maxTotalTurns,
      };
    }
  }
  return null;
}

export function buildView(
  participant: CoordParticipantDto,
  byId: ReadonlyMap<string, CoordParticipantDto>,
  byAddress: ReadonlyMap<string, CoordParticipantDto>,
  messages: readonly CoordMessageDto[],
  likes: readonly MessageLike[],
  events: readonly CoordJournalEventDto[],
  stateEntries: readonly CoordStateEntryDto[],
  selfParticipant: CoordParticipantDto | null | undefined,
  now: number,
): CrewParticipantView {
  const pendingAsk = pendingAskFor(participant, messages, byAddress);
  const recentTransfer = recentTransferFor(participant, likes, byId, byAddress, now);
  const state = stateFor(participant, pendingAsk, recentTransfer, now);
  const waitingOnNames = (participant.dependsOn ?? [])
    .map((depId) => byId.get(depId))
    .filter(
      (dep): dep is CoordParticipantDto => dep !== undefined && !TERMINAL_PARTICIPANT_STATES.has(dep.state),
    )
    .map((dep) => participantHumanName(dep));
  const inspectingNames = (participant.inspectParticipantIds ?? [])
    .map((peerId) => byId.get(peerId))
    .filter((peer): peer is CoordParticipantDto => peer !== undefined)
    .map((peer) => participantHumanName(peer));
  const recentStateCue = recentStateCueFor(participant, events, stateEntries, now);
  const latest = latestIntent(participant, likes, byAddress);
  const intent = intentForState(participant, state, pendingAsk, latest);
  const terminal = TERMINAL_PARTICIPANT_STATES.has(participant.state);
  const elapsedMs = terminal
    ? Math.max(0, participant.updatedAt - participant.createdAt)
    : Math.max(0, now - participant.createdAt);
  const isCoordinator =
    participant.id === selfParticipant?.id ||
    (participant.parentId === null && participant.role === 'coordinator');
  return {
    participant,
    id: participant.id,
    avatarId: participantAvatarId(participant),
    name: participantHumanName(participant),
    role: participant.role,
    roleLabel: humanizeCrewRole(participant.role),
    isCoordinator,
    state,
    stateLabel: crewStateLabel({ state, participant, pendingAsk }),
    tone: lifecycleTone(state),
    elapsedMs,
    elapsedLabel: formatCrewElapsed(elapsedMs),
    intent,
    bubble: crewBubble({
      state,
      participant,
      askKind: pendingAsk?.message.kind,
    }),
    pendingAsk,
    transferTargetId: recentTransfer?.targetId,
    hasDeliverable:
      (participant.report?.artifacts?.length ?? 0) > 0 || participant.workspace?.integratedAt != null,
    priorityRank: lifecyclePriority(state),
    waitingOnNames,
    inspectingNames,
    recentStateCue,
  };
}

export function compareViews(a: CrewParticipantView, b: CrewParticipantView): number {
  if (a.priorityRank !== b.priorityRank) return a.priorityRank - b.priorityRank;
  if (a.isCoordinator !== b.isCoordinator) return a.isCoordinator ? -1 : 1;
  if (a.participant.createdAt !== b.participant.createdAt) {
    return a.participant.createdAt - b.participant.createdAt;
  }
  return a.id.localeCompare(b.id);
}

export function arcKindForMessageKind(kind: string): CrewHandoffKind {
  if (kind === 'report') return 'report';
  if (kind === 'instruction' || kind === 'question' || kind === 'escalation') return 'delegate';
  return 'message';
}

export function arcLabelFor(kind: CrewHandoffKind): string {
  if (kind === 'report') return 'Report';
  if (kind === 'delegate') return 'Handoff';
  return 'Note';
}

export function deriveTransfers(
  participants: readonly CoordParticipantDto[],
  messages: readonly CoordMessageDto[],
  events: readonly CoordJournalEventDto[],
): CrewHandoffArc[] {
  const byId = new Map(participants.map((entry) => [entry.id, entry]));
  const byAddress = new Map(participants.map((entry) => [entry.address, entry]));
  const arcs: CrewHandoffArc[] = [];
  const seen = new Set<string>();

  for (const message of messages) {
    const from = resolveParticipant(message.from, byId, byAddress);
    const to = resolveParticipant(message.to, byId, byAddress);
    if (from === undefined || to === undefined || from.id === to.id) continue;
    const kind = arcKindForMessageKind(message.kind);
    const key = `msg:${message.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    arcs.push({
      id: key,
      fromId: from.id,
      toId: to.id,
      kind,
      label: arcLabelFor(kind),
      at: message.createdAt,
    });
  }

  for (const event of events) {
    if (event.type === 'message.sent') {
      const messageId = typeof event.data['messageId'] === 'string' ? event.data['messageId'] : undefined;
      const key = messageId !== undefined ? `msg:${messageId}` : `evt:${event.seq}`;
      if (seen.has(key)) continue;
      const fromRef = typeof event.data['from'] === 'string' ? event.data['from'] : undefined;
      const toRef = typeof event.data['to'] === 'string' ? event.data['to'] : undefined;
      const from = resolveParticipant(fromRef, byId, byAddress);
      const to = resolveParticipant(toRef, byId, byAddress);
      if (from === undefined || to === undefined || from.id === to.id) continue;
      const kind = arcKindForMessageKind(
        typeof event.data['kind'] === 'string' ? event.data['kind'] : 'message',
      );
      seen.add(key);
      arcs.push({
        id: key,
        fromId: from.id,
        toId: to.id,
        kind,
        label: arcLabelFor(kind),
        at: event.ts,
      });
    } else if (event.type === 'participant.spawned') {
      const childRef =
        event.subjectId ??
        (typeof event.data['participantId'] === 'string' ? event.data['participantId'] : undefined);
      const child = resolveParticipant(childRef, byId, byAddress);
      if (child === undefined || child.parentId === null) continue;
      const parent = byId.get(child.parentId);
      if (parent === undefined || parent.id === child.id) continue;
      const key = `spawn:${child.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      arcs.push({
        id: key,
        fromId: parent.id,
        toId: child.id,
        kind: 'delegate',
        label: 'Handoff',
        at: event.ts,
      });
    }
  }

  return arcs.sort((a, b) => a.at - b.at);
}

export function crewHasSubagents(
  participants: readonly CoordParticipantDto[],
  selfParticipant?: CoordParticipantDto | null,
): boolean {
  if (participants.length === 0) return false;
  const rootId =
    selfParticipant?.id ??
    participants.find((participant) => participant.parentId === null && participant.role === 'coordinator')
      ?.id;
  const others = participants.filter((participant) => participant.id !== rootId);
  return others.length > 0;
}

export function summarize(views: readonly CrewParticipantView[]): CrewSummary {
  const total = views.length;
  const needsYou = views.filter((view) => view.state === 'needs-you').length;
  const done = views.filter((view) => view.state === 'completed').length;
  const working = views.filter(
    (view) =>
      view.state === 'working' ||
      view.state === 'delegating' ||
      view.state === 'reporting' ||
      view.state === 'spawning',
  ).length;
  const active = views.filter((view) => view.state !== 'completed' && view.state !== 'failed').length;
  const label =
    needsYou > 0
      ? `${needsYou} needs you`
      : working > 0
        ? `${working} working${done > 0 ? ` · ${done} done` : ''}`
        : done > 0
          ? `${done} done`
          : `${total} agent${total === 1 ? '' : 's'}`;
  const pillLabel = needsYou > 0 ? `${needsYou} needs you` : active > 0 ? `${active} active` : `${done} done`;
  return { total, working, done, needsYou, active, label, pillLabel };
}

export function deriveChannelPulses(
  participants: readonly CoordParticipantDto[],
  messages: readonly CoordMessageDto[],
  events: readonly CoordJournalEventDto[],
  now: number,
): CrewChannelPulse[] {
  const byId = new Map(participants.map((entry) => [entry.id, entry]));
  const byAddress = new Map(participants.map((entry) => [entry.address, entry]));
  const pulses: CrewChannelPulse[] = [];
  const seen = new Set<string>();

  const pushPulse = (
    id: string,
    speakerRef: string | undefined,
    channelRef: string | undefined,
    at: number,
  ) => {
    if (!isChannelAddress(channelRef)) return;
    const speaker = resolveParticipant(speakerRef, byId, byAddress);
    if (speaker === undefined) return;
    if (seen.has(id)) return;
    seen.add(id);
    const rawSlug = channelSlug(channelRef).replace(/[_-]+/g, ' ');
    const roomLabel = sanitizeCrewText(rawSlug, 24) ?? 'Shared room';
    const age = now - at;
    pulses.push({
      id,
      speakerId: speaker.id,
      roomLabel,
      at,
      active: age >= -5_000 && age <= ARC_WINDOW_MS,
    });
  };

  for (const message of messages) {
    pushPulse(`msg:${message.id}`, message.from, message.to, message.createdAt);
  }
  for (const event of events) {
    if (event.type !== 'message.channel') continue;
    const messageId = typeof event.data['messageId'] === 'string' ? event.data['messageId'] : undefined;
    const key = messageId !== undefined ? `msg:${messageId}` : `evt:${event.seq}`;
    const fromRef = typeof event.data['from'] === 'string' ? event.data['from'] : event.subjectId;
    const channelRef =
      typeof event.data['channel'] === 'string'
        ? event.data['channel']
        : typeof event.data['to'] === 'string'
          ? event.data['to']
          : undefined;
    pushPulse(key, fromRef, channelRef, event.ts);
  }
  return pulses.sort((a, b) => a.at - b.at);
}

export function deriveDependencyEdges(participants: readonly CoordParticipantDto[]): CrewDependencyEdge[] {
  const byId = new Map(participants.map((entry) => [entry.id, entry]));
  const edges: CrewDependencyEdge[] = [];
  for (const participant of participants) {
    for (const depId of participant.dependsOn ?? []) {
      const upstream = byId.get(depId);
      if (upstream === undefined || upstream.id === participant.id) continue;
      edges.push({
        id: `dep:${depId}->${participant.id}`,
        fromId: upstream.id,
        toId: participant.id,
        satisfied: TERMINAL_PARTICIPANT_STATES.has(upstream.state),
        kind: 'depends',
      });
    }
    const stackFrom = participant.workspace?.fromParticipantId;
    if (stackFrom !== undefined && stackFrom !== participant.id) {
      const upstream = byId.get(stackFrom);
      if (upstream !== undefined) {
        edges.push({
          id: `stack:${upstream.id}->${participant.id}`,
          fromId: upstream.id,
          toId: participant.id,
          satisfied: upstream.workspace !== undefined || TERMINAL_PARTICIPANT_STATES.has(upstream.state),
          kind: 'stack',
        });
      }
    }
  }
  return edges;
}
