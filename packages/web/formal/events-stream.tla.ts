/**
 * MODELED — mirrors the `/api/events` sequence/dedupe/ready rules in
 * `packages/web/src/server/routes/events.ts`:
 *   - `lastSeq = since ?? -1` and the exclusive `emitEncoded` guard
 *     (`if (item.seq <= lastSeq) return; lastSeq = item.seq;`)
 *   - `emitRawHistory` backfill guard and the frame-cache lookup shape
 *   - core subscription buffering while `!ready`, session filter check, then
 *     `ready = true` drain in arrival order
 *   - `sessionId` filter check before buffer/emit
 * `routes/events.ts` imports Effect/Hono/HTTP glue; probing direct import
 * fails because the compiled Effect graph exceeds TLA-ts's ~28M-character spec
 * heap budget, so the per-connection cursor rules are replicated here.
 *
 * State: `phase` (`fetching` -> `emitting_history` -> `ready`), `lastSeq`,
 * `sinceCursor`, `filterS1`, `buffered` (<=1 live item), `emitted` entries,
 * `historyUsed`, `emittedHistory`, `emittedLive`, `acceptedLive`,
 * `droppedHistory`, `droppedLive`, `liveReadyUsed`.
 * Bounds: item seq `1|2|3`; 5 presets covering sessions `s1|s2|null`; at most
 * 2 history emits, 1 buffered live item, 2 ready-state live emits; `since`
 * starts at `-1` (omitted) or `2` (resume cursor).
 * No constraints or symmetry reductions.
 * Exclusions: abort/cleanup races, `SseDeltaCoalescer` (separate
 * `sse-coalescer.tla.ts`), publish hook queue, plugin/pane streams (separate
 * epoch sequence space), wire JSON/byte encoding and frame-cache internals.
 */
type Session = 's1' | 's2' | null;
type Seq = 1 | 2 | 3;
type Phase = 'fetching' | 'emitting_history' | 'ready';
type ItemPreset = 's1_1' | 's1_2' | 's1_3' | 's2_2' | 'null_2';

interface Entry {
  seq: Seq;
  session: Session;
}

const entryFor = (preset: ItemPreset): Entry => {
  if (preset === 's1_1') return { seq: 1, session: 's1' };
  if (preset === 's1_2') return { seq: 2, session: 's1' };
  if (preset === 's1_3') return { seq: 3, session: 's1' };
  if (preset === 's2_2') return { seq: 2, session: 's2' };
  return { seq: 2, session: null };
};

let phase: Phase = 'fetching';
let lastSeq = -1;
let sinceCursor: -1 | 2 = -1;
let filterS1 = false;
let buffered: Entry[] = [];
let emitted: Entry[] = [];
let historyUsed = 0;
let historyEmitted = 0;
let liveEmitted = 0;
let acceptedLive = 0;
let droppedHistory = 0;
let droppedLive = 0;
let liveReadyUsed = 0;

export const configureSinceTwo = () => {
  if (phase !== 'fetching' || sinceCursor !== -1) return;
  if (buffered.length > 0 || emitted.length > 0 || historyUsed > 0 || acceptedLive > 0) return;
  sinceCursor = 2;
  lastSeq = 2;
};

export const configureFilterS1 = () => {
  if (phase !== 'fetching' || filterS1) return;
  if (buffered.length > 0 || emitted.length > 0 || historyUsed > 0 || acceptedLive > 0) return;
  filterS1 = true;
};

export const liveBeforeReady = (preset: ItemPreset) => {
  if (phase !== 'fetching') return;
  if (buffered.length >= 1) return;
  const entry = entryFor(preset);
  if (filterS1 && entry.session !== 's1') return;
  buffered = [...buffered, entry];
  acceptedLive += 1;
};

export const resolveHistory = () => {
  if (phase !== 'fetching') return;
  phase = 'emitting_history';
};

export const historyItem = (preset: ItemPreset) => {
  if (phase !== 'emitting_history' || historyUsed >= 2) return;
  const entry = entryFor(preset);
  if (filterS1 && entry.session !== 's1') return;
  historyUsed += 1;
  if (entry.seq <= lastSeq) {
    droppedHistory += 1;
    return;
  }
  lastSeq = entry.seq;
  emitted = [...emitted, entry];
  historyEmitted += 1;
};

export const finishHistory = () => {
  if (phase !== 'emitting_history') return;
  phase = 'ready';
  const pending = buffered[0];
  buffered = [];
  if (pending === undefined) return;
  if (pending.seq <= lastSeq) {
    droppedLive += 1;
    return;
  }
  lastSeq = pending.seq;
  emitted = [...emitted, pending];
  liveEmitted += 1;
};

export const liveAfterReady = (preset: ItemPreset) => {
  if (phase !== 'ready' || liveReadyUsed >= 2) return;
  const entry = entryFor(preset);
  if (filterS1 && entry.session !== 's1') return;
  acceptedLive += 1;
  liveReadyUsed += 1;
  if (entry.seq <= lastSeq) {
    droppedLive += 1;
    return;
  }
  lastSeq = entry.seq;
  emitted = [...emitted, entry];
  liveEmitted += 1;
};

export const emittedSeqsStrictlyIncrease = () => {
  for (let i = 1; i < emitted.length; i += 1) {
    const prev = emitted[i - 1];
    const next = emitted[i];
    if (prev === undefined || next === undefined || next.seq <= prev.seq) return false;
  }
  return true;
};

export const lastSeqMatchesCursor = () => {
  if (emitted.length === 0) return lastSeq === sinceCursor;
  const last = emitted[emitted.length - 1];
  return last !== undefined && lastSeq === last.seq;
};

export const emittedAboveInitialCursor = () => {
  for (const entry of emitted) {
    if (entry.seq <= sinceCursor) return false;
  }
  return true;
};

export const bufferedDrainedBeforeReady = () => phase !== 'ready' || buffered.length === 0;

export const historyAccounting = () => historyUsed === historyEmitted + droppedHistory;

export const liveAccounting = () => acceptedLive === liveEmitted + droppedLive + buffered.length;

export const emittedAccounting = () => emitted.length === historyEmitted + liveEmitted;

export const filteredLiveNeverBuffered = () => {
  if (!filterS1) return true;
  for (const entry of buffered) {
    if (entry.session !== 's1') return false;
  }
  return true;
};

export const filteredEmittedStayInSession = () => {
  if (!filterS1) return true;
  for (const entry of emitted) {
    if (entry.session !== 's1') return false;
  }
  return true;
};
