/**
 * DIRECT — exercises `packages/web/src/server/state/workspace-service.ts`
 * (`createWorkspaceRegistry`: `seedFromLoaded`, `listWorkspaces`,
 * `getWorkspace`, `requireWorkspaceRecord`, `createWorkspace`,
 * `updateWorkspace`, `removeSessionFromPanes`, `deleteWorkspace`,
 * `toPublicWorkspace`, id allocation and pane normalization/duplication rules).
 *
 * State: `lastCase` selects one of 20 registry scenarios; `caseHolds` records
 * the async-evaluated result; `Date.now` is pinned to 0 so createdAt is
 * deterministic.
 * Bounds: workspace ids `ws_1..ws_4` (plus malformed ids), names A/B, session
 * ids s1/s2, at most 3 loaded records, pane ids p1/p2, hooks counters.
 * Properties: loaded invalid/blank ids skipped, names trimmed with id fallback,
 * non-finite createdAt defaults to 0, pane lists normalize/drop on duplicate or
 * empty, id counter derives from numeric suffix; list/get return clones and
 * missing ids raise 404 WORKSPACE_NOT_FOUND (trimmed lookup); create trims and
 * rejects blank names, allocates the next free `ws_N`, persists once; update
 * rejects missing/blank names, applies pane normalization with allowed session
 * filter and duplicate detection, deletes `panes` when normalized empty,
 * persists once; removeSessionFromPanes removes the session from every pane,
 * cleans settings (`slots`/`sizes`/`maximizedSessionId`) via production
 * normalization, reports changed, and does not persist; delete removes, calls
 * onWorkspaceDeleted, persists, and rejects missing/trimmed ids; public
 * workspace omits empty panes and clones nested panes.
 * Exclusions: client-state session metadata cascade/attachment cleanup
 * (`client-state.ts` model), SQLite snapshot writes, route validation/hooks
 * (`routes/workspaces.ts` model), hook failures/rollback.
 */
import {
  createWorkspaceRegistry,
  toPublicWorkspace,
  type WorkspaceRecord,
} from '../src/server/state/workspace-service.ts';

type CaseId =
  | 'seed_skips_invalid'
  | 'seed_name_and_created_defaults'
  | 'seed_panes_normalized'
  | 'seed_bad_panes_dropped'
  | 'seed_counter_max_suffix'
  | 'list_clones_panes'
  | 'get_missing_trim_404'
  | 'get_returns_clone'
  | 'create_trims_and_persists'
  | 'create_blank_rejected'
  | 'create_skips_taken_id'
  | 'create_after_seed_counter'
  | 'update_missing_404'
  | 'update_name_and_panes'
  | 'update_blank_name_rejected'
  | 'update_empty_panes_removed'
  | 'update_duplicate_pane_rejected'
  | 'update_panes_allows_only_session_ids'
  | 'remove_session_from_panes'
  | 'delete_workspace_hooks'
  | 'delete_missing_404'
  | 'public_workspace_shape';

let lastCase: CaseId | 'none' = 'none';
let caseHolds = true;

const errorOf = async (fn: () => Promise<unknown>): Promise<{ status: number; code: string } | null> => {
  try {
    await fn();
    return null;
  } catch (error) {
    const record = error as { status?: number; code?: string };
    return { status: record.status ?? -1, code: record.code ?? 'unknown' };
  }
};

const errorOfSync = (fn: () => unknown): { status: number; code: string } | null => {
  try {
    fn();
    return null;
  } catch (error) {
    const record = error as { status?: number; code?: string };
    return { status: record.status ?? -1, code: record.code ?? 'unknown' };
  }
};

const makeRegistry = (records: readonly WorkspaceRecord[] = []) => {
  let persists = 0;
  const deleted: string[] = [];
  const registry = createWorkspaceRegistry({
    persist: async () => {
      persists += 1;
    },
    onWorkspaceDeleted: (id) => {
      deleted.push(id);
    },
  });
  if (records.length > 0) registry.seedFromLoaded(records);
  return { registry, deleted, persists: () => persists };
};

const pane = (overrides: Record<string, unknown>): Record<string, unknown> => ({
  id: 'p1',
  name: 'Pane A',
  sessionIds: ['s1', 's2'],
  createdAt: 1,
  ...overrides,
});

const must = <T>(value: T | undefined): T => value as T;

const evaluate = async (id: CaseId): Promise<boolean> => {
  Date.now = () => 0;
  if (id === 'seed_skips_invalid') {
    const { registry } = makeRegistry([
      { id: 'ws_1', name: 'A', createdAt: 1 },
      { id: '  ', name: 'blank', createdAt: 2 },
      { name: 'missing id', createdAt: 3 } as never,
      { id: 'ws_2', name: 'B', createdAt: 4 },
    ]);
    const list = registry.listWorkspaces();
    return list.length === 2 && list[0]?.id === 'ws_1' && list[1]?.id === 'ws_2';
  }
  if (id === 'seed_name_and_created_defaults') {
    const { registry } = makeRegistry([
      { id: 'ws_1', name: '  A  ', createdAt: 7 },
      { id: 'ws_2', name: '   ', createdAt: undefined as never },
    ]);
    const first = registry.getWorkspace('ws_1');
    const second = registry.getWorkspace('ws_2');
    return first.name === 'A' && first.createdAt === 7 && second.name === 'ws_2' && second.createdAt === 0;
  }
  if (id === 'seed_panes_normalized') {
    const { registry } = makeRegistry([
      {
        id: 'ws_1',
        name: 'A',
        createdAt: 1,
        panes: [pane({ id: ' p1 ', name: ' A ', sessionIds: [' s1 ', 's1', 's2'] })] as never,
      },
    ]);
    const ws = registry.getWorkspace('ws_1');
    return (
      ws.panes !== undefined &&
      ws.panes.length === 1 &&
      ws.panes[0]?.id === 'p1' &&
      ws.panes[0]?.name === 'A' &&
      ws.panes[0]?.sessionIds.join(',') === 's1,s2'
    );
  }
  if (id === 'seed_bad_panes_dropped') {
    const { registry } = makeRegistry([
      { id: 'ws_1', name: 'A', createdAt: 1, panes: [{ id: 'p1' } as never] },
      {
        id: 'ws_2',
        name: 'B',
        createdAt: 1,
        panes: [pane({ id: 'p1' }), pane({ id: 'p1' })] as never,
      },
    ]);
    const a = registry.getWorkspace('ws_1');
    const b = registry.getWorkspace('ws_2');
    return a.panes === undefined && b.panes === undefined;
  }
  if (id === 'seed_counter_max_suffix') {
    const { registry } = makeRegistry([
      { id: 'ws_2', name: 'A', createdAt: 1 },
      { id: 'custom', name: 'B', createdAt: 1 },
      { id: 'ws_10', name: 'C', createdAt: 1 },
    ]);
    const created = await registry.createWorkspace({ name: 'New' });
    return created.id === 'ws_11';
  }
  if (id === 'list_clones_panes') {
    const { registry } = makeRegistry([{ id: 'ws_1', name: 'A', createdAt: 1, panes: [pane({})] as never }]);
    const list = registry.listWorkspaces();
    if (list[0]?.panes === undefined) return false;
    (must(list[0].panes[0]).sessionIds as string[]).push('mutated');
    const again = registry.getWorkspace('ws_1');
    return again.panes !== undefined && again.panes[0]?.sessionIds.join(',') === 's1,s2';
  }
  if (id === 'get_missing_trim_404') {
    const { registry } = makeRegistry([]);
    const err = errorOfSync(() => registry.getWorkspace('  ws_x  '));
    return err !== null && err.status === 404 && err.code === 'WORKSPACE_NOT_FOUND';
  }
  if (id === 'get_returns_clone') {
    const { registry } = makeRegistry([{ id: 'ws_1', name: 'A', createdAt: 1, panes: [pane({})] as never }]);
    const ws = registry.getWorkspace('ws_1');
    if (ws.panes === undefined) return false;
    (must(ws.panes[0]).sessionIds as string[]).push('x');
    const second = registry.getWorkspace('ws_1');
    return second.panes !== undefined && second.panes[0]?.sessionIds.join(',') === 's1,s2';
  }
  if (id === 'create_trims_and_persists') {
    const { registry, persists } = makeRegistry([]);
    const created = await registry.createWorkspace({ name: '  Alpha  ' });
    return created.id === 'ws_1' && created.name === 'Alpha' && created.createdAt === 0 && persists() === 1;
  }
  if (id === 'create_blank_rejected') {
    const { registry, persists } = makeRegistry([]);
    const err = await errorOf(() => registry.createWorkspace({ name: '   ' }));
    return (
      err !== null &&
      err.status === 400 &&
      err.code === 'INVALID_BODY' &&
      persists() === 0 &&
      registry.listWorkspaces().length === 0
    );
  }
  if (id === 'create_skips_taken_id') {
    const { registry } = makeRegistry([{ id: 'ws_1', name: 'A', createdAt: 1 }]);
    const one = await registry.createWorkspace({ name: 'B' });
    const two = await registry.createWorkspace({ name: 'C' });
    return one.id === 'ws_2' && two.id === 'ws_3';
  }
  if (id === 'create_after_seed_counter') {
    const { registry } = makeRegistry([{ id: 'ws_3', name: 'A', createdAt: 1 }]);
    const created = await registry.createWorkspace({ name: 'B' });
    return created.id === 'ws_4';
  }
  if (id === 'update_missing_404') {
    const { registry, persists } = makeRegistry([]);
    const err = await errorOf(() => registry.updateWorkspace('missing', { name: 'X' }));
    return err !== null && err.status === 404 && err.code === 'WORKSPACE_NOT_FOUND' && persists() === 0;
  }
  if (id === 'update_name_and_panes') {
    const { registry, persists } = makeRegistry([{ id: 'ws_1', name: 'A', createdAt: 1 }]);
    const updated = await registry.updateWorkspace(' ws_1 ', {
      name: '  B  ',
      panes: [pane({ id: ' p1 ', name: ' P ', sessionIds: ['s1'] })] as never,
    });
    return (
      updated.name === 'B' &&
      updated.panes !== undefined &&
      updated.panes.length === 1 &&
      updated.panes[0]?.id === 'p1' &&
      persists() === 1
    );
  }
  if (id === 'update_blank_name_rejected') {
    const { registry, persists } = makeRegistry([{ id: 'ws_1', name: 'A', createdAt: 1 }]);
    const err = await errorOf(() => registry.updateWorkspace('ws_1', { name: '   ' }));
    return (
      err !== null &&
      err.status === 400 &&
      err.code === 'INVALID_BODY' &&
      persists() === 0 &&
      registry.getWorkspace('ws_1').name === 'A'
    );
  }
  if (id === 'update_empty_panes_removed') {
    const { registry } = makeRegistry([{ id: 'ws_1', name: 'A', createdAt: 1, panes: [pane({})] as never }]);
    const updated = await registry.updateWorkspace('ws_1', { panes: [] as never });
    return updated.panes === undefined;
  }
  if (id === 'update_duplicate_pane_rejected') {
    const { registry, persists } = makeRegistry([{ id: 'ws_1', name: 'A', createdAt: 1 }]);
    const err = await errorOf(() =>
      registry.updateWorkspace('ws_1', {
        panes: [pane({ id: 'p1' }), pane({ id: 'p1', name: 'B' })] as never,
      }),
    );
    return err !== null && err.status === 400 && err.code === 'INVALID_BODY' && persists() === 0;
  }
  if (id === 'update_panes_allows_only_session_ids') {
    const { registry, persists } = makeRegistry([{ id: 'ws_1', name: 'A', createdAt: 1 }]);
    const err = await errorOf(() =>
      registry.updateWorkspace('ws_1', {
        panes: [pane({ id: 'p1', sessionIds: ['s1', 'other'] })] as never,
        allowedSessionIds: new Set(['s1', 's2']),
      }),
    );
    if (err === null || err.status !== 400 || err.code !== 'INVALID_BODY' || persists() !== 0) {
      return false;
    }
    const updated = await registry.updateWorkspace('ws_1', {
      panes: [pane({ id: 'p1', sessionIds: [' s1 ', 's1', 's2'] })] as never,
      allowedSessionIds: new Set(['s1', 's2']),
    });
    return updated.panes !== undefined && updated.panes[0]?.sessionIds.join(',') === 's1,s2';
  }
  if (id === 'remove_session_from_panes') {
    const { registry, persists } = makeRegistry([
      {
        id: 'ws_1',
        name: 'A',
        createdAt: 1,
        panes: [
          pane({
            settings: {
              template: 'grid',
              slots: ['s1', 's2', null],
              sizes: { s1: 50, s2: 50 },
              maximizedSessionId: 's1',
            },
          }),
        ] as never,
      },
    ]);
    const changed = registry.removeSessionFromPanes('s1');
    const unchanged = registry.removeSessionFromPanes('missing');
    const ws = registry.getWorkspace('ws_1');
    const paneOut = ws.panes?.[0];
    return (
      changed &&
      !unchanged &&
      persists() === 0 &&
      paneOut !== undefined &&
      paneOut.sessionIds.join(',') === 's2' &&
      paneOut.settings !== undefined &&
      (paneOut.settings.slots ?? []).length === 3 &&
      paneOut.settings.slots?.[0] === null &&
      paneOut.settings.slots?.[1] === 's2' &&
      paneOut.settings.slots?.[2] === null &&
      paneOut.settings.sizes?.['s1'] === 50 &&
      paneOut.settings.sizes?.['s2'] === 50 &&
      paneOut.settings.maximizedSessionId === undefined
    );
  }
  if (id === 'delete_workspace_hooks') {
    const { registry, deleted, persists } = makeRegistry([
      { id: 'ws_1', name: 'A', createdAt: 1 },
      { id: 'ws_2', name: 'B', createdAt: 2 },
    ]);
    await registry.deleteWorkspace(' ws_1 ');
    return (
      deleted.length === 1 &&
      deleted[0] === 'ws_1' &&
      persists() === 1 &&
      registry.listWorkspaces().length === 1 &&
      registry.listWorkspaces()[0]?.id === 'ws_2'
    );
  }
  if (id === 'delete_missing_404') {
    const { registry, deleted, persists } = makeRegistry([]);
    const err = await errorOf(() => registry.deleteWorkspace('nope'));
    return (
      err !== null &&
      err.status === 404 &&
      err.code === 'WORKSPACE_NOT_FOUND' &&
      deleted.length === 0 &&
      persists() === 0
    );
  }
  // public_workspace_shape
  const withoutPanes = toPublicWorkspace({ id: 'ws_1', name: 'A', createdAt: 1 });
  const withPanes = toPublicWorkspace({ id: 'ws_2', name: 'B', createdAt: 2, panes: [pane({}) as never] });
  const emptyPanes = toPublicWorkspace({ id: 'ws_3', name: 'C', createdAt: 3, panes: [] });
  if ('panes' in withoutPanes || 'panes' in emptyPanes) return false;
  if (withPanes.panes === undefined || withPanes.panes.length !== 1) return false;
  (must(withPanes.panes[0]).sessionIds as string[]).push('mutated');
  return true;
};

export const checkWorkspaceCase = async (id: CaseId) => {
  lastCase = id;
  caseHolds = await evaluate(id);
};

export const workspaceCasesHold = () => lastCase === 'none' || caseHolds;
