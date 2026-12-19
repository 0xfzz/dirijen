/**
 * Run store tests: snapshot reducers, root filtering, SSE dedupe, coalesced
 * refresh, bounded windows, and selectors.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PluginStreamItem } from '@dirijen/web-sdk';
import type {
  CoordinationRunSnapshot,
  CoordJournalEventDto,
  CoordMessageDto,
  CoordParticipantDto,
} from '@dirijen/web-sdk/client';
import {
  applyCoordinationEvent,
  applyCoordinationRunSnapshot,
  type CoordinationRunClient,
  CoordinationRunStore,
  createInitialCoordinationRunState,
  MAX_COORDINATION_EVENTS,
  parseCoordinationPluginEvent,
  selectChildrenByParent,
  selectParticipantEvents,
  selectPendingInbox,
} from '../src/client/coordination/store.ts';

function participant(overrides: Partial<CoordParticipantDto> = {}): CoordParticipantDto {
  return {
    id: 'p_1',
    address: 'agent:p_1',
    rootId: 'p_root',
    parentId: 'p_root',
    depth: 1,
    role: 'implementer',
    name: 'backend',
    sessionId: 'ses_1',
    adapterId: 'adapter-a',
    model: 'coder',
    state: 'waiting',
    turnCount: 0,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

function message(overrides: Partial<CoordMessageDto> = {}): CoordMessageDto {
  return {
    id: 'msg_1',
    seq: 1,
    rootId: 'p_root',
    from: 'agent:p_1',
    to: 'agent:p_root',
    kind: 'question',
    status: 'pending',
    body: 'Which option?',
    createdAt: 10,
    resolvedAt: null,
    ...overrides,
  };
}

function event(seq: number, overrides: Partial<CoordJournalEventDto> = {}): CoordJournalEventDto {
  return {
    seq,
    type: 'participant.prompted',
    rootId: 'p_root',
    subjectId: 'p_1',
    data: { turnCount: 1 },
    ts: 100 + seq,
    ...overrides,
  };
}

function snapshot(overrides: Partial<CoordinationRunSnapshot> = {}): CoordinationRunSnapshot {
  const root = participant({
    id: 'p_root',
    address: 'agent:p_root',
    parentId: null,
    depth: 0,
    role: 'coordinator',
    sessionId: 'ses_origin',
  });
  return {
    sessionId: 'ses_origin',
    rootId: 'p_root',
    selfParticipant: root,
    participants: [root, participant()],
    messages: [message()],
    events: [event(1), event(2)],
    headSeq: 2,
    truncated: false,
    pendingAnswerCount: 1,
    ...overrides,
  };
}

function pluginItem(payload: unknown): PluginStreamItem {
  return {
    stream: 'plugin',
    seq: 1,
    at: Date.now(),
    sessionId: null,
    pluginId: 'coordination',
    event: { type: 'participant.prompted', data: payload },
  };
}

test('snapshot reducer scopes to root, derives inbox, and clears empty runs', () => {
  const initial = createInitialCoordinationRunState('ses_origin');
  const loaded = applyCoordinationRunSnapshot(initial, snapshot());
  assert.equal(loaded.rootId, 'p_root');
  assert.equal(loaded.hasLoaded, true);
  assert.equal(loaded.pendingAnswerCount, 1);
  assert.equal(selectPendingInbox(loaded).length, 1);
  assert.equal(selectParticipantEvents(loaded, 'p_1').length, 2);
  const children = selectChildrenByParent(loaded.participants);
  assert.deepEqual(
    children.get('p_root')?.map((entry) => entry.id),
    ['p_1'],
  );
  const answered = applyCoordinationRunSnapshot(
    loaded,
    snapshot({ messages: [message({ status: 'answered', answer: 'a' })], events: [] }),
  );
  assert.deepEqual(selectPendingInbox(answered), []);
  const cleared = applyCoordinationRunSnapshot(loaded, {
    sessionId: 'ses_origin',
    rootId: null,
    selfParticipant: null,
    participants: [],
    messages: [],
    events: [],
    headSeq: 0,
    truncated: false,
    pendingAnswerCount: 0,
  });
  assert.equal(cleared.rootId, null);
  assert.deepEqual(cleared.participants, []);
  assert.equal(cleared.pendingAnswerCount, 0);
});

test('event reducer appends only matching root, dedupes seq, and bounds the window', () => {
  const loaded = applyCoordinationRunSnapshot(createInitialCoordinationRunState('ses_origin'), snapshot());
  const appended = applyCoordinationEvent(loaded, event(3));
  assert.equal(appended.events.at(-1)?.seq, 3);
  const duplicate = applyCoordinationEvent(appended, event(3));
  assert.equal(duplicate, appended, 'duplicate seq returns the same state');
  const otherRoot = applyCoordinationEvent(appended, event(4, { rootId: 'p_other' }));
  assert.equal(otherRoot, appended, 'cross-root events are ignored');

  let state = createInitialCoordinationRunState('ses_origin');
  state = applyCoordinationRunSnapshot(state, snapshot({ events: [], headSeq: 0 }));
  for (let seq = 1; seq <= MAX_COORDINATION_EVENTS + 20; seq += 1) {
    state = applyCoordinationEvent(state, event(seq));
  }
  assert.equal(state.events.length, MAX_COORDINATION_EVENTS);
  assert.equal(state.events[0]?.seq, 21);
  assert.equal(state.truncated, true);
});

test('plugin frame parsing validates coordination event envelopes', () => {
  assert.equal(parseCoordinationPluginEvent(pluginItem({ sessionId: 'ses_1' })), null);
  const parsed = parseCoordinationPluginEvent(
    pluginItem({
      seq: 9,
      type: 'message.sent',
      rootId: 'p_root',
      subjectId: 'p_1',
      data: { body: 'hi' },
      ts: 5,
    }),
  );
  assert.deepEqual(parsed, {
    seq: 9,
    type: 'message.sent',
    rootId: 'p_root',
    subjectId: 'p_1',
    data: { body: 'hi' },
    ts: 5,
  });
});

test('store coalesces an SSE burst into one snapshot refresh and exposes actions', async () => {
  let runCalls = 0;
  const calls: string[] = [];
  const client: CoordinationRunClient = {
    coordinationRun: async () => {
      runCalls += 1;
      calls.push('run');
      return snapshot({ events: [event(1), event(2), event(3)], headSeq: 3 });
    },
    replyCoordinationMessage: async () => {
      calls.push('reply');
      return { message: message({ status: 'answered', answer: 'yes' }) };
    },
    sendCoordinationMessage: async () => {
      calls.push('send');
      return { message: message({ id: 'msg_2', kind: 'instruction' }) };
    },
    cancelCoordinationParticipant: async () => {
      calls.push('cancel');
      return { participant: participant({ state: 'cancelled' }) };
    },
    integrateCoordinationParticipant: async () => {
      calls.push('integrate');
      return { status: 'integrated' };
    },
    coordinationJournal: async () => {
      calls.push('journal');
      return { headSeq: 3, events: [event(0)], truncated: false };
    },
  };
  const store = new CoordinationRunStore({ sessionId: 'ses_origin', client, refreshDebounceMs: 15 });
  await store.load();
  runCalls = 0;
  for (let seq = 3; seq < 10; seq += 1) {
    store.handlePluginEvent(
      pluginItem({
        seq,
        type: 'participant.prompted',
        rootId: 'p_root',
        subjectId: 'p_1',
        data: { turnCount: seq },
        ts: 100 + seq,
      }),
    );
  }
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(runCalls, 1, 'burst of SSE frames yields one coalesced snapshot refresh');
  assert.equal(store.getState().events.length, 9, 'snapshot refresh merges without duplicating seqs');
  assert.equal(new Set(store.getState().events.map((entry) => entry.seq)).size, 9);

  await store.replyMessage('msg_1', { answer: 'yes' });
  await store.sendInstruction({ to: 'agent:p_1', body: 'next' });
  await store.integrateParticipant('p_1', { strategy: 'merge' });
  assert.ok(calls.includes('reply'));
  assert.ok(calls.includes('send'));
  assert.ok(calls.includes('integrate'));
  store.dispose();
});

test('Wave 4 store retains run, stateEntries, channels and new CAS/close/diff actions', async () => {
  const calls: string[] = [];
  const baseClient: CoordinationRunClient = {
    coordinationRun: async () => ({
      sessionId: 'ses_origin',
      rootId: 'p_root',
      run: {
        id: 'p_root',
        originSessionId: 'ses_origin',
        cwd: '/workspace',
        kind: 'council',
        title: 'Wave 4 Council',
        state: 'active',
        deadlineAt: null,
        createdAt: 1,
        updatedAt: 2,
      },
      selfParticipant: participant({ id: 'p_root', parentId: null, role: 'coordinator', depth: 0 }),
      participants: [participant({ id: 'p_root', parentId: null, role: 'coordinator', depth: 0 })],
      messages: [
        message({
          id: 'msg_ch',
          to: 'channel:council',
          kind: 'notice',
          body: 'Open vote',
          status: 'delivered',
        }),
      ],
      stateEntries: [
        {
          rootId: 'p_root',
          key: 'round',
          value: { current: 1 },
          version: 2,
          updatedBy: 'p_root',
          updatedAt: 50,
        },
      ],
      events: [event(1)],
      headSeq: 1,
      truncated: false,
      pendingAnswerCount: 0,
    }),
    replyCoordinationMessage: async () => ({ message: message({ status: 'answered', answer: 'ok' }) }),
    sendCoordinationMessage: async (body) => {
      calls.push(`send:${body.to}`);
      return {
        message: message({ id: 'msg_new', to: body.to, kind: body.kind ?? 'notice', body: body.body }),
      };
    },
    cancelCoordinationParticipant: async () => ({ participant: null }),
    integrateCoordinationParticipant: async (_id, body) => {
      calls.push(`integrate:dry=${body.dryRun === true}`);
      return { status: 'integrated', ...(body.dryRun !== undefined ? { dryRun: body.dryRun } : {}) };
    },
    coordinationJournal: async () => ({ headSeq: 1, events: [], truncated: false }),
    coordinationStatePut: async (_rootId, key, body) => {
      calls.push(`put:${key}:v${body.expectedVersion}`);
      return {
        entry: {
          rootId: 'p_root',
          key,
          value: body.value,
          version: (body.expectedVersion ?? 0) + 1,
          updatedBy: 'p_root',
          updatedAt: 60,
        },
      };
    },
    coordinationStateDelete: async (_rootId, key, opts) => {
      calls.push(`del:${key}:v${opts?.expectedVersion}`);
      return { deleted: true };
    },
    coordinationParticipantDiff: async (id) => {
      calls.push(`diff:${id}`);
      return {
        worktreePath: '/workspace/.wt',
        branch: 'dirijen/coord/p_1',
        baseCommit: 'abc1234',
        stat: '1 file',
        patch: '',
        untracked: [],
      };
    },
    closeCoordinationRun: async (_rootId, body) => {
      calls.push(`close:${body.state}`);
      return {
        run: {
          id: 'p_root',
          originSessionId: 'ses_origin',
          cwd: '/workspace',
          kind: 'council',
          title: 'Wave 4 Council',
          state: body.state,
          deadlineAt: null,
          createdAt: 1,
          updatedAt: 70,
        },
      };
    },
  };

  const store = new CoordinationRunStore({ sessionId: 'ses_origin', client: baseClient });
  await store.load();
  const s = store.getState();
  assert.equal(s.run?.kind, 'council');
  assert.equal(s.stateEntries.length, 1);
  assert.equal(s.stateEntries[0]?.key, 'round');

  await store.putStateEntry('round', { current: 2 }, 2);
  await store.sendChannelMessage('council', 'Round 2 open');
  await store.integrateParticipant('p_1', { strategy: 'merge', dryRun: true });
  const diff = await store.fetchParticipantDiff('p_1');
  assert.equal(diff?.branch, 'dirijen/coord/p_1');
  await store.deleteStateEntry('round', 3);
  await store.closeRun('completed', { reason: 'done' });

  assert.ok(calls.includes('put:round:v2'));
  assert.ok(calls.includes('send:channel:council'));
  assert.ok(calls.includes('integrate:dry=true'));
  assert.ok(calls.includes('diff:p_1'));
  assert.ok(calls.includes('del:round:v3'));
  assert.ok(calls.includes('close:completed'));
  store.dispose();
});
