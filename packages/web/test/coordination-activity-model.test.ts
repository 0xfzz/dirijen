/**
 * Coordination activity model tests: participant resolution by id/address,
 * event-to-agent attribution, and correlation of protocol event sequences.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CoordJournalEventDto, CoordMessageDto, CoordParticipantDto } from '@dirijen/web-sdk/client';
import {
  buildParticipantIndex,
  correlateActivityItems,
  eventInvolvesParticipant,
  eventParticipantIds,
  resolveEventParticipants,
} from '../src/client/coordination/activity-model.ts';
import { coordinationEventFormatterFor } from '../src/client/coordination/registry.ts';

function participant(overrides: Partial<CoordParticipantDto> = {}): CoordParticipantDto {
  return {
    id: 'p_root',
    address: 'agent:p_root',
    rootId: 'p_root',
    parentId: null,
    depth: 0,
    role: 'coordinator',
    name: 'coordinator',
    sessionId: 'ses_origin',
    adapterId: null,
    model: null,
    state: 'running',
    turnCount: 0,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

function child(overrides: Partial<CoordParticipantDto> = {}): CoordParticipantDto {
  return participant({
    id: 'p_child',
    address: 'agent:p_child',
    parentId: 'p_root',
    depth: 1,
    role: 'greeter',
    name: 'hello-again',
    sessionId: 'ses_child',
    adapterId: 'adapter-a',
    model: 'gemini-4-hydrogen-high',
    ...overrides,
  });
}

function event(
  seq: number,
  type: string,
  data: Record<string, unknown>,
  overrides: Partial<CoordJournalEventDto> = {},
): CoordJournalEventDto {
  return {
    seq,
    type,
    rootId: 'p_root',
    subjectId: 'p_child',
    data,
    ts: 1_000 + seq * 100,
    ...overrides,
  };
}

function message(overrides: Partial<CoordMessageDto> = {}): CoordMessageDto {
  return {
    id: 'msg_1',
    seq: 1,
    rootId: 'p_root',
    from: 'agent:p_child',
    to: 'agent:p_root',
    kind: 'question',
    status: 'pending',
    body: 'Which database?',
    createdAt: 1_000,
    resolvedAt: null,
    ...overrides,
  };
}

test('participant index resolves ids, addresses, and agent-prefixed references', () => {
  const root = participant();
  const worker = child();
  const index = buildParticipantIndex([root, worker]);
  assert.equal(index.resolve('p_child'), worker);
  assert.equal(index.resolve('agent:p_child'), worker);
  assert.equal(index.resolve('missing'), undefined);

  const sent = event(
    1,
    'message.sent',
    {
      messageId: 'msg_1',
      from: 'agent:p_child',
      to: 'agent:p_root',
      kind: 'question',
    },
    { subjectId: 'agent:p_root' },
  );
  const resolved = resolveEventParticipants(sent, index);
  assert.equal(resolved.primary?.id, 'p_child');
  assert.equal(resolved.secondary?.id, 'p_root');
  assert.deepEqual(new Set(eventParticipantIds(sent, index)), new Set(['p_child', 'p_root']));
  assert.equal(eventInvolvesParticipant(sent, worker, index), true);
  assert.equal(eventInvolvesParticipant(sent, root, index), true);

  const lifecycle = event(2, 'participant.settled', {
    participantId: 'p_child',
    state: 'completed',
  });
  assert.equal(resolveEventParticipants(lifecycle, index).primary?.id, 'p_child');
});

test('correlates a permission escalation and answer into one concise activity item', () => {
  const root = participant();
  const worker = child();
  const escalation = message({
    id: 'msg_esc',
    kind: 'escalation',
    status: 'answered',
    answer: 'allow',
    body: 'read_file (SKILL.md)',
    meta: { attentionKind: 'permission', requestId: 'req_1' },
  });
  const answer = message({
    id: 'msg_answer',
    seq: 2,
    from: 'agent:p_root',
    to: 'agent:p_child',
    kind: 'answer',
    status: 'pending',
    body: 'allow',
    answer: 'allow',
    replyToId: 'msg_esc',
  });
  const events: CoordJournalEventDto[] = [
    event(
      1,
      'message.sent',
      {
        messageId: 'msg_esc',
        from: 'agent:p_child',
        to: 'agent:p_root',
        kind: 'escalation',
        body: escalation.body,
        options: ['allow: Allow', 'deny: Deny'],
      },
      { subjectId: 'agent:p_root', ts: 1_000 },
    ),
    event(
      2,
      'attention.escalated',
      { participantId: 'p_child', messageId: 'msg_esc', kind: 'permission' },
      { ts: 1_050 },
    ),
    event(
      3,
      'message.sent',
      {
        messageId: 'msg_answer',
        from: 'agent:p_root',
        to: 'agent:p_child',
        kind: 'answer',
        body: 'allow',
        answer: 'allow',
        replyToId: 'msg_esc',
      },
      { subjectId: 'agent:p_child', ts: 1_100 },
    ),
    event(
      4,
      'message.answered',
      {
        messageId: 'msg_esc',
        answerMessageId: 'msg_answer',
        answer: 'allow',
        from: 'agent:p_root',
        to: 'agent:p_child',
      },
      { subjectId: 'agent:p_child', ts: 1_150 },
    ),
    event(
      5,
      'attention.resolved',
      { participantId: 'p_child', messageId: 'msg_esc', outcome: 'selected' },
      { ts: 1_200 },
    ),
  ];

  const items = correlateActivityItems(events, [root, worker], [escalation, answer]);
  assert.equal(items.length, 1);
  const item = items[0];
  assert.ok(item);
  assert.equal(item.kind, 'escalation');
  assert.equal(item.title, 'Permission approved');
  assert.equal(item.summary, 'read_file (SKILL.md) → allow');
  assert.equal(item.tone, 'success');
  assert.equal(item.participantId, 'p_child');
  assert.deepEqual(new Set(item.participantIds), new Set(['p_child', 'p_root']));
  assert.equal(item.messageId, 'msg_esc');
  assert.equal(item.outcome, 'allow');
  assert.deepEqual(
    item.events.map((entry) => entry.seq),
    [1, 2, 3, 4, 5],
  );
});

test('correlates a question and answer into one Q&A row', () => {
  const root = participant();
  const worker = child();
  const question = message({
    id: 'msg_q',
    kind: 'question',
    status: 'answered',
    body: 'Which database?',
    answer: 'Postgres',
  });
  const answer = message({
    id: 'msg_a',
    seq: 2,
    from: 'agent:p_root',
    to: 'agent:p_child',
    kind: 'answer',
    body: 'Postgres',
    answer: 'Postgres',
    replyToId: 'msg_q',
  });
  const events: CoordJournalEventDto[] = [
    event(
      1,
      'message.sent',
      {
        messageId: 'msg_q',
        from: 'agent:p_child',
        to: 'agent:p_root',
        kind: 'question',
        body: 'Which database?',
      },
      { subjectId: 'agent:p_root' },
    ),
    event(
      2,
      'message.question',
      { messageId: 'msg_q', from: 'agent:p_child', to: 'agent:p_root', question: 'Which database?' },
      { subjectId: 'agent:p_root' },
    ),
    event(
      3,
      'message.sent',
      {
        messageId: 'msg_a',
        from: 'agent:p_root',
        to: 'agent:p_child',
        kind: 'answer',
        body: 'Postgres',
        answer: 'Postgres',
        replyToId: 'msg_q',
      },
      { subjectId: 'agent:p_child' },
    ),
    event(
      4,
      'message.answered',
      { messageId: 'msg_q', answerMessageId: 'msg_a', answer: 'Postgres' },
      { subjectId: 'agent:p_child' },
    ),
  ];

  const items = correlateActivityItems(events, [root, worker], [question, answer]);
  assert.equal(items.length, 1);
  const item = items[0];
  assert.ok(item);
  assert.equal(item.kind, 'question');
  assert.equal(item.title, 'Question answered');
  assert.equal(item.summary, 'Which database? → Postgres');
  assert.equal(item.participantId, 'p_child');
  assert.deepEqual(
    item.events.map((entry) => entry.seq),
    [1, 2, 3, 4],
  );
});

test('folds report, settlement, and adjacent turn completion into one outcome row', () => {
  const root = participant();
  const worker = child();
  const report = message({
    id: 'msg_report',
    kind: 'report',
    status: 'pending',
    body: 'Greeted the user.',
  });
  const events: CoordJournalEventDto[] = [
    event(
      1,
      'participant.turn.completed',
      { participantId: 'p_child', stopReason: 'end_turn' },
      { ts: 2_000 },
    ),
    event(
      2,
      'message.sent',
      {
        messageId: 'msg_report',
        from: 'agent:p_child',
        to: 'agent:p_root',
        kind: 'report',
        body: 'Greeted the user.',
      },
      { subjectId: 'agent:p_root', ts: 2_100 },
    ),
    event(
      3,
      'participant.settled',
      {
        participantId: 'p_child',
        state: 'completed',
        outcome: 'succeeded',
        summary: 'Greeted the user.',
      },
      { ts: 2_200 },
    ),
  ];

  const items = correlateActivityItems(events, [root, worker], [report]);
  assert.equal(items.length, 1);
  const item = items[0];
  assert.ok(item);
  assert.equal(item.kind, 'completion');
  assert.equal(item.title, 'Completed');
  assert.equal(item.summary, 'Greeted the user.');
  assert.equal(item.tone, 'success');
  assert.equal(item.participantId, 'p_child');
  assert.equal(item.messageId, 'msg_report');
  assert.deepEqual(new Set(item.participantIds), new Set(['p_child', 'p_root']));
  assert.deepEqual(
    item.events.map((entry) => entry.seq),
    [1, 2, 3],
  );
});

test('does not fold unrelated turn events into a later settlement and preserves every event', () => {
  const root = participant();
  const worker = child();
  const events: CoordJournalEventDto[] = [
    event(1, 'participant.spawned', { participantId: 'p_child', role: 'greeter' }, { ts: 1_000 }),
    event(
      2,
      'participant.turn.completed',
      { participantId: 'p_child', stopReason: 'end_turn' },
      { ts: 1_000 },
    ),
    event(3, 'participant.prompted', { participantId: 'p_child', turnCount: 2 }, { ts: 3_000 }),
    event(
      4,
      'participant.settled',
      { participantId: 'p_child', state: 'failed', outcome: 'failed', error: 'boom' },
      { ts: 20_000 },
    ),
  ];

  const items = correlateActivityItems(events, [root, worker], []);
  assert.equal(items.length, 4);
  const completion = items.find((item) => item.kind === 'completion');
  assert.ok(completion);
  assert.equal(completion.title, 'Failed');
  assert.equal(completion.summary, 'boom');
  assert.deepEqual(
    completion.events.map((entry) => entry.seq),
    [4],
  );
  const allSeqs = items.flatMap((item) => item.events.map((entry) => entry.seq)).sort((a, b) => a - b);
  assert.deepEqual(allSeqs, [1, 2, 3, 4]);
});

test('registry attention formatters use message lookup for summaries and outcomes', () => {
  const escalation = message({
    id: 'msg_esc',
    kind: 'escalation',
    status: 'answered',
    answer: 'allow',
    body: 'read_file (SKILL.md)',
    meta: { attentionKind: 'permission' },
  });
  const index = new Map<string, CoordMessageDto>([[escalation.id, escalation]]);
  const escalated = coordinationEventFormatterFor('attention.escalated');
  const resolved = coordinationEventFormatterFor('attention.resolved');
  assert.equal(
    escalated.summary?.({
      type: 'attention.escalated',
      data: { messageId: 'msg_esc' },
      messageById: index,
    }),
    'read_file (SKILL.md)',
  );
  assert.equal(
    resolved.summary?.({
      type: 'attention.resolved',
      data: { messageId: 'msg_esc', outcome: 'selected' },
      messageById: index,
    }),
    'Approved · allow',
  );
});
