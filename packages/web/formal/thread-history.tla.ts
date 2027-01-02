/**
 * DIRECT (history-window helpers + fold merge) + MODELED (useThread
 * paging/backfill effects). Calls production `mergeOlderPage`,
 * `assembleSnapshotMessages` (`src/client/thread/history-window.ts`) and
 * `mergeOlderMessages` (`src/client/thread/fold.ts`) directly, while modeling
 * the bounded paging/backfill rules in `src/client/hooks/use-thread.ts`:
 *   - `fetchOlder`: reset vs append, staleness guard, single in-flight request,
 *     cursor/hasOlder from `nextCursor`, `olderReady` on settle.
 *   - `loadOlder`: requires `hasOlder && !loadingOlderRef.current`.
 *   - session-open reset and truncated-core backfill: adopted sessions fetch the
 *     newest native page; non-adopted sessions with native history fetch when
 *     the snapshot is empty OR truncated (including while working), once per
 *     session (`fallbackTriedRef`), never for a complete snapshot or missing
 *     native history.
 *   - `load()` seed: a truncated reload preserves the non-local `seq < firstSeq`
 *     prefix via `assembleSnapshotMessages`.
 *
 * State: `opened`, `adopted`, `nativeAvailable`, `working`, `core` (presets
 * wide/full/tail/empty or assembled reload), `coreTruncated`, `localEcho`,
 * `fallbackTried` (0|1), `older` (<=4 messages), `pageSizes` (<=2 entries),
 * `pagesFetched` 0..3, `cursor` (`none|c1|c2`), `hasOlder`, `loadingOlder`,
 * `olderReady`, `olderGen` 0..5, `currentOlder` (`none` or `{gen,page,reset}`),
 * `staleOlder`, `lastAction`, `reloaded`, `reloadHadWide`.
 * Bounds: one opened session per run; native pages p1 (newest, seq 4..5,
 * nextCursor c1), p2 (seq 2..3, nextCursor c2), p3 (oldest, seq 0..1, no
 * nextCursor); injectable `MAX_PAGES = 2`, `MAX_MESSAGES = 4` (production
 * constants 50/2000 are checked in
 * `packages/web/test/transcript-scroll-helpers.test.ts` and the 6x40 fixture in
 * `packages/web/test/batch-inactive-caches.test.ts`); at most 5 fetch starts
 * and 2 concurrent responses (one current + one stale).
 * No constraints or symmetry reductions.
 * Properties: `mergeOlderPageBounded`, `truncatedSnapshotPreservesPrefix`,
 * `truncatedTailTriggersBackfill`, `workingStateDoesNotHideHistory`,
 * `olderLoadingNotStuck`, `historyOrderAndDedup`, `hasOlderMirrorsCursor`,
 * `mergeConflictCasesHold` (pure exact/prefix/repeated/suffix/short cases), and
 * `resetReplacesOlderWindow`, plus `TLA.always` `appendKeepsPriorOlderSuffix`,
 * `staleResponseNeverMutatesWindow`, `rejectClearsLoading`,
 * `startLoadOlderIsSingleFlight`.
 * Exclusions: HTTP transport/JSON decoding, offline-cache timeout races,
 * React render timing, actual harness pagination, session switching and load
 * generations (separate `session-history-sync.tla.ts`), scroll anchoring
 * (separate `transcript-scroll.tla.ts`).
 */

import type { Message } from '@dirijen/web-sdk';
import { TLA } from 'tla-ts';
import { mergeOlderMessages } from '../src/client/thread/fold.ts';
import { assembleSnapshotMessages, mergeOlderPage } from '../src/client/thread/history-window.ts';

type PageId = 1 | 2 | 3;
type Cursor = 'none' | 'c1' | 'c2';
type PendingOlder = { gen: 1 | 2 | 3 | 4 | 5; page: PageId; reset: boolean };
type ActionKind =
  | 'none'
  | 'open_adopted'
  | 'open_core_full'
  | 'open_core_wide'
  | 'open_core_tail'
  | 'open_core_empty'
  | 'open_core_no_native'
  | 'set_working'
  | 'add_local_echo'
  | 'trigger_backfill'
  | 'start_load_older'
  | 'resolve_older'
  | 'reject_older'
  | 'resolve_stale'
  | 'reload_truncated';

const MAX_PAGES = 2;
const MAX_MESSAGES = 4;
const LIMITS = { maxPages: MAX_PAGES, maxMessages: MAX_MESSAGES };

const msg = (id: string, seq: number, role: 'user' | 'assistant', text: string): Message =>
  ({ id, sessionId: 's1', seq, at: seq, role, blocks: [{ type: 'text', text }] }) as Message;

const coreWide = (): Message[] => [
  msg('msg_8', 8, 'user', 'OLD CORE PROMPT'),
  msg('msg_9', 9, 'assistant', 'OLD CORE REPLY'),
  msg('msg_10', 10, 'user', 'CURRENT'),
  msg('msg_11', 11, 'assistant', 'REPLY'),
];
const coreFull = (): Message[] => [
  msg('msg_10', 10, 'user', 'CURRENT'),
  msg('msg_11', 11, 'assistant', 'REPLY'),
];
const coreTail = (): Message[] => [msg('msg_10', 10, 'user', 'CURRENT')];
const localEchoMsg = (): Message => msg('local_1', 9, 'user', 'LOCAL DRAFT');

const pageFor = (page: PageId): Message[] => {
  if (page === 1)
    return [msg('native_4', 4, 'user', 'PAGE1 PROMPT'), msg('native_5', 5, 'assistant', 'PAGE1 REPLY')];
  if (page === 2)
    return [msg('native_2', 2, 'user', 'PAGE2 PROMPT'), msg('native_3', 3, 'assistant', 'PAGE2 REPLY')];
  return [msg('native_0', 0, 'user', 'INITIAL PROMPT'), msg('native_1', 1, 'assistant', 'INITIAL REPLY')];
};
const nextCursorOf = (page: PageId): Cursor => (page === 1 ? 'c1' : page === 2 ? 'c2' : 'none');
const pageForCursor = (cursor: Cursor): PageId => (cursor === 'c1' ? 2 : cursor === 'c2' ? 3 : 1);
const oldestFetchedPromptId = (pages: 1 | 2): string => (pages === 1 ? 'native_4' : 'native_2');

let opened = false;
let adopted = false;
let nativeAvailable = false;
let working = false;
let core: Message[] = [];
let coreTruncated = false;
let localEcho = false;
let fallbackTried: 0 | 1 = 0;
let older: Message[] = [];
let pageSizes: number[] = [];
let pagesFetched: 0 | 1 | 2 | 3 = 0;
let cursor: Cursor = 'none';
let hasOlder = false;
let loadingOlder = false;
let olderReady = false;
let olderGen: 0 | 1 | 2 | 3 | 4 | 5 = 0;
let currentOlder: PendingOlder | 'none' = 'none';
let staleOlder = false;
let lastAction: ActionKind = 'none';
let reloaded = false;
let reloadHadWide = false;

const resetOlderWindow = (): void => {
  older = [];
  pageSizes = [];
  pagesFetched = 0;
  cursor = 'none';
  hasOlder = false;
  loadingOlder = false;
  olderReady = false;
  currentOlder = 'none';
};

const beginOlderFetch = (page: PageId, reset: boolean): void => {
  if (olderGen >= 5) return;
  if (currentOlder !== 'none' && staleOlder) return;
  const next = olderGen + 1;
  const nextGen = (next === 1 ? 1 : next === 2 ? 2 : next === 3 ? 3 : next === 4 ? 4 : 5) as
    | 1
    | 2
    | 3
    | 4
    | 5;
  if (currentOlder !== 'none') staleOlder = true;
  olderGen = nextGen;
  currentOlder = { gen: nextGen, page, reset };
  loadingOlder = true;
};

const eligibleForBackfill = (): boolean =>
  !adopted && nativeAvailable && (core.length === 0 || coreTruncated);

const runSessionEffect = (): void => {
  if (!opened || fallbackTried === 1) return;
  if (adopted) {
    fallbackTried = 1;
    beginOlderFetch(1, true);
    return;
  }
  if (eligibleForBackfill()) {
    fallbackTried = 1;
    beginOlderFetch(1, true);
  }
};

const openSession = (
  isAdopted: boolean,
  native: boolean,
  initialCore: Message[],
  truncated: boolean,
  isWorking: boolean,
  action: ActionKind,
): void => {
  if (opened) return;
  opened = true;
  adopted = isAdopted;
  nativeAvailable = native;
  core = initialCore;
  coreTruncated = truncated;
  working = isWorking;
  localEcho = false;
  fallbackTried = 0;
  olderGen = (olderGen + 1) as 1 | 2 | 3 | 4 | 5;
  resetOlderWindow();
  reloaded = false;
  reloadHadWide = false;
  lastAction = action;
  runSessionEffect();
};

export const openAdopted = () => openSession(true, true, coreTail(), false, false, 'open_adopted');
export const openCoreFull = () => openSession(false, true, coreFull(), false, false, 'open_core_full');
export const openCoreWide = () => openSession(false, true, coreWide(), false, true, 'open_core_wide');
export const openCoreTail = () => openSession(false, true, coreTail(), true, true, 'open_core_tail');
export const openCoreEmpty = () => openSession(false, true, [], true, true, 'open_core_empty');
export const openCoreNoNative = () =>
  openSession(false, false, coreTail(), true, true, 'open_core_no_native');

export const setWorking = () => {
  if (!opened) return;
  working = !working;
  lastAction = 'set_working';
};

export const addLocalEcho = () => {
  if (!opened || localEcho) return;
  localEcho = true;
  lastAction = 'add_local_echo';
};

export const triggerBackfill = () => {
  if (!opened) return;
  lastAction = 'trigger_backfill';
  runSessionEffect();
};

export const startLoadOlder = () => {
  if (!opened || loadingOlder || !hasOlder || olderGen >= 5) return;
  if (currentOlder !== 'none' && staleOlder) return;
  lastAction = 'start_load_older';
  beginOlderFetch(pageForCursor(cursor), false);
};

export const resolveOlder = () => {
  if (currentOlder === 'none') return;
  const pending = currentOlder;
  const merged = mergeOlderPage(older, pageFor(pending.page), pending.reset, pageSizes, LIMITS);
  older = merged.messages;
  pageSizes = merged.pageSizes;
  const increment = pagesFetched + 1;
  pagesFetched = pending.reset ? 1 : (Math.min(increment, 3) as 1 | 2 | 3);
  const next = nextCursorOf(pending.page);
  cursor = next;
  hasOlder = next !== 'none';
  loadingOlder = false;
  olderReady = true;
  currentOlder = 'none';
  lastAction = 'resolve_older';
};

export const rejectOlder = () => {
  if (currentOlder === 'none') return;
  currentOlder = 'none';
  loadingOlder = false;
  olderReady = true;
  lastAction = 'reject_older';
};

export const resolveStale = () => {
  if (!staleOlder) return;
  staleOlder = false;
  lastAction = 'resolve_stale';
};

export const reloadTruncated = () => {
  if (!opened) return;
  const previous = [...core, ...(localEcho ? [localEchoMsg()] : [])];
  const hadWide = core.some((message) => message.id === 'msg_8');
  const assembled = assembleSnapshotMessages(previous, coreTail(), true);
  core = assembled.messages;
  coreTruncated = true;
  reloaded = true;
  reloadHadWide = hadWide;
  lastAction = 'reload_truncated';
  runSessionEffect();
};

const mergedHistory = (): Message[] => (older.length === 0 ? core : mergeOlderMessages(older, core));

const seqsStrictlyIncrease = (messages: readonly Message[]): boolean => {
  for (let i = 1; i < messages.length; i += 1) {
    const prev = messages[i - 1];
    const current = messages[i];
    if (prev === undefined || current === undefined || current.seq <= prev.seq) return false;
  }
  return true;
};

const idsUnique = (messages: readonly Message[]): boolean => {
  for (let i = 0; i < messages.length; i += 1) {
    const left = messages[i];
    if (left === undefined) return false;
    for (let j = i + 1; j < messages.length; j += 1) {
      if (messages[j]?.id === left.id) return false;
    }
  }
  return true;
};

export const mergeOlderPageBounded = () => {
  if (older.length > MAX_MESSAGES) return false;
  if (pageSizes.length > MAX_PAGES) return false;
  let sum = 0;
  for (const size of pageSizes) sum += size;
  if (sum !== older.length) return false;
  if (pagesFetched > 0 && pagesFetched <= MAX_PAGES) {
    if (pageSizes.length !== pagesFetched) return false;
    const oldest = oldestFetchedPromptId(pagesFetched as 1 | 2);
    if (!older.some((message) => message.id === oldest)) return false;
  }
  return true;
};

export const truncatedSnapshotPreservesPrefix = () => {
  if (!reloaded) return true;
  if (!seqsStrictlyIncrease(core)) return false;
  if (!idsUnique(core)) return false;
  if (core.some((message) => message.id.startsWith('local_'))) return false;
  if (!core.some((message) => message.id === 'msg_10')) return false;
  if (reloadHadWide) {
    if (!core.some((message) => message.id === 'msg_8')) return false;
    if (!core.some((message) => message.id === 'msg_9')) return false;
  }
  for (const message of core) {
    if (message.id !== 'msg_10' && message.id !== 'msg_11' && message.seq >= 10) return false;
  }
  return true;
};

export const truncatedTailTriggersBackfill = () => {
  if (!opened) return true;
  const eligible = adopted || eligibleForBackfill();
  if (eligible && fallbackTried !== 1) return false;
  if (!eligible && fallbackTried !== 0) return false;
  return true;
};

export const workingStateDoesNotHideHistory = () => {
  if (!working || adopted || !coreTruncated || core.length === 0) return true;
  if (fallbackTried !== 1 || older.length === 0) return true;
  const merged = mergedHistory();
  const hasPrompt = merged.some((message) => message.id === 'msg_10' && message.role === 'user');
  const hasOlderPrompt = merged.some(
    (message) => message.id.startsWith('native_') && message.role === 'user',
  );
  return hasPrompt && hasOlderPrompt;
};

export const olderLoadingNotStuck = () => {
  if ((currentOlder !== 'none') !== loadingOlder) return false;
  if (currentOlder !== 'none' && currentOlder.gen !== olderGen) return false;
  return true;
};

export const historyOrderAndDedup = () => {
  const merged = mergedHistory();
  if (!seqsStrictlyIncrease(merged)) return false;
  if (!idsUnique(merged)) return false;
  return true;
};

export const hasOlderMirrorsCursor = () => hasOlder === (cursor === 'c1' || cursor === 'c2');

export const mergeConflictCasesHold = () => {
  const user = (id: string, seq: number, text: string): Message => msg(id, seq, 'user', text);
  const assistant = (id: string, seq: number, text: string): Message => msg(id, seq, 'assistant', text);
  const exact = mergeOlderMessages(
    [user('n1', 1, 'old'), assistant('n2', 2, 'old reply'), user('n3', 3, 'boundary')],
    [user('c1', 4, 'boundary'), assistant('c2', 5, 'reply')],
  );
  if (exact.map((m) => m.id).join(',') !== 'n1,n2,c1,c2') return false;
  const prefix = mergeOlderMessages(
    [user('n1', 1, 'old'), assistant('n2', 2, 'old reply'), user('n3', 3, 'boundary\n[image: shot.png]')],
    [user('c1', 4, 'boundary'), assistant('c2', 5, 'reply')],
  );
  if (prefix.map((m) => m.id).join(',') !== 'n1,n2,c1,c2') return false;
  const repeated = mergeOlderMessages(
    [
      user('n1', 1, 'continue'),
      assistant('n2', 2, 'old'),
      user('n3', 3, 'continue'),
      assistant('n4', 4, 'ans'),
    ],
    [user('c1', 5, 'continue'), assistant('c2', 6, 'ans')],
  );
  if (repeated.map((m) => m.id).join(',') !== 'n1,n2,c1,c2') return false;
  const suffixCore = [
    user('c1', 5, 'earlier conversation prompt before the retained window'),
    assistant('c2', 6, 'earlier answer'),
    user('c3', 7, 'can you inspect the authentication middleware'),
    assistant('c4', 8, 'auth middleware answer'),
    user('c5', 9, 'now summarize all failing integration tests'),
    assistant('c6', 10, 'integration summary answer'),
  ];
  const suffixOlder = [
    user('n1', 1, 'can you inspect the authentication middleware'),
    assistant('n2', 2, 'auth middleware answer'),
    user('n3', 3, 'now summarize all failing integration tests'),
    assistant('n4', 4, 'integration summary answer'),
  ];
  const suffix = mergeOlderMessages(suffixOlder, suffixCore);
  if (suffix.map((m) => m.id).join(',') !== suffixCore.map((m) => m.id).join(',')) return false;
  const shortMerge = mergeOlderMessages(
    [
      user('n1', 1, 'test the auth flow'),
      assistant('n2', 2, 'auth tests pass'),
      user('n3', 3, 'ok let us ship'),
      assistant('n4', 4, 'shipped'),
    ],
    [user('c1', 5, 'test'), assistant('c2', 6, 'completely different reply')],
  );
  if (shortMerge.map((m) => m.id).join(',') !== 'n1,n2,n3,n4,c1,c2') return false;
  return true;
};

export const resetReplacesOlderWindow = () => {
  if (lastAction !== 'resolve_older' || pagesFetched !== 1) return true;
  if (pageSizes.length !== 1) return false;
  if (older.length > 2) return false;
  return older.map((m) => m.id).join(',') === 'native_4,native_5';
};

export const appendKeepsPriorOlderSuffix = TLA.always(
  (before: { older: Message[]; pagesFetched: 0 | 1 | 2 | 3 }) => {
    if (lastAction !== 'resolve_older' || before.pagesFetched !== 1 || pagesFetched !== 2) return true;
    if (pageSizes.length !== 2) return false;
    if (older.length !== 4) return false;
    const prior = before.older;
    if (prior.length !== 2) return false;
    return older[older.length - 2]?.id === prior[0]?.id && older[older.length - 1]?.id === prior[1]?.id;
  },
);

export const staleResponseNeverMutatesWindow = TLA.always(
  (before: {
    older: Message[];
    pageSizes: number[];
    pagesFetched: 0 | 1 | 2 | 3;
    cursor: Cursor;
    hasOlder: boolean;
    loadingOlder: boolean;
  }) => {
    if (lastAction !== 'resolve_stale') return true;
    if (before.older.length !== older.length) return false;
    if (before.pageSizes.length !== pageSizes.length) return false;
    if (before.pagesFetched !== pagesFetched) return false;
    if (before.cursor !== cursor || before.hasOlder !== hasOlder) return false;
    return before.loadingOlder === loadingOlder;
  },
);

export const rejectClearsLoading = TLA.always((before: { older: Message[]; pageSizes: number[] }) => {
  if (lastAction !== 'reject_older') return true;
  if (loadingOlder || currentOlder !== 'none' || !olderReady) return false;
  if (before.older.length !== older.length) return false;
  return before.pageSizes.length === pageSizes.length;
});

export const startLoadOlderIsSingleFlight = TLA.always(
  (before: {
    loadingOlder: boolean;
    currentOlder: PendingOlder | 'none';
    olderGen: 0 | 1 | 2 | 3 | 4 | 5;
  }) => {
    if (lastAction !== 'start_load_older') return true;
    if (before.loadingOlder || before.currentOlder !== 'none') {
      // A call while a request is already in flight is a no-op: nothing changes.
      return (
        loadingOlder === before.loadingOlder &&
        currentOlder === before.currentOlder &&
        olderGen === before.olderGen
      );
    }
    return loadingOlder && currentOlder !== 'none';
  },
);
