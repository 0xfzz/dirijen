/**
 * DIRECT — exercises `packages/web-sdk/src/plugins/lifecycle.ts`
 * (`PluginLifecycleManager`: `boot`, `activate`, `enable`, `disable`, `remove`,
 * `stop`) against the real `lifecycle-types.ts` FSM and trust/capability
 * helpers, with an in-memory `PluginLifecycleStore`, a fake module loader, and
 * a minimal `PluginServerContext` exposing only `scopedDb.settings/saveSettings`.
 *
 * State: booted flag, removed-id list, persisted store records, context settings,
 * and one broken-rule flag per action property.
 * Bounds: four plugins (`core`, persisted-disabled `needs` with `requires:
 * ['core']`, `flaky` whose loader `onStart` throws, and boot-only `blocked`
 * enabled with `requires: ['needs']`); action domains cover the three mutable
 * ids (`blocked` is inspected at boot only to keep the FSM bounded). `Date.now`
 * is pinned to `0` so `persist()` is deterministic (timestamps are not part of
 * the checked behavior).
 * **At most two enable and two disable calls that change something per mutable
 * plugin after boot** (refused and no-op calls are unlimited): production activation epochs are monotonic, so otherwise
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
type Outcome = 'ok' | 'rejected_dependency' | 'rejected_not_found' | 'rejected_invalid_state';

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
const removed: (Id | 'blocked')[] = [];

/*
 * Rules about one action are judged as it returns and only a broken rule is
 * stored. Storing the before/after snapshots instead multiplied every state by
 * whatever happened last, and the search never finished.
 */
let bootQuarantineBroken = false;
let blockedBootBroken = false;
let rejectedEnableChangedState = false;
let enableIgnoredDependency = false;
let disableLeftPluginEnabled = false;

const judgeBoot = (): void => {
  if (
    manager.get('core').status !== 'active' ||
    manager.get('needs').status !== 'disabled' ||
    manager.get('flaky').status !== 'error' ||
    manager.get('blocked').status !== 'error'
  ) {
    bootQuarantineBroken = true;
  }
  const blocked = manager.get('blocked');
  if (blocked.status !== 'error' || !(blocked.lastError ?? '').includes("requires active plugin 'needs'")) {
    blockedBootBroken = true;
  }
};

const activationHistory = createBoundedActivationHistory(['core', 'needs', 'flaky']);

export const attemptsStayWithinBoundedHistory = () => activationHistory.holds();

export const boot = async () => {
  if (booted) return;
  booted = true;
  await manager.boot();
  judgeBoot();
};

const attemptEnable = async (id: Id): Promise<Outcome> => {
  try {
    await manager.enable(id);
    return 'ok';
  } catch (error) {
    return enableErrorOutcome(error);
  }
};

export const enable = async (id: Id) => {
  if (!booted || activationHistory.exhausted('enable', id)) return;
  const before = removed.includes(id) ? undefined : manager.get(id);
  const outcome = await attemptEnable(id);
  // Only an activation that ran adds history; a refusal or a no-op leaves none.
  if (outcome === 'ok' && before?.status !== 'active') activationHistory.admit('enable', id);
  if (
    outcome === 'ok' &&
    id === 'needs' &&
    (removed.includes('core') || manager.get('core').status !== 'active')
  ) {
    enableIgnoredDependency = true;
  }
  if (before === undefined || outcome !== 'rejected_dependency') return;
  const after = manager.get(id);
  if (after.status !== before.status || after.enabled !== before.enabled) rejectedEnableChangedState = true;
};

export const disable = async (id: Id) => {
  if (!booted || removed.includes(id)) return;
  if (activationHistory.exhausted('disable', id)) return;
  const before = manager.get(id);
  try {
    await manager.disable(id);
  } catch {
    // A refused disable makes no claim about the plugin.
    return;
  }
  if (before.status !== 'disabled') activationHistory.admit('disable', id);
  const after = manager.get(id);
  if (after.status !== 'disabled' || after.enabled !== false) disableLeftPluginEnabled = true;
};

export const remove = async (id: Id) => {
  if (!booted || removed.includes(id)) return;
  await manager.remove(id);
  // Only membership is read, so keep one order.
  removed.push(id);
  removed.sort();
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

export const successfulBootActivatesOthersWhileQuarantiningFlaky = () => !bootQuarantineBroken;

export const blockedBootWithInactiveRequirementQuarantines = () => !blockedBootBroken;

export const flakyEnabledImpliesQuarantined = () => {
  if (!booted || removed.includes('flaky')) return true;
  const snapshot = manager.get('flaky');
  if (!snapshot.enabled) return true;
  return snapshot.status === 'error' && snapshot.lastError === 'boom';
};

export const rejectedEnableLeavesStateUnchanged = () => !rejectedEnableChangedState;

export const successfulEnableRequiresActiveDependency = () => !enableIgnoredDependency;

export const disableLeavesPluginDisabled = () => !disableLeftPluginEnabled;

export const removedPluginsAreForgotten = () => {
  for (const id of removed) {
    if (records.has(id)) return false;
    if (manager.list().some((snapshot) => snapshot.id === id)) return false;
  }
  return true;
};
