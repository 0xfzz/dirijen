/**
 * DIRECT — exercises `packages/web/src/server/state/pane-service.ts`
 * (`normalizePaneSettings`, `toWorkspacePaneSettings`, `normalizePaneRecord`,
 * `clonePane`, `createPaneRegistry` seed/create/update/removeSession/delete).
 *
 * State: `panes` (0..1 normalized pane record), `lastCase` selects one of 27
 * normalization/registry scenarios, `caseHolds` records the async-evaluated
 * result.
 * Actions: `createPane`, `updatePane`, `removeSession`, `deletePane`,
 * `seedPanes`, `checkPaneCase`.
 * Bounds: pane ids p1/p2, session ids s1/s2 (plus over-cap/invalid fixtures in
 * case checks), names A/B, three settings presets, at most two stored panes;
 * `Date.now` pinned to 0 so createdAt is deterministic.
 * Properties: stored pane ids/names are trimmed/non-empty and unique; session
 * ids are trimmed/unique and capped at MAX_WORKSPACE_PANE_SESSIONS; normalized
 * settings only keep valid template/slot/size/maximized fields, slots stay
 * within session ids and cap, sizes round into 5..95, and all-invalid settings
 * disappear; clones are independent deep-enough copies; registry create/update
 * normalize inputs, publish one event and persist once, reject duplicates/
 * unknown sessions/over-cap sessions/missing panes without mutating state or
 * publishing, and roll back create (including the auto-id counter), update,
 * and delete without publishing when persist rejects; removeSession clears
 * both sessionIds and slots, emits updates for changed panes, and does not
 * persist; seed skips malformed rows and replaces prior panes; getPane returns
 * isolated clones.
 * Exclusions: HTTP route parsing, real persistence/event transport, pane
 * counter auto-id collisions beyond seeded explicit ids, UI rendering.
 */
import type { Pane } from '@dirijen/web-sdk';
import { MAX_WORKSPACE_PANE_SESSIONS } from '@dirijen/web-sdk';
import {
  clonePane,
  createPaneRegistry,
  normalizePaneRecord,
  normalizePaneSettings,
  toWorkspacePaneSettings,
} from '../src/server/state/pane-service.ts';

Date.now = () => 0;

type PaneId = 'p1';
type SessionId = 's1' | 's2';
type Name = 'A' | 'B';
type SessionPreset = 'none' | 's1' | 's2' | 'both';
type SettingsPreset = 'keep' | 'valid' | 'bad';
type PaneCase =
  | 'normalize_trim_dedupe'
  | 'normalize_invalid_id'
  | 'normalize_invalid_name'
  | 'normalize_unknown_session'
  | 'normalize_too_many'
  | 'normalize_default_created'
  | 'settings_valid'
  | 'settings_empty_drops'
  | 'settings_slots_truncated'
  | 'to_workspace_settings'
  | 'clone_isolation'
  | 'create_duplicate_rejected'
  | 'create_success_event_persist'
  | 'create_invalid_sessions'
  | 'create_persist_rejection'
  | 'update_persists_event'
  | 'update_missing_not_found'
  | 'update_settings_removed'
  | 'update_persist_rejection'
  | 'delete_success'
  | 'delete_missing'
  | 'delete_persist_rejection'
  | 'remove_session'
  | 'seed_skips_malformed'
  | 'seed_clears_existing'
  | 'get_clone'
  | 'get_missing';

let panes: Pane[] = [];
let lastCase: PaneCase | 'none' = 'none';
let caseHolds = true;

const sessionIdsFor = (preset: SessionPreset): string[] => {
  if (preset === 'none') return [];
  if (preset === 's1') return ['s1'];
  if (preset === 's2') return ['s2'];
  return ['s1', 's2'];
};

const validSettings = (): Record<string, unknown> => ({
  template: ' grid ',
  slots: ['s1', 's2', null, null],
  sizes: { a: 50.555, b: 4, c: 100 },
  maximizedSessionId: ' s1 ',
});

const badSettings = (): Record<string, unknown> => ({
  template: '   ',
  slots: [],
  sizes: {},
  maximizedSessionId: 'missing',
});

const sameIds = (a: readonly string[], b: readonly string[]): boolean => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;
  return true;
};

const samePane = (a: Pane, b: Pane): boolean => {
  if (a.id !== b.id || a.name !== b.name || a.createdAt !== b.createdAt) return false;
  if (!sameIds(a.sessionIds, b.sessionIds)) return false;
  const as = a.settings;
  const bs = b.settings;
  if (as === undefined || bs === undefined) return as === bs;
  if (as.template !== bs.template || as.maximizedSessionId !== bs.maximizedSessionId) return false;
  const aslots = as.slots ?? [];
  const bslots = bs.slots ?? [];
  if (
    !sameIds(
      aslots.map((v) => v ?? ''),
      bslots.map((v) => v ?? ''),
    )
  )
    return false;
  const akeys = Object.keys(as.sizes ?? {}).sort();
  const bkeys = Object.keys(bs.sizes ?? {}).sort();
  if (!sameIds(akeys, bkeys)) return false;
  for (const key of akeys) {
    if (as.sizes?.[key] !== bs.sizes?.[key]) return false;
  }
  return true;
};

const makeRegistry = (initial: readonly Pane[], rejectPersist = false) => {
  let persists = 0;
  let reject = rejectPersist;
  const events: Array<{ type: string; paneId: string }> = [];
  const registry = createPaneRegistry({
    persist: async () => {
      persists += 1;
      if (reject) throw new Error('persist failed');
    },
    publishEvent: (event) => {
      events.push({
        type: event.type,
        paneId: event.type === 'pane.deleted' ? event.paneId : event.pane.id,
      });
    },
  });
  registry.seedFromLoaded(initial);
  return {
    registry,
    persists: () => persists,
    events: () => events,
    setRejectPersist: (value: boolean) => {
      reject = value;
    },
    lastEvent: () => (events.length === 0 ? 'none' : (events[events.length - 1]?.type ?? 'none')),
    lastEventId: () => (events.length === 0 ? '' : (events[events.length - 1]?.paneId ?? '')),
  };
};

const errorCode = (error: unknown): string => {
  if (typeof error === 'object' && error !== null) {
    const record = error as { code?: unknown; status?: unknown };
    if (typeof record.code === 'string') return record.code;
    if (typeof record.status === 'number') return `status_${record.status}`;
  }
  return 'unknown';
};

const seedRecords = (): Pane[] =>
  [
    { id: ' p1 ', name: ' A ', sessionIds: ['s1', 's1', 's2'], createdAt: 1 },
    { id: '', name: 'bad', sessionIds: [], createdAt: 2 },
    { id: 'p2', name: '   ', sessionIds: [], createdAt: 3 },
    { id: 'p3', name: ' C ', sessionIds: ['s2'], createdAt: 4 },
  ] as Pane[];

export const createPane = async (id: PaneId, name: Name, sessions: SessionPreset) => {
  if (lastCase !== 'none' || panes.length >= 1) return;
  const ctx = makeRegistry(panes);
  try {
    await ctx.registry.createPane({ id, name, sessionIds: sessionIdsFor(sessions) } as never);
  } catch {
    // Rejected create leaves the registry unchanged.
  }
  panes = ctx.registry.listPanes();
};

export const updatePane = async (
  id: PaneId,
  name: Name | 'same',
  sessions: SessionPreset | 'same',
  settings: SettingsPreset,
) => {
  if (lastCase !== 'none') return;
  const ctx = makeRegistry(panes);
  const input: Record<string, unknown> = {};
  if (name !== 'same') input['name'] = name;
  if (sessions !== 'same') input['sessionIds'] = sessionIdsFor(sessions);
  if (settings === 'valid') input['settings'] = validSettings();
  if (settings === 'bad') input['settings'] = badSettings();
  try {
    await ctx.registry.updatePane(id, input as never);
  } catch {
    // Missing pane leaves the registry unchanged.
  }
  panes = ctx.registry.listPanes();
};

export const removeSession = (session: SessionId) => {
  if (lastCase !== 'none') return;
  const ctx = makeRegistry(panes);
  ctx.registry.removeSessionFromPanes(session);
  panes = ctx.registry.listPanes();
};

export const deletePane = async (id: PaneId) => {
  if (lastCase !== 'none') return;
  const ctx = makeRegistry(panes);
  try {
    await ctx.registry.deletePane(id);
  } catch {
    // Missing pane leaves the registry unchanged.
  }
  panes = ctx.registry.listPanes();
};

export const seedPanes = () => {
  if (lastCase !== 'none') return;
  const ctx = makeRegistry([]);
  ctx.registry.seedFromLoaded([
    {
      id: ' p1 ',
      name: ' A ',
      sessionIds: ['s1', 's2'],
      createdAt: 1,
      settings: validSettings() as never,
    } as Pane,
  ]);
  panes = ctx.registry.listPanes();
};

const evaluatePaneCase = async (id: PaneCase): Promise<boolean> => {
  if (id === 'normalize_trim_dedupe') {
    const pane = normalizePaneRecord({
      id: ' p1 ',
      name: ' A ',
      sessionIds: [' s1 ', 's1', '', ' s2 '],
      createdAt: 5,
    } as Pane);
    return (
      pane.id === 'p1' &&
      pane.name === 'A' &&
      sameIds(pane.sessionIds, ['s1', 's2']) &&
      pane.createdAt === 5 &&
      pane.settings === undefined
    );
  }
  if (id === 'normalize_invalid_id') {
    try {
      normalizePaneRecord({ id: '  ', name: 'A', sessionIds: [], createdAt: 1 } as Pane);
      return false;
    } catch (error) {
      return errorCode(error) === 'INVALID_BODY';
    }
  }
  if (id === 'normalize_invalid_name') {
    try {
      normalizePaneRecord({ id: 'p1', name: ' ', sessionIds: [], createdAt: 1 } as Pane);
      return false;
    } catch (error) {
      return errorCode(error) === 'INVALID_BODY';
    }
  }
  if (id === 'normalize_unknown_session') {
    try {
      normalizePaneRecord({ id: 'p1', name: 'A', sessionIds: ['s2'], createdAt: 1 } as Pane, new Set(['s1']));
      return false;
    } catch (error) {
      return errorCode(error) === 'INVALID_BODY';
    }
  }
  if (id === 'normalize_too_many') {
    try {
      normalizePaneRecord(
        {
          id: 'p1',
          name: 'A',
          sessionIds: ['s1', 's2', 's3', 's4', 's5'],
          createdAt: 1,
        } as Pane,
        new Set(['s1', 's2', 's3', 's4', 's5']),
      );
      return false;
    } catch (error) {
      return errorCode(error) === 'INVALID_BODY';
    }
  }
  if (id === 'normalize_default_created') {
    const pane = normalizePaneRecord({
      id: 'p1',
      name: 'A',
      sessionIds: [],
      createdAt: Number.NaN,
    } as Pane);
    return pane.createdAt === 0;
  }
  if (id === 'settings_valid') {
    const pane = normalizePaneRecord({
      id: 'p1',
      name: 'A',
      sessionIds: ['s1', 's2'],
      createdAt: 1,
      settings: validSettings() as never,
    } as Pane);
    const settings = pane.settings;
    return (
      settings !== undefined &&
      settings.template === 'grid' &&
      settings.slots !== undefined &&
      settings.slots.length === 4 &&
      settings.slots[0] === 's1' &&
      settings.slots[1] === 's2' &&
      settings.slots[2] === null &&
      settings.slots[3] === null &&
      settings.sizes?.['a'] === 50.56 &&
      settings.sizes?.['b'] === undefined &&
      settings.sizes?.['c'] === undefined &&
      settings.maximizedSessionId === 's1'
    );
  }
  if (id === 'settings_empty_drops') {
    const pane = normalizePaneRecord({
      id: 'p1',
      name: 'A',
      sessionIds: ['s1'],
      createdAt: 1,
      settings: badSettings() as never,
    } as Pane);
    return pane.settings === undefined;
  }
  if (id === 'settings_slots_truncated') {
    const settings = normalizePaneSettings({ slots: ['s1', 's1', '', 's2', null, null] }, ['s1', 's2']);
    return (
      settings !== undefined &&
      settings.slots !== undefined &&
      settings.slots.length === MAX_WORKSPACE_PANE_SESSIONS &&
      settings.slots[0] === 's1' &&
      settings.slots[1] === null &&
      settings.slots[2] === null &&
      settings.slots[3] === 's2'
    );
  }
  if (id === 'to_workspace_settings') {
    const none = toWorkspacePaneSettings(undefined);
    const input = { slots: ['s1', null], sizes: { a: 50 } };
    const converted = toWorkspacePaneSettings(input);
    return (
      none === undefined &&
      converted !== undefined &&
      converted.template === undefined &&
      converted.maximizedSessionId === undefined &&
      converted.slots !== undefined &&
      converted.slots !== input.slots &&
      sameIds(
        converted.slots.map((v) => v ?? ''),
        ['s1', ''],
      )
    );
  }
  if (id === 'clone_isolation') {
    const original = normalizePaneRecord({
      id: 'p1',
      name: 'A',
      sessionIds: ['s1'],
      createdAt: 1,
      settings: { slots: ['s1', null], sizes: { a: 50 } } as never,
    } as Pane);
    const clone = clonePane(original);
    if (!samePane(original, clone)) return false;
    if (clone === original || clone.sessionIds === original.sessionIds) return false;
    clone.sessionIds.push('s2');
    if (clone.settings?.slots !== undefined) clone.settings.slots.push('s2');
    if (clone.settings?.sizes !== undefined) clone.settings.sizes['a'] = 99;
    return (
      sameIds(original.sessionIds, ['s1']) &&
      original.settings?.slots?.length === 2 &&
      original.settings?.sizes?.['a'] === 50
    );
  }
  if (id === 'create_duplicate_rejected') {
    const base = normalizePaneRecord({ id: 'p1', name: 'A', sessionIds: ['s1'], createdAt: 1 } as Pane);
    const ctx = makeRegistry([base]);
    try {
      await ctx.registry.createPane({ id: 'p1', name: 'B', sessionIds: ['s2'] } as never);
      return false;
    } catch (error) {
      return (
        errorCode(error) === 'INVALID_BODY' &&
        ctx.persists() === 0 &&
        ctx.events().length === 0 &&
        ctx.registry.listPanes().length === 1
      );
    }
  }
  if (id === 'create_success_event_persist') {
    const ctx = makeRegistry([]);
    const created = await ctx.registry.createPane({
      id: 'p1',
      name: 'A',
      sessionIds: ['s1'],
      settings: { template: 'grid', slots: ['s1'], sizes: { a: 50 }, maximizedSessionId: 's1' },
    } as never);
    created.sessionIds.push('s2');
    const listed = ctx.registry.listPanes();
    return (
      ctx.persists() === 1 &&
      ctx.events().length === 1 &&
      ctx.lastEvent() === 'pane.created' &&
      ctx.lastEventId() === 'p1' &&
      listed.length === 1 &&
      sameIds(listed[0]?.sessionIds ?? [], ['s1']) &&
      listed[0]?.settings?.template === 'grid'
    );
  }
  if (id === 'create_invalid_sessions') {
    const ctx = makeRegistry([]);
    try {
      await ctx.registry.createPane({
        id: 'p1',
        name: 'A',
        sessionIds: ['s1', 's2', 's3', 's4', 's5'],
      } as never);
      return false;
    } catch (error) {
      return errorCode(error) === 'INVALID_BODY' && ctx.persists() === 0 && ctx.events().length === 0;
    }
  }
  if (id === 'create_persist_rejection') {
    const ctx = makeRegistry([], true);
    try {
      await ctx.registry.createPane({ name: 'A', sessionIds: [] } as never);
      return false;
    } catch (error) {
      if (!(error instanceof Error) || error.message !== 'persist failed') return false;
    }
    if (ctx.registry.listPanes().length !== 0 || ctx.persists() !== 1 || ctx.events().length !== 0) {
      return false;
    }
    ctx.setRejectPersist(false);
    const created = await ctx.registry.createPane({ name: 'A', sessionIds: [] } as never);
    return (
      created.id === 'pane_1' &&
      ctx.registry.listPanes().length === 1 &&
      ctx.persists() === 2 &&
      ctx.events().length === 1 &&
      ctx.lastEvent() === 'pane.created'
    );
  }
  if (id === 'update_persists_event') {
    const base = normalizePaneRecord({ id: 'p1', name: 'A', sessionIds: ['s1'], createdAt: 1 } as Pane);
    const ctx = makeRegistry([base]);
    const updated = await ctx.registry.updatePane('p1', {
      name: 'B',
      sessionIds: ['s1', 's2'],
      settings: validSettings(),
    } as never);
    return (
      ctx.persists() === 1 &&
      ctx.events().length === 1 &&
      ctx.lastEvent() === 'pane.updated' &&
      ctx.lastEventId() === 'p1' &&
      updated.name === 'B' &&
      sameIds(updated.sessionIds, ['s1', 's2']) &&
      updated.settings?.template === 'grid' &&
      updated.createdAt === 1
    );
  }
  if (id === 'update_missing_not_found') {
    const base = normalizePaneRecord({ id: 'p1', name: 'A', sessionIds: ['s1'], createdAt: 1 } as Pane);
    const ctx = makeRegistry([base]);
    try {
      await ctx.registry.updatePane('p2', { name: 'B' } as never);
      return false;
    } catch (error) {
      return (
        errorCode(error) === 'PANE_NOT_FOUND' &&
        ctx.persists() === 0 &&
        ctx.events().length === 0 &&
        ctx.registry.listPanes().length === 1
      );
    }
  }
  if (id === 'update_settings_removed') {
    const base = normalizePaneRecord({
      id: 'p1',
      name: 'A',
      sessionIds: ['s1'],
      createdAt: 1,
      settings: validSettings() as never,
    } as Pane);
    const ctx = makeRegistry([base]);
    const updated = await ctx.registry.updatePane('p1', { settings: badSettings() } as never);
    return updated.settings === undefined && ctx.persists() === 1;
  }
  if (id === 'update_persist_rejection') {
    const base = normalizePaneRecord({ id: 'p1', name: 'A', sessionIds: ['s1'], createdAt: 1 } as Pane);
    const ctx = makeRegistry([base], true);
    try {
      await ctx.registry.updatePane('p1', { name: 'B', sessionIds: ['s2'] } as never);
      return false;
    } catch (error) {
      if (!(error instanceof Error) || error.message !== 'persist failed') return false;
    }
    const listed = ctx.registry.listPanes();
    if (
      listed.length !== 1 ||
      listed[0]?.name !== 'A' ||
      !sameIds(listed[0]?.sessionIds ?? [], ['s1']) ||
      ctx.persists() !== 1 ||
      ctx.events().length !== 0
    ) {
      return false;
    }
    ctx.setRejectPersist(false);
    const updated = await ctx.registry.updatePane('p1', { name: 'B' } as never);
    return (
      updated.name === 'B' &&
      ctx.persists() === 2 &&
      ctx.events().length === 1 &&
      ctx.lastEvent() === 'pane.updated'
    );
  }
  if (id === 'delete_success') {
    const p1 = normalizePaneRecord({ id: 'p1', name: 'A', sessionIds: [], createdAt: 1 } as Pane);
    const p2 = normalizePaneRecord({ id: 'p2', name: 'B', sessionIds: [], createdAt: 2 } as Pane);
    const ctx = makeRegistry([p1, p2]);
    await ctx.registry.deletePane('p1');
    return (
      ctx.persists() === 1 &&
      ctx.events().length === 1 &&
      ctx.lastEvent() === 'pane.deleted' &&
      ctx.lastEventId() === 'p1' &&
      ctx.registry.listPanes().length === 1 &&
      ctx.registry.listPanes()[0]?.id === 'p2'
    );
  }
  if (id === 'delete_missing') {
    const p1 = normalizePaneRecord({ id: 'p1', name: 'A', sessionIds: [], createdAt: 1 } as Pane);
    const ctx = makeRegistry([p1]);
    try {
      await ctx.registry.deletePane('p2');
      return false;
    } catch (error) {
      return errorCode(error) === 'PANE_NOT_FOUND' && ctx.persists() === 0 && ctx.events().length === 0;
    }
  }
  if (id === 'delete_persist_rejection') {
    const p1 = normalizePaneRecord({ id: 'p1', name: 'A', sessionIds: [], createdAt: 1 } as Pane);
    const p2 = normalizePaneRecord({ id: 'p2', name: 'B', sessionIds: [], createdAt: 2 } as Pane);
    const ctx = makeRegistry([p1, p2], true);
    try {
      await ctx.registry.deletePane('p1');
      return false;
    } catch (error) {
      if (!(error instanceof Error) || error.message !== 'persist failed') return false;
    }
    const listed = ctx.registry.listPanes();
    if (
      listed.length !== 2 ||
      listed[0]?.id !== 'p1' ||
      listed[1]?.id !== 'p2' ||
      ctx.persists() !== 1 ||
      ctx.events().length !== 0
    ) {
      return false;
    }
    ctx.setRejectPersist(false);
    await ctx.registry.deletePane('p1');
    const after = ctx.registry.listPanes();
    return (
      after.length === 1 &&
      after[0]?.id === 'p2' &&
      ctx.persists() === 2 &&
      ctx.events().length === 1 &&
      ctx.lastEvent() === 'pane.deleted' &&
      ctx.lastEventId() === 'p1'
    );
  }
  if (id === 'remove_session') {
    const base = normalizePaneRecord({
      id: 'p1',
      name: 'A',
      sessionIds: ['s1', 's2'],
      createdAt: 1,
      settings: { slots: ['s1', 's2', null, null], maximizedSessionId: 's2' } as never,
    } as Pane);
    const ctx = makeRegistry([base]);
    const changed = ctx.registry.removeSessionFromPanes('s1');
    const pane = ctx.registry.listPanes()[0];
    const unchanged = ctx.registry.removeSessionFromPanes('missing');
    return (
      changed &&
      !unchanged &&
      ctx.persists() === 0 &&
      ctx.events().length === 1 &&
      ctx.lastEvent() === 'pane.updated' &&
      pane !== undefined &&
      sameIds(pane.sessionIds, ['s2']) &&
      pane.settings?.slots?.[0] === null &&
      pane.settings?.slots?.[1] === 's2' &&
      pane.settings?.maximizedSessionId === 's2'
    );
  }
  if (id === 'seed_skips_malformed') {
    const ctx = makeRegistry([]);
    ctx.registry.seedFromLoaded(seedRecords());
    const listed = ctx.registry.listPanes();
    return (
      listed.length === 2 &&
      listed[0]?.id === 'p1' &&
      listed[0]?.name === 'A' &&
      sameIds(listed[0]?.sessionIds ?? [], ['s1', 's2']) &&
      listed[1]?.id === 'p3'
    );
  }
  if (id === 'seed_clears_existing') {
    const base = normalizePaneRecord({ id: 'p1', name: 'A', sessionIds: ['s1'], createdAt: 1 } as Pane);
    const ctx = makeRegistry([base]);
    ctx.registry.seedFromLoaded([{ id: 'p2', name: 'B', sessionIds: ['s2'], createdAt: 2 } as Pane]);
    const listed = ctx.registry.listPanes();
    return listed.length === 1 && listed[0]?.id === 'p2';
  }
  if (id === 'get_clone') {
    const base = normalizePaneRecord({
      id: 'p1',
      name: 'A',
      sessionIds: ['s1'],
      createdAt: 1,
      settings: { slots: ['s1'], sizes: { a: 50 } } as never,
    } as Pane);
    const ctx = makeRegistry([base]);
    const got = ctx.registry.getPane('p1');
    got.sessionIds.push('s2');
    if (got.settings?.slots !== undefined) got.settings.slots.push('s2');
    return (
      sameIds(ctx.registry.getPane('p1').sessionIds, ['s1']) &&
      ctx.registry.getPane('p1').settings?.slots?.length === 1
    );
  }
  if (id === 'get_missing') {
    const ctx = makeRegistry([]);
    try {
      ctx.registry.getPane('p1');
      return false;
    } catch (error) {
      return errorCode(error) === 'PANE_NOT_FOUND';
    }
  }
  return true;
};

export const checkPaneCase = async (id: PaneCase) => {
  if (lastCase !== 'none') return;
  lastCase = id;
  caseHolds = await evaluatePaneCase(id);
};

export const paneIdsUniqueNonEmpty = () => {
  const seen = new Set<string>();
  for (const pane of panes) {
    if (pane.id === '' || pane.id.trim() !== pane.id || seen.has(pane.id)) return false;
    if (pane.name === '' || pane.name.trim() !== pane.name) return false;
    seen.add(pane.id);
  }
  return panes.length <= 1;
};

export const paneSessionsValid = () => {
  for (const pane of panes) {
    const seen = new Set<string>();
    if (pane.sessionIds.length > MAX_WORKSPACE_PANE_SESSIONS) return false;
    for (const id of pane.sessionIds) {
      if (id === '' || id.trim() !== id || seen.has(id)) return false;
      seen.add(id);
    }
  }
  return true;
};

export const settingsNormalized = () => {
  for (const pane of panes) {
    const settings = pane.settings;
    if (settings === undefined) continue;
    let fields = 0;
    if (settings.template !== undefined) {
      if (settings.template === '' || settings.template.trim() !== settings.template) return false;
      fields += 1;
    }
    if (settings.slots !== undefined) {
      fields += 1;
      if (settings.slots.length === 0 || settings.slots.length > MAX_WORKSPACE_PANE_SESSIONS) return false;
      const seen = new Set<string>();
      for (const slot of settings.slots) {
        if (slot === null) continue;
        if (!pane.sessionIds.includes(slot) || seen.has(slot)) return false;
        seen.add(slot);
      }
    }
    if (settings.sizes !== undefined) {
      fields += 1;
      for (const key of Object.keys(settings.sizes)) {
        const value = settings.sizes[key];
        if (key === '' || key.trim() !== key) return false;
        if (value === undefined || !Number.isFinite(value) || value < 5 || value > 95) return false;
        if (Math.abs(value * 100 - Math.round(value * 100)) > 1e-6) return false;
      }
    }
    if (settings.maximizedSessionId !== undefined) {
      fields += 1;
      if (!pane.sessionIds.includes(settings.maximizedSessionId)) return false;
    }
    if (fields === 0) return false;
  }
  return true;
};

export const clonesAreIsolated = () => {
  for (const pane of panes) {
    const clone = clonePane(pane);
    if (!samePane(pane, clone)) return false;
    if (clone === pane || clone.sessionIds === pane.sessionIds) return false;
    if (pane.settings?.slots !== undefined && clone.settings?.slots === pane.settings.slots) return false;
    if (pane.settings?.sizes !== undefined && clone.settings?.sizes === pane.settings.sizes) return false;
  }
  return true;
};

export const paneCasesHold = () => lastCase === 'none' || caseHolds;
