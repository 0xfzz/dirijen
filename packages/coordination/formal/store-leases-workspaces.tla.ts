/**
 * DIRECT — exercises the SQLite aggregate modules
 * `packages/coordination/src/store/leases.ts` (`createLeasesStore`) and
 * `packages/coordination/src/store/workspaces.ts`
 * (`createWorkspacesStore`) against fake `SqlDatabase`s that emulate only the
 * SQL shapes those modules issue and reject unrecognized statements.
 *
 * State: `caseId` selects one aggregate scenario; `caseHolds` records the
 * evaluated result against an independent expected-data oracle.
 * Actions: `checkAggregateCase`.
 * Bounds: 8 literal scenarios (readonly no-ops, lease round-trip, latest
 * unrevoked selection, revoke-all-unrevoked, workspace put/conflict upsert,
 * latest-by-participant, mark-integrated and open listing).
 * Properties: readonly contexts never write/revoke/mark; lease puts preserve
 * scopes and caps JSON shapes, lookups parse nullable expiry/revocation, latest
 * unrevoked lease is the highest `issued_at` and ignores revoked rows, revoke
 * stamps only currently-unrevoked rows for the subject and never overwrites an
 * existing revocation timestamp; workspace upsert on conflict preserves
 * worktree/branch/base/created fields and updates only `integrated_at`, port
 * and provisioned paths round-trip, only unintegrated rows are listed open, latest
 * lookup sorts by `created_at DESC`, and mark-integrated updates only the
 * matching id.
 * Exclusions: real SQLite constraint/engine behavior, SQL text beyond the
 * recognized shapes (unexpected shape throws in the fake), row decoder pure
 * edges (`store-rows.tla.ts`), transactions (`store-tx.tla.ts`), schema DDL
 * (`store-schema.tla.ts`), workspace git worktree lifecycle
 * (`workspace-integrate.tla.ts`).
 * @covers packages/coordination/src/store/leases.ts packages/coordination/src/store/workspaces.ts
 */
import type { SqlDatabase, SqlRunResult } from '@dirijen/platform';
import type { CoordStoreContext } from '../src/store/context.ts';
import { createLeasesStore } from '../src/store/leases.ts';
import type { LeaseRecord } from '../src/store/rows.ts';
import { createWorkspacesStore } from '../src/store/workspaces.ts';
import type { LeaseId, ParticipantId, WorkspaceId, WorkspaceLease } from '../src/types.ts';

type CaseId =
  | 'leases_readonly'
  | 'leases_roundtrip'
  | 'leases_latest_unrevoked'
  | 'leases_revoke_only_unrevoked'
  | 'workspaces_readonly'
  | 'workspaces_roundtrip_and_conflict'
  | 'workspaces_latest_by_participant'
  | 'workspaces_mark_integrated';

let caseId: CaseId | 'none' = 'none';
let caseHolds = true;

type FakeRow = Record<string, unknown>;
type FakeTable = Map<string, FakeRow>;

const ok = (changes = 1): SqlRunResult => ({ changes, lastInsertRowid: 0 });
const unexpected = (): never => {
  throw new Error('fake db: unrecognized SQL shape');
};

const makeLeasesDb = (table: FakeTable, prepared: { count: number }): SqlDatabase => ({
  prepare(sql: string) {
    prepared.count += 1;
    if (sql.includes('INSERT INTO coord_leases')) {
      return {
        run(...params: unknown[]) {
          const [
            id,
            subjectId,
            kind,
            rootId,
            parentId,
            depth,
            tokenSha256,
            scopesJson,
            capsJson,
            issuedAt,
            expiresAt,
            revokedAt,
          ] = params;
          const key = String(id);
          if (table.has(key)) throw new Error('UNIQUE constraint failed: coord_leases.id');
          table.set(key, {
            id,
            subject_id: subjectId,
            kind,
            root_id: rootId,
            parent_id: parentId,
            depth,
            token_sha256: tokenSha256,
            scopes_json: scopesJson,
            caps_json: capsJson,
            issued_at: issuedAt,
            expires_at: expiresAt,
            revoked_at: revokedAt,
          });
          return ok();
        },
        get: unexpected,
        all: unexpected,
      };
    }
    if (sql.includes('SELECT * FROM coord_leases WHERE token_sha256 = ?')) {
      return {
        get(...params: unknown[]) {
          for (const row of table.values()) {
            if (row['token_sha256'] === params[0]) return row;
          }
          return undefined;
        },
        run: unexpected,
        all: unexpected,
      };
    }
    if (
      sql.includes(
        'SELECT * FROM coord_leases WHERE subject_id = ? AND revoked_at IS NULL ORDER BY issued_at DESC LIMIT 1',
      )
    ) {
      return {
        get(...params: unknown[]) {
          const rows = [...table.values()]
            .filter((row) => row['subject_id'] === params[0] && row['revoked_at'] === null)
            .sort((a, b) => Number(b['issued_at']) - Number(a['issued_at']));
          return rows[0];
        },
        run: unexpected,
        all: unexpected,
      };
    }
    if (sql.includes('UPDATE coord_leases SET revoked_at = ? WHERE subject_id = ? AND revoked_at IS NULL')) {
      return {
        run(...params: unknown[]) {
          let changes = 0;
          for (const row of table.values()) {
            if (row['subject_id'] === params[1] && row['revoked_at'] === null) {
              row['revoked_at'] = params[0];
              changes += 1;
            }
          }
          return ok(changes);
        },
        get: unexpected,
        all: unexpected,
      };
    }
    return unexpected();
  },
  exec() {},
  close() {},
});

const makeWorkspacesDb = (table: FakeTable, prepared: { count: number }): SqlDatabase => ({
  prepare(sql: string) {
    prepared.count += 1;
    if (sql.includes('INSERT INTO coord_workspaces')) {
      if (
        !sql.includes('ON CONFLICT(id) DO UPDATE SET') ||
        !sql.includes('integrated_at = excluded.integrated_at')
      ) {
        unexpected();
      }
      return {
        run(...params: unknown[]) {
          const [
            id,
            participantId,
            rootCwd,
            worktreePath,
            branch,
            baseCommit,
            seededSkillPath,
            port,
            provisionedJson,
            createdAt,
            integratedAt,
          ] = params;
          const key = String(id);
          const existing = table.get(key);
          if (existing !== undefined) {
            table.set(key, { ...existing, integrated_at: integratedAt });
            return ok();
          }
          table.set(key, {
            id,
            participant_id: participantId,
            root_cwd: rootCwd,
            worktree_path: worktreePath,
            branch,
            base_commit: baseCommit,
            seeded_skill_path: seededSkillPath,
            port,
            provisioned_json: provisionedJson,
            created_at: createdAt,
            integrated_at: integratedAt,
          });
          return ok();
        },
        get: unexpected,
        all: unexpected,
      };
    }
    if (
      sql.includes('SELECT * FROM coord_workspaces WHERE participant_id = ? ORDER BY created_at DESC LIMIT 1')
    ) {
      return {
        get(...params: unknown[]) {
          const rows = [...table.values()]
            .filter((row) => row['participant_id'] === params[0])
            .sort((a, b) => Number(b['created_at']) - Number(a['created_at']));
          return rows[0];
        },
        run: unexpected,
        all: unexpected,
      };
    }
    if (sql.includes('SELECT * FROM coord_workspaces WHERE integrated_at IS NULL')) {
      return {
        all: () => [...table.values()].filter((row) => row['integrated_at'] === null),
        run: unexpected,
        get: unexpected,
      };
    }
    if (sql.includes('UPDATE coord_workspaces SET integrated_at = ? WHERE id = ?')) {
      return {
        run(...params: unknown[]) {
          const row = table.get(String(params[1]));
          if (row !== undefined) row['integrated_at'] = params[0];
          return ok(row === undefined ? 0 : 1);
        },
        get: unexpected,
        all: unexpected,
      };
    }
    return unexpected();
  },
  exec() {},
  close() {},
});

const makeContext = (db: SqlDatabase, readonly: boolean): CoordStoreContext => ({
  db,
  readonly,
  ensureSidecarPerms: () => {},
  transaction: <T>(fn: () => T): T => fn(),
  readSnapshot: <T>(fn: () => T): T => fn(),
});

const lease = (id: string, subjectId: string, issuedAt: number, revokedAt: number | null): LeaseRecord => ({
  id: id as LeaseId,
  subjectId: subjectId as ParticipantId,
  kind: 'participant',
  rootId: 'r1' as ParticipantId,
  parentId: 'r1' as ParticipantId,
  depth: 1,
  tokenSha256: `hash-${id}`,
  scopes: ['message', 'inbox'],
  caps: {
    maxDepth: 3,
    maxConcurrent: 4,
    maxParticipants: 24,
    maxTurnsPerParticipant: 12,
    maxMessagesPerRoot: 200,
    turnTimeoutMs: 600000,
    maxCostTier: 'standard',
    allowUncatalogedModels: false,
  },
  issuedAt,
  expiresAt: 999,
  revokedAt,
});

const workspace = (
  id: string,
  participantId: string,
  createdAt: number,
  integratedAt: number | null,
): WorkspaceLease => ({
  id: id as WorkspaceId,
  participantId: participantId as ParticipantId,
  rootCwd: '/work',
  worktreePath: `/work/.wt/${id}`,
  branch: `dirijen/${id}`,
  baseCommit: 'abc',
  createdAt,
  integratedAt,
});

const evaluate = (id: CaseId): boolean => {
  if (id === 'leases_readonly') {
    const table: FakeTable = new Map();
    const prepared = { count: 0 };
    const store = createLeasesStore(makeContext(makeLeasesDb(table, prepared), true));
    store.putLease(lease('l1', 'p1', 1, null));
    const byToken = store.getLeaseByTokenHash('hash-l1');
    const latest = store.getLatestLeaseBySubject('p1' as ParticipantId);
    store.revokeLeasesBySubject('p1' as ParticipantId, 5);
    return byToken === null && latest === null && table.size === 0 && prepared.count === 2;
  }
  if (id === 'leases_roundtrip') {
    const table: FakeTable = new Map();
    const prepared = { count: 0 };
    const store = createLeasesStore(makeContext(makeLeasesDb(table, prepared), false));
    const input = lease('l1', 'p1', 1, null);
    store.putLease(input);
    const got = store.getLeaseByTokenHash('hash-l1');
    const latest = store.getLatestLeaseBySubject('p1' as ParticipantId);
    let duplicateRejected = false;
    try {
      store.putLease({ ...input, tokenSha256: 'other' });
    } catch {
      duplicateRejected = true;
    }
    return (
      duplicateRejected &&
      got !== null &&
      got.id === 'l1' &&
      got.kind === 'participant' &&
      got.scopes.length === 2 &&
      got.scopes[0] === 'message' &&
      got.caps.maxDepth === 3 &&
      got.caps.maxCostTier === 'standard' &&
      got.expiresAt === 999 &&
      got.revokedAt === null &&
      latest !== null &&
      latest.id === 'l1' &&
      store.getLeaseByTokenHash('missing') === null
    );
  }
  if (id === 'leases_latest_unrevoked') {
    const table: FakeTable = new Map();
    const prepared = { count: 0 };
    const store = createLeasesStore(makeContext(makeLeasesDb(table, prepared), false));
    store.putLease(lease('l1', 'p1', 1, null));
    store.putLease(lease('l2', 'p1', 5, null));
    store.putLease(lease('l3', 'p1', 9, 10));
    store.putLease(lease('l4', 'p2', 7, null));
    const p1Latest = store.getLatestLeaseBySubject('p1' as ParticipantId);
    const p2Latest = store.getLatestLeaseBySubject('p2' as ParticipantId);
    return (
      p1Latest !== null &&
      p1Latest.id === 'l2' &&
      p2Latest !== null &&
      p2Latest.id === 'l4' &&
      store.getLatestLeaseBySubject('p3' as ParticipantId) === null
    );
  }
  const table: FakeTable = new Map();
  const prepared = { count: 0 };
  const store = createLeasesStore(makeContext(makeLeasesDb(table, prepared), false));
  store.putLease(lease('l1', 'p1', 1, null));
  store.putLease(lease('l2', 'p1', 2, null));
  store.putLease(lease('l3', 'p2', 3, null));
  store.putLease(lease('l4', 'p1', 4, 11));
  store.revokeLeasesBySubject('p1' as ParticipantId, 42);
  const l1 = store.getLeaseByTokenHash('hash-l1');
  const l2 = store.getLeaseByTokenHash('hash-l2');
  const l3 = store.getLeaseByTokenHash('hash-l3');
  const l4 = store.getLeaseByTokenHash('hash-l4');
  return (
    l1 !== null &&
    l1.revokedAt === 42 &&
    l2 !== null &&
    l2.revokedAt === 42 &&
    l3 !== null &&
    l3.revokedAt === null &&
    l4 !== null &&
    l4.revokedAt === 11 &&
    store.getLatestLeaseBySubject('p1' as ParticipantId) === null &&
    store.getLatestLeaseBySubject('p2' as ParticipantId) !== null
  );
};

const evaluateWorkspace = (id: CaseId): boolean => {
  if (id === 'workspaces_readonly') {
    const table: FakeTable = new Map();
    const prepared = { count: 0 };
    const store = createWorkspacesStore(makeContext(makeWorkspacesDb(table, prepared), true));
    store.putWorkspace(workspace('w1', 'p1', 1, null));
    store.markWorkspaceIntegrated('w1' as WorkspaceId, 9);
    const got = store.getWorkspaceByParticipant('p1' as ParticipantId);
    return got === null && table.size === 0 && prepared.count === 1;
  }
  if (id === 'workspaces_roundtrip_and_conflict') {
    const table: FakeTable = new Map();
    const prepared = { count: 0 };
    const store = createWorkspacesStore(makeContext(makeWorkspacesDb(table, prepared), false));
    const first: WorkspaceLease = {
      ...workspace('w1', 'p1', 1, null),
      port: 4010,
      provisioned: [{ path: '.env' }, { path: 'new.ts', digest: 'd' }],
    };
    store.putWorkspace(first);
    const got = store.getWorkspaceByParticipant('p1' as ParticipantId);
    store.putWorkspace({
      ...first,
      participantId: 'p2' as ParticipantId,
      worktreePath: '/changed',
      branch: 'changed-branch',
      createdAt: 99,
      integratedAt: 77,
    });
    const afterConflict = store.getWorkspaceByParticipant('p1' as ParticipantId);
    return (
      got !== null &&
      got.id === 'w1' &&
      got.worktreePath === '/work/.wt/w1' &&
      got.branch === 'dirijen/w1' &&
      got.baseCommit === 'abc' &&
      got.createdAt === 1 &&
      got.integratedAt === null &&
      got.port === 4010 &&
      got.provisioned?.length === 2 &&
      got.provisioned[0]?.digest === undefined &&
      got.provisioned[1]?.digest === 'd' &&
      afterConflict !== null &&
      afterConflict.participantId === 'p1' &&
      afterConflict.worktreePath === '/work/.wt/w1' &&
      afterConflict.branch === 'dirijen/w1' &&
      afterConflict.createdAt === 1 &&
      afterConflict.integratedAt === 77 &&
      store.getWorkspaceByParticipant('p2' as ParticipantId) === null
    );
  }
  if (id === 'workspaces_latest_by_participant') {
    const table: FakeTable = new Map();
    const prepared = { count: 0 };
    const store = createWorkspacesStore(makeContext(makeWorkspacesDb(table, prepared), false));
    store.putWorkspace(workspace('w1', 'p1', 1, null));
    store.putWorkspace(workspace('w2', 'p1', 5, null));
    store.putWorkspace(workspace('w3', 'p2', 9, null));
    const p1 = store.getWorkspaceByParticipant('p1' as ParticipantId);
    const p2 = store.getWorkspaceByParticipant('p2' as ParticipantId);
    return (
      p1 !== null &&
      p1.id === 'w2' &&
      p2 !== null &&
      p2.id === 'w3' &&
      store.getWorkspaceByParticipant('p3' as ParticipantId) === null
    );
  }
  const table: FakeTable = new Map();
  const prepared = { count: 0 };
  const store = createWorkspacesStore(makeContext(makeWorkspacesDb(table, prepared), false));
  store.putWorkspace(workspace('w1', 'p1', 1, null));
  store.putWorkspace(workspace('w2', 'p2', 2, 3));
  store.markWorkspaceIntegrated('w1' as WorkspaceId, 55);
  store.markWorkspaceIntegrated('missing' as WorkspaceId, 99);
  const w1 = store.getWorkspaceByParticipant('p1' as ParticipantId);
  const w2 = store.getWorkspaceByParticipant('p2' as ParticipantId);
  store.putWorkspace(workspace('w3', 'p3', 3, null));
  const open = store.listOpenWorkspaces();
  return (
    open.length === 1 &&
    open[0]?.id === 'w3' &&
    w1 !== null &&
    w1.integratedAt === 55 &&
    w2 !== null &&
    w2.integratedAt === 3 &&
    store.getWorkspaceByParticipant('missing' as ParticipantId) === null
  );
};

export const checkAggregateCase = (id: CaseId) => {
  caseId = id;
  caseHolds = id.startsWith('leases_') ? evaluate(id) : evaluateWorkspace(id);
};

export const aggregateCasesHold = () => caseId === 'none' || caseHolds;
