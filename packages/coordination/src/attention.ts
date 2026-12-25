/**
 * P8 — Attention Bridge.
 *
 * Bridges `@dirijen/runtime` `AttentionRequest`s into mailbox `escalation`
 * messages so either an authorized parent/coordinator or a human can answer
 * with first-answer-wins `Acceptance` semantics.
 */

import type { AttentionOutcome, AttentionRequest, Dirijen } from '@dirijen/protocol';
import { participantAddress } from './ids.ts';
import type { JournalService } from './journal.ts';
import { transitionParticipant } from './participant-fsm.ts';
import type { CoordStore } from './store.ts';
import {
  type AttentionBridgePort,
  CoordError,
  type CoordHooksPort,
  type CoordMessage,
  type MailboxPort,
  type MessageId,
  type ParticipantId,
} from './types.ts';

export type EscalationPolicy = (request: AttentionRequest) => boolean;

export const DEFAULT_ESCALATION_DELEGATION_POLICY: EscalationPolicy = (request) => {
  if (request.kind === 'question' || request.kind === 'plan') return true;
  if (request.kind === 'permission') {
    const hasDangerous = request.options?.some((opt) => opt.severity === 'dangerous') ?? false;
    return !hasDangerous;
  }
  return false;
};

export interface AttentionBridgeOptions {
  readonly store: CoordStore;
  readonly journal: JournalService;
  readonly mailbox: MailboxPort;
  readonly dirijen?: Dirijen;
  readonly hooks?: CoordHooksPort;
  readonly delegationPolicy?: EscalationPolicy;
  readonly onEscalated?: (message: CoordMessage, eventSeq?: number) => void;
  readonly now?: () => number;
  /** Max detail characters stored in the escalation event. Default 1000. */
  readonly maxDetailChars?: number;
  /** Tail size scanned for an existing attention.resolved event. Default 200. */
  readonly resolvedLookbackLimit?: number;
}

export const DEFAULT_ATTENTION_DETAIL_MAX_CHARS = 1000;
export const DEFAULT_ATTENTION_RESOLVED_LOOKBACK = 200;

/**
 * Composes the mailbox body for an escalation while avoiding repeated text when
 * a harness sends the same payload as both title and detail.
 */
export function composeEscalationBody(title: string, detail: string | undefined): string {
  if (detail === undefined) return title;
  const trimmedTitle = title.trim();
  const trimmedDetail = detail.trim();
  if (trimmedDetail === '') return title;
  if (trimmedDetail === trimmedTitle || (trimmedTitle !== '' && trimmedDetail.startsWith(trimmedTitle))) {
    return detail;
  }
  return `${title}\n${detail}`;
}

export function attentionOutcomeSummary(outcome: AttentionOutcome): string {
  switch (outcome.type) {
    case 'selected':
      return outcome.optionId;
    case 'answers':
      return JSON.stringify(outcome.values);
    case 'submitted':
      return JSON.stringify(outcome.values);
    case 'approved':
      return 'approved';
    case 'rejected':
      return 'rejected';
    case 'cancelled':
      return 'cancelled';
    case 'timed_out':
      return 'timed_out';
    case 'deferred':
      return 'deferred';
  }
}

export function createAttentionBridge(opts: AttentionBridgeOptions): AttentionBridgePort {
  const { store, journal, mailbox, dirijen, hooks, onEscalated } = opts;
  const delegationPolicy = opts.delegationPolicy ?? DEFAULT_ESCALATION_DELEGATION_POLICY;
  const now = opts.now ?? (() => Date.now());
  const maxDetailChars = Math.max(1, Math.floor(opts.maxDetailChars ?? DEFAULT_ATTENTION_DETAIL_MAX_CHARS));
  const resolvedLookbackLimit = Math.max(
    1,
    Math.floor(opts.resolvedLookbackLimit ?? DEFAULT_ATTENTION_RESOLVED_LOOKBACK),
  );

  const escalate: AttentionBridgePort['escalate'] = async (
    participantId: ParticipantId,
    request: AttentionRequest,
  ): Promise<CoordMessage> => {
    const participant = store.getParticipant(participantId);
    if (!participant) {
      throw new CoordError('PARTICIPANT_NOT_FOUND', `no participant '${participantId}'`);
    }
    if (hooks?.beforeEscalate !== undefined) {
      const decision = await hooks.beforeEscalate({ participant, request });
      if (decision?.cancel === true) {
        throw new CoordError('UNAUTHORISED', decision.reason ?? 'escalation rejected by hook');
      }
    }

    transitionParticipant(
      store,
      participantId,
      'blocked',
      (cur) => {
        if (cur.state !== 'running' && cur.state !== 'waiting') return null;
        return { updatedAt: now() };
      },
      { skipIfTerminal: true },
    );

    const targetId = participant.parentId ?? participant.rootId;
    const optionLabels = request.options?.map((o) => `${o.id}: ${o.label}`);
    const optionIds = request.options?.map((o) => o.id);
    const body = composeEscalationBody(request.title, request.detail);
    const delegatedAllowed = delegationPolicy(request);

    const message = await mailbox.send({
      from: participant.address,
      to: participantAddress(targetId),
      rootId: participant.rootId,
      kind: 'escalation',
      body,
      ...(optionLabels !== undefined && optionLabels.length > 0 ? { options: optionLabels } : {}),
      meta: {
        sessionId: request.sessionId,
        requestId: request.id,
        generation: request.generation,
        attentionKind: request.kind,
        behaviour: request.behaviour ?? 'blocking',
        delegatedAllowed,
        ...(optionIds !== undefined ? { optionIds } : {}),
        ...(request.questions !== undefined ? { questions: request.questions } : {}),
        ...(request.meta !== undefined ? { requestMeta: request.meta } : {}),
      },
    });

    const escalated = await journal.append({
      type: 'attention.escalated',
      rootId: participant.rootId,
      subjectId: participant.id,
      data: {
        participantId: participant.id,
        messageId: message.id,
        requestId: request.id,
        generation: request.generation,
        kind: request.kind,
        behaviour: request.behaviour ?? 'blocking',
        title: request.title,
        ...(request.detail !== undefined
          ? {
              detail:
                request.detail.length > maxDetailChars
                  ? `${request.detail.slice(0, maxDetailChars - 1)}…`
                  : request.detail,
            }
          : {}),
        ...(request.options !== undefined
          ? {
              options: request.options.map((option) => ({
                id: option.id,
                label: option.label,
                kind: option.kind,
              })),
            }
          : {}),
        ...(optionIds !== undefined ? { optionIds } : {}),
        delegatedAllowed,
      },
    });

    onEscalated?.(message, escalated.seq);

    return message;
  };

  const resolve: AttentionBridgePort['resolve'] = async (
    messageId: MessageId,
    outcome: AttentionOutcome,
  ): Promise<void> => {
    const message = store.getMessage(messageId);
    if (!message) {
      throw new CoordError('MESSAGE_NOT_FOUND', `no message '${messageId}'`);
    }
    if (message.kind !== 'escalation') {
      throw new CoordError('INVALID_STATE', `message '${messageId}' is not an escalation`);
    }
    if (message.status !== 'pending' && message.status !== 'delivered') {
      throw new CoordError('INVALID_STATE', `escalation '${messageId}' is already ${message.status}`);
    }

    const sessionId = typeof message.meta?.['sessionId'] === 'string' ? message.meta['sessionId'] : undefined;
    const requestId = typeof message.meta?.['requestId'] === 'string' ? message.meta['requestId'] : undefined;
    const generation =
      typeof message.meta?.['generation'] === 'number' ? message.meta['generation'] : undefined;

    if (dirijen && sessionId !== undefined && requestId !== undefined && generation !== undefined) {
      const acceptance = await dirijen.attention.answer(sessionId, requestId, generation, outcome);
      if (acceptance !== 'accepted') {
        throw new CoordError(
          'INVALID_STATE',
          `attention answer rejected (${acceptance}) for request '${requestId}'`,
        );
      }
    }

    const current = store.getMessage(messageId);
    if (current !== null && (current.status === 'pending' || current.status === 'delivered')) {
      try {
        await mailbox.reply(messageId, {
          answer: attentionOutcomeSummary(outcome),
          from: message.to,
        });
      } catch (error) {
        // The runtime attention event listener may reconcile the mailbox first.
        if (!(error instanceof CoordError) || error.code !== 'INVALID_STATE') throw error;
      }
    }

    const participant = store.getParticipantByAddress(message.from);
    if (participant) {
      transitionParticipant(
        store,
        participant.id,
        'running',
        (cur) => {
          if (cur.state !== 'blocked') return null;
          const remainingEscalations = store.listMessages({
            from: participant.address,
            rootId: participant.rootId,
            kind: ['escalation'],
            status: ['pending', 'delivered'],
            limit: 1,
          });
          if (remainingEscalations.length > 0) return null;
          return { updatedAt: now() };
        },
        { skipIfTerminal: true },
      );
      const existingResolved = store
        .readEvents({
          rootId: participant.rootId,
          types: ['attention.resolved'],
          tail: true,
          limit: resolvedLookbackLimit,
        })
        .events.some(
          (event) =>
            event.data['requestId'] === requestId ||
            (requestId === undefined && event.data['messageId'] === messageId),
        );
      if (!existingResolved) {
        await journal.append({
          type: 'attention.resolved',
          rootId: participant.rootId,
          subjectId: participant.id,
          data: {
            participantId: participant.id,
            messageId,
            requestId,
            outcome: outcome.type,
          },
        });
      }
    }
  };

  return { escalate, resolve };
}
