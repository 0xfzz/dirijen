/**
 * Declarative coordination UI registries: participant state metadata, message
 * kind metadata, and humanized journal event formatters (extensible by plugins).
 */

import { channelSlug } from '@dirijen/web-sdk';
import type { CoordinationEventFormatterSpec } from '@dirijen/web-sdk/client';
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

export type CoordinationTone = 'success' | 'warning' | 'danger' | 'info' | 'neutral';

export interface ParticipantStateMeta {
  readonly label: string;
  readonly tone: CoordinationTone;
  readonly icon: Icon;
  readonly description: string;
  readonly sortRank: number;
}

export const PARTICIPANT_STATE_META: Readonly<Record<string, ParticipantStateMeta>> = {
  queued: {
    label: 'Queued',
    tone: 'neutral',
    icon: Clock,
    description: 'Waiting for a concurrency slot',
    sortRank: 1,
  },
  running: {
    label: 'Running',
    tone: 'info',
    icon: CircleNotch,
    description: 'Working on an active turn',
    sortRank: 2,
  },
  waiting: {
    label: 'Waiting for instruction',
    tone: 'neutral',
    icon: PauseCircle,
    description: 'Idle session ready for a handoff prompt or next round',
    sortRank: 3,
  },
  blocked: {
    label: 'Needs input',
    tone: 'warning',
    icon: WarningCircle,
    description: 'Blocked on a question, escalation, or attention request',
    sortRank: 4,
  },
  completed: {
    label: 'Completed',
    tone: 'success',
    icon: CheckCircle,
    description: 'Finished with a report',
    sortRank: 5,
  },
  failed: {
    label: 'Failed',
    tone: 'danger',
    icon: XCircle,
    description: 'Ended with an error',
    sortRank: 6,
  },
  cancelled: {
    label: 'Cancelled',
    tone: 'danger',
    icon: Prohibit,
    description: 'Cancelled before completion',
    sortRank: 7,
  },
};

export function participantStateMeta(state: string): ParticipantStateMeta {
  return (
    PARTICIPANT_STATE_META[state] ?? {
      label: state === '' ? 'Unknown' : state,
      tone: 'neutral',
      icon: Clock,
      description: '',
      sortRank: 99,
    }
  );
}

export interface CoordinationMessageKindMeta {
  readonly label: string;
  readonly tone: CoordinationTone;
  readonly icon: Icon;
  readonly description: string;
}

export const COORD_MESSAGE_KIND_META: Readonly<Record<string, CoordinationMessageKindMeta>> = {
  instruction: {
    label: 'Instruction',
    tone: 'info',
    icon: ArrowRight,
    description: 'Direct instruction',
  },
  question: {
    label: 'Question',
    tone: 'warning',
    icon: Question,
    description: 'Blocking or non-blocking question',
  },
  answer: {
    label: 'Answer',
    tone: 'success',
    icon: ChatCircleDots,
    description: 'Reply to a question or escalation',
  },
  progress: {
    label: 'Progress',
    tone: 'neutral',
    icon: Clock,
    description: 'Progress update',
  },
  report: {
    label: 'Report',
    tone: 'success',
    icon: CheckCircle,
    description: 'Final outcome report',
  },
  escalation: {
    label: 'Escalation',
    tone: 'danger',
    icon: HandPalm,
    description: 'Escalated attention request',
  },
  notice: {
    label: 'Notice',
    tone: 'neutral',
    icon: LinkSimple,
    description: 'General notice',
  },
};

export function messageKindMeta(kind: string): CoordinationMessageKindMeta {
  return (
    COORD_MESSAGE_KIND_META[kind] ?? {
      label: kind === '' ? 'Message' : kind,
      tone: 'neutral',
      icon: ChatCircleDots,
      description: '',
    }
  );
}

export interface CoordinationEventFormatter extends CoordinationEventFormatterSpec {
  readonly icon: Icon;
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

export const COORD_JOURNAL_FORMATTERS: readonly CoordinationEventFormatter[] = [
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
    icon: PlayCircle,
    tone: 'info',
  },
  {
    id: 'run.updated',
    category: 'lifecycle',
    match: (type) => type === 'run.updated',
    title: (ctx) => textField(ctx.data, 'title') ?? 'Run updated',
    summary: (ctx) => textField(ctx.data, 'state'),
    icon: ArrowRight,
    tone: 'info',
  },
  {
    id: 'run.closed',
    category: 'lifecycle',
    match: (type) => type === 'run.closed',
    title: (ctx) => `Run closed (${textField(ctx.data, 'state') ?? 'completed'})`,
    summary: (ctx) => textField(ctx.data, 'reason'),
    icon: CheckCircle,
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
    icon: GitBranch,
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
    icon: ArrowRight,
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
    icon: CircleNotch,
    tone: 'info',
  },
  {
    id: 'participant.blocked',
    category: 'attention',
    match: (type) => type === 'participant.blocked',
    title: () => 'Waiting on input',
    summary: (ctx) => textField(ctx.data, 'reason') ?? textField(ctx.data, 'title'),
    icon: PauseCircle,
    tone: 'warning',
  },
  {
    id: 'participant.turn.completed',
    category: 'lifecycle',
    match: (type) => type === 'participant.turn.completed',
    title: () => 'Turn completed',
    icon: CheckCircle,
    tone: 'success',
  },
  {
    id: 'participant.turn.failed',
    category: 'lifecycle',
    match: (type) => type === 'participant.turn.failed',
    title: () => 'Turn failed',
    summary: (ctx) => textField(ctx.data, 'message'),
    icon: XCircle,
    tone: 'danger',
  },
  {
    id: 'participant.settled',
    category: 'lifecycle',
    match: (type) => type === 'participant.settled',
    title: (ctx) => `Done (${textField(ctx.data, 'state') ?? 'done'})`,
    summary: (ctx) => textField(ctx.data, 'summary') ?? textField(ctx.data, 'error'),
    icon: CheckCircle,
    tone: 'success',
  },
  {
    id: 'participant.cancelled',
    category: 'lifecycle',
    match: (type) => type === 'participant.cancelled',
    title: () => 'Cancelled',
    summary: (ctx) => textField(ctx.data, 'reason'),
    icon: Prohibit,
    tone: 'danger',
  },
  {
    id: 'message.sent',
    category: 'messages',
    match: (type) => type === 'message.sent',
    title: (ctx) =>
      `Message sent${textField(ctx.data, 'kind') !== undefined ? ` (${textField(ctx.data, 'kind')})` : ''}`,
    summary: (ctx) => textField(ctx.data, 'body'),
    icon: ChatCircleDots,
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
    icon: Hash,
    tone: 'info',
  },
  {
    id: 'message.question',
    category: 'attention',
    match: (type) => type === 'message.question',
    title: () => 'Question asked',
    summary: (ctx) => textField(ctx.data, 'question'),
    icon: Question,
    tone: 'warning',
  },
  {
    id: 'message.answered',
    category: 'messages',
    match: (type) => type === 'message.answered',
    title: () => 'Answered',
    summary: (ctx) => textField(ctx.data, 'answer'),
    icon: ChatCircleDots,
    tone: 'success',
  },
  {
    id: 'message.expired',
    category: 'messages',
    match: (type) => type === 'message.expired',
    title: () => 'Message expired',
    icon: Clock,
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
    icon: HandPalm,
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
    icon: CheckCircle,
    tone: 'success',
  },
  {
    id: 'workspace.created',
    category: 'workspace',
    match: (type) => type === 'workspace.created',
    title: () => 'Worktree created',
    summary: (ctx) => textField(ctx.data, 'branch'),
    icon: GitBranch,
    tone: 'info',
  },
  {
    id: 'workspace.integrated',
    category: 'workspace',
    match: (type) => type === 'workspace.integrated',
    title: (ctx) => `Worktree integrated (${textField(ctx.data, 'strategy') ?? 'merge'})`,
    icon: CheckCircle,
    tone: 'success',
  },
  {
    id: 'workspace.discarded',
    category: 'workspace',
    match: (type) => type === 'workspace.discarded',
    title: () => 'Worktree discarded',
    icon: Prohibit,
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
    icon: Database,
    tone: 'info',
  },
  {
    id: 'state.deleted',
    category: 'state',
    match: (type) => type === 'state.deleted',
    title: (ctx) => `Deleted ${textField(ctx.data, 'key') ?? 'state key'}`,
    summary: (ctx) => textField(ctx.data, 'updatedBy'),
    icon: Trash,
    tone: 'neutral',
  },
];

export function coordinationEventFormatterFor(
  type: string,
  extra: readonly CoordinationEventFormatter[] = [],
): CoordinationEventFormatter {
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
      icon: GitBranch,
      tone: 'neutral',
    };
  }
  return {
    id: `generic:${type}`,
    category: 'lifecycle',
    match: () => true,
    title: () => type,
    icon: Clock,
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
