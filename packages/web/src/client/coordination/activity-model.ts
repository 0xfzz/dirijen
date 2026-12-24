/**
 * Pure coordination activity correlation: resolves participants by id/address
 * and folds protocol sequences (escalation + resolution, question + answer,
 * report + settlement + turn-complete) into concise semantic rows while
 * preserving every underlying journal event for disclosure.
 */

import type { CoordJournalEventDto, CoordMessageDto, CoordParticipantDto } from '@dirijen/web-sdk/client';
import { capitalize } from '@dirijen/web-sdk/ui/format';
import { classifyAnswer, summarizeMessageBody } from './message-text.ts';
import {
  type CoordinationEventFormatterCore as CoordinationEventFormatter,
  type CoordinationTone,
  coordinationEventFormatterForCore as coordinationEventFormatterFor,
} from './registry-core.ts';

export interface ParticipantIndex {
  readonly byId: ReadonlyMap<string, CoordParticipantDto>;
  readonly byAddress: ReadonlyMap<string, CoordParticipantDto>;
  resolve(ref: string | null | undefined): CoordParticipantDto | undefined;
}

export function buildParticipantIndex(participants: readonly CoordParticipantDto[]): ParticipantIndex {
  const byId = new Map<string, CoordParticipantDto>();
  const byAddress = new Map<string, CoordParticipantDto>();
  for (const participant of participants) {
    byId.set(participant.id, participant);
    byAddress.set(participant.address, participant);
  }
  const resolve = (ref: string | null | undefined): CoordParticipantDto | undefined => {
    const key = ref?.trim();
    if (key === undefined || key === '') return undefined;
    return (
      byId.get(key) ??
      byAddress.get(key) ??
      (key.startsWith('agent:') ? byId.get(key.slice('agent:'.length)) : undefined)
    );
  };
  return { byId, byAddress, resolve };
}

export interface ResolvedEventParticipants {
  readonly primary: CoordParticipantDto | undefined;
  readonly secondary: CoordParticipantDto | undefined;
}

function stringField(data: Readonly<Record<string, unknown>>, key: string): string | undefined {
  const value = data[key];
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
}

export function resolveEventParticipants(
  event: CoordJournalEventDto,
  index: ParticipantIndex,
): ResolvedEventParticipants {
  const data = event.data;
  const from = stringField(data, 'from');
  const to = stringField(data, 'to');
  const participantId = stringField(data, 'participantId');
  if (event.type.startsWith('message.')) {
    const primary = index.resolve(from) ?? index.resolve(event.subjectId) ?? index.resolve(participantId);
    return { primary, secondary: index.resolve(to) };
  }
  const primary =
    index.resolve(event.subjectId) ??
    index.resolve(participantId) ??
    index.resolve(from) ??
    index.resolve(stringField(data, 'updatedBy'));
  return { primary, secondary: index.resolve(to) };
}

/** Every resolved participant id referenced by an event's subject or payload addresses. */
export function eventParticipantIds(event: CoordJournalEventDto, index: ParticipantIndex): readonly string[] {
  const ids = new Set<string>();
  const refs = [
    event.subjectId,
    stringField(event.data, 'participantId'),
    stringField(event.data, 'from'),
    stringField(event.data, 'to'),
    stringField(event.data, 'updatedBy'),
  ];
  for (const ref of refs) {
    const found = index.resolve(ref);
    if (found !== undefined) ids.add(found.id);
  }
  return [...ids];
}

export function eventInvolvesParticipant(
  event: CoordJournalEventDto,
  participant: CoordParticipantDto,
  index: ParticipantIndex,
): boolean {
  const refs = [
    event.subjectId,
    stringField(event.data, 'participantId'),
    stringField(event.data, 'from'),
    stringField(event.data, 'to'),
    stringField(event.data, 'updatedBy'),
  ];
  if (refs.some((ref) => ref === participant.id || ref === participant.address)) return true;
  return eventParticipantIds(event, index).includes(participant.id);
}

export function eventMatchesParticipant(
  event: CoordJournalEventDto,
  selected: CoordParticipantDto,
  index: ParticipantIndex,
): boolean {
  return eventInvolvesParticipant(event, selected, index);
}

export type CorrelatedActivityKind =
  | 'escalation'
  | 'question'
  | 'completion'
  | 'spawn'
  | 'message'
  | 'attention'
  | 'workspace'
  | 'lifecycle'
  | 'event';

export interface CorrelatedActivityItem {
  readonly id: string;
  readonly kind: CorrelatedActivityKind;
  /** Primary journal event type for icon/raw references. */
  readonly eventType: string;
  readonly title: string;
  readonly summary: string | undefined;
  readonly tone: CoordinationTone;
  readonly category: string;
  /** Latest timestamp in the correlated sequence. */
  readonly at: number;
  readonly firstTs: number;
  readonly firstSeq: number;
  readonly lastSeq: number;
  readonly participantId: string | undefined;
  readonly participantIds: readonly string[];
  /** Underlying journal events, preserved oldest-first for expansion and Raw parity. */
  readonly events: readonly CoordJournalEventDto[];
  readonly messageId: string | undefined;
  readonly outcome: string | undefined;
}

export interface CorrelateActivityOptions {
  readonly formatterFor?: (type: string) => CoordinationEventFormatter;
  readonly messageById?: ReadonlyMap<string, CoordMessageDto>;
}

interface ActivityBucket {
  readonly kind: 'escalation' | 'question';
  readonly messageId: string | undefined;
  readonly events: CoordJournalEventDto[];
}

function sortEvents(events: readonly CoordJournalEventDto[]): CoordJournalEventDto[] {
  return [...events].sort((a, b) => a.seq - b.seq);
}

function minTs(events: readonly CoordJournalEventDto[]): number {
  return events.reduce((min, event) => Math.min(min, event.ts), events[0]?.ts ?? 0);
}

function maxTs(events: readonly CoordJournalEventDto[]): number {
  return events.reduce((max, event) => Math.max(max, event.ts), events[0]?.ts ?? 0);
}

function collectParticipantIds(
  events: readonly CoordJournalEventDto[],
  index: ParticipantIndex,
  extraRefs: readonly (string | undefined)[],
): { participantId: string | undefined; participantIds: readonly string[] } {
  const ids = new Set<string>();
  for (const event of events) {
    for (const id of eventParticipantIds(event, index)) ids.add(id);
  }
  for (const ref of extraRefs) {
    const found = index.resolve(ref);
    if (found !== undefined) ids.add(found.id);
  }
  const first = events[0];
  const primary = first !== undefined ? resolveEventParticipants(first, index).primary : undefined;
  return { participantId: primary?.id ?? [...ids][0], participantIds: [...ids] };
}

function messageKindFor(
  messageId: string | undefined,
  messageById: ReadonlyMap<string, CoordMessageDto>,
  eventKinds: ReadonlyMap<string, string>,
): string | undefined {
  if (messageId === undefined) return undefined;
  return messageById.get(messageId)?.kind ?? eventKinds.get(messageId);
}

function buildAskItem(
  bucket: ActivityBucket,
  index: ParticipantIndex,
  messageById: ReadonlyMap<string, CoordMessageDto>,
  answerByReplyTo: ReadonlyMap<string, CoordMessageDto>,
): CorrelatedActivityItem {
  const events = sortEvents(bucket.events);
  const isEscalation = bucket.kind === 'escalation';
  const messageId = bucket.messageId;
  const rootMessage = messageId !== undefined ? messageById.get(messageId) : undefined;
  const answerMessage = messageId !== undefined ? answerByReplyTo.get(messageId) : undefined;

  const sentEvent = events.find(
    (event) => event.type === 'message.sent' && stringField(event.data, 'kind') !== 'answer',
  );
  const questionEvent = events.find((event) => event.type === 'message.question');
  const answerSentEvent = events.find(
    (event) => event.type === 'message.sent' && stringField(event.data, 'kind') === 'answer',
  );
  const answeredEvent = events.find((event) => event.type === 'message.answered');
  const expiredEvent = events.find((event) => event.type === 'message.expired');
  const escalatedEvent = events.find((event) => event.type === 'attention.escalated');
  const resolvedEvent = events.find((event) => event.type === 'attention.resolved');

  const requestBody =
    rootMessage?.body ??
    (sentEvent !== undefined ? stringField(sentEvent.data, 'body') : undefined) ??
    (questionEvent !== undefined ? stringField(questionEvent.data, 'question') : undefined);
  const requestSummary = summarizeMessageBody(requestBody);

  const answerRaw =
    rootMessage?.answer ??
    answerMessage?.answer ??
    (answerSentEvent !== undefined ? stringField(answerSentEvent.data, 'answer') : undefined) ??
    (answeredEvent !== undefined ? stringField(answeredEvent.data, 'answer') : undefined) ??
    answerMessage?.body;
  const answer = answerRaw?.trim();
  const hasAnswer = answer !== undefined && answer !== '';
  const expired = expiredEvent !== undefined || rootMessage?.status === 'expired';
  const resolved =
    hasAnswer ||
    answeredEvent !== undefined ||
    resolvedEvent !== undefined ||
    rootMessage?.status === 'answered' ||
    answerMessage !== undefined;
  const attentionKind =
    (typeof rootMessage?.meta?.['attentionKind'] === 'string'
      ? rootMessage.meta['attentionKind']
      : undefined) ??
    (escalatedEvent !== undefined ? stringField(escalatedEvent.data, 'kind') : undefined) ??
    (isEscalation ? undefined : 'question');

  let title: string;
  let tone: CoordinationTone;
  let eventType: string;
  if (isEscalation) {
    const permission = attentionKind === 'permission';
    if (resolved && hasAnswer) {
      const verdict = classifyAnswer(answer);
      if (permission) {
        title =
          verdict === 'approved'
            ? 'Permission approved'
            : verdict === 'denied'
              ? 'Permission denied'
              : 'Permission answered';
      } else if (attentionKind === 'question') {
        title = 'Question answered';
      } else {
        title =
          verdict === 'approved'
            ? 'Request approved'
            : verdict === 'denied'
              ? 'Request denied'
              : 'Escalation answered';
      }
      tone = verdict === 'denied' ? 'warning' : 'success';
    } else if (resolved) {
      title = permission ? 'Permission resolved' : 'Escalation resolved';
      tone = 'success';
    } else if (expired) {
      title = permission ? 'Permission expired' : 'Escalation expired';
      tone = 'neutral';
    } else {
      title = permission ? 'Permission requested' : 'Escalation requested';
      tone = 'warning';
    }
    eventType = resolved
      ? 'attention.resolved'
      : expired
        ? 'message.expired'
        : escalatedEvent !== undefined
          ? 'attention.escalated'
          : (sentEvent?.type ?? events[0]?.type ?? 'attention.escalated');
  } else {
    if (resolved) {
      title = 'Question answered';
      tone = 'success';
    } else if (expired) {
      title = 'Question expired';
      tone = 'neutral';
    } else {
      title = 'Question asked';
      tone = 'warning';
    }
    eventType = resolved
      ? 'message.answered'
      : expired
        ? 'message.expired'
        : (questionEvent?.type ?? events[0]?.type ?? 'message.question');
  }

  const summary =
    resolved && hasAnswer
      ? requestSummary !== undefined
        ? `${requestSummary} → ${answer}`
        : `→ ${answer}`
      : requestSummary;

  const askerRef =
    rootMessage?.from ??
    (sentEvent !== undefined ? stringField(sentEvent.data, 'from') : undefined) ??
    (questionEvent !== undefined ? stringField(questionEvent.data, 'from') : undefined) ??
    (escalatedEvent !== undefined ? stringField(escalatedEvent.data, 'participantId') : undefined) ??
    (answeredEvent !== undefined ? stringField(answeredEvent.data, 'to') : undefined) ??
    escalatedEvent?.subjectId ??
    answeredEvent?.subjectId;
  const responderRef =
    (answerSentEvent !== undefined ? stringField(answerSentEvent.data, 'from') : undefined) ??
    (answeredEvent !== undefined ? stringField(answeredEvent.data, 'from') : undefined) ??
    rootMessage?.to ??
    answerMessage?.from;
  const { participantId, participantIds } = collectParticipantIds(events, index, [
    askerRef,
    responderRef,
    rootMessage?.from,
    rootMessage?.to,
    answerMessage?.from,
    answerMessage?.to,
  ]);
  const primary = index.resolve(askerRef);
  const orderedIds =
    primary !== undefined && !participantIds.includes(primary.id)
      ? [primary.id, ...participantIds]
      : participantIds;

  return {
    id: `ask-${events[0]?.seq ?? 0}`,
    kind: bucket.kind,
    eventType,
    title,
    summary,
    tone,
    category: 'attention',
    at: maxTs(events),
    firstTs: minTs(events),
    firstSeq: events[0]?.seq ?? 0,
    lastSeq: events[events.length - 1]?.seq ?? 0,
    participantId: primary?.id ?? participantId,
    participantIds: orderedIds,
    events,
    messageId,
    outcome: resolved && hasAnswer ? answer : undefined,
  };
}

function buildCompletionItem(
  settled: CoordJournalEventDto,
  attached: readonly CoordJournalEventDto[],
  index: ParticipantIndex,
): CorrelatedActivityItem {
  const events = sortEvents([...attached, settled]);
  const data = settled.data;
  const participantIdRaw = stringField(data, 'participantId') ?? settled.subjectId;
  const primary = index.resolve(participantIdRaw);
  const state = stringField(data, 'state') ?? '';
  const outcomeRaw = stringField(data, 'outcome') ?? state;
  const reportEvent = events.find(
    (event) => event.type === 'message.sent' && stringField(event.data, 'kind') === 'report',
  );
  const cancelledEvent = events.find((event) => event.type === 'participant.cancelled');
  const failedEvent = events.find((event) => event.type === 'participant.turn.failed');
  const summaryRaw =
    stringField(data, 'summary') ??
    (reportEvent !== undefined ? stringField(reportEvent.data, 'body') : undefined) ??
    stringField(data, 'error') ??
    stringField(data, 'reason') ??
    (cancelledEvent !== undefined ? stringField(cancelledEvent.data, 'reason') : undefined) ??
    (failedEvent !== undefined ? stringField(failedEvent.data, 'message') : undefined) ??
    (failedEvent !== undefined ? stringField(failedEvent.data, 'reason') : undefined);

  let title: string;
  let tone: CoordinationTone;
  if (state === 'failed' || outcomeRaw === 'failed') {
    title = 'Failed';
    tone = 'danger';
  } else if (state === 'cancelled' || outcomeRaw === 'cancelled') {
    title = 'Cancelled';
    tone = 'neutral';
  } else if (state === 'blocked' || outcomeRaw === 'blocked') {
    title = 'Blocked';
    tone = 'warning';
  } else if (state === 'completed' || outcomeRaw === 'succeeded' || outcomeRaw === 'completed') {
    title = 'Completed';
    tone = 'success';
  } else {
    title = state !== '' ? capitalize(state) : 'Done';
    tone = 'neutral';
  }

  const ids = new Set<string>();
  for (const event of events) {
    for (const id of eventParticipantIds(event, index)) ids.add(id);
  }
  if (primary !== undefined) ids.add(primary.id);
  const orderedIds = primary !== undefined && !ids.has(primary.id) ? [primary.id, ...ids] : [...ids];

  return {
    id: `completion-${settled.seq}`,
    kind: 'completion',
    eventType: 'participant.settled',
    title,
    summary: summarizeMessageBody(summaryRaw),
    tone,
    category: 'lifecycle',
    at: maxTs(events),
    firstTs: minTs(events),
    firstSeq: events[0]?.seq ?? settled.seq,
    lastSeq: events[events.length - 1]?.seq ?? settled.seq,
    participantId: primary?.id ?? participantIdRaw,
    participantIds: orderedIds,
    events,
    messageId: reportEvent !== undefined ? stringField(reportEvent.data, 'messageId') : undefined,
    outcome: outcomeRaw !== '' ? outcomeRaw : undefined,
  };
}

function buildStandaloneItem(
  event: CoordJournalEventDto,
  index: ParticipantIndex,
  formatter: CoordinationEventFormatter,
  messageById: ReadonlyMap<string, CoordMessageDto>,
): CorrelatedActivityItem {
  const context = { type: event.type, data: event.data, messageById };
  let title = formatter.title(context);
  let summary = formatter.summary?.(context);
  let kind: CorrelatedActivityKind = 'event';
  if (event.type === 'participant.spawned') {
    kind = 'spawn';
  } else if (event.type.startsWith('workspace.')) {
    kind = 'workspace';
  } else if (event.type.startsWith('message.')) {
    kind = 'message';
    if (event.type === 'message.sent') {
      const messageKind = stringField(event.data, 'kind');
      if (messageKind === 'instruction') title = 'Instruction sent';
      else if (messageKind === 'progress') title = 'Progress update';
      else if (messageKind === 'notice') title = 'Notice sent';
      else if (messageKind === 'report') title = 'Report sent';
      else if (messageKind === 'answer') title = 'Answer sent';
      const body = stringField(event.data, 'body');
      if (body !== undefined) summary = summarizeMessageBody(body);
    } else if (event.type === 'message.answered') {
      const answer = stringField(event.data, 'answer');
      if (answer !== undefined) summary = answer;
    } else if (event.type === 'message.channel') {
      const body = stringField(event.data, 'body');
      if (body !== undefined) summary = summarizeMessageBody(body);
    }
  } else if (event.type.startsWith('attention.')) {
    kind = 'attention';
  } else if (event.type.startsWith('participant.')) {
    kind = 'lifecycle';
  }
  if (event.type === 'state.updated' || event.type === 'state.deleted') {
    const updatedBy = stringField(event.data, 'updatedBy');
    if (updatedBy !== undefined) {
      const actor = index.resolve(updatedBy);
      // Resolved actors render once beside the event title; keep raw IDs only as a fallback.
      summary = actor === undefined ? updatedBy : undefined;
    }
  }

  const resolved = resolveEventParticipants(event, index);
  const ids = eventParticipantIds(event, index);
  const orderedIds =
    resolved.primary !== undefined && !ids.includes(resolved.primary.id)
      ? [resolved.primary.id, ...ids]
      : ids;
  const messageId = event.type.startsWith('message.')
    ? (stringField(event.data, 'messageId') ?? stringField(event.data, 'replyToId'))
    : undefined;

  return {
    id: `event-${event.seq}`,
    kind,
    eventType: event.type,
    title,
    summary,
    tone: formatter.tone,
    category: formatter.category,
    at: event.ts,
    firstTs: event.ts,
    firstSeq: event.seq,
    lastSeq: event.seq,
    participantId: resolved.primary?.id ?? orderedIds[0],
    participantIds: orderedIds,
    events: [event],
    messageId,
    outcome: undefined,
  };
}

export function correlateActivityItems(
  events: readonly CoordJournalEventDto[],
  participants: readonly CoordParticipantDto[],
  messages: readonly CoordMessageDto[] = [],
  options: CorrelateActivityOptions = {},
): CorrelatedActivityItem[] {
  const index = buildParticipantIndex(participants);
  const messageById = options.messageById ?? new Map(messages.map((message) => [message.id, message]));
  const answerByReplyTo = new Map<string, CoordMessageDto>();
  const allMessages = new Set<CoordMessageDto>([...messages, ...messageById.values()]);
  for (const message of allMessages) {
    if (message.replyToId !== undefined) answerByReplyTo.set(message.replyToId, message);
  }
  const formatterFor = options.formatterFor ?? ((type: string) => coordinationEventFormatterFor(type));
  const ordered = sortEvents(events);

  const eventKinds = new Map<string, string>();
  for (const event of ordered) {
    const messageId = stringField(event.data, 'messageId');
    if (messageId === undefined) continue;
    if (event.type === 'message.sent') {
      const kind = stringField(event.data, 'kind');
      if (kind !== undefined && !eventKinds.has(messageId)) eventKinds.set(messageId, kind);
    } else if (event.type === 'message.question' && !eventKinds.has(messageId)) {
      eventKinds.set(messageId, 'question');
    } else if (event.type.startsWith('attention.') && !eventKinds.has(messageId)) {
      eventKinds.set(messageId, 'escalation');
    }
  }

  const buckets = new Map<string, ActivityBucket>();
  const bucketOfSeq = new Map<number, ActivityBucket>();
  const addToBucket = (
    kind: 'escalation' | 'question',
    messageId: string | undefined,
    event: CoordJournalEventDto,
  ): void => {
    const key = messageId !== undefined ? `${kind}:${messageId}` : `${kind}:seq:${event.seq}`;
    let bucket = buckets.get(key);
    if (bucket === undefined) {
      bucket = { kind, messageId, events: [] };
      buckets.set(key, bucket);
    }
    bucket.events.push(event);
    bucketOfSeq.set(event.seq, bucket);
  };

  for (const event of ordered) {
    const data = event.data;
    if (event.type === 'message.sent') {
      const messageKind = stringField(data, 'kind');
      const messageId = stringField(data, 'messageId');
      const replyToId = stringField(data, 'replyToId');
      if (messageKind === 'escalation') {
        addToBucket('escalation', messageId ?? replyToId, event);
      } else if (messageKind === 'question') {
        addToBucket('question', messageId, event);
      } else if (messageKind === 'answer' && replyToId !== undefined) {
        const linkedKind = messageKindFor(replyToId, messageById, eventKinds);
        addToBucket(linkedKind === 'escalation' ? 'escalation' : 'question', replyToId, event);
      }
    } else if (event.type === 'message.question') {
      addToBucket('question', stringField(data, 'messageId'), event);
    } else if (event.type === 'message.answered') {
      const messageId = stringField(data, 'messageId');
      const linkedKind = messageKindFor(messageId, messageById, eventKinds);
      addToBucket(linkedKind === 'escalation' ? 'escalation' : 'question', messageId, event);
    } else if (event.type === 'message.expired') {
      const messageId = stringField(data, 'messageId');
      const linkedKind = messageKindFor(messageId, messageById, eventKinds);
      addToBucket(linkedKind === 'escalation' ? 'escalation' : 'question', messageId, event);
    } else if (event.type === 'attention.escalated') {
      addToBucket('escalation', stringField(data, 'messageId'), event);
    } else if (event.type === 'attention.resolved') {
      const messageId = stringField(data, 'messageId');
      const linkedKind = messageKindFor(messageId, messageById, eventKinds);
      if (messageId !== undefined) {
        addToBucket(linkedKind === 'question' ? 'question' : 'escalation', messageId, event);
      }
    }
  }

  const claimedSeqs = new Set<number>();
  for (const bucket of buckets.values()) {
    for (const event of bucket.events) claimedSeqs.add(event.seq);
  }

  const items: CorrelatedActivityItem[] = [];
  for (const bucket of buckets.values()) {
    items.push(buildAskItem(bucket, index, messageById, answerByReplyTo));
  }

  const settledEvents = ordered.filter((event) => event.type === 'participant.settled');
  for (const settled of settledEvents) {
    const settledParticipantRef = stringField(settled.data, 'participantId') ?? settled.subjectId;
    const settledParticipant = index.resolve(settledParticipantRef);
    const settledId = settledParticipant?.id ?? settledParticipantRef;
    const attached: CoordJournalEventDto[] = [];

    for (const candidate of ordered) {
      if (candidate.seq === settled.seq) continue;
      if (candidate.seq > settled.seq) break;
      if (claimedSeqs.has(candidate.seq) || bucketOfSeq.has(candidate.seq)) continue;
      const delta = settled.ts - candidate.ts;
      if (delta < 0 || delta > 10_000) continue;
      const candidateRef = stringField(candidate.data, 'participantId') ?? candidate.subjectId;
      const candidateParticipant = index.resolve(candidateRef);
      const sameParticipant =
        candidateParticipant !== undefined
          ? candidateParticipant.id === settledId
          : candidateRef === settledId;
      if (candidate.type === 'message.sent' && stringField(candidate.data, 'kind') === 'report') {
        const senderRef = stringField(candidate.data, 'from');
        const sender = index.resolve(senderRef);
        const sameSender =
          sender !== undefined ? sender.id === settledId : senderRef === settledParticipantRef;
        if (sameSender) attached.push(candidate);
      } else if (
        sameParticipant &&
        (candidate.type === 'participant.turn.completed' ||
          candidate.type === 'participant.turn.failed' ||
          candidate.type === 'participant.cancelled')
      ) {
        attached.push(candidate);
      }
    }

    // Keep only the last turn transition per type adjacent to settlement.
    const filteredAttached = attached.filter((candidate) => {
      if (!candidate.type.startsWith('participant.')) return true;
      return !attached.some(
        (other) =>
          other.seq > candidate.seq && other.type === candidate.type && other.type.startsWith('participant.'),
      );
    });
    for (const event of filteredAttached) claimedSeqs.add(event.seq);
    claimedSeqs.add(settled.seq);
    items.push(buildCompletionItem(settled, filteredAttached, index));
  }

  for (const event of ordered) {
    if (claimedSeqs.has(event.seq)) continue;
    items.push(buildStandaloneItem(event, index, formatterFor(event.type), messageById));
  }

  items.sort((a, b) => a.firstSeq - b.firstSeq);
  return items;
}
