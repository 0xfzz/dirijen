/**
 * DIRECT — exercises `packages/runtime/src/store/deltas.ts`
 * (`appendPendingDelta`) over in-memory Maps built from model state for two
 * sessions, with `maxContent = 2`.
 *
 * State: per-session pending delta (`kindS1/kindS2`, `lenS1/lenS2`,
 * `seqS1/seqS2`), `deltaFlushed`, `lastOp`, and the last call (`lastSession`,
 * `lastKind`, `lastLen`, `lastSeq`).
 * Bounds: sessions `s1|s2`; kind `text|thinking`; retained length 0..2; text
 * `a|bb`; seq 1|2; maxContent 2.
 * Properties: retained content is always below `maxContent`; appending same
 * kind coalesces and flushes exactly at the cap; switching kind flushes the old
 * run first and then applies the new one (with its own cap check); the
 * non-target session is untouched; an immediate flush deletes the map entry.
 * Exclusions: `store.ts` `indexItem` ignoring empty text, FTS/chunk writes,
 * flushDelta's index side effects.
 */
import { TLA } from 'tla-ts';
import { appendPendingDelta, type PendingDelta } from '../src/store/deltas.ts';

type Kind = 'none' | 'text' | 'thinking';
type SessionId = 's1' | 's2';
type Seq = 1 | 2;

let kindS1: Kind = 'none';
let lenS1: 0 | 1 | 2 = 0;
let seqS1: Seq = 1;
let kindS2: Kind = 'none';
let lenS2: 0 | 1 | 2 = 0;
let seqS2: Seq = 1;
let deltaFlushed = false;
let lastOp: 'none' | 'append' = 'none';
let lastSession: SessionId = 's1';
let lastKind: 'text' | 'thinking' = 'text';
let lastLen: 1 | 2 = 1;
let lastSeq: Seq = 1;

const contentFor = (len: 0 | 1 | 2): string => (len === 0 ? '' : len === 1 ? 'x' : 'xx');

const expectedKind = (
  beforeKind: Kind,
  beforeLen: 0 | 1 | 2,
  kind: 'text' | 'thinking',
  textLen: 1 | 2,
): Kind => {
  if (beforeKind === 'none') return textLen >= 2 ? 'none' : kind;
  if (beforeKind !== kind) return textLen >= 2 ? 'none' : kind;
  return beforeLen + textLen >= 2 ? 'none' : beforeKind;
};

const expectedLen = (
  beforeKind: Kind,
  beforeLen: 0 | 1 | 2,
  kind: 'text' | 'thinking',
  textLen: 1 | 2,
): 0 | 1 | 2 => {
  if (beforeKind === 'none') return textLen >= 2 ? 0 : textLen;
  if (beforeKind !== kind) return textLen >= 2 ? 0 : textLen;
  return beforeLen + textLen >= 2 ? 0 : ((beforeLen + textLen) as 0 | 1 | 2);
};

const expectedFlushed = (
  beforeKind: Kind,
  beforeLen: 0 | 1 | 2,
  kind: 'text' | 'thinking',
  textLen: 1 | 2,
): boolean =>
  expectedKind(beforeKind, beforeLen, kind, textLen) === 'none' ||
  (beforeKind !== 'none' && beforeKind !== kind);

export const append = (session: SessionId, kind: 'text' | 'thinking', text: 'a' | 'bb', seq: Seq) => {
  deltaFlushed = false;
  lastOp = 'append';
  lastSession = session;
  lastKind = kind;
  lastLen = text === 'bb' ? 2 : 1;
  lastSeq = seq;
  const map = new Map<string, PendingDelta>();
  if (kindS1 !== 'none') {
    map.set('s1', {
      kind: kindS1 as 'text' | 'thinking',
      seq: seqS1,
      content: contentFor(lenS1),
    });
  }
  if (kindS2 !== 'none') {
    map.set('s2', {
      kind: kindS2 as 'text' | 'thinking',
      seq: seqS2,
      content: contentFor(lenS2),
    });
  }
  appendPendingDelta(
    map,
    session,
    kind,
    seq,
    text,
    (targetSession, targetMap) => {
      deltaFlushed = true;
      targetMap.delete(targetSession);
    },
    2,
  );
  const first = map.get('s1');
  if (first === undefined) {
    kindS1 = 'none';
    lenS1 = 0;
    seqS1 = 1;
  } else {
    kindS1 = first.kind;
    lenS1 = first.content.length as 0 | 1 | 2;
    seqS1 = first.seq as Seq;
  }
  const second = map.get('s2');
  if (second === undefined) {
    kindS2 = 'none';
    lenS2 = 0;
    seqS2 = 1;
  } else {
    kindS2 = second.kind;
    lenS2 = second.content.length as 0 | 1 | 2;
    seqS2 = second.seq as Seq;
  }
};

export const retainedContentStaysBelowMax = () =>
  (kindS1 === 'none' || (lenS1 >= 1 && lenS1 < 2)) && (kindS2 === 'none' || (lenS2 >= 1 && lenS2 < 2));

export const appendRules = TLA.always(
  (before: { kindS1: Kind; lenS1: 0 | 1 | 2; seqS1: Seq; kindS2: Kind; lenS2: 0 | 1 | 2; seqS2: Seq }) => {
    if (lastOp !== 'append') return true;
    const targetKind = lastSession === 's1' ? before.kindS1 : before.kindS2;
    const targetLen = lastSession === 's1' ? before.lenS1 : before.lenS2;
    const targetSeq = lastSession === 's1' ? before.seqS1 : before.seqS2;
    const wantKind = expectedKind(targetKind, targetLen, lastKind, lastLen);
    const wantLen = expectedLen(targetKind, targetLen, lastKind, lastLen);
    const wantFlushed = expectedFlushed(targetKind, targetLen, lastKind, lastLen);
    const wantSeq = targetKind === 'none' || targetKind !== lastKind ? lastSeq : targetSeq;
    if (deltaFlushed !== wantFlushed) return false;
    const otherUnchanged =
      lastSession === 's1'
        ? kindS2 === before.kindS2 && lenS2 === before.lenS2 && seqS2 === before.seqS2
        : kindS1 === before.kindS1 && lenS1 === before.lenS1 && seqS1 === before.seqS1;
    if (!otherUnchanged) return false;
    if (lastSession === 's1') {
      if (kindS1 !== wantKind || lenS1 !== wantLen) return false;
      return wantKind === 'none' ? seqS1 === 1 : seqS1 === wantSeq;
    }
    if (kindS2 !== wantKind || lenS2 !== wantLen) return false;
    return wantKind === 'none' ? seqS2 === 1 : seqS2 === wantSeq;
  },
);
