/**
 * DIRECT — exercises the SQLite participants aggregate in
 * `packages/coordination/src/store/participants.ts`
 * (`createParticipantsStore`) against a fake `SqlDatabase` that emulates only
 * the participant statement shapes and evaluates WHERE/ORDER clauses against
 * in-memory rows.
 *
 * State: `caseId` selects one participant-store scenario; `caseHolds` records
 * the evaluated result against an independent row/data oracle.
 * Actions: `checkParticipantsCase`.
 * Bounds: 9 literal scenarios with at most 4 rows, turn counts 0..9, created
 * timestamps 1..5.
 * Properties: readonly put/setQueuedBrief are no-ops; put round-trips every
 * optional participant data field through `data_json`, preserves original
 * `created_at` and existing non-null idempotency keys on conflict, and clears
 * `queued_brief_json` whenever the stored state is not `queued`; queued-brief
 * lookup accepts only a finite numeric `timeoutMs` and string `brief`;
 * id/address/session/name lookups and coordinator discovery select the
 * documented rows (latest session by created_at, earliest coordinator by
 * created_at); `sumTurnsByRoot`/`countParticipantsByRoot` aggregate by root;
 * list filters (`rootId`, nullable `parentId`, `role`, `state`) compose and
 * order by `created_at ASC, id ASC`; `ensureSidecarPerms` runs once per
 * successful put.
 * Exclusions: real SQLite JSON1 evaluation/empty-result aggregation quirks
 * (oracle models `json_extract` on stored `turnCount`), unique constraint
 * enforcement, schema DDL (`store-schema.tla.ts`), row decoder standalone
 * edges (`store-rows.tla.ts`), transaction wrapper (`store-tx.tla.ts`).
 * @covers packages/coordination/src/store/participants.ts
 */
import type { SqlDatabase, SqlRunResult } from '@dirijen/platform';
import type { CoordStoreContext } from '../src/store/context.ts';
import { createParticipantsStore } from '../src/store/participants.ts';
import type { CoordCaps, Participant, ParticipantId } from '../src/types.ts';

type CaseId =
  | 'readonly_noops'
  | 'put_roundtrip_rich'
  | 'put_conflict_preserves_created_and_idempotency'
  | 'put_clears_queued_brief'
  | 'queued_brief_validation'
  | 'lookups_by_address_session_name'
  | 'sum_and_count_by_root'
  | 'list_filters_and_order'
  | 'find_coordinator';

let caseId: CaseId | 'none' = 'none';
let caseHolds = true;

type FakeRow = Record<string, unknown>;
type FakeTable = Map<string, FakeRow>;

const ok = (changes = 1): SqlRunResult => ({ changes, lastInsertRowid: 0 });
const unexpected = (): never => {
  throw new Error('fake db: unrecognized SQL shape');
};

const parsedData = (row: FakeRow): Record<string, unknown> => {
  const raw = row['data_json'];
  if (typeof raw !== 'string') return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
};

const byCreatedAsc = (a: FakeRow, b: FakeRow): number => {
  const diff = Number(a['created_at']) - Number(b['created_at']);
  if (diff !== 0) return diff;
  const left = String(a['id']);
  const right = String(b['id']);
  return left < right ? -1 : left > right ? 1 : 0;
};

const makeParticipantsDb = (table: FakeTable): SqlDatabase => ({
  prepare(sql: string) {
    if (sql.includes('INSERT INTO coord_participants')) {
      if (!sql.includes('ON CONFLICT(id) DO UPDATE SET')) unexpected();
      return {
        run(...params: unknown[]) {
          const [
            id,
            address,
            rootId,
            parentId,
            sessionId,
            role,
            name,
            profileId,
            adapterId,
            model,
            costTier,
            cwd,
            depth,
            state,
            dataJson,
            idempotencyKey,
            createdAt,
            updatedAt,
          ] = params;
          const key = String(id);
          const existing = table.get(key);
          const preservedIdempotency =
            existing !== undefined && existing['idempotency_key'] !== null
              ? existing['idempotency_key']
              : idempotencyKey;
          table.set(key, {
            id,
            address,
            root_id: rootId,
            parent_id: parentId,
            session_id: sessionId,
            role,
            name,
            profile_id: profileId,
            adapter_id: adapterId,
            model,
            cost_tier: costTier,
            cwd,
            depth,
            state,
            data_json: dataJson,
            idempotency_key: preservedIdempotency,
            created_at: existing !== undefined ? existing['created_at'] : createdAt,
            updated_at: updatedAt,
            queued_brief_json: existing !== undefined ? existing['queued_brief_json'] : null,
          });
          return ok();
        },
        get: unexpected,
        all: unexpected,
      };
    }
    if (
      sql.includes(
        'UPDATE coord_participants SET queued_brief_json = NULL WHERE id = ? AND queued_brief_json IS NOT NULL',
      )
    ) {
      return {
        run(...params: unknown[]) {
          const row = table.get(String(params[0]));
          if (row !== undefined && row['queued_brief_json'] !== null) {
            row['queued_brief_json'] = null;
            return ok(1);
          }
          return ok(0);
        },
        get: unexpected,
        all: unexpected,
      };
    }
    if (sql.includes('UPDATE coord_participants SET queued_brief_json = ? WHERE id = ?')) {
      return {
        run(...params: unknown[]) {
          const row = table.get(String(params[1]));
          if (row !== undefined) row['queued_brief_json'] = params[0];
          return ok(row === undefined ? 0 : 1);
        },
        get: unexpected,
        all: unexpected,
      };
    }
    if (sql.includes('SELECT * FROM coord_participants WHERE root_id = ? AND idempotency_key = ? LIMIT 1')) {
      return {
        get(...params: unknown[]) {
          for (const row of table.values()) {
            if (row['root_id'] === params[0] && row['idempotency_key'] === params[1]) return row;
          }
          return undefined;
        },
        all: unexpected,
        run: unexpected,
      };
    }
    if (
      sql.includes(
        "SELECT COALESCE(SUM(json_extract(data_json, '$.turnCount')), 0) AS total FROM coord_participants WHERE root_id = ?",
      )
    ) {
      return {
        get(...params: unknown[]) {
          let total = 0;
          for (const row of table.values()) {
            if (row['root_id'] !== params[0]) continue;
            const value = parsedData(row)['turnCount'];
            if (typeof value === 'number' && Number.isFinite(value)) total += value;
          }
          return { total };
        },
        all: unexpected,
        run: unexpected,
      };
    }
    if (sql.includes('SELECT queued_brief_json FROM coord_participants WHERE id = ?')) {
      return {
        get(...params: unknown[]) {
          const row = table.get(String(params[0]));
          return row === undefined ? undefined : { queued_brief_json: row['queued_brief_json'] };
        },
        all: unexpected,
        run: unexpected,
      };
    }
    if (sql.includes('SELECT * FROM coord_participants WHERE id = ?')) {
      return {
        get(...params: unknown[]) {
          return table.get(String(params[0]));
        },
        all: unexpected,
        run: unexpected,
      };
    }
    if (sql.includes('SELECT * FROM coord_participants WHERE address = ?')) {
      return {
        get(...params: unknown[]) {
          for (const row of table.values()) if (row['address'] === params[0]) return row;
          return undefined;
        },
        all: unexpected,
        run: unexpected,
      };
    }
    if (
      sql.includes('SELECT * FROM coord_participants WHERE session_id = ? ORDER BY created_at DESC LIMIT 1')
    ) {
      return {
        get(...params: unknown[]) {
          const rows = [...table.values()]
            .filter((row) => row['session_id'] === params[0])
            .sort((a, b) => Number(b['created_at']) - Number(a['created_at']));
          return rows[0];
        },
        all: unexpected,
        run: unexpected,
      };
    }
    if (sql.includes('SELECT * FROM coord_participants WHERE root_id = ? AND name = ? LIMIT 1')) {
      return {
        get(...params: unknown[]) {
          for (const row of table.values()) {
            if (row['root_id'] === params[0] && row['name'] === params[1]) return row;
          }
          return undefined;
        },
        all: unexpected,
        run: unexpected,
      };
    }
    if (
      sql.includes(
        "SELECT * FROM coord_participants\n           WHERE role = 'coordinator' AND parent_id IS NULL AND session_id IS NULL AND cwd = ?",
      )
    ) {
      return {
        get(...params: unknown[]) {
          const rows = [...table.values()]
            .filter(
              (row) =>
                row['role'] === 'coordinator' &&
                row['parent_id'] === null &&
                row['session_id'] === null &&
                row['cwd'] === params[0],
            )
            .sort(byCreatedAsc);
          return rows[0];
        },
        all: unexpected,
        run: unexpected,
      };
    }
    if (
      sql.includes(
        "SELECT * FROM coord_participants\n           WHERE role = 'coordinator' AND parent_id IS NULL AND session_id IS NULL",
      )
    ) {
      return {
        get() {
          const rows = [...table.values()]
            .filter(
              (row) =>
                row['role'] === 'coordinator' && row['parent_id'] === null && row['session_id'] === null,
            )
            .sort(byCreatedAsc);
          return rows[0];
        },
        all: unexpected,
        run: unexpected,
      };
    }
    if (sql.includes('SELECT COUNT(*) AS cnt FROM coord_participants WHERE root_id = ?')) {
      return {
        get(...params: unknown[]) {
          let count = 0;
          for (const row of table.values()) if (row['root_id'] === params[0]) count += 1;
          return { cnt: count };
        },
        all: unexpected,
        run: unexpected,
      };
    }
    if (sql.includes('SELECT * FROM coord_participants')) {
      return {
        all(...params: unknown[]) {
          let rows = [...table.values()];
          let index = 0;
          if (sql.includes('root_id = ?')) {
            const value = params[index];
            index += 1;
            rows = rows.filter((row) => row['root_id'] === value);
          }
          if (sql.includes('parent_id IS NULL')) {
            rows = rows.filter((row) => row['parent_id'] === null);
          } else if (sql.includes('parent_id = ?')) {
            const value = params[index];
            index += 1;
            rows = rows.filter((row) => row['parent_id'] === value);
          }
          if (sql.includes('role = ?') && sql.includes('FROM coord_participants WHERE')) {
            const value = params[index];
            index += 1;
            rows = rows.filter((row) => row['role'] === value);
          }
          if (sql.includes('state = ?') && sql.includes('FROM coord_participants WHERE')) {
            const value = params[index];
            index += 1;
            rows = rows.filter((row) => row['state'] === value);
          }
          if (index !== params.length) unexpected();
          return rows.sort(byCreatedAsc);
        },
        get: unexpected,
        run: unexpected,
      };
    }
    return unexpected();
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

const caps: CoordCaps = {
  maxDepth: 3,
  maxConcurrent: 4,
  maxParticipants: 24,
  maxTurnsPerParticipant: 12,
  maxMessagesPerRoot: 200,
  turnTimeoutMs: 600000,
  maxCostTier: 'standard',
  allowUncatalogedModels: false,
};

const participant = (
  id: string,
  rootId: string,
  opts: {
    readonly parentId?: string | null;
    readonly role?: string;
    readonly name?: string;
    readonly sessionId?: string | null;
    readonly state?: Participant['state'];
    readonly cwd?: string;
    readonly createdAt?: number;
    readonly updatedAt?: number;
    readonly turnCount?: number;
  } = {},
): Participant => ({
  id: id as ParticipantId,
  address: `agent:${id}` as Participant['address'],
  rootId: rootId as ParticipantId,
  parentId: (opts.parentId ?? rootId) as ParticipantId | null,
  depth: 1,
  role: opts.role ?? 'worker',
  ...(opts.name !== undefined ? { name: opts.name } : {}),
  sessionId: opts.sessionId ?? null,
  adapterId: 'a1',
  model: 'm1',
  cwd: opts.cwd ?? '/work',
  state: opts.state ?? 'queued',
  turnCount: opts.turnCount ?? 0,
  createdAt: opts.createdAt ?? 1,
  updatedAt: opts.updatedAt ?? 1,
});

const rawRow = (
  id: string,
  rootId: string,
  opts: {
    readonly parentId?: string | null;
    readonly role?: string;
    readonly name?: string | null;
    readonly sessionId?: string | null;
    readonly state?: string;
    readonly cwd?: string;
    readonly createdAt?: number;
    readonly idempotencyKey?: string | null;
    readonly data?: Record<string, unknown>;
    readonly queuedBrief?: string | null;
  } = {},
): FakeRow => ({
  id,
  address: `agent:${id}`,
  root_id: rootId,
  parent_id: opts.parentId ?? null,
  session_id: opts.sessionId ?? null,
  role: opts.role ?? 'worker',
  name: opts.name ?? null,
  profile_id: null,
  adapter_id: null,
  model: null,
  cost_tier: null,
  cwd: opts.cwd ?? '/work',
  depth: 1,
  state: opts.state ?? 'queued',
  data_json: JSON.stringify(opts.data ?? { turnCount: 0 }),
  idempotency_key: opts.idempotencyKey ?? null,
  created_at: opts.createdAt ?? 1,
  updated_at: opts.createdAt ?? 1,
  queued_brief_json: opts.queuedBrief ?? null,
});

const evaluate = (id: CaseId): boolean => {
  if (id === 'readonly_noops') {
    const table: FakeTable = new Map();
    const sidecar = { calls: 0 };
    const store = createParticipantsStore(makeContext(makeParticipantsDb(table), true, sidecar));
    store.putParticipant(participant('p1', 'r1'), 'key1');
    store.setQueuedBrief('p1' as ParticipantId, { brief: 'x', timeoutMs: 5 });
    return (
      table.size === 0 &&
      sidecar.calls === 0 &&
      store.getParticipant('p1' as ParticipantId) === null &&
      store.getQueuedBrief('p1' as ParticipantId) === null
    );
  }
  if (id === 'put_roundtrip_rich') {
    const table: FakeTable = new Map();
    const sidecar = { calls: 0 };
    const store = createParticipantsStore(makeContext(makeParticipantsDb(table), false, sidecar));
    const p: Participant = {
      ...participant('p1', 'r1', {
        name: 'worker',
        state: 'running',
        turnCount: 2,
        createdAt: 10,
        updatedAt: 10,
      }),
      profileId: 'profile-1',
      costTier: 'economy',
      effort: 'high',
      caps,
      autoSettle: 'explicit_only',
      wakeParentOnEvent: true,
      report: { outcome: 'blocked', summary: 'need input' },
      reportSource: 'explicit_cli',
      error: 'cause',
      dependsOn: ['p0' as ParticipantId],
      onDepFailure: 'cancel',
      inspectParticipantIds: ['p9' as ParticipantId],
      meta: { ticket: 'T1' },
      workspace: {
        id: 'w1' as NonNullable<Participant['workspace']>['id'],
        participantId: 'p1' as ParticipantId,
        rootCwd: '/work',
        worktreePath: '/work/.wt',
        branch: 'b',
        baseCommit: 'c',
        createdAt: 1,
        integratedAt: null,
      },
    };
    store.putParticipant(p, 'idem-1');
    const loaded = store.getParticipant('p1' as ParticipantId);
    const byIdem = store.getParticipantByIdempotencyKey('r1' as ParticipantId, 'idem-1');
    return (
      loaded !== null &&
      loaded.name === 'worker' &&
      loaded.profileId === 'profile-1' &&
      loaded.costTier === 'economy' &&
      loaded.turnCount === 2 &&
      loaded.caps !== undefined &&
      loaded.caps.maxDepth === 3 &&
      loaded.autoSettle === 'explicit_only' &&
      loaded.wakeParentOnEvent === true &&
      loaded.report !== undefined &&
      loaded.report.summary === 'need input' &&
      loaded.reportSource === 'explicit_cli' &&
      loaded.error === 'cause' &&
      loaded.dependsOn !== undefined &&
      loaded.dependsOn[0] === 'p0' &&
      loaded.onDepFailure === 'cancel' &&
      loaded.inspectParticipantIds !== undefined &&
      loaded.inspectParticipantIds[0] === 'p9' &&
      loaded.meta !== undefined &&
      loaded.meta['ticket'] === 'T1' &&
      loaded.workspace !== undefined &&
      loaded.workspace.id === 'w1' &&
      byIdem !== null &&
      byIdem.id === 'p1' &&
      sidecar.calls === 1 &&
      table.size === 1
    );
  }
  if (id === 'put_conflict_preserves_created_and_idempotency') {
    const table: FakeTable = new Map();
    const sidecar = { calls: 0 };
    const store = createParticipantsStore(makeContext(makeParticipantsDb(table), false, sidecar));
    store.putParticipant(
      participant('p1', 'r1', { createdAt: 10, updatedAt: 10, state: 'running' }),
      'original-key',
    );
    store.putParticipant(
      participant('p1', 'r1', { createdAt: 99, updatedAt: 50, state: 'completed', turnCount: 4 }),
      'new-key',
    );
    const row = table.get('p1');
    const loaded = store.getParticipant('p1' as ParticipantId);
    return (
      row !== undefined &&
      row['created_at'] === 10 &&
      row['updated_at'] === 50 &&
      row['idempotency_key'] === 'original-key' &&
      row['state'] === 'completed' &&
      loaded !== null &&
      loaded.createdAt === 10 &&
      loaded.updatedAt === 50 &&
      loaded.turnCount === 4 &&
      sidecar.calls === 2
    );
  }
  if (id === 'put_clears_queued_brief') {
    const table: FakeTable = new Map();
    const sidecar = { calls: 0 };
    const store = createParticipantsStore(makeContext(makeParticipantsDb(table), false, sidecar));
    store.putParticipant(participant('p1', 'r1', { state: 'queued' }));
    store.setQueuedBrief('p1' as ParticipantId, { brief: 'queued work', timeoutMs: 25 });
    const queuedBrief = store.getQueuedBrief('p1' as ParticipantId);
    store.putParticipant(participant('p1', 'r1', { state: 'queued', turnCount: 0 }));
    const stillQueued = store.getQueuedBrief('p1' as ParticipantId);
    store.putParticipant(participant('p1', 'r1', { state: 'running', turnCount: 1 }));
    const afterRunning = store.getQueuedBrief('p1' as ParticipantId);
    store.putParticipant(participant('p1', 'r1', { state: 'queued' }));
    store.setQueuedBrief('p1' as ParticipantId, { brief: 'x', timeoutMs: 1 });
    store.setQueuedBrief('p1' as ParticipantId, null);
    return (
      queuedBrief !== null &&
      queuedBrief.brief === 'queued work' &&
      queuedBrief.timeoutMs === 25 &&
      stillQueued !== null &&
      stillQueued.brief === 'queued work' &&
      afterRunning === null &&
      store.getQueuedBrief('p1' as ParticipantId) === null
    );
  }
  if (id === 'queued_brief_validation') {
    const table: FakeTable = new Map();
    const sidecar = { calls: 0 };
    table.set('valid', rawRow('valid', 'r1', { queuedBrief: JSON.stringify({ brief: 'ok', timeoutMs: 5 }) }));
    table.set(
      'missingTimeout',
      rawRow('missingTimeout', 'r1', { queuedBrief: JSON.stringify({ brief: 'ok' }) }),
    );
    table.set(
      'stringTimeout',
      rawRow('stringTimeout', 'r1', { queuedBrief: JSON.stringify({ brief: 'ok', timeoutMs: '5' }) }),
    );
    table.set(
      'numberBrief',
      rawRow('numberBrief', 'r1', { queuedBrief: JSON.stringify({ brief: 1, timeoutMs: 5 }) }),
    );
    table.set('badJson', rawRow('badJson', 'r1', { queuedBrief: '{bad' }));
    table.set('empty', rawRow('empty', 'r1', { queuedBrief: '' }));
    table.set('jsonNull', rawRow('jsonNull', 'r1', { queuedBrief: 'null' }));
    const store = createParticipantsStore(makeContext(makeParticipantsDb(table), false, sidecar));
    const valid = store.getQueuedBrief('valid' as ParticipantId);
    return (
      valid !== null &&
      valid.brief === 'ok' &&
      valid.timeoutMs === 5 &&
      store.getQueuedBrief('missingTimeout' as ParticipantId) === null &&
      store.getQueuedBrief('stringTimeout' as ParticipantId) === null &&
      store.getQueuedBrief('numberBrief' as ParticipantId) === null &&
      store.getQueuedBrief('badJson' as ParticipantId) === null &&
      store.getQueuedBrief('empty' as ParticipantId) === null &&
      store.getQueuedBrief('jsonNull' as ParticipantId) === null &&
      store.getQueuedBrief('missing' as ParticipantId) === null
    );
  }
  if (id === 'lookups_by_address_session_name') {
    const table: FakeTable = new Map();
    const sidecar = { calls: 0 };
    table.set('p1', rawRow('p1', 'r1', { name: 'a', sessionId: 's1', createdAt: 1 }));
    table.set('p2', rawRow('p2', 'r1', { name: 'b', sessionId: 's2', createdAt: 5 }));
    table.set('p3', rawRow('p3', 'r2', { name: 'a', sessionId: null, createdAt: 9 }));
    const store = createParticipantsStore(makeContext(makeParticipantsDb(table), false, sidecar));
    const byAddress = store.getParticipantByAddress('agent:p2' as Participant['address']);
    const bySession = store.getParticipantBySessionId('s2');
    const byName = store.getParticipantByName('r1' as ParticipantId, 'a');
    const byNameOtherRoot = store.getParticipantByName('r2' as ParticipantId, 'a');
    return (
      byAddress !== null &&
      byAddress.id === 'p2' &&
      bySession !== null &&
      bySession.id === 'p2' &&
      byName !== null &&
      byName.id === 'p1' &&
      byNameOtherRoot !== null &&
      byNameOtherRoot.id === 'p3' &&
      store.getParticipantByAddress('agent:none' as Participant['address']) === null &&
      store.getParticipantBySessionId('none') === null &&
      store.getParticipantByName('r1' as ParticipantId, 'none') === null
    );
  }
  if (id === 'sum_and_count_by_root') {
    const table: FakeTable = new Map();
    const sidecar = { calls: 0 };
    table.set('p1', rawRow('p1', 'r1', { data: { turnCount: 2 } }));
    table.set('p2', rawRow('p2', 'r1', { data: { turnCount: 5 } }));
    table.set('p3', rawRow('p3', 'r2', { data: { turnCount: 9 } }));
    table.set('p4', rawRow('p4', 'r1', { data: {} }));
    const store = createParticipantsStore(makeContext(makeParticipantsDb(table), false, sidecar));
    return (
      store.sumTurnsByRoot('r1' as ParticipantId) === 7 &&
      store.sumTurnsByRoot('r2' as ParticipantId) === 9 &&
      store.sumTurnsByRoot('missing' as ParticipantId) === 0 &&
      store.countParticipantsByRoot('r1' as ParticipantId) === 3 &&
      store.countParticipantsByRoot('r2' as ParticipantId) === 1 &&
      store.countParticipantsByRoot('missing' as ParticipantId) === 0
    );
  }
  if (id === 'list_filters_and_order') {
    const table: FakeTable = new Map();
    const sidecar = { calls: 0 };
    table.set('p2', rawRow('p2', 'r1', { parentId: 'r1', role: 'worker', state: 'queued', createdAt: 3 }));
    table.set('p1', rawRow('p1', 'r1', { parentId: 'r1', role: 'worker', state: 'running', createdAt: 1 }));
    table.set('p4', rawRow('p4', 'r1', { parentId: null, role: 'lead', state: 'queued', createdAt: 2 }));
    table.set(
      'p3',
      rawRow('p3', 'r2', { parentId: null, role: 'coordinator', state: 'waiting', createdAt: 2 }),
    );
    const store = createParticipantsStore(makeContext(makeParticipantsDb(table), false, sidecar));
    const ids = (list: readonly Participant[]): string => list.map((p) => p.id).join(',');
    return (
      ids(store.listParticipants()) === 'p1,p3,p4,p2' &&
      ids(store.listParticipants({ rootId: 'r1' as ParticipantId })) === 'p1,p4,p2' &&
      ids(store.listParticipants({ rootId: 'r1' as ParticipantId, parentId: null })) === 'p4' &&
      ids(store.listParticipants({ rootId: 'r1' as ParticipantId, parentId: 'r1' as ParticipantId })) ===
        'p1,p2' &&
      ids(store.listParticipants({ role: 'worker' })) === 'p1,p2' &&
      ids(store.listParticipants({ state: 'queued' })) === 'p4,p2' &&
      ids(store.listParticipants({ rootId: 'r1' as ParticipantId, role: 'worker', state: 'running' })) ===
        'p1'
    );
  }
  const table: FakeTable = new Map();
  const sidecar = { calls: 0 };
  table.set(
    'c2',
    rawRow('c2', 'r1', { role: 'coordinator', parentId: null, sessionId: null, cwd: '/work', createdAt: 5 }),
  );
  table.set(
    'c1',
    rawRow('c1', 'r0', { role: 'coordinator', parentId: null, sessionId: null, cwd: '/other', createdAt: 1 }),
  );
  table.set(
    'child',
    rawRow('child', 'r1', {
      role: 'coordinator',
      parentId: 'c2',
      sessionId: null,
      cwd: '/work',
      createdAt: 2,
    }),
  );
  table.set(
    'session',
    rawRow('session', 'r1', {
      role: 'coordinator',
      parentId: null,
      sessionId: 's1',
      cwd: '/work',
      createdAt: 0,
    }),
  );
  table.set(
    'worker',
    rawRow('worker', 'r1', { role: 'worker', parentId: null, sessionId: null, cwd: '/work', createdAt: 0 }),
  );
  const store = createParticipantsStore(makeContext(makeParticipantsDb(table), false, sidecar));
  const coord = store.findCoordinator();
  const byCwd = store.findCoordinatorByCwd('/work');
  return (
    coord !== null &&
    coord.id === 'c1' &&
    byCwd !== null &&
    byCwd.id === 'c2' &&
    store.findCoordinatorByCwd('/missing') === null
  );
};

export const checkParticipantsCase = (id: CaseId) => {
  caseId = id;
  caseHolds = evaluate(id);
};

export const participantsCasesHold = () => caseId === 'none' || caseHolds;
