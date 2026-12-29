/**
 * DIRECT — exercises `packages/web-sdk/src/plugins/lifecycle.ts`
 * (`PluginLifecycleManager`: `boot`, `activate`, `enable`, `disable`, `remove`,
 * `stop`) against the real `lifecycle-types.ts` FSM and trust/capability
 * helpers, with an in-memory `PluginLifecycleStore`, a fake module loader, and
 * a minimal `PluginServerContext` exposing only `scopedDb.settings/saveSettings`.
 *
 * State: booted flag, last action/id/outcome, before/after status+enabled of
 * the acted plugin, removed-id list, persisted store records, context settings.
 * Bounds: four plugins (`core`, persisted-disabled `needs` with `requires:
 * ['core']`, `flaky` whose loader `onStart` throws, and boot-only `blocked`
 * enabled with `requires: ['needs']`); action domains cover the three mutable
 * ids (`blocked` is inspected at boot only to keep the FSM bounded). `Date.now`
 * is pinned to `0` so `persist()` is deterministic (timestamps are not part of
 * the checked behavior).
 * **At most two explicit enable and two disable attempts per mutable plugin
 * after boot:** production activation epochs are monotonic, so otherwise
 * repeated reactivations/rejected retries generate infinitely many histories.
 * This is a bounded-history proof; every declared lifecycle invariant still
 * runs on every reachable state. No symmetry reductions or disabled checks.
 * Exclusions: `satisfiesApiVersion` / apiVersion-mismatch branch (covered in
 * `lifecycle-guards.tla.ts`), `safeMode` (separate
 * `plugin-safemode.tla.ts`), `registerPlugin`, `reorder`, `shutdown`,
 * `onSettingsChange`, real module loading, disposer callbacks, HTTP transport.
 */

import { PluginLifecycleManager } from '../src/plugins/lifecycle.ts';
import type {
  PluginLifecycleStore,
  PluginServerModuleLoader,
  PluginStateRecord,
} from '../src/plugins/lifecycle-types.ts';
import type { PluginLifecycleState } from '../src/plugins/manifest.ts';
import type { ResolvedPlugin } from '../src/plugins/resolver.ts';
import type { PluginServerContext } from '../src/server/context.ts';
import { createBoundedActivationHistory } from './bounded-activation-history.ts';

type Id = 'core' | 'needs' | 'flaky';
type ActionName = 'none' | 'boot' | 'enable' | 'disable' | 'remove';
type Outcome = 'none' | 'ok' | 'rejected_dependency' | 'rejected_not_found' | 'rejected_invalid_state';
type StatusOrNone = PluginLifecycleState | 'none';

Date.now = () => 0;

const records = new Map<string, PluginStateRecord>();
const store: PluginLifecycleStore = {
  load: (id) => records.get(id),
  save: (record) => {
    records.set(record.id, record);
  },
  remove: (id) => {
    records.delete(id);
  },
};

const settingsByPlugin = new Map<string, unknown>();
const context = {
  scopedDb: {
    settings: () => settingsByPlugin.get('core'),
    saveSettings: (value: unknown) => {
      settingsByPlugin.set('core', value);
    },
  },
} as PluginServerContext;

const resolved = (plugin: ResolvedPlugin): ResolvedPlugin => plugin;

const plugins: readonly ResolvedPlugin[] = [
  resolved({
    id: 'core',
    layer: 'builtin',
    layerRank: 1,
    priority: 0,
    root: '/tmp/core',
    source: 'builtin',
    status: 'ok',
    manifest: {
      id: 'core',
      displayName: 'Core',
      apiVersion: '*',
      capabilities: [],
    },
  }),
  resolved({
    id: 'needs',
    layer: 'user',
    layerRank: 3,
    priority: 0,
    root: '/tmp/needs',
    source: 'user',
    status: 'ok',
    manifest: {
      id: 'needs',
      displayName: 'Needs Core',
      apiVersion: '*',
      requires: ['core'],
      capabilities: [],
    },
  }),
  resolved({
    id: 'flaky',
    layer: 'builtin',
    layerRank: 1,
    priority: 0,
    root: '/tmp/flaky',
    source: 'builtin',
    status: 'ok',
    manifest: {
      id: 'flaky',
      displayName: 'Flaky',
      apiVersion: '*',
      capabilities: [],
    },
  }),
  resolved({
    id: 'blocked',
    layer: 'user',
    layerRank: 3,
    priority: 0,
    root: '/tmp/blocked',
    source: 'user',
    status: 'ok',
    manifest: {
      id: 'blocked',
      displayName: 'Blocked By Disabled Dependency',
      apiVersion: '*',
      requires: ['needs'],
      capabilities: [],
    },
  }),
];

records.set('needs', {
  id: 'needs',
  sourceType: 'user',
  sourcePath: '/tmp/needs',
  version: '0.0.0',
  enabled: false,
  loadOrder: 1,
  priorityOverride: null,
  grantedCaps: [],
  status: 'disabled',
  lastError: null,
  updatedAt: 0,
});

const loader: PluginServerModuleLoader = async (plugin) => {
  if (plugin.id === 'flaky') {
    return {
      onLoad: () => {},
      onStart: () => {
        throw new Error('boom');
      },
    };
  }
  return { onLoad: () => {}, onStart: () => {} };
};

const manager = new PluginLifecycleManager(plugins, {
  store,
  loadServerModule: loader,
  contextFor: () => context,
});

const errorInfo = (error: unknown): { code: string; status: number; message: string } => {
  if (typeof error === 'object' && error !== null) {
    const record = error as { code?: unknown; status?: unknown; message?: unknown };
    return {
      code: typeof record.code === 'string' ? record.code : 'UNKNOWN',
      status: typeof record.status === 'number' ? record.status : 0,
      message: typeof record.message === 'string' ? record.message : '',
    };
  }
  return { code: 'UNKNOWN', status: 0, message: '' };
};

const enableErrorOutcome = (error: unknown): Outcome => {
  const info = errorInfo(error);
  if (info.code === 'NOT_FOUND') return 'rejected_not_found';
  if (info.code === 'INVALID_STATE' && info.message.includes('requires active')) {
    return 'rejected_dependency';
  }
  return 'rejected_invalid_state';
};

let booted = false;
let lastAction: ActionName = 'none';
let lastId: Id | 'none' = 'none';
let lastOutcome: Outcome = 'none';
let lastStatusBefore: StatusOrNone = 'none';
let lastStatusAfter: StatusOrNone = 'none';
let lastEnabledBefore = false;
let lastEnabledAfter = false;
const removed: (Id | 'blocked')[] = [];

const activationHistory = createBoundedActivationHistory();

export const attemptsStayWithinBoundedHistory = () => activationHistory.holds();

export const boot = async () => {
  if (booted) return;
  booted = true;
  lastAction = 'boot';
  lastId = 'none';
  lastOutcome = 'ok';
  await manager.boot();
};

export const enable = async (id: Id) => {
  if (!booted) return;
  if (!activationHistory.admit('enable', id)) return;
  if (removed.includes(id)) {
    lastAction = 'enable';
    lastId = id;
    lastStatusBefore = 'none';
    lastStatusAfter = 'none';
    lastEnabledBefore = false;
    lastEnabledAfter = false;
    try {
      await manager.enable(id);
      lastOutcome = 'ok';
    } catch (error) {
      lastOutcome = enableErrorOutcome(error);
    }
    return;
  }
  const before = manager.get(id);
  lastAction = 'enable';
  lastId = id;
  lastStatusBefore = before.status;
  lastEnabledBefore = before.enabled;
  try {
    await manager.enable(id);
    lastOutcome = 'ok';
  } catch (error) {
    lastOutcome = enableErrorOutcome(error);
  }
  const after = manager.get(id);
  lastStatusAfter = after.status;
  lastEnabledAfter = after.enabled;
};

export const disable = async (id: Id) => {
  if (!booted) return;
  if (removed.includes(id)) return;
  if (!activationHistory.admit('disable', id)) return;
  const before = manager.get(id);
  lastAction = 'disable';
  lastId = id;
  lastStatusBefore = before.status;
  lastEnabledBefore = before.enabled;
  try {
    await manager.disable(id);
    lastOutcome = 'ok';
  } catch (error) {
    const info = errorInfo(error);
    lastOutcome = info.code === 'NOT_FOUND' ? 'rejected_not_found' : 'rejected_invalid_state';
  }
  const after = manager.get(id);
  lastStatusAfter = after.status;
  lastEnabledAfter = after.enabled;
};

export const remove = async (id: Id) => {
  if (!booted) return;
  if (removed.includes(id)) return;
  const before = manager.get(id);
  lastAction = 'remove';
  lastId = id;
  lastStatusBefore = before.status;
  lastEnabledBefore = before.enabled;
  lastStatusAfter = 'none';
  lastEnabledAfter = false;
  await manager.remove(id);
  removed.push(id);
  lastOutcome = 'ok';
};

const isTerminal = (status: PluginLifecycleState): boolean =>
  status === 'active' || status === 'disabled' || status === 'error' || status === 'unloaded';

export const bootedPluginsSettleToTerminal = () => {
  if (!booted) return true;
  const ids: readonly (Id | 'blocked')[] = ['core', 'needs', 'flaky', 'blocked'];
  for (const id of ids) {
    if (removed.includes(id)) continue;
    const status = manager.get(id).status;
    if (!isTerminal(status)) return false;
  }
  return true;
};

export const successfulBootActivatesOthersWhileQuarantiningFlaky = () => {
  if (lastAction !== 'boot' || !booted) return true;
  return (
    manager.get('core').status === 'active' &&
    manager.get('needs').status === 'disabled' &&
    manager.get('flaky').status === 'error' &&
    manager.get('blocked').status === 'error'
  );
};

export const blockedBootWithInactiveRequirementQuarantines = () => {
  if (lastAction !== 'boot') return true;
  if (!booted || removed.includes('blocked')) return true;
  const snapshot = manager.get('blocked');
  return snapshot.status === 'error' && (snapshot.lastError ?? '').includes("requires active plugin 'needs'");
};

export const flakyEnabledImpliesQuarantined = () => {
  if (!booted || removed.includes('flaky')) return true;
  const snapshot = manager.get('flaky');
  if (!snapshot.enabled) return true;
  return snapshot.status === 'error' && snapshot.lastError === 'boom';
};

export const rejectedEnableLeavesStateUnchanged = () => {
  if (lastAction !== 'enable') return true;
  if (lastOutcome !== 'rejected_dependency') return true;
  if (lastId === 'none' || removed.includes(lastId)) return true;
  const snapshot = manager.get(lastId);
  return (
    snapshot.status === lastStatusBefore &&
    snapshot.enabled === lastEnabledBefore &&
    lastStatusAfter === lastStatusBefore &&
    lastEnabledAfter === lastEnabledBefore
  );
};

export const successfulEnableRequiresActiveDependency = () => {
  if (lastAction !== 'enable' || lastOutcome !== 'ok' || lastId !== 'needs') return true;
  if (removed.includes('core')) return false;
  return manager.get('core').status === 'active';
};

export const disableLeavesPluginDisabled = () => {
  if (lastAction !== 'disable' || lastOutcome !== 'ok') return true;
  if (lastId === 'none' || removed.includes(lastId)) return true;
  const snapshot = manager.get(lastId);
  return snapshot.status === 'disabled' && snapshot.enabled === false;
};

export const removedPluginsAreForgotten = () => {
  for (const id of removed) {
    if (records.has(id)) return false;
    if (manager.list().some((snapshot) => snapshot.id === id)) return false;
  }
  return true;
};
