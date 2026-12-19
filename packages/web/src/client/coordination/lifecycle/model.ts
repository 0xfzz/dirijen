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
import { participantAvatarId } from '../participant-avatar-id.ts';

export type CrewLifecycleState =
  | 'spawning'
  | 'listening'
  | 'working'
  | 'delegating'
  | 'needs-you'
  | 'reporting'
  | 'completed'
  | 'failed';

export type CrewVisualTone = 'neutral' | 'info' | 'warning' | 'success' | 'danger';

export type CrewSettledDisposition = 'visible' | 'fold' | 'hide';

export type CrewSettledPreference = 'dim' | 'fold' | 'hide';

export interface CrewPendingAsk {
  readonly message: CoordMessageDto;
  readonly prompt: string;
}

export interface CrewParticipantView {
  readonly participant: CoordParticipantDto;
  readonly id: string;
  readonly avatarId: string;
  readonly name: string;
  readonly role: string;
  readonly roleLabel: string;
  readonly isCoordinator: boolean;
  readonly state: CrewLifecycleState;
  readonly stateLabel: string;
  readonly tone: CrewVisualTone;
  readonly elapsedMs: number;
  readonly elapsedLabel: string;
  readonly intent: string;
  readonly bubble: string | undefined;
  readonly pendingAsk: CrewPendingAsk | undefined;
  readonly transferTargetId: string | undefined;
  readonly hasDeliverable: boolean;
  readonly priorityRank: number;
  readonly waitingOnNames: readonly string[];
  readonly inspectingNames: readonly string[];
  readonly recentStateCue: string | null;
}

export interface CrewDependencyEdge {
  readonly id: string;
  readonly fromId: string;
  readonly toId: string;
  readonly satisfied: boolean;
  readonly kind: 'depends' | 'stack';
}

export interface CrewChannelPulse {
  readonly id: string;
  readonly speakerId: string;
  readonly roomLabel: string;
  readonly at: number;
  readonly active: boolean;
}

export interface CrewBudgetCue {
  readonly label: string;
  readonly urgent: boolean;
}

export type CrewHandoffKind = 'delegate' | 'report' | 'message';

export interface CrewHandoffArc {
  readonly id: string;
  readonly fromId: string;
  readonly toId: string;
  readonly kind: CrewHandoffKind;
  readonly label: string;
  readonly at: number;
}

export interface CrewSummary {
  readonly total: number;
  readonly working: number;
  readonly done: number;
  readonly needsYou: number;
  readonly active: number;
  readonly label: string;
  readonly pillLabel: string;
}

export interface CrewModel {
  readonly hasCrew: boolean;
  readonly views: readonly CrewParticipantView[];
  readonly byId: ReadonlyMap<string, CrewParticipantView>;
  readonly summary: CrewSummary;
  readonly arcs: readonly CrewHandoffArc[];
  readonly transferHistory: readonly CrewHandoffArc[];
  readonly settled: boolean;
  readonly latestAt: number;
  readonly run: CoordRunDto | null;
  readonly stateCount: number;
  readonly runLabel: string | null;
  readonly phaseLabel: string | null;
  readonly budgetCue: CrewBudgetCue | null;
  readonly dependencyEdges: readonly CrewDependencyEdge[];
  readonly channelPulses: readonly CrewChannelPulse[];
}

export interface BuildCrewModelInput {
  readonly participants: readonly CoordParticipantDto[];
  readonly messages: readonly CoordMessageDto[];
  readonly events: readonly CoordJournalEventDto[];
  readonly selfParticipant?: CoordParticipantDto | null | undefined;
  readonly run?: CoordRunDto | null | undefined;
  readonly stateEntries?: readonly CoordStateEntryDto[] | undefined;
  readonly caps?: CoordCapsDto | undefined;
  readonly now?: number | undefined;
}

export const SPAWN_WINDOW_MS = 2_200;
export const TRANSIENT_WINDOW_MS = 2_600;
export const ARC_WINDOW_MS = 2_800;
export const SETTLE_FOLD_MS = 30_000;
export const SETTLE_CLEAR_MS = 6_000;

const TERMINAL_PARTICIPANT_STATES = new Set(['completed', 'failed', 'cancelled']);

const TECHNICAL_LINE_PREFIXES = [
  /^\$/,
  /^>/,
  /^#!/,
  /^(?:bun|npm|npx|yarn|pnpm|node|git|rm|mv|cp|curl|wget|sudo|cd|ls|cat|grep|rg|find|sed|awk|chmod|chown|mkdir|touch|echo|python3?|tsc|biome|dirijen|bash|sh|zsh|docker|kubectl|cargo|go|pytest|vitest|jest|make|pip|uv|ssh|psql|sqlite3|env|export)\b/i,
];

/** Remove balanced JSON object/array literals, including nested structures. */
function stripJsonBlocks(text: string): string {
  let out = '';
  const stack: string[] = [];
  let inString = false;
  let escaped = false;
  for (const char of text) {
    if (stack.length > 0) {
      if (inString) {
        if (escaped) escaped = false;
        else if (char === '\\') escaped = true;
        else if (char === '"') inString = false;
      } else if (char === '"') {
        inString = true;
      } else if (char === '{' || char === '[') {
        stack.push(char);
      } else if (
        (stack[stack.length - 1] === '{' && char === '}') ||
        (stack[stack.length - 1] === '[' && char === ']')
      ) {
        stack.pop();
        if (stack.length === 0) out += ' ';
      }
      continue;
    }
    if (char === '{' || char === '[') {
      stack.push(char);
      continue;
    }
    out += char;
  }
  return out;
}

function backtickReplacement(inner: string): string {
  const trimmed = inner.trim();
  if (trimmed === '') return '';
  const looksTechnical =
    TECHNICAL_LINE_PREFIXES.some((pattern) => pattern.test(trimmed)) ||
    /^[a-z0-9_.-]+\s+(?:--?[a-z]|\S+\/\S+)/i.test(trimmed) ||
    /[\\/{}()=[\]|;&$<>]/.test(trimmed) ||
    /\s--?[a-zA-Z]/.test(trimmed);
  return looksTechnical ? 'a command' : trimmed;
}

/**
 * Convert raw coordination text into a short, friendly phrase with zero
 * technical leakage (addresses, ids, JSON snippets, shell commands, fences).
 */
export function sanitizeCrewText(raw: string | undefined, maxLength = 140): string | undefined {
  if (raw === undefined) return undefined;
  let text = raw.trim();
  if (text === '') return undefined;
  text = text.replace(/```[\s\S]*?```/g, ' ');
  text = stripJsonBlocks(text);
  const keptLines: string[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === '') continue;
    if (TECHNICAL_LINE_PREFIXES.some((pattern) => pattern.test(line))) continue;
    if (/^[[{]/.test(line)) continue;
    keptLines.push(line);
  }
  text = keptLines.join(' ');
  text = text.replace(/`([^`]*)`/g, (_match, inner: string) => backtickReplacement(inner));
  text = text.replace(/\bchannel:[A-Za-z0-9_.-]+\b/g, 'a shared room');
  text = text.replace(/\bagent:[A-Za-z0-9_-]+\b/g, 'an agent');
  text = text.replace(/\b(?:msg|ses|run|p|ws|req)_[A-Za-z0-9_-]+\b/g, ' ');
  text = text.replace(/\b(?:seq|messageId|participantId|rootId|sessionId|id)\b\s*[:=]\s*[^\s,;]+/gi, '');
  text = text.replace(/\b[0-9a-f]{12,}\b/gi, '');
  text = text.replace(/#\d+/g, '');
  text = text.replace(/\s+([,.;:!?])/g, '$1');
  text = text.replace(/(?:,\s*){2,}/g, ', ');
  text = text.replace(/\s+/g, ' ').trim();
  if (text === '') return undefined;
  if (text.length > maxLength) {
    const clipped = text.slice(0, maxLength - 1).trimEnd();
    return `${clipped}…`;
  }
  return text;
}

function capitalize(value: string): string {
  return value === '' ? value : `${value.charAt(0).toUpperCase()}${value.slice(1)}`;
}

export function humanizeCrewRole(role: string): string {
  const cleaned = role.replace(/[_-]+/g, ' ').trim();
  return cleaned === '' ? 'Agent' : capitalize(cleaned);
}

export function formatCrewElapsed(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const minutes = Math.floor(totalSeconds / 60);
  if (minutes < 60) {
    const seconds = totalSeconds % 60;
    if (minutes >= 10 || seconds === 0) return `${minutes}m`;
    return `${minutes}m ${seconds}s`;
  }
  const hours = Math.floor(minutes / 60);
  const remMinutes = minutes % 60;
  return remMinutes === 0 ? `${hours}h` : `${hours}h ${remMinutes}m`;
}

export function lifecycleTone(state: CrewLifecycleState): CrewVisualTone {
  switch (state) {
    case 'needs-you':
      return 'warning';
    case 'working':
    case 'delegating':
    case 'reporting':
    case 'spawning':
      return 'info';
    case 'completed':
      return 'success';
    case 'failed':
      return 'danger';
    default:
      return 'neutral';
  }
}

export function lifecycleStateLabel(state: CrewLifecycleState): string {
  switch (state) {
    case 'spawning':
      return 'Joining…';
    case 'listening':
      return 'Waiting';
    case 'working':
      return 'Working';
    case 'delegating':
      return 'Delegating';
    case 'needs-you':
      return 'Needs you';
    case 'reporting':
      return 'Reporting';
    case 'completed':
      return 'Done';
    case 'failed':
      return 'Failed';
  }
}

/** Participant-aware state label: needs approval/reply, failed vs stopped, waiting vs ready. */
export function crewStateLabel(view: {
  readonly state: CrewLifecycleState;
  readonly participant: CoordParticipantDto;
  readonly pendingAsk?: CrewPendingAsk | undefined;
}): string {
  if (view.state === 'needs-you') {
    return view.pendingAsk?.message.kind === 'question' ? 'Needs reply' : 'Needs approval';
  }
  if (view.state === 'failed') {
    return view.participant.state === 'cancelled' ? 'Stopped' : 'Failed';
  }
  if (view.state === 'listening') {
    return (view.participant.dependsOn?.length ?? 0) > 0 ? 'Waiting' : 'Ready';
  }
  return lifecycleStateLabel(view.state);
}

export function lifecyclePriority(state: CrewLifecycleState): number {
  switch (state) {
    case 'needs-you':
      return 0;
    case 'working':
    case 'delegating':
    case 'reporting':
      return 1;
    case 'spawning':
      return 2;
    case 'listening':
      return 3;
    case 'completed':
      return 4;
    case 'failed':
      return 5;
  }
}

function workingVerb(participant: CoordParticipantDto): string {
  const haystack =
    `${participant.role} ${participant.name ?? ''} ${participant.profileId ?? ''}`.toLowerCase();
  if (/(research|scout|explor|search|plan|architect)/.test(haystack)) return 'Exploring…';
  if (/(review|audit|critic|inspect)/.test(haystack)) return 'Reviewing…';
  if (/(test|qa|verify|check)/.test(haystack)) return 'Testing…';
  if (/(build|implement|code|write|frontend|backend|engineer)/.test(haystack)) return 'Building…';
  if (/(coord|lead|orchestr)/.test(haystack)) return 'Coordinating…';
  return 'Working…';
}

export function crewBubble(view: {
  readonly state: CrewLifecycleState;
  readonly participant: CoordParticipantDto;
  readonly askKind?: string | undefined;
}): string | undefined {
  switch (view.state) {
    case 'spawning':
      return 'Joining…';
    case 'working':
      return workingVerb(view.participant);
    case 'delegating':
      return 'Handing off…';
    case 'needs-you':
      return view.askKind === 'question' ? 'Needs reply!' : 'Needs approval!';
    case 'reporting':
      return 'Reporting ✓';
    case 'listening':
    case 'completed':
    case 'failed':
      return undefined;
  }
}

function resolveParticipant(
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

function pendingAskFor(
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

interface MessageLike {
  readonly id: string;
  readonly kind: string;
  readonly from: string;
  readonly to: string;
  readonly at: number;
  readonly body: string;
}

function messageLikes(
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

function latestIntent(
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

function recentTransferFor(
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

function stateFor(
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

function intentForState(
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

const RECENT_STATE_WINDOW_MS = 6_000;

const RUN_KIND_LABELS: Readonly<Record<string, string>> = {
  council: 'Council',
  workflow: 'Workflow',
  'pair-review': 'Pair Review',
  swarm: 'Agent swarm',
  'map-reduce': 'Parallel Run',
  orchestrator: 'Agent run',
};

function participantHumanName(participant: CoordParticipantDto): string {
  return participant.name?.trim() || humanizeCrewRole(participant.role);
}

function stateCueLabelForKey(key: string): string {
  const lower = key.toLowerCase();
  if (/(claim|lock|assign|take)/.test(lower)) return 'Claimed task';
  if (/(verdict|vote|approve|review|ballot)/.test(lower)) return 'Posted verdict';
  return 'Shared notes';
}

function recentStateCueFor(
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

function deriveRunLabel(run: CoordRunDto | null | undefined): string | null {
  if (run == null) return null;
  const cleanTitle = sanitizeCrewText(run.title, 36);
  if (cleanTitle !== undefined) return cleanTitle;
  const kindKey = run.kind?.trim().toLowerCase();
  if (kindKey && RUN_KIND_LABELS[kindKey]) return RUN_KIND_LABELS[kindKey];
  const cleanKind = sanitizeCrewText(run.kind, 24);
  return cleanKind !== undefined ? capitalize(cleanKind) : null;
}

function derivePhaseLabel(events: readonly CoordJournalEventDto[]): string | null {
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

function deriveBudgetCue(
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

function buildView(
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

function compareViews(a: CrewParticipantView, b: CrewParticipantView): number {
  if (a.priorityRank !== b.priorityRank) return a.priorityRank - b.priorityRank;
  if (a.isCoordinator !== b.isCoordinator) return a.isCoordinator ? -1 : 1;
  if (a.participant.createdAt !== b.participant.createdAt) {
    return a.participant.createdAt - b.participant.createdAt;
  }
  return a.id.localeCompare(b.id);
}

function arcKindForMessageKind(kind: string): CrewHandoffKind {
  if (kind === 'report') return 'report';
  if (kind === 'instruction' || kind === 'question' || kind === 'escalation') return 'delegate';
  return 'message';
}

function arcLabelFor(kind: CrewHandoffKind): string {
  if (kind === 'report') return 'Report';
  if (kind === 'delegate') return 'Handoff';
  return 'Note';
}

function deriveTransfers(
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

function summarize(views: readonly CrewParticipantView[]): CrewSummary {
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

function deriveChannelPulses(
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

function deriveDependencyEdges(participants: readonly CoordParticipantDto[]): CrewDependencyEdge[] {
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
