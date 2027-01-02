/**
 * MODELED (with DIRECT `project` import) — mirrors the session-snapshot
 * truncation contract that transcript history backfill depends on:
 *   - `packages/runtime/src/sessions/sessions.ts` `snapshot(id)`:
 *     `headSeq = bus.lastSeqFor(id)`,
 *     `truncated = headSeq > 0 && bus.history({ sessionId: id,
 *     types: ['session.created'] }).length === 0`, messages projected from the
 *     session's retained events.
 *   - `packages/runtime/src/bus.ts` retention: global ring (`HISTORY_LIMIT=2`)
 *     and per-session buckets evicted in lockstep; `seed` restores an
 *     already-pruned durable log; `history` filters by `sessionId` + `types`;
 *     `lastSeqFor` reads the session's newest retained seq.
 *   - `packages/web/src/server/routes/session-messages.ts`: emits
 *     `x-dirijen-truncated: 1` iff `truncated === true` (header absent
 *     otherwise).
 *   - `packages/web-sdk/src/client/api/sessions.ts`: decodes
 *     `truncated: true` iff the header equals `'1'`.
 * `sessions.ts` pulls Effect/SQLite/store/runtime wiring that TLA-ts cannot
 * load, so the snapshot/route/SDK decision logic is replicated; the projection
 * itself calls production `project` from `src/transcript.ts` directly.
 *
 * State: `retained` global ring ≤2 items `{seq, session, kind}`, `seq` 0..3,
 * `seeded`, `knownSessions` (a session's `session.created` is only publishable
 * before any event for that session), frozen snapshot response (`snapTaken`,
 * `snapLog`, `snapHeadSeq`,
 * `snapTruncated`, `snapUserSeqs`, `snapAssistantSeqs`), route/SDK propagation
 * (`routeEncoded`, `routeHeader`, `sdkDecoded`, `sdkTruncated`), `lastAction`.
 * Bounds: `HISTORY_LIMIT = 2`, ≤3 published/seeded seqs, sessions `s1|s2`,
 * event kinds created/prompt/delta/state; seed presets cover fresh,
 * created+prompt, already-pruned (no created), two sessions, and an overflowing
 * prior log that drops its `session.created`. No constraints/symmetry.
 * Properties: `truncatedIffStartDropped` (truncated iff headSeq > 0 and no
 * retained `session.created`), `headSeqMatchesLatestSessionEvent`,
 * `projectedTailMatchesRetainedEvents` (snapshot messages equal direct
 * `project` of the retained session events; latest retained prompt still
 * projects), `truncatedTailIsNonEmpty` and `workingTruncatedTailProjects`
 * (a truncated retained tail still projects messages — the working-session
 * state that used to suppress native backfill), `truncationSignalEndToEnd`
 * (route header and SDK flag mirror the core flag), `retentionWindowIsNewest`,
 * and `TLA.always queryActionsDoNotMutateRetention`.
 * Exclusions: real SQLite replay, projection-cache LRU, HTTP middleware/hooks,
 * lifecycle.require errors, subscriber delivery/`stream.lagged`, React state.
 */

import type { Message, StreamItem } from '@dirijen/protocol';
import { TLA } from 'tla-ts';
import { project } from '../src/transcript.ts';

type SessionId = 's1' | 's2';
type Seq = 1 | 2 | 3;
type SeqCounter = 0 | 1 | 2 | 3;
type EventKind = 'created' | 'prompt' | 'delta' | 'state';
type RetainedItem = { seq: Seq; session: SessionId; kind: EventKind };
type SeedPreset = 'created_prompt' | 'pruned_tail' | 'two_sessions' | 'overflow_created';
type ActionKind = 'none' | 'publish' | 'seed' | 'snapshot' | 'encode' | 'decode';

const HISTORY_LIMIT = 2;

let retained: RetainedItem[] = [];
let seq: SeqCounter = 0;
let seeded = false;
let knownSessions: SessionId[] = [];
let snapTaken = false;
let snapLog: RetainedItem[] = [];
let snapHeadSeq: SeqCounter = 0;
let snapTruncated = false;
let snapUserSeqs: Seq[] = [];
let snapAssistantSeqs: Seq[] = [];
let routeEncoded = false;
let routeHeader: 'none' | '1' = 'none';
let sdkDecoded = false;
let sdkTruncated = false;
let lastAction: ActionKind = 'none';

const streamItemOf = (item: RetainedItem): StreamItem => {
  if (item.kind === 'created') {
    return {
      stream: 'runtime',
      seq: item.seq,
      at: item.seq,
      sessionId: item.session,
      event: {
        type: 'session.created',
        sessionId: item.session,
        adapterId: 'a1',
        parentSessionId: null,
        cwd: '/workspace',
      },
    };
  }
  if (item.kind === 'prompt') {
    return {
      stream: 'runtime',
      seq: item.seq,
      at: item.seq,
      sessionId: item.session,
      event: { type: 'prompt.submitted', sessionId: item.session, turnId: 'turn_1', text: 'p' },
    };
  }
  if (item.kind === 'delta') {
    return {
      stream: 'agent',
      seq: item.seq,
      at: item.seq,
      sessionId: item.session,
      adapterId: 'a1',
      parentSessionId: null,
      turnId: 'turn_1',
      event: { type: 'text.delta', text: 'd' },
    };
  }
  return {
    stream: 'runtime',
    seq: item.seq,
    at: item.seq,
    sessionId: item.session,
    event: { type: 'session.state', sessionId: item.session, state: 'working' },
  };
};

const sessionItems = (items: readonly RetainedItem[], session: SessionId): StreamItem[] => {
  let out: StreamItem[] = [];
  for (const item of items) {
    if (item.session === session) out = [...out, streamItemOf(item)];
  }
  return out;
};

const projected = (items: readonly RetainedItem[], session: SessionId): Message[] =>
  project(sessionItems(items, session));

const lastSeqFor = (items: readonly RetainedItem[], session: SessionId): SeqCounter => {
  let head: SeqCounter = 0;
  for (const item of items) {
    if (item.session === session && item.seq > head) head = item.seq;
  }
  return head;
};

const hasCreated = (items: readonly RetainedItem[], session: SessionId): boolean => {
  for (const item of items) {
    if (item.session === session && item.kind === 'created') return true;
  }
  return false;
};

const expectedTruncated = (items: readonly RetainedItem[], session: SessionId): boolean =>
  lastSeqFor(items, session) > 0 && !hasCreated(items, session);

const seqsOfRole = (
  items: readonly RetainedItem[],
  session: SessionId,
  role: 'user' | 'assistant',
): Seq[] => {
  let out: Seq[] = [];
  for (const message of projected(items, session)) {
    if (message.role === role) out = [...out, message.seq as Seq];
  }
  return out;
};

const sameSeqs = (a: readonly Seq[], b: readonly Seq[]): boolean => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;
  return true;
};

const sameItems = (a: readonly RetainedItem[], b: readonly RetainedItem[]): boolean => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const left = a[i];
    const right = b[i];
    if (left === undefined || right === undefined) return false;
    if (left.seq !== right.seq || left.session !== right.session || left.kind !== right.kind) {
      return false;
    }
  }
  return true;
};

const retain = (item: RetainedItem): void => {
  if (retained.length >= HISTORY_LIMIT) {
    if (retained.length === 2) {
      const tail = retained[1];
      retained = tail === undefined ? [item] : [tail, item];
    } else {
      retained = [item];
    }
  } else {
    retained = [...retained, item];
  }
};

const sessionKnown = (session: SessionId): boolean => knownSessions.includes(session);

const markSessionKnown = (session: SessionId): void => {
  if (!sessionKnown(session)) knownSessions = [...knownSessions, session];
};

const publish = (session: SessionId, kind: EventKind): void => {
  if (seq >= 3) return;
  // `session.created` is always the first event of a session in production
  // (`register` publishes it once before any prompt/delta/state); it can never
  // be appended after the session already has events.
  if (kind === 'created' && sessionKnown(session)) return;
  seq = (seq + 1) as Seq;
  lastAction = 'publish';
  markSessionKnown(session);
  retain({ seq, session, kind });
};

export const publishCreated = (session: SessionId) => publish(session, 'created');
export const publishPrompt = (session: SessionId) => publish(session, 'prompt');
export const publishDelta = (session: SessionId) => publish(session, 'delta');
export const publishState = (session: SessionId) => publish(session, 'state');

const seedItemsFor = (preset: SeedPreset): RetainedItem[] => {
  if (preset === 'created_prompt') {
    return [
      { seq: 1, session: 's1', kind: 'created' },
      { seq: 2, session: 's1', kind: 'prompt' },
    ];
  }
  if (preset === 'pruned_tail') {
    return [
      { seq: 1, session: 's1', kind: 'prompt' },
      { seq: 2, session: 's1', kind: 'delta' },
    ];
  }
  if (preset === 'two_sessions') {
    return [
      { seq: 1, session: 's1', kind: 'created' },
      { seq: 2, session: 's2', kind: 'prompt' },
    ];
  }
  return [
    { seq: 1, session: 's1', kind: 'created' },
    { seq: 2, session: 's1', kind: 'prompt' },
    { seq: 3, session: 's1', kind: 'delta' },
  ];
};

export const seedPriorLog = (preset: SeedPreset) => {
  if (seeded || seq !== 0 || retained.length > 0 || snapTaken || routeEncoded || sdkDecoded) return;
  seeded = true;
  lastAction = 'seed';
  let maxSeq: SeqCounter = 0;
  for (const item of seedItemsFor(preset)) {
    markSessionKnown(item.session);
    retain(item);
    if (item.seq > maxSeq) maxSeq = item.seq;
  }
  seq = maxSeq;
};

export const takeSnapshot = () => {
  snapTaken = true;
  lastAction = 'snapshot';
  snapLog = retained;
  snapHeadSeq = lastSeqFor(retained, 's1');
  snapTruncated = expectedTruncated(retained, 's1');
  snapUserSeqs = seqsOfRole(retained, 's1', 'user');
  snapAssistantSeqs = seqsOfRole(retained, 's1', 'assistant');
  routeEncoded = false;
  routeHeader = 'none';
  sdkDecoded = false;
  sdkTruncated = false;
};

export const encodeRoute = () => {
  if (!snapTaken || routeEncoded) return;
  routeEncoded = true;
  routeHeader = snapTruncated ? '1' : 'none';
  lastAction = 'encode';
};

export const decodeSdk = () => {
  if (!snapTaken || !routeEncoded || sdkDecoded) return;
  sdkDecoded = true;
  sdkTruncated = routeHeader === '1';
  lastAction = 'decode';
};

export const truncatedIffStartDropped = () => {
  if (!snapTaken) return true;
  const head = lastSeqFor(snapLog, 's1');
  const expected = head > 0 && !hasCreated(snapLog, 's1');
  return snapHeadSeq === head && snapTruncated === expected;
};

export const headSeqMatchesLatestSessionEvent = () => {
  if (!snapTaken) return true;
  let highest: SeqCounter = 0;
  for (const item of snapLog) {
    if (item.session === 's1' && item.seq > highest) highest = item.seq;
  }
  return snapHeadSeq === highest;
};

export const projectedTailMatchesRetainedEvents = () => {
  if (!snapTaken) return true;
  const expected = projected(snapLog, 's1');
  const expectedUsers = seqsOfRole(snapLog, 's1', 'user');
  const expectedAssistants = seqsOfRole(snapLog, 's1', 'assistant');
  if (snapUserSeqs.length + snapAssistantSeqs.length !== expected.length) return false;
  if (!sameSeqs(snapUserSeqs, expectedUsers)) return false;
  if (!sameSeqs(snapAssistantSeqs, expectedAssistants)) return false;
  let latestPrompt: SeqCounter = 0;
  for (const item of snapLog) {
    if (item.session === 's1' && item.kind === 'prompt' && item.seq > latestPrompt) {
      latestPrompt = item.seq;
    }
  }
  if (latestPrompt > 0) {
    let found = false;
    for (const entry of snapUserSeqs) if (entry === latestPrompt) found = true;
    if (!found) return false;
  }
  return true;
};

export const truncatedTailIsNonEmpty = () => {
  if (!snapTaken || !snapTruncated) return true;
  let hasTailEvent = false;
  for (const item of snapLog) {
    if (item.session === 's1' && (item.kind === 'prompt' || item.kind === 'delta')) {
      hasTailEvent = true;
    }
  }
  return !hasTailEvent || snapUserSeqs.length + snapAssistantSeqs.length > 0;
};

export const workingTruncatedTailProjects = () => {
  if (!snapTaken || !snapTruncated) return true;
  let working = false;
  let hasPrompt = false;
  for (const item of snapLog) {
    if (item.session === 's1' && item.kind === 'state') working = true;
    if (item.session === 's1' && item.kind === 'prompt') hasPrompt = true;
  }
  return !(working && hasPrompt) || snapUserSeqs.length > 0;
};

export const truncationSignalEndToEnd = () => {
  if (!snapTaken) {
    return !routeEncoded && routeHeader === 'none' && !sdkDecoded && !sdkTruncated;
  }
  const expectedHeader = snapTruncated ? '1' : 'none';
  if (routeEncoded && routeHeader !== expectedHeader) return false;
  if (!routeEncoded && routeHeader !== 'none') return false;
  if (sdkDecoded) {
    if (!routeEncoded) return false;
    if (sdkTruncated !== snapTruncated) return false;
    if (sdkTruncated !== (routeHeader === '1')) return false;
  } else if (sdkTruncated) {
    return false;
  }
  return true;
};

export const retentionWindowIsNewest = () => {
  if (retained.length > HISTORY_LIMIT) return false;
  if (seq === 0) return retained.length === 0;
  if (seq === 1) return retained.length === 1 && retained[0]?.seq === 1;
  if (seq === 2) {
    return retained.length === 2 && retained[0]?.seq === 1 && retained[1]?.seq === 2;
  }
  return retained.length === 2 && retained[0]?.seq === 2 && retained[1]?.seq === 3;
};

export const queryActionsDoNotMutateRetention = TLA.always(
  (before: { retained: RetainedItem[]; seq: SeqCounter }) => {
    if (lastAction !== 'snapshot' && lastAction !== 'encode' && lastAction !== 'decode') return true;
    return seq === before.seq && sameItems(retained, before.retained);
  },
);
