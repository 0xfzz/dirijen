/**
 * DIRECT — exercises `packages/web-sdk/src/plugins/lifecycle.ts`
 * (`PluginLifecycleManager` with `safeMode: true`: `boot`, `enable`, `disable`,
 * `registerPlugin`) against the real `lifecycle-types.ts` FSM and shared
 * `assertActivatable` guard.
 *
 * State: booted flag, last action/id/outcome, before/after status+enabled of
 * the acted plugin, persisted store records, context settings.
 * Bounds: two plugins (`builtin` layer `builtin`, `user` layer `user`); both
 * enabled and bootable; action ids cover both. `Date.now` is pinned to `0` so
 * `persist()` is deterministic.
 * **At most two explicit enable and two disable attempts per plugin after
 * boot:** monotonic activation epochs otherwise make repeated reactivation
 * generate infinitely many histories. This is a bounded-history proof; every
 * existing safe-mode invariant still runs on every reachable state.
 * Exclusions: `satisfiesApiVersion` / apiVersion-mismatch (covered in
 * `lifecycle-guards.tla.ts`), non-safe-mode behavior (separate
 * `plugin-manager.tla.ts`), `reorder`, `remove`, `shutdown`, real module
 * loading, disposer callbacks, HTTP transport.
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

type Id = 'builtin' | 'user';
type ActionName = 'none' | 'boot' | 'enable' | 'disable' | 'register';
type Outcome = 'none' | 'ok' | 'rejected_safe_mode' | 'rejected_not_found' | 'rejected_invalid_state';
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
    settings: () => settingsByPlugin.get('builtin'),
    saveSettings: (value: unknown) => {
      settingsByPlugin.set('builtin', value);
    },
  },
} as PluginServerContext;

const builtinPlugin: ResolvedPlugin = {
  id: 'builtin',
  layer: 'builtin',
  layerRank: 1,
  priority: 0,
  root: '/tmp/builtin',
  source: 'builtin',
  status: 'ok',
  manifest: {
    id: 'builtin',
    displayName: 'Builtin',
    apiVersion: '*',
    capabilities: [],
  },
};
const userPlugin: ResolvedPlugin = {
  id: 'user',
  layer: 'user',
  layerRank: 3,
  priority: 0,
  root: '/tmp/user',
  source: 'user',
  status: 'ok',
  manifest: {
    id: 'user',
    displayName: 'User',
    apiVersion: '*',
    capabilities: [],
  },
};
const plugins: readonly ResolvedPlugin[] = [builtinPlugin, userPlugin];

const loader: PluginServerModuleLoader = async () => ({ onLoad: () => {}, onStart: () => {} });

const manager = new PluginLifecycleManager(plugins, {
  store,
  loadServerModule: loader,
  contextFor: () => context,
  safeMode: true,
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
  if (info.code === 'INVALID_STATE' && info.message.includes('safe mode')) {
    return 'rejected_safe_mode';
  }
  return 'rejected_invalid_state';
};

let booted = false;
let registered = false;
let lastAction: ActionName = 'none';
let lastId: Id | 'none' = 'none';
let lastOutcome: Outcome = 'none';
let lastStatusBefore: StatusOrNone = 'none';
let lastStatusAfter: StatusOrNone = 'none';
let lastEnabledBefore = false;
let lastEnabledAfter = false;

const activationHistory = createBoundedActivationHistory(['builtin', 'user']);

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

export const register = async (id: Id) => {
  if (!booted || registered) return;
  registered = true;
  const before = manager.get(id);
  lastAction = 'register';
  lastId = id;
  lastStatusBefore = before.status;
  lastEnabledBefore = before.enabled;
  const resolved = id === 'builtin' ? builtinPlugin : userPlugin;
  const snapshot = await manager.registerPlugin(resolved);
  lastOutcome =
    snapshot.status === 'active' || snapshot.status === 'disabled' ? 'ok' : 'rejected_invalid_state';
  const after = manager.get(id);
  lastStatusAfter = after.status;
  lastEnabledAfter = after.enabled;
};

export const disable = async (id: Id) => {
  if (!booted) return;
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

export const bootSkipsNonBuiltinInSafeMode = () => {
  if (lastAction !== 'boot' || !booted) return true;
  return manager.get('builtin').status === 'active' && manager.get('user').status === 'disabled';
};

export const nonBuiltinNeverActiveInSafeMode = () => {
  if (!booted) return true;
  return manager.get('user').status !== 'active';
};

export const rejectedSafeModeEnableLeavesStateUnchanged = () => {
  if (lastAction !== 'enable' || lastOutcome !== 'rejected_safe_mode') return true;
  if (lastId === 'none') return true;
  const snapshot = manager.get(lastId);
  return (
    snapshot.status === lastStatusBefore &&
    snapshot.enabled === lastEnabledBefore &&
    lastStatusAfter === lastStatusBefore &&
    lastEnabledAfter === lastEnabledBefore
  );
};

export const attemptsStayWithinBoundedHistory = () => activationHistory.holds();

export const builtinCanReactivateInSafeMode = () => {
  if (lastAction !== 'enable' || lastOutcome !== 'ok' || lastId !== 'builtin') return true;
  return manager.get('builtin').status === 'active';
};

export const disableLeavesPluginDisabled = () => {
  if (lastAction !== 'disable' || lastOutcome !== 'ok') return true;
  if (lastId === 'none') return true;
  const snapshot = manager.get(lastId);
  return snapshot.status === 'disabled' && snapshot.enabled === false;
};

export const registeredNonBuiltinIsDisabledInSafeMode = () => {
  if (lastAction !== 'register' || lastId !== 'user') return true;
  return manager.get('user').status === 'disabled';
};

export const registeredBuiltinActivatesInSafeMode = () => {
  if (lastAction !== 'register' || lastId !== 'builtin') return true;
  return manager.get('builtin').status === 'active';
};
