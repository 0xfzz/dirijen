/**
 * DIRECT — exercises the SQLite aggregate modules
 * `packages/coordination/src/store/catalog.ts` (`createCatalogStore`) and
 * `packages/coordination/src/store/runs.ts` (`createRunsStore`) against a fake
 * `SqlDatabase` that records/lookup-emulates only the SQL shapes those modules
 * issue. Also imports the type-only contracts
 * `packages/coordination/src/store/contracts.ts` and
 * `packages/coordination/src/store/context.ts` and types the store modules
 * through them; those contract files have no runtime behavior beyond the
 * interfaces every aggregate implementation is checked against.
 *
 * State: `caseId` selects one store scenario; `caseHolds` records the evaluated
 * result against an independent expected-data oracle.
 * Actions: `checkStoreCase`.
 * Bounds: 9 literal scenarios (readonly no-ops, upsert/get round trips, list
 * ordering/filters/limit clamp, origin lookup, delete changes boolean).
 * Properties: readonly contexts never write/delete; catalog puts round-trip
 * parsed entries, upserts update fields, list sorts cost-tier ascending then
 * priority descending then id ascending, delete returns true only when a row
 * disappeared; runs enforce id upsert conflict preserving `created_at`, parse
 * optional fields/deadlines, look up the latest run by origin session,
 * filter `cwd|kind|state` with clamped `limit >= 1`, and call
 * `ensureSidecarPerms` once per successful put.
 * Exclusions: real SQLite engine/constraint behavior, SQL text beyond the
 * recognized statement shapes (unexpected shape throws in the fake), WAL
 * sidecar chmod (`store-lifecycle.tla.ts`), transactions (`store-tx.tla.ts`),
 * schema DDL (`store-schema.tla.ts`), row decoder standalone edges
 * (`store-rows.tla.ts`).
 * @covers packages/coordination/src/store/catalog.ts packages/coordination/src/store/runs.ts packages/coordination/src/store/contracts.ts packages/coordination/src/store/context.ts
 */
import type { SqlDatabase, SqlRunResult } from '@dirijen/platform';
import { createCatalogStore } from '../src/store/catalog.ts';
import type { CoordStoreContext } from '../src/store/context.ts';
import type { CoordStore } from '../src/store/contracts.ts';
import { createRunsStore } from '../src/store/runs.ts';
import type { CoordRun, ParticipantId } from '../src/types.ts';

type CaseId =
  | 'catalog_readonly'
  | 'catalog_roundtrip_upsert'
  | 'catalog_list_order'
  | 'catalog_delete'
  | 'runs_readonly'
  | 'runs_upsert_preserves_created_at'
  | 'runs_origin_latest'
  | 'runs_list_filters_and_limit'
  | 'runs_put_sidecar_once';

let caseId: CaseId | 'none' = 'none';
let caseHolds = true;

type FakeRow = Record<string, unknown>;
type FakeTable = Map<string, FakeRow>;

const okResult = (changes = 1, lastInsertRowid = 0): SqlRunResult => ({ changes, lastInsertRowid });

const unrecognized = (): never => {
  throw new Error('fake db: unrecognized SQL shape');
};

const makeCatalogDb = (table: FakeTable, prepared: { count: number }): SqlDatabase => ({
  prepare(sql: string) {
    prepared.count += 1;
    if (sql.includes('INSERT INTO coord_catalog')) {
      return {
        run(...params: unknown[]) {
          const [
            id,
            title,
            adapterId,
            model,
            costTier,
            capabilitiesJson,
            goodFor,
            avoidFor,
            effort,
            permissionMode,
            priority,
            enabled,
            updatedAt,
          ] = params;
          table.set(String(id), {
            id,
            title,
            adapter_id: adapterId,
            model,
            cost_tier: costTier,
            capabilities_json: capabilitiesJson,
            good_for: goodFor,
            avoid_for: avoidFor,
            effort,
            permission_mode: permissionMode,
            priority,
            enabled,
            updated_at: updatedAt,
          });
          return okResult();
        },
        get: unrecognized,
        all: unrecognized,
      };
    }
    if (sql.includes('DELETE FROM coord_catalog')) {
      return {
        run(...params: unknown[]) {
          const existed = table.delete(String(params[0]));
          return okResult(existed ? 1 : 0);
        },
        get: unrecognized,
        all: unrecognized,
      };
    }
    if (sql.includes('SELECT * FROM coord_catalog WHERE id = ?')) {
      return {
        get(...params: unknown[]) {
          return table.get(String(params[0]));
        },
        run: unrecognized,
        all: unrecognized,
      };
    }
    if (sql.includes('SELECT * FROM coord_catalog')) {
      return {
        all() {
          return [...table.values()];
        },
        get: unrecognized,
        run: unrecognized,
      };
    }
    return unrecognized();
  },
  exec() {},
  close() {},
});

const makeRunsDb = (table: FakeTable): SqlDatabase => ({
  prepare(sql: string) {
    if (sql.includes('INSERT INTO coord_runs')) {
      if (!sql.includes('ON CONFLICT(id) DO UPDATE SET')) unrecognized();
      return {
        run(...params: unknown[]) {
          const [id, originSessionId, cwd, kind, title, state, metaJson, deadlineAt, createdAt, updatedAt] =
            params;
          const key = String(id);
          const existing = table.get(key);
          table.set(key, {
            id,
            origin_session_id: originSessionId,
            cwd,
            kind,
            title,
            state,
            meta_json: metaJson,
            deadline_at: deadlineAt,
            created_at: existing !== undefined ? existing['created_at'] : createdAt,
            updated_at: updatedAt,
          });
          return okResult();
        },
        get: unrecognized,
        all: unrecognized,
      };
    }
    if (sql.includes('SELECT * FROM coord_runs WHERE id = ?')) {
      return {
        get(...params: unknown[]) {
          return table.get(String(params[0]));
        },
        run: unrecognized,
        all: unrecognized,
      };
    }
    if (
      sql.includes('SELECT * FROM coord_runs WHERE origin_session_id = ? ORDER BY created_at DESC LIMIT 1')
    ) {
      return {
        get(...params: unknown[]) {
          const rows = [...table.values()]
            .filter((row) => row['origin_session_id'] === params[0])
            .sort((a, b) => Number(b['created_at']) - Number(a['created_at']));
          return rows[0];
        },
        run: unrecognized,
        all: unrecognized,
      };
    }
    if (sql.includes('SELECT * FROM coord_runs')) {
      return {
        all(...params: unknown[]) {
          let clauseIndex = 0;
          let rows = [...table.values()];
          if (sql.includes('cwd = ?')) {
            const value = params[clauseIndex];
            clauseIndex += 1;
            rows = rows.filter((row) => row['cwd'] === value);
          }
          if (sql.includes('kind = ?')) {
            const value = params[clauseIndex];
            clauseIndex += 1;
            rows = rows.filter((row) => row['kind'] === value);
          }
          if (sql.includes('state = ?')) {
            const value = params[clauseIndex];
            clauseIndex += 1;
            rows = rows.filter((row) => row['state'] === value);
          }
          if (clauseIndex !== params.length) unrecognized();
          rows.sort((a, b) => {
            const created = Number(b['created_at']) - Number(a['created_at']);
            if (created !== 0) return created;
            const left = String(a['id']);
            const right = String(b['id']);
            return left < right ? 1 : left > right ? -1 : 0;
          });
          const match = /LIMIT (\d+)/.exec(sql);
          if (match !== null) rows = rows.slice(0, Number(match[1]));
          return rows;
        },
        get: unrecognized,
        run: unrecognized,
      };
    }
    return unrecognized();
  },
  exec() {},
  close() {},
});

const makeContext = (db: SqlDatabase, readonly: boolean, sidecar: { calls: number }): CoordStoreContext => ({
  db,
  readonly,
  ensureSidecarPerms: () => {
    sidecar.calls += 1;
  },
  transaction: <T>(fn: () => T): T => fn(),
  readSnapshot: <T>(fn: () => T): T => fn(),
});

const catalogEntry = (
  id: string,
  costTier: 'free' | 'economy' | 'standard' | 'frontier',
  priority: number,
  enabled: boolean,
): {
  readonly id: string;
  readonly title: string;
  readonly adapterId: string;
  readonly model: string | null;
  readonly costTier: 'free' | 'economy' | 'standard' | 'frontier';
  readonly capabilities: readonly string[];
  readonly goodFor: string;
  readonly priority: number;
  readonly enabled: boolean;
  readonly updatedAt: number;
} => ({
  id,
  title: `Title ${id}`,
  adapterId: 'a1',
  model: 'm1',
  costTier,
  capabilities: ['implement', 'review'],
  goodFor: 'tests',
  priority,
  enabled,
  updatedAt: 10,
});

const evaluate = (id: CaseId): boolean => {
  if (id === 'catalog_readonly') {
    const table: FakeTable = new Map();
    const prepared = { count: 0 };
    const sidecar = { calls: 0 };
    const ctx = makeContext(makeCatalogDb(table, prepared), true, sidecar);
    const store: Pick<
      CoordStore,
      'putCatalogEntry' | 'getCatalogEntry' | 'listCatalogEntries' | 'deleteCatalogEntry'
    > = createCatalogStore(ctx);
    store.putCatalogEntry(catalogEntry('c1', 'free', 1, true));
    const got = store.getCatalogEntry('c1');
    const deleted = store.deleteCatalogEntry('c1');
    return got === null && deleted === false && table.size === 0 && prepared.count === 1;
  }
  if (id === 'catalog_roundtrip_upsert') {
    const table: FakeTable = new Map();
    const prepared = { count: 0 };
    const sidecar = { calls: 0 };
    const store = createCatalogStore(makeContext(makeCatalogDb(table, prepared), false, sidecar));
    const first = catalogEntry('c1', 'free', 1, true);
    store.putCatalogEntry(first);
    const got = store.getCatalogEntry('c1');
    const updated = { ...first, title: 'Updated', priority: 9, enabled: false, model: null, avoidFor: 'x' };
    store.putCatalogEntry(updated);
    const gotAgain = store.getCatalogEntry('c1');
    const missing = store.getCatalogEntry('missing');
    return (
      got !== null &&
      got.id === 'c1' &&
      got.title === 'Title c1' &&
      got.capabilities.length === 2 &&
      got.enabled === true &&
      got.source === 'db' &&
      gotAgain !== null &&
      gotAgain.title === 'Updated' &&
      gotAgain.priority === 9 &&
      gotAgain.enabled === false &&
      gotAgain.model === null &&
      gotAgain.avoidFor === 'x' &&
      missing === null &&
      table.size === 1
    );
  }
  if (id === 'catalog_list_order') {
    const table: FakeTable = new Map();
    const prepared = { count: 0 };
    const sidecar = { calls: 0 };
    const store = createCatalogStore(makeContext(makeCatalogDb(table, prepared), false, sidecar));
    store.putCatalogEntry(catalogEntry('c1', 'frontier', 100, true));
    store.putCatalogEntry(catalogEntry('c2', 'free', 0, true));
    store.putCatalogEntry(catalogEntry('c3', 'standard', 5, true));
    store.putCatalogEntry(catalogEntry('c4', 'standard', 9, true));
    store.putCatalogEntry(catalogEntry('c5', 'standard', 9, true));
    store.putCatalogEntry(catalogEntry('c0', 'economy', 1, true));
    const list = store.listCatalogEntries();
    const ids = list.map((entry) => entry.id);
    const expected = ['c2', 'c0', 'c4', 'c5', 'c3', 'c1'];
    if (ids.length !== expected.length) return false;
    for (let i = 0; i < expected.length; i += 1) {
      if (ids[i] !== expected[i]) return false;
    }
    return true;
  }
  if (id === 'catalog_delete') {
    const table: FakeTable = new Map();
    const prepared = { count: 0 };
    const sidecar = { calls: 0 };
    const store = createCatalogStore(makeContext(makeCatalogDb(table, prepared), false, sidecar));
    store.putCatalogEntry(catalogEntry('c1', 'free', 1, true));
    const firstDelete = store.deleteCatalogEntry('c1');
    const secondDelete = store.deleteCatalogEntry('c1');
    return (
      firstDelete === true &&
      secondDelete === false &&
      store.getCatalogEntry('c1') === null &&
      table.size === 0
    );
  }
  if (id === 'runs_readonly') {
    const table: FakeTable = new Map();
    const sidecar = { calls: 0 };
    const ctx = makeContext(makeRunsDb(table), true, sidecar);
    const store: Pick<CoordStore, 'putRun' | 'getRun' | 'getRunByOriginSessionId' | 'listRuns'> =
      createRunsStore(ctx);
    const run: CoordRun = {
      id: 'r1' as ParticipantId,
      originSessionId: 's1',
      cwd: '/work',
      kind: 'council',
      state: 'active',
      deadlineAt: null,
      createdAt: 1,
      updatedAt: 1,
    };
    store.putRun(run);
    return (
      store.getRun('r1' as ParticipantId) === null &&
      store.getRunByOriginSessionId('s1') === null &&
      store.listRuns().length === 0 &&
      table.size === 0 &&
      sidecar.calls === 0
    );
  }
  if (id === 'runs_upsert_preserves_created_at') {
    const table: FakeTable = new Map();
    const sidecar = { calls: 0 };
    const store = createRunsStore(makeContext(makeRunsDb(table), false, sidecar));
    const first: CoordRun = {
      id: 'r1' as ParticipantId,
      originSessionId: 's1',
      cwd: '/work',
      kind: 'council',
      title: 'Topic',
      state: 'active',
      meta: { a: 1 },
      deadlineAt: 50,
      createdAt: 100,
      updatedAt: 100,
    };
    store.putRun(first);
    const parsed = store.getRun('r1' as ParticipantId);
    const { meta: _ignoredMeta, ...withoutMeta } = first;
    const second: CoordRun = {
      ...withoutMeta,
      state: 'failed',
      title: 'Renamed',
      deadlineAt: null,
      updatedAt: 200,
    };
    store.putRun(second);
    const updated = store.getRun('r1' as ParticipantId);
    return (
      parsed !== null &&
      parsed.state === 'active' &&
      parsed.kind === 'council' &&
      parsed.title === 'Topic' &&
      parsed.meta !== undefined &&
      parsed.meta['a'] === 1 &&
      parsed.deadlineAt === 50 &&
      parsed.createdAt === 100 &&
      updated !== null &&
      updated.state === 'failed' &&
      updated.title === 'Renamed' &&
      updated.meta === undefined &&
      updated.deadlineAt === null &&
      updated.createdAt === 100 &&
      updated.updatedAt === 200 &&
      table.size === 1
    );
  }
  if (id === 'runs_origin_latest') {
    const table: FakeTable = new Map();
    const sidecar = { calls: 0 };
    const store = createRunsStore(makeContext(makeRunsDb(table), false, sidecar));
    const base = {
      originSessionId: 's1',
      cwd: '/work',
      state: 'active' as const,
      deadlineAt: null,
      updatedAt: 1,
    };
    store.putRun({ ...base, id: 'older' as ParticipantId, createdAt: 1, updatedAt: 1 });
    store.putRun({ ...base, id: 'newer' as ParticipantId, createdAt: 9, updatedAt: 9 });
    store.putRun({
      ...base,
      originSessionId: 's2',
      id: 'other' as ParticipantId,
      createdAt: 99,
      updatedAt: 99,
    });
    const latest = store.getRunByOriginSessionId('s1');
    return latest !== null && latest.id === 'newer' && store.getRunByOriginSessionId('none') === null;
  }
  if (id === 'runs_list_filters_and_limit') {
    const table: FakeTable = new Map();
    const sidecar = { calls: 0 };
    const store = createRunsStore(makeContext(makeRunsDb(table), false, sidecar));
    const run = (
      id: string,
      cwd: string,
      kind: string,
      state: CoordRun['state'],
      createdAt: number,
    ): CoordRun => ({
      id: id as ParticipantId,
      originSessionId: null,
      cwd,
      kind,
      state,
      deadlineAt: null,
      createdAt,
      updatedAt: createdAt,
    });
    store.putRun(run('r1', '/a', 'council', 'active', 1));
    store.putRun(run('r2', '/a', 'council', 'failed', 3));
    store.putRun(run('r3', '/b', 'workflow', 'completed', 2));
    store.putRun(run('r4', '/a', 'workflow', 'active', 4));
    const byCwd = store.listRuns({ cwd: '/a' });
    const byKind = store.listRuns({ cwd: '/a', kind: 'council' });
    const byState = store.listRuns({ state: 'active' });
    const limitedZero = store.listRuns({ cwd: '/a', limit: 0 });
    const limitedTwo = store.listRuns({ limit: 2 });
    const ids = (list: readonly CoordRun[]): string => list.map((r) => r.id).join(',');
    return (
      ids(byCwd) === 'r4,r2,r1' &&
      ids(byKind) === 'r2,r1' &&
      ids(byState) === 'r4,r1' &&
      ids(limitedZero) === 'r4' &&
      ids(limitedTwo) === 'r4,r2' &&
      store.listRuns().length === 4
    );
  }
  const table: FakeTable = new Map();
  const sidecar = { calls: 0 };
  const store = createRunsStore(makeContext(makeRunsDb(table), false, sidecar));
  store.putRun({
    id: 'r1' as ParticipantId,
    originSessionId: null,
    cwd: '/work',
    state: 'active',
    deadlineAt: null,
    createdAt: 1,
    updatedAt: 1,
  });
  store.putRun({
    id: 'r1' as ParticipantId,
    originSessionId: null,
    cwd: '/work',
    state: 'completed',
    deadlineAt: null,
    createdAt: 1,
    updatedAt: 2,
  });
  return sidecar.calls === 2 && table.size === 1;
};

export const checkStoreCase = (id: CaseId) => {
  caseId = id;
  caseHolds = evaluate(id);
};

export const storeAggregateCasesHold = () => caseId === 'none' || caseHolds;

export const catalogSortComparatorIsTotalOrder = () => {
  const table: FakeTable = new Map();
  const prepared = { count: 0 };
  const sidecar = { calls: 0 };
  const store = createCatalogStore(makeContext(makeCatalogDb(table, prepared), false, sidecar));
  store.putCatalogEntry(catalogEntry('b', 'standard', 1, true));
  store.putCatalogEntry(catalogEntry('a', 'standard', 1, true));
  const list = store.listCatalogEntries();
  return list.length === 2 && list[0]?.id === 'a' && list[1]?.id === 'b';
};
