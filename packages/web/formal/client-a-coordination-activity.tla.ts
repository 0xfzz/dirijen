/**
 * DIRECT — exercises `packages/web/src/client/coordination/activity-model.ts`
 * (`buildParticipantIndex`, `resolveEventParticipants`, `eventParticipantIds`,
 * `eventInvolvesParticipant`, `eventMatchesParticipant`,
 * `correlateActivityItems`) together with the extracted pure registry seam
 * `packages/web/src/client/coordination/registry-core.ts` (participant/message
 * metadata + journal event formatter selection); `registry.ts` is the thin
 * React-icon wrapper over that core.
 *
 * State: `lastCase` selects one of 8 activity-correlation scenarios; `caseHolds`
 * records the evaluated result.
 * Actions: `checkActivityCase`.
 * Bounds: literal participant/message/journal-event fixtures (<=8 events per
 * scenario), fixed event categories/ids, default + one custom formatter.
 * Properties: `activityCasesHold` — participant index resolves trimmed ids,
 * addresses and `agent:` prefixes (empty/unknown undefined); event participant
 * resolution follows the message vs lifecycle field precedence and resolves
 * secondary `to`; participant id collection dedupes all ref fields and
 * involvement matches id/address; every scenario returns items sorted by
 * firstSeq with unique ids, every underlying journal event appears in exactly
 * one item's oldest-first events list (no loss/duplication), and each item
 * carries the expected kind/title/tone/eventType/summary/outcome (question +
 * answer, escalation/permission answered/approved/denied/expired/requested,
 * completion attachment window/participant/last-turn filtering and state
 * titles, standalone message/workspace/state/spawn/lifecycle/recipe/unknown
 * formatting, custom formatter and messageById/replyTo overrides); registry
 * metadata/formatters keep fallback labels/tones/categories and match by type.
 * Exclusions: React activity/timeline views, icon component mapping in the
 * `registry.ts` wrapper (only presentational icons), plugin event formatter
 * extension registration, raw payload rendering.
 */
import type {
  CoordJournalEventDto,
  CoordMessageDto,
  CoordParticipantDto,
  CoordStateEntryDto,
} from '@dirijen/web-sdk/client';
import {
  buildParticipantIndex,
  type CorrelatedActivityItem,
  correlateActivityItems,
  eventInvolvesParticipant,
  eventMatchesParticipant,
  eventParticipantIds,
  resolveEventParticipants,
} from '../src/client/coordination/activity-model.ts';
import {
  COORD_JOURNAL_FORMATTERS,
  COORD_MESSAGE_KIND_META,
  COORDINATION_EVENT_CATEGORIES,
  type CoordinationEventFormatterCore,
  coordinationEventFormatterForCore,
  messageKindMetaCore,
  PARTICIPANT_STATE_META,
  participantStateMetaCore,
} from '../src/client/coordination/registry-core.ts';

type CaseId =
  | 'participant_index'
  | 'resolve_event_participants'
  | 'question_answer_bucket'
  | 'escalation_permission_buckets'
  | 'question_escalation_variants'
  | 'completion_attachment'
  | 'standalone_formatters'
  | 'options_and_registry_meta';

let lastCase: CaseId | 'none' = 'none';
let caseHolds = true;

const participant = (id: string, overrides?: Partial<CoordParticipantDto>): CoordParticipantDto =>
  ({
    id,
    address: `agent:${id}`,
    name: id,
    role: 'worker',
    state: 'running',
    createdAt: 0,
    updatedAt: 0,
    turnCount: 0,
    parentId: null,
    sessionId: `sess_${id}`,
    rootId: 'r1',
    ...overrides,
  }) as unknown as CoordParticipantDto;

const message = (id: string, overrides?: Partial<CoordMessageDto>): CoordMessageDto =>
  ({
    id,
    kind: 'question',
    from: 'agent:p1',
    to: 'agent:p2',
    body: 'body',
    status: 'pending',
    createdAt: 0,
    ...overrides,
  }) as unknown as CoordMessageDto;

const event = (
  seq: number,
  type: string,
  data?: Record<string, unknown>,
  overrides?: Partial<CoordJournalEventDto>,
): CoordJournalEventDto =>
  ({
    seq,
    type,
    ts: seq,
    data: data ?? {},
    ...overrides,
  }) as unknown as CoordJournalEventDto;

const participants = [
  participant('p1', { address: 'agent:p1' }),
  participant('p2', { address: 'agent:p2' }),
  participant('p3', { address: 'agent:p3' }),
];

const checkConservation = (
  events: readonly CoordJournalEventDto[],
  items: readonly CorrelatedActivityItem[],
): boolean => {
  const seen = new Map<number, number>();
  for (const item of items) {
    for (let index = 0; index < item.events.length; index += 1) {
      const current = item.events[index];
      if (current === undefined) return false;
      seen.set(current.seq, (seen.get(current.seq) ?? 0) + 1);
      if (index > 0 && (item.events[index - 1]?.seq ?? 0) > current.seq) return false;
    }
  }
  for (const input of events) {
    if (seen.get(input.seq) !== 1) return false;
  }
  if (seen.size !== events.length) return false;
  if (new Set(items.map((item) => item.id)).size !== items.length) return false;
  for (let index = 1; index < items.length; index += 1) {
    if ((items[index - 1]?.firstSeq ?? 0) > (items[index]?.firstSeq ?? 0)) return false;
  }
  return true;
};

const must = <T>(value: T | undefined): T => value as T;

const evaluate = (id: CaseId): boolean => {
  if (id === 'participant_index') {
    const index = buildParticipantIndex(participants);
    const ev = event(
      1,
      'message.sent',
      {
        from: 'agent:p1',
        to: 'p2',
        participantId: 'p3',
        updatedBy: 'agent:p2',
      },
      { subjectId: 'p1' },
    );
    const ids = eventParticipantIds(ev, index);
    const involved = eventInvolvesParticipant(ev, must(participants[1]), index);
    const matched = eventMatchesParticipant(ev, must(participants[2]), index);
    const plain = index.resolve('  p1  ');
    return (
      index.byId.size === 3 &&
      index.byAddress.size === 3 &&
      plain?.id === 'p1' &&
      index.resolve('agent:p2')?.id === 'p2' &&
      index.resolve('agent:p1')?.id === 'p1' &&
      index.resolve('  ') === undefined &&
      index.resolve(undefined) === undefined &&
      index.resolve('agent:') === undefined &&
      index.resolve('missing') === undefined &&
      ids.length === 3 &&
      ids.includes('p1') &&
      ids.includes('p2') &&
      ids.includes('p3') &&
      involved &&
      matched
    );
  }
  if (id === 'resolve_event_participants') {
    const index = buildParticipantIndex(participants);
    const messageEvent = event(1, 'message.sent', { from: 'agent:p1', to: 'p2' });
    const messageSubject = event(2, 'message.question', { participantId: 'p2' }, { subjectId: 'p3' });
    const messageFallback = event(3, 'message.answer', { participantId: 'p3' });
    const lifecycleEvent = event(
      4,
      'participant.blocked',
      {
        updatedBy: 'agent:p2',
        from: 'p3',
        to: 'agent:p1',
      },
      { subjectId: 'p1' },
    );
    const lifecycleFallback = event(5, 'participant.cancelled', {
      participantId: 'p2',
      updatedBy: 'p3',
      to: 'p1',
    });
    const lifecycleLast = event(6, 'participant.cancelled', { updatedBy: 'agent:p3' });
    const resolvedMessage = resolveEventParticipants(messageEvent, index);
    return (
      resolvedMessage.primary?.id === 'p1' &&
      resolvedMessage.secondary?.id === 'p2' &&
      // No `from`: subjectId outranks participantId for message events.
      resolveEventParticipants(messageSubject, index).primary?.id === 'p3' &&
      resolveEventParticipants(messageFallback, index).primary?.id === 'p3' &&
      resolveEventParticipants(lifecycleEvent, index).primary?.id === 'p1' &&
      resolveEventParticipants(lifecycleEvent, index).secondary?.id === 'p1' &&
      resolveEventParticipants(lifecycleFallback, index).primary?.id === 'p2' &&
      resolveEventParticipants(lifecycleFallback, index).secondary?.id === 'p1' &&
      resolveEventParticipants(lifecycleLast, index).primary?.id === 'p3' &&
      resolveEventParticipants(event(7, 'participant.blocked', {}), index).primary === undefined
    );
  }
  if (id === 'question_answer_bucket') {
    const messages = [
      message('q1', { body: 'Question body', status: 'answered', answer: '  Comfortable  ' }),
    ];
    const events = [
      event(1, 'message.sent', { kind: 'question', messageId: 'q1', from: 'p1', to: 'p2', body: 'Q body' }),
      event(2, 'message.answered', { messageId: 'q1', answer: 'Comfortable', from: 'p2', to: 'p1' }),
      event(3, 'message.sent', {
        kind: 'answer',
        replyToId: 'q1',
        from: 'p2',
        to: 'p1',
        answer: 'Comfortable',
      }),
    ];
    const items = correlateActivityItems(events, participants, messages);
    const ask = items.find((item) => item.kind === 'question');
    return (
      checkConservation(events, items) &&
      items.length === 1 &&
      ask !== undefined &&
      ask.title === 'Question answered' &&
      ask.tone === 'success' &&
      ask.eventType === 'message.answered' &&
      ask.summary === 'Question body → Comfortable' &&
      ask.outcome === 'Comfortable' &&
      ask.messageId === 'q1' &&
      ask.participantId === 'p1' &&
      ask.participantIds.includes('p1') &&
      ask.participantIds.includes('p2') &&
      ask.category === 'attention' &&
      ask.firstTs === 1 &&
      ask.at === 3 &&
      ask.firstSeq === 1 &&
      ask.lastSeq === 3
    );
  }
  if (id === 'escalation_permission_buckets') {
    const fixtures: ReadonlyArray<{
      readonly events: CoordJournalEventDto[];
      readonly messages?: CoordMessageDto[];
      readonly title: string;
      readonly tone: string;
      readonly eventType: string;
    }> = [
      {
        events: [
          event(1, 'attention.escalated', {
            messageId: 'e1',
            kind: 'permission',
            participantId: 'p1',
            delegatedAllowed: true,
          }),
          event(2, 'message.sent', { kind: 'answer', replyToId: 'e1', from: 'p2', answer: 'Allowed' }),
        ],
        title: 'Permission approved',
        tone: 'success',
        eventType: 'attention.resolved',
      },
      {
        events: [
          event(1, 'attention.escalated', { messageId: 'e2', kind: 'permission', participantId: 'p1' }),
          event(2, 'message.answered', { messageId: 'e2', answer: 'Denied', from: 'p2' }),
        ],
        title: 'Permission denied',
        tone: 'warning',
        eventType: 'attention.resolved',
      },
      {
        events: [
          event(1, 'attention.escalated', { messageId: 'e3', kind: 'permission', participantId: 'p1' }),
          event(2, 'attention.resolved', { messageId: 'e3', outcome: 'ok' }),
        ],
        title: 'Permission resolved',
        tone: 'success',
        eventType: 'attention.resolved',
      },
      {
        events: [
          event(1, 'attention.escalated', { messageId: 'e4', kind: 'permission', participantId: 'p1' }),
          event(2, 'message.expired', { messageId: 'e4' }),
        ],
        title: 'Permission expired',
        tone: 'neutral',
        eventType: 'message.expired',
      },
      {
        events: [
          event(1, 'attention.escalated', { messageId: 'e5', kind: 'permission', participantId: 'p1' }),
        ],
        title: 'Permission requested',
        tone: 'warning',
        eventType: 'attention.escalated',
      },
      {
        events: [
          event(1, 'attention.escalated', {
            messageId: 'e6',
            kind: 'question',
            participantId: 'p1',
            delegatedAllowed: false,
          }),
          event(2, 'message.answered', { messageId: 'e6', answer: 'Yes', from: 'p2' }),
        ],
        title: 'Question answered',
        tone: 'success',
        eventType: 'attention.resolved',
      },
      {
        events: [
          event(1, 'attention.escalated', { messageId: 'e7', participantId: 'p1' }),
          event(2, 'message.sent', { kind: 'answer', replyToId: 'e7', from: 'p2', answer: 'maybe' }),
        ],
        title: 'Escalation answered',
        tone: 'success',
        eventType: 'attention.resolved',
      },
    ];
    for (const fixture of fixtures) {
      const items = correlateActivityItems(fixture.events, participants, fixture.messages ?? []);
      if (!checkConservation(fixture.events, items)) return false;
      if (items.length !== 1) return false;
      const item = must(items[0]);
      if (
        item.title !== fixture.title ||
        item.tone !== fixture.tone ||
        item.eventType !== fixture.eventType
      ) {
        return false;
      }
      if (item.kind !== 'escalation' || item.messageId === undefined) return false;
    }
    return true;
  }
  if (id === 'question_escalation_variants') {
    const fixtures: ReadonlyArray<{
      readonly events: CoordJournalEventDto[];
      readonly messages?: CoordMessageDto[];
      readonly title: string;
      readonly tone: string;
      readonly eventType: string;
      readonly summary?: string;
    }> = [
      {
        events: [event(1, 'message.sent', { kind: 'question', messageId: 'q1', from: 'p1', body: 'Ask?' })],
        title: 'Question asked',
        tone: 'warning',
        // No `message.question` event: the fallback is the first event's type.
        eventType: 'message.sent',
      },
      {
        events: [
          event(1, 'message.question', { messageId: 'q2', question: 'Ask?', participantId: 'p1' }),
          event(2, 'message.expired', { messageId: 'q2' }),
        ],
        title: 'Question expired',
        tone: 'neutral',
        eventType: 'message.expired',
      },
      {
        events: [
          event(1, 'message.sent', { kind: 'question', messageId: 'q3', from: 'p1', body: 'Root' }),
          event(2, 'message.sent', { kind: 'answer', replyToId: 'q3', from: 'p2', answer: 'Reply' }),
        ],
        title: 'Question answered',
        tone: 'success',
        eventType: 'message.answered',
        summary: 'Root → Reply',
      },
      {
        events: [
          event(1, 'message.sent', { kind: 'question', messageId: 'q4', from: 'p1' }),
          event(2, 'message.expired', { messageId: 'q4' }),
        ],
        messages: [message('q4', { status: 'expired', body: 'M body' })],
        title: 'Question expired',
        tone: 'neutral',
        eventType: 'message.expired',
      },
      {
        events: [event(1, 'message.question', { messageId: 'q5', question: 'Bare?', participantId: 'p1' })],
        title: 'Question asked',
        tone: 'warning',
        eventType: 'message.question',
        summary: 'Bare?',
      },
    ];
    for (const fixture of fixtures) {
      const items = correlateActivityItems(fixture.events, participants, fixture.messages ?? []);
      if (!checkConservation(fixture.events, items)) return false;
      if (items.length !== 1) return false;
      const item = must(items[0]);
      if (
        item.title !== fixture.title ||
        item.tone !== fixture.tone ||
        item.eventType !== fixture.eventType
      ) {
        return false;
      }
      if (fixture.summary !== undefined && item.summary !== fixture.summary) return false;
    }
    return true;
  }
  if (id === 'completion_attachment') {
    const events = [
      event(1, 'participant.turn.started', { participantId: 'p1' }),
      event(2, 'message.sent', {
        kind: 'report',
        messageId: 'rpt1',
        from: 'agent:p1',
        to: 'agent:p2',
        body: 'All   good',
      }),
      event(3, 'participant.turn.completed', { participantId: 'p1' }),
      event(4, 'participant.turn.failed', { participantId: 'p1', message: 'oops' }),
      event(5, 'participant.turn.failed', { participantId: 'p1', message: 'last oops' }),
      event(
        6,
        'participant.settled',
        { participantId: 'p1', state: 'completed', summary: 'Finished', outcome: 'succeeded' },
        { ts: 6 },
      ),
      event(
        7,
        'message.sent',
        { kind: 'report', messageId: 'other', from: 'agent:p2', body: 'not mine' },
        { ts: 7 },
      ),
      event(8, 'participant.turn.completed', { participantId: 'p2' }, { ts: 8 }),
    ];
    const items = correlateActivityItems(events, participants);
    const completion = items.find((item) => item.kind === 'completion');
    const distinct = [...fixturesCompletionCases()];
    for (const fixture of distinct) {
      const out = correlateActivityItems(fixture.events, participants);
      if (!checkConservation(fixture.events, out)) return false;
      const item = out.find((entry) => entry.kind === 'completion');
      if (item === undefined) return false;
      if (item.title !== fixture.title || item.tone !== fixture.tone) return false;
    }
    return (
      checkConservation(events, items) &&
      completion !== undefined &&
      completion.title === 'Completed' &&
      completion.tone === 'success' &&
      completion.summary === 'Finished' &&
      completion.outcome === 'succeeded' &&
      completion.messageId === 'rpt1' &&
      completion.participantId === 'p1' &&
      // Keeps the last transition per type: turn.completed (3) plus the last turn.failed (5).
      completion.events.map((entry) => entry.seq).join(',') === '2,3,5,6' &&
      items.some((item) => item.id === 'event-7') &&
      items.some((item) => item.id === 'event-8') &&
      completion.category === 'lifecycle'
    );
  }
  if (id === 'standalone_formatters') {
    const events = [
      event(1, 'message.sent', {
        kind: 'instruction',
        messageId: 'i1',
        from: 'p1',
        to: 'p2',
        body: 'Do   it',
        participantId: 'p1',
      }),
      event(2, 'message.sent', { kind: 'progress', messageId: 'i2', from: 'p1', to: 'p2', body: 'halfway' }),
      event(3, 'message.sent', { kind: 'notice', messageId: 'i3', from: 'p1', to: 'p2', body: 'note' }),
      event(4, 'message.sent', { kind: 'report', messageId: 'i4', from: 'p1', to: 'p2', body: 'done' }),
      event(5, 'message.sent', { kind: 'answer', messageId: 'i5', from: 'p1', to: 'p2', body: 'ans' }),
      event(6, 'message.sent', { kind: 'progress', messageId: 'i6', from: 'p1', to: 'p2' }),
      event(7, 'message.answered', { messageId: 'i7', answer: 'Yep' }),
      event(8, 'message.channel', { channel: 'channel:team-room', body: 'hello', messageId: 'i8' }),
      event(9, 'participant.spawned', { participantId: 'p2', role: 'builder' }),
      event(10, 'workspace.created', { branch: 'feat' }),
      event(11, 'state.updated', { key: 'k', version: 2, updatedBy: 'agent:p1' }),
      event(12, 'state.deleted', { key: 'k', updatedBy: 'unknown' }),
      event(13, 'attention.escalated', { messageId: 'none' }),
      event(14, 'some.custom'),
      event(15, 'recipe.workflow.step', { stepId: 's1', phase: 'build', summary: 'building' }),
    ];
    const items = correlateActivityItems(events, participants);
    const byId = new Map(items.map((item) => [item.id, item]));
    return (
      checkConservation(events, items) &&
      byId.get('event-1')?.kind === 'message' &&
      byId.get('event-1')?.title === 'Instruction sent' &&
      // summarizeMessageBody keeps inner spaces of a single-line body.
      byId.get('event-1')?.summary === 'Do   it' &&
      byId.get('event-1')?.messageId === 'i1' &&
      byId.get('event-2')?.title === 'Progress update' &&
      byId.get('event-3')?.title === 'Notice sent' &&
      byId.get('event-4')?.title === 'Report sent' &&
      byId.get('event-5')?.title === 'Answer sent' &&
      byId.get('event-6')?.summary === undefined &&
      // A lone message.answered buckets into an ask item, not a standalone event.
      byId.get('ask-7')?.summary === '→ Yep' &&
      byId.get('event-8')?.title === '#team-room' &&
      byId.get('event-8')?.summary === 'hello' &&
      byId.get('event-8')?.messageId === 'i8' &&
      byId.get('event-9')?.kind === 'spawn' &&
      byId.get('event-9')?.title === 'Agent spawned' &&
      byId.get('event-9')?.summary === 'builder' &&
      byId.get('event-10')?.kind === 'workspace' &&
      byId.get('event-10')?.title === 'Worktree created' &&
      byId.get('event-10')?.summary === 'feat' &&
      byId.get('event-11')?.kind === 'event' &&
      byId.get('event-11')?.title === 'k · v2' &&
      byId.get('event-11')?.summary === undefined &&
      byId.get('event-11')?.participantId === 'p1' &&
      byId.get('event-12')?.title === 'Deleted k' &&
      byId.get('event-12')?.summary === 'unknown' &&
      byId.get('ask-13')?.kind === 'escalation' &&
      byId.get('ask-13')?.category === 'attention' &&
      byId.get('event-14')?.title === 'some.custom' &&
      byId.get('event-14')?.tone === 'neutral' &&
      byId.get('event-14')?.category === 'lifecycle' &&
      byId.get('event-15')?.category === 'recipes' &&
      // The explicit build phase belongs in the title; it is not the generic step fallback.
      byId.get('event-15')?.title === 'Workflow · step · build · s1' &&
      byId.get('event-15')?.summary === 'building'
    );
  }
  if (id === 'options_and_registry_meta') {
    const customFormatter: CoordinationEventFormatterCore = {
      id: 'custom:x',
      category: 'recipes' as never,
      match: (type) => type === 'custom.x',
      title: () => 'Custom title',
      summary: () => 'custom summary',
      tone: 'info',
    };
    const events = [
      event(1, 'custom.x', { messageId: 'c1' }),
      event(2, 'message.sent', { kind: 'question', messageId: 'q1', from: 'p1', body: 'Body' }),
    ];
    const customItems = correlateActivityItems(events, participants, [], {
      formatterFor: (type) =>
        type === 'custom.x' ? customFormatter : coordinationEventFormatterForCore(type),
    });
    const messageById = new Map([['q1', message('q1', { body: 'Mapped body' })]]);
    const mapped = correlateActivityItems([must(events[1])], participants, [], { messageById });
    const registryChecks =
      COORD_JOURNAL_FORMATTERS.length === 25 &&
      COORD_JOURNAL_FORMATTERS.every((formatter) => formatter.category.length > 0) &&
      COORD_JOURNAL_FORMATTERS.some((formatter) => formatter.id === 'message.question') &&
      COORD_messageKindMetaChecks() &&
      COORD_stateMetaChecks() &&
      COORDINATION_EVENT_CATEGORIES.length === 7 &&
      COORDINATION_EVENT_CATEGORIES.some((entry) => entry.id === 'recipes');
    return (
      checkConservation(events, customItems) &&
      customItems.find((item) => item.id === 'event-1')?.title === 'Custom title' &&
      customItems.find((item) => item.id === 'event-1')?.summary === 'custom summary' &&
      customItems.find((item) => item.id === 'event-1')?.category === 'recipes' &&
      customItems.find((item) => item.kind === 'question')?.summary === 'Body' &&
      mapped.find((item) => item.kind === 'question')?.summary === 'Mapped body' &&
      registryChecks
    );
  }
  return false;
};

const fixturesCompletionCases = (): Array<{
  readonly events: CoordJournalEventDto[];
  readonly title: string;
  readonly tone: string;
}> => [
  {
    events: [event(1, 'participant.settled', { participantId: 'p1', state: 'failed', error: 'bad' })],
    title: 'Failed',
    tone: 'danger',
  },
  {
    events: [event(1, 'participant.settled', { participantId: 'p1', state: 'cancelled', reason: 'stop' })],
    title: 'Cancelled',
    tone: 'neutral',
  },
  {
    events: [event(1, 'participant.settled', { participantId: 'p1', state: 'blocked' })],
    title: 'Blocked',
    tone: 'warning',
  },
  {
    events: [event(1, 'participant.settled', { participantId: 'p1', state: 'other' })],
    title: 'Other',
    tone: 'neutral',
  },
  {
    events: [event(1, 'participant.settled', { participantId: 'p1', state: '' })],
    title: 'Done',
    tone: 'neutral',
  },
  {
    events: [
      event(1, 'message.sent', { kind: 'report', from: 'agent:p1', body: 'report body' }),
      event(2, 'participant.settled', { participantId: 'p1', state: 'completed' }),
    ],
    title: 'Completed',
    tone: 'success',
  },
];

const COORD_stateMetaChecks = (): boolean =>
  participantStateMetaCore('blocked').label === 'Needs input' &&
  participantStateMetaCore('blocked').tone === 'warning' &&
  participantStateMetaCore('unknown').label === 'unknown' &&
  participantStateMetaCore('unknown').tone === 'neutral' &&
  participantStateMetaCore('unknown').sortRank === 99 &&
  participantStateMetaCore('').label === 'Unknown' &&
  PARTICIPANT_STATE_META['queued']?.label === 'Queued' &&
  Object.keys(PARTICIPANT_STATE_META).length === 7 &&
  participantStateMetaCore('completed').sortRank === 5;

const COORD_messageKindMetaChecks = (): boolean =>
  messageKindMetaCore('escalation').tone === 'danger' &&
  messageKindMetaCore('question').label === 'Question' &&
  messageKindMetaCore('custom').label === 'custom' &&
  messageKindMetaCore('').label === 'Message' &&
  messageKindMetaCore('').tone === 'neutral' &&
  COORD_MESSAGE_KIND_META['instruction']?.label === 'Instruction' &&
  Object.keys(COORD_MESSAGE_KIND_META).length === 7;

export const checkActivityCase = (id: CaseId) => {
  if (lastCase !== 'none') return;
  lastCase = id;
  caseHolds = evaluate(id);
};

export const activityCasesHold = () => lastCase === 'none' || caseHolds;

export type _StateEntry = CoordStateEntryDto;
