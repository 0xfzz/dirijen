/**
 * Pure living-crew projection: turns coordination participants, messages, and
 * journal events into human-readable lifecycle agents, handoff arcs, and story
 * strips. Every string that reaches the stage is sanitized
 * so sequence ids, raw JSON, addresses, and commands never leak into the UI.
 */

import type {
  CoordCapsDto,
  CoordJournalEventDto,
  CoordMessageDto,
  CoordParticipantDto,
  CoordRunDto,
  CoordStateEntryDto,
} from '@dirijen/web-sdk/client';
import { capitalize } from '@dirijen/web-sdk/ui/format';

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

export const TERMINAL_PARTICIPANT_STATES = new Set(['completed', 'failed', 'cancelled']);

export const TECHNICAL_LINE_PREFIXES = [
  /^\$/,
  /^>/,
  /^#!/,
  /^(?:bun|npm|npx|yarn|pnpm|node|git|rm|mv|cp|curl|wget|sudo|cd|ls|cat|grep|rg|find|sed|awk|chmod|chown|mkdir|touch|echo|python3?|tsc|biome|dirijen|bash|sh|zsh|docker|kubectl|cargo|go|pytest|vitest|jest|make|pip|uv|ssh|psql|sqlite3|env|export)\b/i,
];

/** Remove balanced JSON object/array literals, including nested structures. */
export function stripJsonBlocks(text: string): string {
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

export function backtickReplacement(inner: string): string {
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

export function workingVerb(participant: CoordParticipantDto): string {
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
