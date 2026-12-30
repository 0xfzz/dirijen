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
  LinkBreak,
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
  type CoordinationJournalFormatterId,
  type CoordinationMessageKindId,
  type CoordinationMessageKindMetaCore,
  coordinationEventFormatterForCore,
  messageKindMetaCore,
  type ParticipantStateId,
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

/**
 * One exhaustive icon table keyed by the ids declared in `registry-core.ts`.
 * Adding a state, message kind, or built-in formatter without an icon is a
 * type error instead of a silent fallback.
 */
const COORDINATION_ICONS = {
  'state.queued': Clock,
  'state.running': CircleNotch,
  'state.waiting': PauseCircle,
  'state.blocked': WarningCircle,
  'state.completed': CheckCircle,
  'state.failed': XCircle,
  'state.cancelled': Prohibit,
  'message.instruction': ArrowRight,
  'message.question': Question,
  'message.answer': ChatCircleDots,
  'message.progress': Clock,
  'message.report': CheckCircle,
  'message.escalation': HandPalm,
  'message.notice': LinkSimple,
  'formatter.run.created': PlayCircle,
  'formatter.run.updated': ArrowRight,
  'formatter.run.closed': CheckCircle,
  'formatter.run.budget': WarningCircle,
  'formatter.participant.spawned': GitBranch,
  'formatter.participant.prompted': ArrowRight,
  'formatter.participant.turn.started': CircleNotch,
  'formatter.participant.blocked': PauseCircle,
  'formatter.participant.turn.completed': CheckCircle,
  'formatter.participant.turn.failed': XCircle,
  'formatter.participant.settled': CheckCircle,
  'formatter.participant.cancelled': Prohibit,
  'formatter.coordinator.detached': LinkBreak,
  'formatter.coordinator.adopted': LinkSimple,
  'formatter.message.sent': ChatCircleDots,
  'formatter.message.channel': Hash,
  'formatter.message.question': Question,
  'formatter.message.answered': ChatCircleDots,
  'formatter.message.expired': Clock,
  'formatter.attention.escalated': HandPalm,
  'formatter.attention.resolved': CheckCircle,
  'formatter.workspace.created': GitBranch,
  'formatter.workspace.integrated': CheckCircle,
  'formatter.workspace.discarded': Prohibit,
  'formatter.state.updated': Database,
  'formatter.state.deleted': Trash,
} as const satisfies Record<
  | `state.${ParticipantStateId}`
  | `message.${CoordinationMessageKindId}`
  | `formatter.${CoordinationJournalFormatterId}`,
  Icon
>;

const FALLBACK_ICONS = {
  state: Clock,
  message: ChatCircleDots,
  formatter: Clock,
  recipeFormatter: GitBranch,
} as const satisfies Record<string, Icon>;

function iconFor(key: string, fallback: Icon): Icon {
  return (COORDINATION_ICONS as Readonly<Record<string, Icon>>)[key] ?? fallback;
}

export function participantStateIcon(state: string): Icon {
  return iconFor(`state.${state}`, FALLBACK_ICONS.state);
}

export function messageKindIcon(kind: string): Icon {
  return iconFor(`message.${kind}`, FALLBACK_ICONS.message);
}

function formatterIcon(formatterId: string, type?: string): Icon {
  const icon = (COORDINATION_ICONS as Readonly<Record<string, Icon>>)[`formatter.${formatterId}`];
  if (icon !== undefined) return icon;
  if (type?.startsWith('recipe.') === true) return FALLBACK_ICONS.recipeFormatter;
  return FALLBACK_ICONS.formatter;
}

export const PARTICIPANT_STATE_META: Readonly<Record<string, ParticipantStateMeta>> = Object.fromEntries(
  Object.entries(CORE_PARTICIPANT_STATE_META).map(([state, meta]) => [
    state,
    { ...meta, icon: participantStateIcon(state) },
  ]),
);

export const COORD_MESSAGE_KIND_META: Readonly<Record<string, CoordinationMessageKindMeta>> =
  Object.fromEntries(
    Object.entries(CORE_MESSAGE_KIND_META).map(([kind, meta]) => [
      kind,
      { ...meta, icon: messageKindIcon(kind) },
    ]),
  );

export const COORD_JOURNAL_FORMATTERS: readonly CoordinationEventFormatter[] = CORE_JOURNAL_FORMATTERS.map(
  (formatter) => ({
    ...formatter,
    icon: formatterIcon(formatter.id),
  }),
);

export function participantStateMeta(state: string): ParticipantStateMeta {
  const meta = participantStateMetaCore(state);
  return { ...meta, icon: participantStateIcon(state) };
}

export function messageKindMeta(kind: string): CoordinationMessageKindMeta {
  const meta = messageKindMetaCore(kind);
  return { ...meta, icon: messageKindIcon(kind) };
}

export function coordinationEventFormatterFor(
  type: string,
  extra: readonly CoordinationEventFormatter[] = [],
): CoordinationEventFormatter {
  const core = coordinationEventFormatterForCore(type, extra);
  const existing = (core as { readonly icon?: Icon | null }).icon;
  if (existing !== undefined && existing !== null) return core as CoordinationEventFormatter;
  return {
    ...core,
    icon: formatterIcon(core.id, type),
  };
}
