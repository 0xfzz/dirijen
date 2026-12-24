/**
 * React/icon wrapper around the pure coordination UI registry.
 *
 * The metadata and humanized formatter rules live in `registry-core.ts` (pure
 * and model-checked); this module attaches the Phosphor icon components that
 * only the rendered UI needs so everything else can import the core directly.
 */

import type { Icon } from '@phosphor-icons/react';
import {
  ArrowRight,
  ChatCircleDots,
  CheckCircle,
  CircleNotch,
  Clock,
  Database,
  GitBranch,
  HandPalm,
  Hash,
  LinkSimple,
  PauseCircle,
  PlayCircle,
  Prohibit,
  Question,
  Trash,
  WarningCircle,
  XCircle,
} from '@phosphor-icons/react';
import {
  COORD_JOURNAL_FORMATTERS as CORE_JOURNAL_FORMATTERS,
  COORD_MESSAGE_KIND_META as CORE_MESSAGE_KIND_META,
  PARTICIPANT_STATE_META as CORE_PARTICIPANT_STATE_META,
  type CoordinationEventFormatterCore,
  type CoordinationMessageKindMetaCore,
  coordinationEventFormatterForCore,
  messageKindMetaCore,
  type ParticipantStateMetaCore,
  participantStateMetaCore,
} from './registry-core.ts';

export {
  COORDINATION_EVENT_CATEGORIES,
  type CoordinationEventCategory,
  type CoordinationTone,
} from './registry-core.ts';

export interface ParticipantStateMeta extends ParticipantStateMetaCore {
  readonly icon: Icon;
}

export interface CoordinationMessageKindMeta extends CoordinationMessageKindMetaCore {
  readonly icon: Icon;
}

export interface CoordinationEventFormatter extends CoordinationEventFormatterCore {
  readonly icon: Icon;
}

const STATE_ICONS: Readonly<Record<string, Icon>> = {
  queued: Clock,
  running: CircleNotch,
  waiting: PauseCircle,
  blocked: WarningCircle,
  completed: CheckCircle,
  failed: XCircle,
  cancelled: Prohibit,
};

const KIND_ICONS: Readonly<Record<string, Icon>> = {
  instruction: ArrowRight,
  question: Question,
  answer: ChatCircleDots,
  progress: Clock,
  report: CheckCircle,
  escalation: HandPalm,
  notice: LinkSimple,
};

const FORMATTER_ICONS: Readonly<Record<string, Icon>> = {
  'run.created': PlayCircle,
  'run.updated': ArrowRight,
  'run.closed': CheckCircle,
  'participant.spawned': GitBranch,
  'participant.prompted': ArrowRight,
  'participant.turn.started': CircleNotch,
  'participant.blocked': PauseCircle,
  'participant.turn.completed': CheckCircle,
  'participant.turn.failed': XCircle,
  'participant.settled': CheckCircle,
  'participant.cancelled': Prohibit,
  'message.sent': ChatCircleDots,
  'message.channel': Hash,
  'message.question': Question,
  'message.answered': ChatCircleDots,
  'message.expired': Clock,
  'attention.escalated': HandPalm,
  'attention.resolved': CheckCircle,
  'workspace.created': GitBranch,
  'workspace.integrated': CheckCircle,
  'workspace.discarded': Prohibit,
  'state.updated': Database,
  'state.deleted': Trash,
};

export const PARTICIPANT_STATE_META: Readonly<Record<string, ParticipantStateMeta>> = Object.fromEntries(
  Object.entries(CORE_PARTICIPANT_STATE_META).map(([state, meta]) => [
    state,
    { ...meta, icon: STATE_ICONS[state] ?? Clock },
  ]),
);

export const COORD_MESSAGE_KIND_META: Readonly<Record<string, CoordinationMessageKindMeta>> =
  Object.fromEntries(
    Object.entries(CORE_MESSAGE_KIND_META).map(([kind, meta]) => [
      kind,
      { ...meta, icon: KIND_ICONS[kind] ?? ChatCircleDots },
    ]),
  );

export const COORD_JOURNAL_FORMATTERS: readonly CoordinationEventFormatter[] = CORE_JOURNAL_FORMATTERS.map(
  (formatter) => ({
    ...formatter,
    icon: FORMATTER_ICONS[formatter.id] ?? Clock,
  }),
);

export function participantStateMeta(state: string): ParticipantStateMeta {
  const meta = participantStateMetaCore(state);
  return { ...meta, icon: STATE_ICONS[state] ?? Clock };
}

export function messageKindMeta(kind: string): CoordinationMessageKindMeta {
  const meta = messageKindMetaCore(kind);
  return { ...meta, icon: KIND_ICONS[kind] ?? ChatCircleDots };
}

export function coordinationEventFormatterFor(
  type: string,
  extra: readonly CoordinationEventFormatter[] = [],
): CoordinationEventFormatter {
  const core = coordinationEventFormatterForCore(type, extra);
  const existing = (core as { readonly icon?: Icon }).icon;
  if (existing !== undefined) return core as CoordinationEventFormatter;
  const fallbackIcon = type.startsWith('recipe.') ? GitBranch : Clock;
  return {
    ...core,
    icon: FORMATTER_ICONS[core.id] ?? fallbackIcon,
  };
}
