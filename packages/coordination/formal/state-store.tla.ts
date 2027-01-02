/**
 * DIRECT — exercises the optimistic CAS aggregate in
 * `packages/coordination/src/store/state.ts` (`createStateStore`:
 * `putStateEntry`/`deleteStateEntry` against a fake `SqlDatabase`) and the
 * higher-level wrapper in `packages/coordination/src/state-store.ts`
 * (`createStateStore`: read/list/delete validation, hooks, journal emission)
 * with in-memory fake store/journal ports. Both modules are importable by
 * TLA-ts (only type-only imports pull `@dirijen/platform` and journal
 * contracts). The wrapper's `put` success/conflict path is not callable under
 * TLA-ts because `serializeValue` calls the host `Buffer.byteLength`, which
 * TLA-ts's JS runtime rejects; only the pre-serialization invalid-key guard is
 * exercised for `put`, while the SQL aggregate `putStateEntry` path is
 * exercised directly through `outcome` actions.
 *
 * State: CAS variables `exists`, `version` (0..3), `lastStatus` (production
 * outcome category); probe variables `probe` (one of 7 high-level scenarios)
 * and `probeHolds` recording the evaluated production result in the action.
 * Actions: `put(expected)`, `remove(expected)` (direct SQL aggregate calls),
 * `checkStateStoreCase(id)` (direct wrapper calls).
 * Bounds: version 0..3 (writes stop at 3); unconditional / create-only /
 * expected-1 / expected-2 writes and deletes; 7 fixed literal wrapper
 * scenarios. No constraints or symmetry reductions.
 * Properties: positive version only when present; delete resets version;
 * `TLA.always` version advances only on a successful put and never decreases on
 * conflicts/delete; delete status clears presence; wrapper scenarios hold
 * (get/list, delete existing/missing/conflict, delete hook cancellation,
 * invalid keys/expectedVersion validation).
 * Exclusions: wrapper `put` serialization/success/conflict and before/after
 * write hooks (host `Buffer.byteLength` unavailable under TLA-ts, underlying
 * `putStateEntry` covered directly), SQL transaction rollback/throws, real
 * SQLite engine, entry-limit overflow (`MAX_STATE_ENTRIES_PER_ROOT`), exact
 * error text.
 * @covers packages/coordination/src/store/state.ts packages/coordination/src/state-store.ts
 */

import type { SqlDatabase, SqlRunResult } from '@dirijen/platform';
import { TLA } from 'tla-ts';
import { createStateStore as createServiceStateStore } from '../src/state-store.ts';
import { createStateStore as createSqlStateStore } from '../src/store/state.ts';
import { CoordError, type CoordStateEntry, type ParticipantId } from '../src/types.ts';

type ExpectedVersion = 'unconditional' | 'create' | 'v1' | 'v2';
type DeleteExpectation = 'none' | 'create' | 'v1' | 'v2';
type LastStatus =
  'none' | 'put_ok' | 'put_conflict' | 'delete_deleted' | 'delete_missing' | 'delete_conflict' | 'probe';
type StateStoreCase =
  | 'get_and_list'
  | 'delete_existing'
  | 'delete_missing'
  | 'delete_conflict'
  | 'delete_hook_cancel'
  | 'invalid_key_put'
  | 'invalid_delete_expectation'
  | 'malformed_json';

let exists = false;
let version = 0;
let lastStatus: LastStatus = 'none';
let probe: StateStoreCase | 'none' = 'none';
let probeHolds = true;

const expectedNumber = (expected: ExpectedVersion): number | undefined => {
  if (expected === 'create') return 0;
  if (expected === 'v1') return 1;
  if (expected === 'v2') return 2;
  return undefined;
};

const deleteNumber = (expected: DeleteExpectation): number | undefined => {
  if (expected === 'create') return 0;
  if (expected === 'v1') return 1;
  if (expected === 'v2') return 2;
  return undefined;
};

type FakeRow = Record<string, unknown>;
const okResult = (changes = 1): SqlRunResult => ({ changes, lastInsertRowid: 0 });
const unrecognized = (): never => {
  throw new Error('fake db: unrecognized SQL shape');
};

const makeStateDb = (table: Map<string, FakeRow>): SqlDatabase => ({
  prepare(sql: string) {
    if (sql.includes('INSERT INTO coord_state')) {
      return {
        run(...params: unknown[]) {
          const [rootId, key, valueJson, nextVersion, updatedBy, updatedAt] = params;
          table.set(`${String(rootId)}:${String(key)}`, {
            root_id: rootId,
            key,
            value_json: valueJson,
            version: nextVersion,
            updated_by: updatedBy,
            updated_at: updatedAt,
          });
          return okResult();
        },
        get: unrecognized,
        all: unrecognized,
      };
    }
    if (sql.includes('DELETE FROM coord_state')) {
      return {
        run(...params: unknown[]) {
          const existed = table.delete(`${String(params[0])}:${String(params[1])}`);
          return okResult(existed ? 1 : 0);
        },
        get: unrecognized,
        all: unrecognized,
      };
    }
    if (sql.includes('SELECT version FROM coord_state')) {
      return {
        get(...params: unknown[]) {
          const row = table.get(`${String(params[0])}:${String(params[1])}`);
          return row === undefined ? undefined : { version: row['version'] };
        },
        run: unrecognized,
        all: unrecognized,
      };
    }
    if (
      sql.includes('SELECT * FROM coord_state') ||
      sql.includes('SELECT version, updated_by, updated_at, value_json FROM coord_state')
    ) {
      return {
        get(...params: unknown[]) {
          return table.get(`${String(params[0])}:${String(params[1])}`);
        },
        run: unrecognized,
        all: unrecognized,
      };
    }
    return unrecognized();
  },
  exec() {},
  close() {},
});

const makeSqlAggregate = (table: Map<string, FakeRow>) =>
  createSqlStateStore({
    db: makeStateDb(table),
    readonly: false,
    transaction: <T>(fn: () => T): T => fn(),
    readSnapshot: <T>(fn: () => T): T => fn(),
    ensureSidecarPerms: () => {},
  });

const seedTable = (): Map<string, FakeRow> => {
  const table = new Map<string, FakeRow>();
  if (exists) {
    table.set('r1:k1', {
      root_id: 'r1',
      key: 'k1',
      value_json: '{"v":1}',
      version,
      updated_by: 'agent:r1',
      updated_at: 1,
    });
  }
  return table;
};

const mirrorTable = (table: Map<string, FakeRow>): void => {
  const row = table.get('r1:k1');
  exists = row !== undefined;
  version = row === undefined ? 0 : (Number(row['version']) as 0 | 1 | 2 | 3);
};

export const put = (expected: ExpectedVersion) => {
  if (version >= 3) return;
  const table = seedTable();
  const store = makeSqlAggregate(table);
  const expectedVersion = expectedNumber(expected);
  const outcome = store.putStateEntry({
    rootId: 'r1' as ParticipantId,
    key: 'k1',
    valueJson: '{"v":1}',
    value: { v: 1 },
    ...(expectedVersion !== undefined ? { expectedVersion } : {}),
    updatedBy: 'agent:r1',
    updatedAt: 1,
  });
  mirrorTable(table);
  lastStatus = outcome.status === 'ok' ? 'put_ok' : 'put_conflict';
};

export const remove = (expected: DeleteExpectation) => {
  const table = seedTable();
  const store = makeSqlAggregate(table);
  const outcome = store.deleteStateEntry('r1' as ParticipantId, 'k1', deleteNumber(expected));
  mirrorTable(table);
  lastStatus =
    outcome === 'deleted' ? 'delete_deleted' : outcome === 'missing' ? 'delete_missing' : 'delete_conflict';
};

const codeOf = (error: unknown): string => (error instanceof CoordError ? error.code : 'not_coord');

const throwsCode = async (fn: () => Promise<unknown>, code: string): Promise<boolean> => {
  try {
    await fn();
    return false;
  } catch (error) {
    return codeOf(error) === code;
  }
};

const seedEntry = (key: string, version: number): CoordStateEntry => ({
  rootId: 'r1' as ParticipantId,
  key,
  value: { n: version },
  version,
  updatedBy: 'agent:r1',
  updatedAt: 1,
});

const makeWrapper = (
  hooks: Record<string, unknown> | undefined,
  initialEntries: readonly CoordStateEntry[] = [],
) => {
  const entries = new Map<string, CoordStateEntry>();
  for (const entry of initialEntries) entries.set(`${entry.rootId}:${entry.key}`, entry);
  const appends: Array<Record<string, unknown>> = [];
  const store = {
    getStateEntry(rootId: ParticipantId, key: string) {
      return entries.get(`${rootId}:${key}`) ?? null;
    },
    countStateEntriesByRoot(rootId: ParticipantId) {
      let count = 0;
      for (const entry of entries.values()) {
        if (entry.rootId === rootId) count += 1;
      }
      return count;
    },
    putStateEntry(input: {
      rootId: ParticipantId;
      key: string;
      value: unknown;
      expectedVersion?: number;
      updatedBy: string;
      updatedAt: number;
    }) {
      const id = `${input.rootId}:${input.key}`;
      const existing = entries.get(id);
      const currentVersion = existing?.version ?? 0;
      if (input.expectedVersion !== undefined) {
        if (input.expectedVersion === 0 && existing !== undefined) {
          return { status: 'conflict' as const, entry: existing };
        }
        if (input.expectedVersion > 0 && currentVersion !== input.expectedVersion) {
          return {
            status: 'conflict' as const,
            entry: existing ?? {
              rootId: input.rootId,
              key: input.key,
              value: null,
              version: 0,
              updatedBy: '',
              updatedAt: 0,
            },
          };
        }
      }
      const entry: CoordStateEntry = {
        rootId: input.rootId,
        key: input.key,
        value: input.value,
        version: currentVersion + 1,
        updatedBy: input.updatedBy,
        updatedAt: input.updatedAt,
      };
      entries.set(id, entry);
      return { status: 'ok' as const, entry };
    },
    listStateEntries(rootId: ParticipantId, opts: { prefix?: string; limit?: number } = {}) {
      const rows = [...entries.values()]
        .filter((entry) => entry.rootId === rootId)
        .filter((entry) => (opts.prefix === undefined ? true : entry.key.startsWith(opts.prefix)))
        .sort((a, b) => a.key.localeCompare(b.key));
      return opts.limit === undefined ? rows : rows.slice(0, opts.limit);
    },
    deleteStateEntry(rootId: ParticipantId, key: string, expectedVersion?: number) {
      const id = `${rootId}:${key}`;
      const existing = entries.get(id);
      if (existing === undefined) {
        return expectedVersion !== undefined && expectedVersion > 0 ? 'conflict' : 'missing';
      }
      if (expectedVersion !== undefined && existing.version !== expectedVersion) return 'conflict';
      entries.delete(id);
      return 'deleted';
    },
    transaction<T>(fn: () => T): T {
      return fn();
    },
  };
  const journal = {
    async append(input: Record<string, unknown>) {
      appends.push(input);
      return {} as never;
    },
  };
  const stateStore = createServiceStateStore({
    store,
    journal,
    ...(hooks !== undefined ? { hooks } : {}),
    now: () => 1,
  } as unknown as Parameters<typeof createServiceStateStore>[0]);
  return { stateStore, entries, appends };
};

const evaluate = async (id: StateStoreCase): Promise<boolean> => {
  const rootId = 'r1' as ParticipantId;
  if (id === 'get_and_list') {
    const { stateStore } = makeWrapper(undefined, [seedEntry('k1', 1), seedEntry('z2', 2)]);
    const read = await stateStore.get(rootId, 'k1');
    const missing = await stateStore.get(rootId, 'missing');
    const list = await stateStore.list(rootId, { prefix: 'k' });
    return (
      read !== null &&
      read.version === 1 &&
      (read.value as { n: number }).n === 1 &&
      missing === null &&
      list.length === 1 &&
      list[0]?.key === 'k1'
    );
  }
  if (id === 'delete_existing') {
    const { stateStore, entries, appends } = makeWrapper(undefined, [seedEntry('k1', 1)]);
    const deleted = await stateStore.delete(rootId, 'k1');
    const missingAgain = await stateStore.delete(rootId, 'k1');
    return (
      deleted === true &&
      missingAgain === false &&
      entries.size === 0 &&
      appends.length === 1 &&
      appends[0]?.['type'] === 'state.deleted'
    );
  }
  if (id === 'delete_missing') {
    const { stateStore, appends } = makeWrapper(undefined);
    return (await stateStore.delete(rootId, 'ghost')) === false && appends.length === 0;
  }
  if (id === 'delete_conflict') {
    const { stateStore, entries } = makeWrapper(undefined, [seedEntry('k1', 1)]);
    return (
      (await throwsCode(() => stateStore.delete(rootId, 'k1', { expectedVersion: 2 }), 'VERSION_CONFLICT')) &&
      entries.size === 1
    );
  }
  if (id === 'delete_hook_cancel') {
    const { stateStore, entries, appends } = makeWrapper(
      { beforeStateDelete: async () => ({ cancel: true, reason: 'denied' }) },
      [seedEntry('k1', 1)],
    );
    return (
      (await throwsCode(() => stateStore.delete(rootId, 'k1'), 'UNAUTHORISED')) &&
      entries.size === 1 &&
      appends.length === 0
    );
  }
  if (id === 'invalid_key_put') {
    const { stateStore, appends } = makeWrapper(undefined);
    return (
      (await throwsCode(() => stateStore.put(rootId, 'bad\nkey', { n: 1 }), 'INVALID_STATE')) &&
      appends.length === 0
    );
  }
  if (id === 'malformed_json') {
    const table = new Map<string, FakeRow>();
    table.set('r1:k1', {
      root_id: 'r1',
      key: 'k1',
      value_json: '{bad',
      version: 1,
      updated_by: 'agent:r1',
      updated_at: 1,
    });
    const aggregate = makeSqlAggregate(table);
    let threw = false;
    try {
      aggregate.getStateEntry(rootId, 'k1');
    } catch (error) {
      threw = error instanceof CoordError && error.code === 'INVALID_STATE';
    }
    return threw;
  }
  const { stateStore, appends } = makeWrapper(undefined);
  return (
    (await throwsCode(() => stateStore.delete(rootId, 'k1', { expectedVersion: -1 }), 'INVALID_STATE')) &&
    appends.length === 0
  );
};

export const checkStateStoreCase = async (id: StateStoreCase) => {
  lastStatus = 'probe';
  probe = id;
  probeHolds = await evaluate(id);
};

export const versionNeverDecreases = TLA.always((before: { exists: boolean; version: number }) => {
  if (!exists) return true;
  return before.exists ? version >= before.version : version === 1;
});

export const successfulPutAdvancesVersion = TLA.always((before: { exists: boolean; version: number }) => {
  if (lastStatus !== 'put_ok') return true;
  return before.exists ? version > before.version : version === 1;
});

export const positiveVersionOnlyWhenPresent = () => exists || version === 0;

export const deleteResetsVersion = () => exists || version === 0;

export const deleteStatusClearsPresence = () => lastStatus !== 'delete_deleted' || !exists;

export const stateStoreProbesHold = () => probe === 'none' || probeHolds;
