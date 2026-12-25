/**
 * MODELED — mirrors the store lifecycle/transaction boundaries in
 * `packages/runtime/src/store.ts` (`createStore`: read-only vs writable open,
 * lock acquisition/release, in-memory session/request/event mutations, tail
 * retention, flush, idempotent close; bootstrap delegates to platform
 * `openStateDatabase` with core schema/migrations and async ctx permissions) with the SQL driver abstracted to
 * state flags. In-memory row transformations and record decoding are directly
 * modeled by store-coalesce/store-delta/store-rows/store-validators models.
 * Direct import is blocked: `store.ts` imports `@dirijen/platform`, whose fs
 * module loads `node:readline` (unsupported by TLA-ts), plus `node:path`.
 *
 * State: `mode` (readonly|writable), `loaded`, `dbOpen`, `closed`,
 * `lockHeld`, `hasSession`, `dirty`, `requestPresent`, `eventCount` ≤2
 * (abstracted `RETAIN = 2`), `appendsSincePrune`, and saturating
 * `persistCount`.
 * Bounds: tiny finite flag set and retain window 2; prune interval abstracted
 * to 2 appends (production scales the same rule with retain, bounded by tests).
 * Properties: read-only stores never write/lock/dirty; writable open holds the
 * lock until close; close is terminal and releases lock/db/dirty; events stay
 * within the retention window; dirty state only exists on an open writable
 * store with a session; persistence only advances while writable and open.
 * Exclusions: actual SQL text/statements, FTS search execution, WAL checkpoint
 * behavior, filesystem modes, legacy migration details (store-migrate model).
 * @covers packages/runtime/src/store.ts packages/runtime/src/store/load.ts packages/runtime/src/store/queries.ts packages/runtime/src/store/statements.ts
 */
type StoreMode = 'readonly' | 'writable';
type LoadKind = 'missing' | 'empty' | 'rows';

let mode: StoreMode = 'writable';
let loaded = false;
let dbOpen = false;
let closed = false;
let lockHeld = false;
let hasSession = false;
let dirty = false;
let requestPresent = false;
let eventCount: 0 | 1 | 2 = 0;
let appendsSincePrune: 0 | 1 = 0;
let persistCount: 0 | 1 | 2 | 3 = 0;

const bumpPersist = (): void => {
  persistCount = (persistCount < 3 ? persistCount + 1 : 3) as 0 | 1 | 2 | 3;
};

export const chooseStoreMode = (next: StoreMode) => {
  if (
    loaded ||
    dbOpen ||
    closed ||
    hasSession ||
    requestPresent ||
    dirty ||
    eventCount > 0 ||
    persistCount > 0
  ) {
    return;
  }
  mode = next;
};

export const loadStore = (kind: LoadKind) => {
  if (loaded || closed) return;
  loaded = true;
  if (mode === 'readonly') {
    if (kind === 'missing') return;
    dbOpen = true;
    if (kind === 'rows') hasSession = true;
    return;
  }
  dbOpen = true;
  lockHeld = true;
  bumpPersist();
  if (kind === 'rows') hasSession = true;
};

export const putSession = () => {
  if (mode === 'readonly') return;
  hasSession = true;
  dirty = false;
  if (dbOpen && !closed && loaded) bumpPersist();
};

export const touchSession = () => {
  if (mode === 'readonly') return;
  if (hasSession) {
    dirty = !closed;
  }
  if (closed) dirty = false;
};

export const deleteSession = () => {
  if (mode === 'readonly') return;
  hasSession = false;
  dirty = false;
  if (dbOpen && !closed) bumpPersist();
};

export const putRequest = () => {
  if (mode === 'readonly') return;
  requestPresent = true;
  if (dbOpen && !closed) bumpPersist();
};

export const appendItem = () => {
  if (mode === 'readonly' || closed || !dbOpen) return;
  eventCount = (eventCount < 2 ? eventCount + 1 : 2) as 0 | 1 | 2;
  if (appendsSincePrune === 1) {
    appendsSincePrune = 0;
  } else {
    appendsSincePrune = 1;
  }
  bumpPersist();
};

export const flushStore = () => {
  dirty = false;
  if (mode === 'writable' && dbOpen && !closed) bumpPersist();
};

export const closeStore = () => {
  if (closed) return;
  dirty = false;
  if (dbOpen && mode === 'writable') bumpPersist();
  dbOpen = false;
  closed = true;
  lockHeld = false;
};

export const readonlyNeverWritesOrLocks = () =>
  mode !== 'readonly' || (persistCount === 0 && !lockHeld && !dirty && !requestPresent && eventCount === 0);

export const lockOnlyHeldForOpenWritableStore = () =>
  !lockHeld || (loaded && mode === 'writable' && dbOpen && !closed);

export const closedStoreIsTerminalAndClean = () => !closed || (!dbOpen && !lockHeld && !dirty);

export const openWritableStoreHoldsLock = () =>
  !(loaded && mode === 'writable' && dbOpen && !closed) || lockHeld;

export const eventsStayWithinRetentionWindow = () => eventCount <= 2;

export const dirtyImpliesOpenWritableSessionOrCleared = () =>
  !dirty || (mode === 'writable' && hasSession && !closed);

export const writableLoadAlwaysPersistsSchema = () =>
  !(loaded && mode === 'writable' && dbOpen) || persistCount >= 1;
