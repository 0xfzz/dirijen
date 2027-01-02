/**
 * MODELED (with DIRECT `assembleSnapshotMessages` call) — mirrors the `useThread` load/lag/buffer/cache state machine in
 * `packages/web/src/client/hooks/use-thread.ts`:
 *   - `load(id)`: bumps `generationRef`, sets `loadingRef`, clears
 *     `bufferedRef`, resolves the snapshot, ignores a response from an older
 *     generation, seeds the folder from `assembleSnapshotMessages(previous,
 *     base, truncated)` (preserving the local prefix on a truncated reload),
 *     replays buffered events in order above the watermark via
 *     `folder.applyBatch`, and stores the clean cached entry.
 *   - subscription handler: a live `stream.lagged` deletes the cached entry and
 *     calls `load(id)` (even while a load is in flight, superseding it);
 *     session-mismatched items are ignored; non-lagged items are buffered while
 *     loading, otherwise dropped at/below the watermark and folded live above
 *     it.
 *   - `hubThreadBucket` listener: `stream.lagged` marks every cached entry
 *     dirty; a non-lagged item for an inactive session above its watermark
 *     marks the entry stale; active entries are left alone.
 *   - `getCachedThread` on activation: a clean entry is served directly; a
 *     dirty/stale/missing entry returns undefined so `useThread` reloads.
 *
 * State: `opened`, `loading`, `loadGen` 0..3, `pendingLoadGen` 0..3,
 * `staleLoadGen` 0..3, `buffered` (<=2 `{kind,seq}`), `folderSeqs` (<=6 seqs),
 * `watermark` 0..6, `coreTruncated`, `lastSnapshotKind`
 * (`none|wide|full|truncated_tail|truncated_empty`), cache flags
 * (`cacheExists`, `cacheDirty`, `cacheStale`, `cacheActive`), `lastServed`
 * (`none|cache|reload`), `lastAction`.
 * Bounds: one opened session `s1` (other-session items are filtered before
 * buffering and are modeled as no-ops); snapshot kinds:
 * `wide` base seqs `[1,2,3,4]` (complete), `full` `[3,4]` (complete),
 * `truncated_tail` `[3,4]` (truncated), `truncated_empty` `[]` (truncated);
 * header seq 4; item seqs `4|5|6` (4 at/below the watermark, 5/6 above);
 * at most 2 load generations and one superseded (stale) generation; at most
 * 2 buffered items. No constraints or symmetry reductions.
 * Properties: `folderSeqsStrictlyIncrease`, `watermarkCoversFolder`,
 * `loadingConsistency`, `staleGenerationIsOlder`, and `TLA.always`
 * `staleLoadResponseIgnored`, `resolveLoadAppliesSnapshotAndReplays` (exact
 * oracle over `assembleSnapshotMessages` + `createFolder.applyBatch`, no loss
 * or duplicate), `lagReloadStartsOneGeneration`, `receiveLiveAppliesAboveWatermark`,
 * `bufferedWhileLoading`, `activateServesOnlyCleanCache`,
 * `hubLagDirtiesCache`, `hubInactiveItemMarksStale`,
 * `truncatedReloadKeepsLocalPrefix`.
 * Exclusions: HTTP transport/JSON decoding, offline-cache timeout races,
 * React render timing, `pendingRef`/rAF flush batching, plugin stream items,
 * stale older-history responses (separate `thread-history.tla.ts`),
 * working-state backfill (separate `thread-history.tla.ts`).
 */

import type { Message } from '@dirijen/web-sdk';
import { TLA } from 'tla-ts';
import { assembleSnapshotMessages } from '../src/client/thread/history-window.ts';

type ItemSeq = 4 | 5 | 6;
type FolderSeq = 1 | 2 | 3 | 4 | 5 | 6;
type SnapshotKind = 'wide' | 'full' | 'truncated_tail' | 'truncated_empty';
type LiveKind = 'prompt' | 'delta';
type BufferedItem = { kind: 'prompt' | 'delta'; seq: ItemSeq };
type ActionKind =
  | 'none'
  | 'open'
  | 'receive_buffered'
  | 'receive_live'
  | 'receive_lagged'
  | 'resolve_load'
  | 'resolve_stale'
  | 'activate_cache'
  | 'activate_reload'
  | 'deactivate'
  | 'hub_lagged'
  | 'hub_item';

const HEADER_SEQ = 4;

const msgForSeq = (seq: FolderSeq): Message =>
  ({
    id: `msg_${seq}`,
    sessionId: 's1',
    seq,
    at: seq,
    role: seq % 2 === 0 ? 'assistant' : 'user',
    blocks: [{ type: 'text', text: `m${seq}` }],
  }) as Message;

const baseSeqsFor = (kind: SnapshotKind): FolderSeq[] => {
  if (kind === 'wide') return [1, 2, 3, 4];
  if (kind === 'full' || kind === 'truncated_tail') return [3, 4];
  return [];
};

const truncatedFor = (kind: SnapshotKind): boolean => kind === 'truncated_tail' || kind === 'truncated_empty';

const applyLive = (seedSeqs: readonly FolderSeq[], kind: 'prompt' | 'delta', seq: ItemSeq): FolderSeq[] => {
  void kind;
  const out: FolderSeq[] = [...seedSeqs];
  if (seq > 0) out.push(seq as FolderSeq);
  return out;
};

const replayBuffered = (
  seedMessages: readonly Message[],
  startWm: number,
  items: readonly BufferedItem[],
): { seqs: FolderSeq[]; watermark: number } => {
  const seqs: FolderSeq[] = [];
  for (const message of seedMessages) seqs.push(message.seq as FolderSeq);
  let wm = startWm;
  for (const item of items) {
    if (item.seq <= wm) continue;
    seqs.push(item.seq as FolderSeq);
    wm = item.seq;
  }
  return { seqs, watermark: wm };
};

let opened = false;
let loading = false;
let loadGen: 0 | 1 | 2 = 0;
let pendingLoadGen: 0 | 1 | 2 = 0;
let staleLoadGen: 0 | 1 | 2 = 0;
let buffered: BufferedItem[] = [];
let folderSeqs: FolderSeq[] = [];
let watermark: 0 | 1 | 2 | 3 | 4 | 5 | 6 = 0;
let coreTruncated = false;
let lastSnapshotKind: SnapshotKind | 'none' = 'none';
let cacheExists = false;
let cacheDirty = false;
let cacheStale = false;
let cacheActive = false;
let lastAction: ActionKind = 'none';

const nextGen = (current: number): 1 | 2 => (current === 0 ? 1 : 2);

export const openSession = () => {
  if (opened) return;
  opened = true;
  loading = true;
  loadGen = 1;
  pendingLoadGen = 1;
  staleLoadGen = 0;
  buffered = [];
  folderSeqs = [];
  watermark = 0;
  coreTruncated = false;
  lastSnapshotKind = 'none';
  cacheExists = false;
  cacheDirty = false;
  cacheStale = false;
  cacheActive = true;
  lastAction = 'open';
};

export const receiveItem = (kind: LiveKind, seq: ItemSeq) => {
  if (!opened) return;
  if (loading) {
    if (buffered.length >= 2) return;
    buffered = [...buffered, { kind, seq }];
    lastAction = 'receive_buffered';
    return;
  }
  if (seq <= watermark) return;
  if (folderSeqs.length >= 6) return;
  folderSeqs = applyLive(folderSeqs, kind, seq);
  watermark = seq;
  lastAction = 'receive_live';
};

export const receiveLagged = () => {
  if (!opened) return;
  if (loadGen >= 2) return;
  if (pendingLoadGen !== 0 && staleLoadGen !== 0) return;
  cacheExists = false;
  cacheDirty = false;
  cacheStale = false;
  if (pendingLoadGen !== 0) staleLoadGen = pendingLoadGen;
  loadGen = nextGen(loadGen);
  pendingLoadGen = loadGen;
  loading = true;
  buffered = [];
  lastAction = 'receive_lagged';
};

export const resolveLoad = (kind: SnapshotKind) => {
  if (!opened || !loading || pendingLoadGen === 0) return;
  const previous = folderSeqs.map(msgForSeq);
  const base = baseSeqsFor(kind).map(msgForSeq);
  const truncated = truncatedFor(kind);
  const assembled = assembleSnapshotMessages(previous, base, truncated);
  let startWm = HEADER_SEQ;
  for (const message of assembled.messages) if (message.seq > startWm) startWm = message.seq;
  const replayed = replayBuffered(assembled.messages, startWm, buffered);
  folderSeqs = replayed.seqs;
  watermark = replayed.watermark as 0 | 1 | 2 | 3 | 4 | 5 | 6;
  coreTruncated = truncated;
  lastSnapshotKind = kind;
  loading = false;
  pendingLoadGen = 0;
  buffered = [];
  cacheExists = true;
  cacheDirty = false;
  cacheStale = false;
  lastAction = 'resolve_load';
};

export const resolveStale = () => {
  if (staleLoadGen === 0) return;
  staleLoadGen = 0;
  lastAction = 'resolve_stale';
};

export const activateSession = () => {
  if (!opened || cacheActive) return;
  const usable = cacheExists && !cacheDirty && !cacheStale;
  if (usable) {
    cacheActive = true;
    lastAction = 'activate_cache';
    return;
  }
  if (loadGen >= 2) return;
  if (pendingLoadGen !== 0 && staleLoadGen !== 0) return;
  cacheActive = true;
  if (pendingLoadGen !== 0) staleLoadGen = pendingLoadGen;
  loadGen = nextGen(loadGen);
  pendingLoadGen = loadGen;
  loading = true;
  buffered = [];
  lastAction = 'activate_reload';
};

export const deactivateSession = () => {
  if (!opened || !cacheActive) return;
  cacheActive = false;
  lastAction = 'deactivate';
};

export const hubLagged = () => {
  if (!opened || !cacheExists || cacheDirty) return;
  cacheDirty = true;
  lastAction = 'hub_lagged';
};

export const hubInactiveItem = (seq: 5 | 6) => {
  if (!opened || cacheActive) return;
  if (!cacheExists || cacheDirty || cacheStale) return;
  if (seq <= watermark) return;
  cacheStale = true;
  lastAction = 'hub_item';
};

const sameFolder = (a: readonly FolderSeq[], b: readonly FolderSeq[]): boolean => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;
  return true;
};

export const folderSeqsStrictlyIncrease = () => {
  if (folderSeqs.length > 6) return false;
  for (let i = 1; i < folderSeqs.length; i += 1) {
    const prev = folderSeqs[i - 1];
    const current = folderSeqs[i];
    if (prev === undefined || current === undefined || current <= prev) return false;
  }
  return true;
};

export const watermarkCoversFolder = () => {
  for (const seq of folderSeqs) if (seq > watermark) return false;
  return watermark >= 0 && watermark <= 6;
};

export const loadingConsistency = () => {
  if (!loading) return pendingLoadGen === 0;
  return pendingLoadGen !== 0 && pendingLoadGen === loadGen;
};

export const staleGenerationIsOlder = () =>
  staleLoadGen === 0 || (staleLoadGen < loadGen && staleLoadGen !== pendingLoadGen);

export const staleLoadResponseIgnored = TLA.always(
  (before: {
    folderSeqs: FolderSeq[];
    watermark: 0 | 1 | 2 | 3 | 4 | 5 | 6;
    coreTruncated: boolean;
    loading: boolean;
    pendingLoadGen: 0 | 1 | 2;
    lastSnapshotKind: SnapshotKind | 'none';
  }) => {
    if (lastAction !== 'resolve_stale') return true;
    if (!sameFolder(before.folderSeqs, folderSeqs)) return false;
    if (before.watermark !== watermark) return false;
    if (before.coreTruncated !== coreTruncated) return false;
    if (before.loading !== loading) return false;
    if (before.pendingLoadGen !== pendingLoadGen) return false;
    if (before.lastSnapshotKind !== lastSnapshotKind) return false;
    return staleLoadGen === 0;
  },
);

const maxSeqOf = (seqs: readonly FolderSeq[]): number => {
  let max = 0;
  for (const seq of seqs) if (seq > max) max = seq;
  return max;
};

const expectedResolve = (
  kind: SnapshotKind,
  beforeFolder: readonly FolderSeq[],
  items: readonly BufferedItem[],
): { seqs: FolderSeq[]; watermark: number } => {
  const base = baseSeqsFor(kind);
  const truncated = truncatedFor(kind);
  const firstBase = base[0];
  const prefix = truncated ? beforeFolder.filter((seq) => firstBase === undefined || seq < firstBase) : [];
  const initial: FolderSeq[] = prefix.length > 0 ? [...prefix, ...base] : [...base];
  let wm = Math.max(HEADER_SEQ, maxSeqOf(initial));
  const seqs: FolderSeq[] = [...initial];
  for (const item of items) {
    if (item.seq <= wm) continue;
    seqs.push(item.seq);
    wm = item.seq;
  }
  return { seqs, watermark: wm };
};

export const resolveLoadAppliesSnapshotAndReplays = TLA.always(
  (before: { folderSeqs: FolderSeq[]; buffered: BufferedItem[] }) => {
    if (lastAction !== 'resolve_load') return true;
    const kind = lastSnapshotKind;
    if (kind === 'none') return false;
    const expected = expectedResolve(kind, before.folderSeqs, before.buffered);
    if (!sameFolder(folderSeqs, expected.seqs)) return false;
    if (watermark !== expected.watermark) return false;
    if (coreTruncated !== truncatedFor(kind)) return false;
    if (loading || pendingLoadGen !== 0 || buffered.length !== 0) return false;
    if (!cacheExists || cacheDirty || cacheStale) return false;
    return true;
  },
);

export const lagReloadStartsOneGeneration = TLA.always(
  (before: {
    loadGen: 0 | 1 | 2;
    pendingLoadGen: 0 | 1 | 2;
    staleLoadGen: 0 | 1 | 2;
    folderSeqs: FolderSeq[];
    watermark: 0 | 1 | 2 | 3 | 4 | 5 | 6;
    coreTruncated: boolean;
  }) => {
    if (lastAction !== 'receive_lagged') return true;
    if (loadGen !== before.loadGen + 1) return false;
    if (pendingLoadGen !== loadGen) return false;
    if (!loading) return false;
    if (buffered.length !== 0) return false;
    const expectedStale = before.pendingLoadGen !== 0 ? before.pendingLoadGen : before.staleLoadGen;
    if (staleLoadGen !== expectedStale) return false;
    if (!sameFolder(before.folderSeqs, folderSeqs)) return false;
    if (before.watermark !== watermark) return false;
    if (before.coreTruncated !== coreTruncated) return false;
    if (cacheExists) return false;
    return true;
  },
);

export const receiveLiveAppliesAboveWatermark = TLA.always(
  (before: { folderSeqs: FolderSeq[]; watermark: 0 | 1 | 2 | 3 | 4 | 5 | 6 }) => {
    if (lastAction !== 'receive_live') return true;
    if (folderSeqs.length !== before.folderSeqs.length + 1) return false;
    if (watermark <= before.watermark) return false;
    return folderSeqs[folderSeqs.length - 1] === watermark;
  },
);

export const bufferedWhileLoading = TLA.always(
  (before: { buffered: BufferedItem[]; folderSeqs: FolderSeq[]; watermark: 0 | 1 | 2 | 3 | 4 | 5 | 6 }) => {
    if (lastAction !== 'receive_buffered') return true;
    if (buffered.length !== before.buffered.length + 1) return false;
    if (!sameFolder(before.folderSeqs, folderSeqs)) return false;
    if (before.watermark !== watermark) return false;
    return loading;
  },
);

export const activateServesOnlyCleanCache = TLA.always(
  (before: {
    cacheActive: boolean;
    cacheExists: boolean;
    cacheDirty: boolean;
    cacheStale: boolean;
    loadGen: 0 | 1 | 2;
    folderSeqs: FolderSeq[];
    watermark: 0 | 1 | 2 | 3 | 4 | 5 | 6;
    loading: boolean;
  }) => {
    if (lastAction === 'activate_cache') {
      if (before.cacheActive) return false;
      if (!before.cacheExists || before.cacheDirty || before.cacheStale) return false;
      if (!cacheActive || loading !== before.loading) return false;
      if (loadGen !== before.loadGen) return false;
      if (!sameFolder(before.folderSeqs, folderSeqs)) return false;
      if (before.watermark !== watermark) return false;
      return true;
    }
    if (lastAction === 'activate_reload') {
      if (before.cacheActive) return false;
      if (before.cacheExists && !before.cacheDirty && !before.cacheStale) return false;
      if (!cacheActive || !loading) return false;
      if (loadGen !== before.loadGen + 1) return false;
      if (pendingLoadGen !== loadGen) return false;
      if (!sameFolder(before.folderSeqs, folderSeqs)) return false;
      if (before.watermark !== watermark) return false;
      return true;
    }
    return true;
  },
);

export const hubLagDirtiesCache = TLA.always(
  (before: {
    cacheExists: boolean;
    cacheDirty: boolean;
    folderSeqs: FolderSeq[];
    watermark: 0 | 1 | 2 | 3 | 4 | 5 | 6;
  }) => {
    if (lastAction !== 'hub_lagged') return true;
    if (!before.cacheExists || before.cacheDirty) return false;
    if (!cacheExists || !cacheDirty) return false;
    if (!sameFolder(before.folderSeqs, folderSeqs)) return false;
    return before.watermark === watermark;
  },
);

export const hubInactiveItemMarksStale = TLA.always(
  (before: {
    cacheActive: boolean;
    cacheExists: boolean;
    cacheDirty: boolean;
    cacheStale: boolean;
    folderSeqs: FolderSeq[];
    watermark: 0 | 1 | 2 | 3 | 4 | 5 | 6;
  }) => {
    if (lastAction !== 'hub_item') return true;
    if (before.cacheActive || !before.cacheExists || before.cacheDirty || before.cacheStale) return false;
    if (!cacheStale || cacheDirty || cacheActive) return false;
    if (!sameFolder(before.folderSeqs, folderSeqs)) return false;
    return before.watermark === watermark;
  },
);

export const truncatedReloadKeepsLocalPrefix = TLA.always((before: { folderSeqs: FolderSeq[] }) => {
  if (lastAction !== 'resolve_load') return true;
  if (lastSnapshotKind !== 'truncated_tail' && lastSnapshotKind !== 'truncated_empty') return true;
  const base = baseSeqsFor(lastSnapshotKind);
  const firstBase = base[0];
  const prefix = before.folderSeqs.filter((seq) => firstBase === undefined || seq < firstBase);
  if (folderSeqs.length < prefix.length) return false;
  for (let i = 0; i < prefix.length; i += 1) if (folderSeqs[i] !== prefix[i]) return false;
  return true;
});
