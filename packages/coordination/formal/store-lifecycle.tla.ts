/**
 * MODELED — mirrors the `openCoordStore` lifecycle in
 * `packages/coordination/src/store.ts`: constructor path-vs-injected-db
 * requirement, readonly mode skipping PRAGMAs/migrations/initial chmod,
 * injectable `retainEvents` clamp (`max(1, floor(x))`), `ensureSidecarPerms`
 * one-shot chmod only for owned real-path writable stores once a WAL/SHM
 * sidecar exists, and idempotent `close` that closes only owned databases and
 * best-effort checkpoints owned writable file databases before close. The
 * bootstrap/permission/checkpoint rules now delegate to the shared platform
 * `openStateDatabase` helper (modeled directly in `platform/formal/state-database.tla.ts`).
 * Direct import is blocked: `store.ts` imports `@dirijen/platform`, whose fs
 * module loads `node:readline` (TLA-ts cannot load), plus `node:path`; the
 * transaction/snapshot rules are verified directly in
 * `store-tx.tla.ts` through the extracted `store/tx-runner.ts` seam.
 *
 * State: `source` (`none|owned_path|owned_memory|injected_db|readonly_path|readonly_injected`),
 * `retainEvents` (1..5), `pragmasApplied`, `migrationsRun`, `initialChmod`,
 * `sidecarExists`, `sidecarDone`, `sidecarChmods` 0..1, `dbOpened`,
 * `dbClosed`, `checkpointed`, `closeCalls` 0..2, `openError`
 * (`none|missing_path`), `lastOp`.
 * Actions: `open(kind, retainInput)`, `sidecarAppears`, `ensureSidecar`, `close`.
 * Bounds: one store per run; six open modes; four retain inputs (-3, 0, 1, 2,
 * 5 -> 1,1,1,2,5); at most two close calls; one sidecar appearance.
 * Properties: missing path never opens; readonly never sets PRAGMAs, migrates,
 * or chmods; owned real path runs PRAGMAs+migrations+initial chmod; owned
 * `:memory:` runs PRAGMAs+migrations but no path chmod; injected db runs
 * migrations only when writable and is never closed; close is idempotent and
 * closes exactly owned databases; close checkpoints once only for owned
 * writable real-path databases; sidecar chmod occurs at most once and only
 * when owned+real-path+writable+sidecar-present; retained event count is
 * always in 1..5.
 * Exclusions: real SQLite engine PRAGMA support/failures, WAL/SHM creation and
 * `chmodDbBestEffort` filesystem errors (best-effort caught), actual migration
 * SQL (`store-schema.tla.ts`), SQL driver open semantics, concurrent
 * transactions (`store-tx.tla.ts`).
 * @covers packages/coordination/src/store.ts
 */
import { TLA } from 'tla-ts';

type StoreSource =
  'none' | 'owned_path' | 'owned_memory' | 'injected_db' | 'readonly_path' | 'readonly_injected';
type OpenKind = Exclude<StoreSource, 'none'> | 'missing_path';
type RetainInput = -3 | 0 | 1 | 2 | 5;
type Op = 'none' | 'open' | 'sidecar' | 'ensure' | 'close';

let source: StoreSource = 'none';
let retainEvents = 1;
let pragmasApplied = false;
let migrationsRun = false;
let initialChmod = false;
let sidecarExists = false;
let sidecarDone = false;
let sidecarChmods: 0 | 1 = 0;
let dbOpened = false;
let dbClosed = false;
let checkpointed = false;
let closeCalls: 0 | 1 | 2 = 0;
let openError: 'none' | 'missing_path' = 'none';
let lastOp: Op = 'none';

const readonlySource = (kind: StoreSource): boolean =>
  kind === 'readonly_path' || kind === 'readonly_injected';
const injectedSource = (kind: StoreSource): boolean => kind === 'injected_db' || kind === 'readonly_injected';
const ownsDb = (kind: StoreSource): boolean => kind !== 'none' && !injectedSource(kind);
const realPath = (kind: StoreSource): boolean => kind === 'owned_path' || kind === 'readonly_path';
const clampRetain = (input: RetainInput): number => {
  const floored = Math.floor(input);
  return Math.max(1, floored);
};

export const open = (kind: OpenKind, retainInput: RetainInput) => {
  if (source !== 'none') return;
  lastOp = 'open';
  if (kind === 'missing_path') {
    openError = 'missing_path';
    return;
  }
  openError = 'none';
  source = kind;
  dbOpened = true;
  retainEvents = clampRetain(retainInput);
  if (!readonlySource(kind)) {
    pragmasApplied = true;
    migrationsRun = true;
    if (ownsDb(kind) && realPath(kind)) initialChmod = true;
  }
};

export const sidecarAppears = () => {
  if (!dbOpened) return;
  lastOp = 'sidecar';
  sidecarExists = true;
};

export const ensureSidecar = () => {
  lastOp = 'ensure';
  if (!dbOpened) return;
  if (sidecarDone || !ownsDb(source) || !realPath(source) || readonlySource(source)) return;
  if (!sidecarExists) return;
  sidecarDone = true;
  sidecarChmods = 1;
};

export const close = () => {
  if (!dbOpened || closeCalls >= 2) return;
  lastOp = 'close';
  closeCalls = (closeCalls + 1) as 1 | 2;
  if (dbOpened && ownsDb(source)) {
    if (!readonlySource(source) && realPath(source)) checkpointed = true;
    dbClosed = true;
  }
};

export const missingPathNeverOpens = () =>
  openError !== 'missing_path' || (!dbOpened && source === 'none' && !pragmasApplied && !migrationsRun);

export const readonlyNeverRunsStartupSideEffects = () =>
  !readonlySource(source) ||
  (!pragmasApplied && !migrationsRun && !initialChmod && sidecarChmods === 0 && !sidecarDone);

export const ownedPathRunsPragmasMigrationsAndChmod = () =>
  source !== 'owned_path' || (pragmasApplied && migrationsRun && initialChmod);

export const ownedMemorySkipsPathChmod = () =>
  source !== 'owned_memory' || (pragmasApplied && migrationsRun && !initialChmod);

export const injectedDbMigratesOnlyWhenWritable = () =>
  injectedSource(source)
    ? migrationsRun === !readonlySource(source) && pragmasApplied === !readonlySource(source) && !initialChmod
    : true;

export const closeCheckpointsOnlyOwnedWritableFileDb = () =>
  !checkpointed || (ownsDb(source) && realPath(source) && !readonlySource(source) && closeCalls >= 1);

export const closeIsIdempotentAndSkipsInjected = () => {
  if (injectedSource(source)) return !dbClosed;
  if (closeCalls === 0) return !dbClosed;
  if (!dbOpened) return true;
  return dbClosed || source === 'none';
};

export const sidecarChmodRulesHold = () =>
  sidecarChmods <= 1 &&
  (sidecarChmods === 0 ||
    (sidecarDone && ownsDb(source) && realPath(source) && !readonlySource(source) && sidecarExists)) &&
  (sidecarDone === false || sidecarChmods === 1);

export const retainAlwaysPositiveBounded = () => retainEvents >= 1 && retainEvents <= 5;

export const ensureSidecarOnlyChmodsWhenEligible = TLA.always(
  (before: { sidecarChmods: 0 | 1 }) =>
    lastOp !== 'ensure' ||
    sidecarChmods === before.sidecarChmods ||
    (before.sidecarChmods === 0 &&
      sidecarChmods === 1 &&
      ownsDb(source) &&
      realPath(source) &&
      !readonlySource(source) &&
      sidecarExists),
);
