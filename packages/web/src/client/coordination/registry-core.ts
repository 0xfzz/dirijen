/**
 * Declarative coordination UI registries: participant state metadata, message
 * kind metadata, and humanized journal event formatters (extensible by plugins).
 */

import { channelSlug } from '@dirijen/web-sdk';
import type { CoordinationEventFormatterSpec } from '@dirijen/web-sdk/client';

export type CoordinationTone = 'success' | 'warning' | 'danger' | 'info' | 'neutral';

export interface ParticipantStateMetaCore {
  readonly label: string;
  readonly tone: CoordinationTone;
  readonly description: string;
  readonly sortRank: number;
}

export const PARTICIPANT_STATE_META = {
  queued: {
    label: 'Queued',
    tone: 'neutral',
    description: 'Waiting for a concurrency slot',
    sortRank: 1,
  },
  running: {
    label: 'Running',
    tone: 'info',
    description: 'Working on an active turn',
    sortRank: 2,
  },
  waiting: {
    label: 'Waiting for instruction',
    tone: 'neutral',
    description: 'Idle session ready for a handoff prompt or next round',
    sortRank: 3,
  },
  blocked: {
    label: 'Needs input',
    tone: 'warning',
    description: 'Blocked on a question, escalation, or attention request',
    sortRank: 4,
  },
  completed: {
    label: 'Completed',
    tone: 'success',
    description: 'Finished with a report',
    sortRank: 5,
  },
  failed: {
    label: 'Failed',
    tone: 'danger',
    description: 'Ended with an error',
    sortRank: 6,
  },
  cancelled: {
    label: 'Cancelled',
    tone: 'danger',
    description: 'Cancelled before completion',
    sortRank: 7,
  },
} as const satisfies Record<string, ParticipantStateMetaCore>;

export type ParticipantStateId = keyof typeof PARTICIPANT_STATE_META;

export function participantStateMetaCore(state: string): ParticipantStateMetaCore {
  return (
    (PARTICIPANT_STATE_META as Readonly<Record<string, ParticipantStateMetaCore>>)[state] ?? {
      label: state === '' ? 'Unknown' : state,
      tone: 'neutral',
      description: '',
      sortRank: 99,
    }
  );
}

export interface CoordinationMessageKindMetaCore {
  readonly label: string;
  readonly tone: CoordinationTone;
  readonly description: string;
  /** Inbox history group this kind rolls up into (e.g. updates). */
  readonly inboxGroup?: 'update' | undefined;
}

export const COORD_MESSAGE_KIND_META = {
  instruction: {
    label: 'Instruction',
    tone: 'info',
    description: 'Direct instruction',
    inboxGroup: 'update',
  },
  question: {
    label: 'Question',
    tone: 'warning',
    description: 'Blocking or non-blocking question',
  },
  answer: {
    label: 'Answer',
    tone: 'success',
    description: 'Reply to a question or escalation',
  },
  progress: {
    label: 'Progress',
    tone: 'neutral',
    description: 'Progress update',
    inboxGroup: 'update',
  },
  report: {
    label: 'Report',
    tone: 'success',
    description: 'Final outcome report',
    inboxGroup: 'update',
  },
  escalation: {
    label: 'Escalation',
    tone: 'danger',
    description: 'Escalated attention request',
  },
  notice: {
    label: 'Notice',
    tone: 'neutral',
    description: 'General notice',
    inboxGroup: 'update',
  },
} as const satisfies Record<string, CoordinationMessageKindMetaCore>;

export type CoordinationMessageKindId = keyof typeof COORD_MESSAGE_KIND_META;

/** Inbox "updates" filter kinds derived from kind metadata, never a separate list. */
const MESSAGE_KIND_META_BY_ID: Readonly<Record<string, CoordinationMessageKindMetaCore>> =
  COORD_MESSAGE_KIND_META;
export const COORD_UPDATE_MESSAGE_KINDS: readonly string[] = Object.entries(MESSAGE_KIND_META_BY_ID)
  .filter(([, meta]) => meta.inboxGroup === 'update')
  .map(([kind]) => kind);

export function messageKindMetaCore(kind: string): CoordinationMessageKindMetaCore {
  return (
    (COORD_MESSAGE_KIND_META as Readonly<Record<string, CoordinationMessageKindMetaCore>>)[kind] ?? {
      label: kind === '' ? 'Message' : kind,
      tone: 'neutral',
      description: '',
    }
  );
}

export interface CoordinationEventFormatterCore extends CoordinationEventFormatterSpec {
  readonly tone: CoordinationTone;
}

export type CoordinationEventCategory =
  | 'all'
  | 'lifecycle'
  | 'messages'
  | 'attention'
  | 'workspace'
  | 'state'
  | 'recipes';

import { classifyAnswer, summarizeMessageBody } from './message-text.ts';

function textField(data: Readonly<Record<string, unknown>>, key: string): string | undefined {
  const value = data[key];
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
}

function numberField(data: Readonly<Record<string, unknown>>, key: string): number | undefined {
  const value = data[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function titleCaseRecipe(type: string, data?: Readonly<Record<string, unknown>>): string {
  const parts = type.split('.').filter((part) => part !== '');
  if (parts[0] === 'recipe' && parts[1] === 'workflow' && parts[2] === 'step') {
    const stepId = (data !== undefined ? textField(data, 'stepId') : undefined) ?? parts[4];
    const phase = parts[3] ?? 'step';
    return stepId ? `Workflow · step · ${phase} · ${stepId}` : `Workflow · step · ${phase}`;
  }
  if (parts[0] === 'recipe' && parts[1] === 'council') {
    const round = data !== undefined ? numberField(data, 'round') : undefined;
    const action = parts.slice(2).join(' ').replace(/[_-]+/g, ' ');
    return round !== undefined
      ? `Council round ${round}${action ? ` · ${action}` : ''}`
      : `Council ${action}`;
  }
  if (parts[0] === 'recipe' && parts[1] === 'review') {
    const round = data !== undefined ? numberField(data, 'round') : undefined;
    const action = parts.slice(2).join(' ').replace(/[_-]+/g, ' ');
    return round !== undefined
      ? `Pair review pass ${round}${action ? ` · ${action}` : ''}`
      : `Pair review ${action}`;
  }
  if (parts[0] === 'recipe' && parts[1] === 'swarm') {
    const action = parts.slice(2).join(' ').replace(/[_-]+/g, ' ');
    return `Swarm ${action || 'update'}`;
  }
  const subject = parts
    .slice(1)
    .map((part) => part.replace(/[_-]+/g, ' '))
    .join(' · ');
  return subject === '' ? type : `${subject.charAt(0).toUpperCase()}${subject.slice(1)}`;
}

export const COORD_JOURNAL_FORMATTERS = [
  {
    id: 'run.created',
    category: 'lifecycle',
    match: (type) => type === 'run.created',
    title: (ctx) => {
      const kind = textField(ctx.data, 'kind');
      const title = textField(ctx.data, 'title');
      if (title !== undefined) return `Run started · ${title}`;
      return kind !== undefined ? `${kind} run started` : 'Run started';
    },
    summary: (ctx) => textField(ctx.data, 'cwd'),
    tone: 'info',
  },
  {
    id: 'run.updated',
    category: 'lifecycle',
    match: (type) => type === 'run.updated',
    title: (ctx) => textField(ctx.data, 'title') ?? 'Run updated',
    summary: (ctx) => textField(ctx.data, 'state'),
    tone: 'info',
  },
  {
    id: 'run.closed',
    category: 'lifecycle',
    match: (type) => type === 'run.closed',
    title: (ctx) => `Run closed (${textField(ctx.data, 'state') ?? 'completed'})`,
    summary: (ctx) => textField(ctx.data, 'reason'),
    tone: 'neutral',
  },
  {
    id: 'participant.spawned',
    category: 'lifecycle',
    match: (type) => type === 'participant.spawned',
    title: (ctx) => {
      if (ctx.data['origin'] === true) return 'Coordinator started';
      if (ctx.data['attached'] === true) return 'Session attached';
      return ctx.data['deferred'] === true ? 'Deferred agent created' : 'Agent spawned';
    },
    summary: (ctx) => {
      const role = textField(ctx.data, 'role');
      const profile = textField(ctx.data, 'profileId');
      return [role, profile !== undefined ? `profile ${profile}` : undefined].filter(Boolean).join(' · ');
    },
    tone: 'info',
  },
  {
    id: 'participant.prompted',
    category: 'lifecycle',
    match: (type) => type === 'participant.prompted',
    title: (ctx) => {
      const turn = numberField(ctx.data, 'turnCount');
      return turn !== undefined ? `Turn ${turn} prompted` : 'Prompted';
    },
    tone: 'info',
  },
  {
    id: 'participant.turn.started',
    category: 'lifecycle',
    match: (type) => type === 'participant.turn.started',
    title: (ctx) => {
      const turn = numberField(ctx.data, 'turnCount');
      return turn !== undefined ? `Turn ${turn} started` : 'Turn started';
    },
    tone: 'info',
  },
  {
    id: 'participant.blocked',
    category: 'attention',
    match: (type) => type === 'participant.blocked',
    title: () => 'Waiting on input',
    summary: (ctx) => textField(ctx.data, 'reason') ?? textField(ctx.data, 'title'),
    tone: 'warning',
  },
  {
    id: 'participant.turn.completed',
    category: 'lifecycle',
    match: (type) => type === 'participant.turn.completed',
    title: () => 'Turn completed',
    tone: 'success',
  },
  {
    id: 'participant.turn.failed',
    category: 'lifecycle',
    match: (type) => type === 'participant.turn.failed',
    title: () => 'Turn failed',
    summary: (ctx) => textField(ctx.data, 'message'),
    tone: 'danger',
  },
  {
    id: 'participant.settled',
    category: 'lifecycle',
    match: (type) => type === 'participant.settled',
    title: (ctx) => `Done (${textField(ctx.data, 'state') ?? 'done'})`,
    summary: (ctx) => textField(ctx.data, 'summary') ?? textField(ctx.data, 'error'),
    tone: 'success',
  },
  {
    id: 'participant.cancelled',
    category: 'lifecycle',
    match: (type) => type === 'participant.cancelled',
    title: () => 'Cancelled',
    summary: (ctx) => textField(ctx.data, 'reason'),
    tone: 'danger',
  },
  {
    id: 'message.sent',
    category: 'messages',
    match: (type) => type === 'message.sent',
    title: (ctx) =>
      `Message sent${textField(ctx.data, 'kind') !== undefined ? ` (${textField(ctx.data, 'kind')})` : ''}`,
    summary: (ctx) => textField(ctx.data, 'body'),
    tone: 'info',
  },
  {
    id: 'message.channel',
    category: 'messages',
    match: (type) => type === 'message.channel',
    title: (ctx) => {
      const raw = textField(ctx.data, 'channel') ?? textField(ctx.data, 'to') ?? 'channel';
      return `#${channelSlug(raw)}`;
    },
    summary: (ctx) => textField(ctx.data, 'body'),
    tone: 'info',
  },
  {
    id: 'message.question',
    category: 'attention',
    match: (type) => type === 'message.question',
    title: () => 'Question asked',
    summary: (ctx) => textField(ctx.data, 'question'),
    tone: 'warning',
  },
  {
    id: 'message.answered',
    category: 'messages',
    match: (type) => type === 'message.answered',
    title: () => 'Answered',
    summary: (ctx) => textField(ctx.data, 'answer'),
    tone: 'success',
  },
  {
    id: 'message.expired',
    category: 'messages',
    match: (type) => type === 'message.expired',
    title: () => 'Message expired',
    tone: 'neutral',
  },
  {
    id: 'attention.escalated',
    category: 'attention',
    match: (type) => type === 'attention.escalated',
    title: (ctx) => {
      const messageId = textField(ctx.data, 'messageId');
      const message = messageId !== undefined ? ctx.messageById?.get(messageId) : undefined;
      const attentionKind =
        typeof message?.meta?.['attentionKind'] === 'string'
          ? message.meta['attentionKind']
          : textField(ctx.data, 'kind');
      const delegatedAllowed =
        typeof message?.meta?.['delegatedAllowed'] === 'boolean'
          ? message.meta['delegatedAllowed']
          : typeof ctx.data['delegatedAllowed'] === 'boolean'
            ? ctx.data['delegatedAllowed']
            : undefined;
      if (attentionKind === 'question') return 'Question escalated to parent';
      if (delegatedAllowed === false) return 'Needs approval';
      if (attentionKind === 'permission') return 'Permission requested';
      return 'Escalated to parent';
    },
    summary: (ctx) => {
      const messageId = textField(ctx.data, 'messageId');
      const message = messageId !== undefined ? ctx.messageById?.get(messageId) : undefined;
      return summarizeMessageBody(message?.body) ?? textField(ctx.data, 'title');
    },
    tone: 'danger',
  },
  {
    id: 'attention.resolved',
    category: 'attention',
    match: (type) => type.startsWith('attention.resolved'),
    title: () => 'Attention resolved',
    summary: (ctx) => {
      const messageId = textField(ctx.data, 'messageId');
      const message = messageId !== undefined ? ctx.messageById?.get(messageId) : undefined;
      const answer = message?.answer?.trim();
      if (answer !== undefined && answer !== '') {
        const attentionKind = message?.meta?.['attentionKind'];
        if (attentionKind === 'permission') {
          const verdict = classifyAnswer(answer);
          if (verdict === 'approved') return `Approved · ${answer}`;
          if (verdict === 'denied') return `Denied · ${answer}`;
        }
        return answer;
      }
      return textField(ctx.data, 'outcome');
    },
    tone: 'success',
  },
  {
    id: 'workspace.created',
    category: 'workspace',
    match: (type) => type === 'workspace.created',
    title: () => 'Worktree created',
    summary: (ctx) => textField(ctx.data, 'branch'),
    tone: 'info',
  },
  {
    id: 'workspace.integrated',
    category: 'workspace',
    match: (type) => type === 'workspace.integrated',
    title: (ctx) => `Worktree integrated (${textField(ctx.data, 'strategy') ?? 'merge'})`,
    tone: 'success',
  },
  {
    id: 'workspace.discarded',
    category: 'workspace',
    match: (type) => type === 'workspace.discarded',
    title: () => 'Worktree discarded',
    tone: 'neutral',
  },
  {
    id: 'state.updated',
    category: 'state',
    match: (type) => type === 'state.updated',
    title: (ctx) => {
      const key = textField(ctx.data, 'key') ?? 'key';
      const version = numberField(ctx.data, 'version');
      return version !== undefined ? `${key} · v${version}` : `State updated · ${key}`;
    },
    summary: (ctx) => textField(ctx.data, 'updatedBy'),
    tone: 'info',
  },
  {
    id: 'state.deleted',
    category: 'state',
    match: (type) => type === 'state.deleted',
    title: (ctx) => `Deleted ${textField(ctx.data, 'key') ?? 'state key'}`,
    summary: (ctx) => textField(ctx.data, 'updatedBy'),
    tone: 'neutral',
  },
] as const satisfies readonly CoordinationEventFormatterCore[];

export type CoordinationJournalFormatterId = (typeof COORD_JOURNAL_FORMATTERS)[number]['id'];

export function coordinationEventFormatterForCore(
  type: string,
  extra: readonly CoordinationEventFormatterCore[] = [],
): CoordinationEventFormatterCore {
  for (const formatter of extra) {
    if (formatter.match(type)) return formatter;
  }
  for (const formatter of COORD_JOURNAL_FORMATTERS) {
    if (formatter.match(type)) return formatter;
  }
  if (type.startsWith('recipe.')) {
    return {
      id: `recipe:${type}`,
      category: 'recipes',
      match: () => true,
      title: (ctx) => titleCaseRecipe(type, ctx.data),
      summary: (ctx) =>
        textField(ctx.data, 'summary') ?? textField(ctx.data, 'phase') ?? textField(ctx.data, 'stepId'),
      tone: 'neutral',
    };
  }
  return {
    id: `generic:${type}`,
    category: 'lifecycle',
    match: () => true,
    title: () => type,
    tone: 'neutral',
  };
}

export const COORDINATION_EVENT_CATEGORIES: readonly {
  readonly id: CoordinationEventCategory;
  readonly label: string;
}[] = [
  { id: 'all', label: 'All types' },
  { id: 'lifecycle', label: 'Lifecycle' },
  { id: 'messages', label: 'Messages' },
  { id: 'attention', label: 'Attention' },
  { id: 'state', label: 'State' },
  { id: 'workspace', label: 'Workspace' },
  { id: 'recipes', label: 'Recipes' },
];
