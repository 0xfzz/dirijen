/**
 * DIRECT — exercises `packages/web-sdk/src/plugins/resolver.ts`
 * (`resolvePluginOrder`: source/layer dedupe, hard `requires` validation and
 * transitive quarantine, soft `after`/`before` edges, deterministic Kahn order
 * with `(layerRank, -priority, id)` tie-break, disabled exclusion, priority
 * overrides, cycle quarantine).
 *
 * State: `scenario` fixture selector, `disabledA/B/C`, `overrideA/B` (0 = no
 * override, 1..3 = effective priority override), `resolved`, `orderIds`,
 * `errorIds`, `quarantineCount`, `errorsHaveReasons`, `cycleErrors`.
 * Actions: choose scenario, toggle disabled ids, set overrides, resolve.
 * Bounds: fixture scenarios use ids `a|b|c|d` with at most three plugins;
 * priority overrides 1..3; each resolve inspects one bounded graph.
 * Properties: result ids are unique/disjoint and cover every enabled node;
 * ordered nodes satisfy hard and soft edges; disabled nodes are omitted but
 * still satisfy dependencies; errors carry reasons; quarantine callback count
 * equals error count; cycle scenario quarantines all residual nodes; each
 * fixture scenario produces its deterministic expected order/errors.
 * Exclusions: manifest discovery/file I/O, quarantine log text, lifecycle boot.
 */
import {
  type DiscoveredPlugin,
  PLUGIN_LAYER_RANK,
  type PluginLayer,
  type PluginSourceType,
} from '../src/plugins/manifest.ts';
import { resolvePluginOrder } from '../src/plugins/resolver.ts';
import { LAYER_RANK, pluginLayerRank } from '../src/shared/extension-registry.ts';

type Id = 'a' | 'b' | 'c' | 'd';
type Scenario =
  | 'chain'
  | 'tie'
  | 'layer_priority'
  | 'dedupe'
  | 'missing_dep'
  | 'soft_edges'
  | 'cycle'
  | 'disabled_dep'
  | 'override'
  | 'before';

interface Edges {
  readonly requires?: readonly string[];
  readonly after?: readonly string[];
  readonly before?: readonly string[];
}

const plugin = (
  id: Id,
  layer: PluginLayer,
  source: PluginSourceType,
  priority: number,
  edges: Edges = {},
): DiscoveredPlugin => ({
  layer,
  root: `/tmp/${id}`,
  source,
  manifest: {
    id,
    displayName: id,
    apiVersion: '1.0.0',
    priority,
    ...(edges.requires !== undefined ? { requires: edges.requires } : {}),
    ...(edges.after !== undefined ? { after: edges.after } : {}),
    ...(edges.before !== undefined ? { before: edges.before } : {}),
  },
});

const fixtureFor = (scenario: Scenario): DiscoveredPlugin[] => {
  if (scenario === 'chain') {
    return [
      plugin('a', 'kernel', 'builtin', 0),
      plugin('b', 'builtin', 'builtin', 0, { requires: ['a'] }),
      plugin('c', 'user', 'workspace', 0, { requires: ['b'] }),
    ];
  }
  if (scenario === 'tie') {
    return [
      plugin('a', 'user', 'workspace', 1),
      plugin('b', 'user', 'workspace', 2),
      plugin('c', 'user', 'workspace', 2),
    ];
  }
  if (scenario === 'layer_priority') {
    return [plugin('a', 'kernel', 'builtin', 0), plugin('b', 'builtin', 'builtin', 10)];
  }
  if (scenario === 'dedupe') {
    return [plugin('a', 'user', 'user', 5), plugin('a', 'user', 'workspace', 0)];
  }
  if (scenario === 'missing_dep') {
    return [
      plugin('a', 'user', 'workspace', 0, { requires: ['missing'] }),
      plugin('b', 'user', 'workspace', 0, { requires: ['a'] }),
    ];
  }
  if (scenario === 'soft_edges') {
    return [
      plugin('a', 'user', 'workspace', 0, { after: ['missing'] }),
      plugin('b', 'user', 'workspace', 0, { before: ['c'] }),
      plugin('c', 'user', 'workspace', 0),
    ];
  }
  if (scenario === 'cycle') {
    return [
      plugin('a', 'user', 'workspace', 0, { requires: ['b'] }),
      plugin('b', 'user', 'workspace', 0, { requires: ['a'] }),
      plugin('c', 'user', 'workspace', 0, { requires: ['a'] }),
    ];
  }
  if (scenario === 'disabled_dep') {
    return [
      plugin('a', 'user', 'workspace', 0),
      plugin('b', 'user', 'workspace', 0, { requires: ['a'] }),
      plugin('c', 'user', 'workspace', 0, { requires: ['b'] }),
    ];
  }
  if (scenario === 'override') {
    return [plugin('a', 'user', 'workspace', 1), plugin('b', 'user', 'workspace', 2)];
  }
  return [plugin('a', 'user', 'workspace', 0), plugin('b', 'user', 'workspace', 0, { before: ['a'] })];
};

let scenario: Scenario = 'chain';
let disabledA = false;
let disabledB = false;
let disabledC = false;
let overrideA: 0 | 1 | 2 | 3 = 0;
let overrideB: 0 | 1 | 2 | 3 = 0;
let resolved = false;
let orderIds: Id[] = [];
let errorIds: Id[] = [];
let quarantineCount: 0 | 1 | 2 | 3 | 4 = 0;
let errorsHaveReasons = true;
let cycleErrors: 0 | 1 | 2 | 3 | 4 = 0;

const reset = (): void => {
  resolved = false;
  orderIds = [];
  errorIds = [];
  quarantineCount = 0;
  errorsHaveReasons = true;
  cycleErrors = 0;
};

const isDisabled = (id: Id): boolean => {
  if (id === 'a') return disabledA;
  if (id === 'b') return disabledB;
  if (id === 'c') return disabledC;
  return false;
};

const fixtureIds = (s: Scenario): Id[] => {
  const seen: Id[] = [];
  for (const p of fixtureFor(s)) {
    const id = p.manifest.id as Id;
    if (!seen.includes(id)) seen.push(id);
  }
  return seen;
};

const uniquePlugins = (s: Scenario): DiscoveredPlugin[] => {
  const seen: Id[] = [];
  const out: DiscoveredPlugin[] = [];
  for (const p of fixtureFor(s)) {
    const id = p.manifest.id as Id;
    if (seen.includes(id)) continue;
    seen.push(id);
    out.push(p);
  }
  return out;
};

const sameIds = (a: readonly Id[], b: readonly Id[]): boolean => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
};

const sameIdSet = (a: readonly Id[], b: readonly Id[]): boolean => {
  if (a.length !== b.length) return false;
  for (const id of a) {
    if (!b.includes(id)) return false;
  }
  return true;
};

export const chooseScenario = (next: Scenario) => {
  scenario = next;
  reset();
};

export const toggleDisabled = (id: Id) => {
  if (id === 'a') disabledA = !disabledA;
  else if (id === 'b') disabledB = !disabledB;
  else if (id === 'c') disabledC = !disabledC;
  reset();
};

export const setOverride = (id: Id, value: 0 | 1 | 2 | 3) => {
  if (id === 'a') overrideA = value;
  else if (id === 'b') overrideB = value;
  reset();
};

export const resolve = () => {
  let quarantined = 0;
  const overrides = new Map<string, number>();
  if (overrideA > 0) overrides.set('a', overrideA);
  if (overrideB > 0) overrides.set('b', overrideB);
  const disabled = new Set<string>();
  if (disabledA) disabled.add('a');
  if (disabledB) disabled.add('b');
  if (disabledC) disabled.add('c');
  const result = resolvePluginOrder(fixtureFor(scenario), {
    ...(overrides.size > 0 ? { priorityOverrides: overrides } : {}),
    ...(disabled.size > 0 ? { disabledIds: disabled } : {}),
    onQuarantine: () => {
      quarantined += 1;
    },
  });
  orderIds = result.order.map((p) => p.id as Id);
  errorIds = result.errors.map((p) => p.id as Id);
  quarantineCount = quarantined as 0 | 1 | 2 | 3 | 4;
  errorsHaveReasons = result.errors.every((p) => p.error !== undefined && p.error.length > 0);
  cycleErrors = result.errors.filter((p) => p.cycle !== undefined).length as 0 | 1 | 2 | 3 | 4;
  resolved = true;
};

export const resultUniqueAndDisjoint = () => {
  if (!resolved) return true;
  const seenOrder: Id[] = [];
  for (const id of orderIds) {
    if (seenOrder.includes(id)) return false;
    seenOrder.push(id);
  }
  const seenError: Id[] = [];
  for (const id of errorIds) {
    if (seenError.includes(id) || orderIds.includes(id)) return false;
    seenError.push(id);
  }
  return true;
};

export const resultCoversGraph = () => {
  if (!resolved) return true;
  for (const id of fixtureIds(scenario)) {
    const inOrder = orderIds.includes(id);
    const inError = errorIds.includes(id);
    if (isDisabled(id)) {
      if (inOrder) return false;
    } else if (inOrder === inError) {
      return false;
    }
  }
  return true;
};

export const orderRespectsEdges = () => {
  if (!resolved) return true;
  const nodes = uniquePlugins(scenario);
  const ids = fixtureIds(scenario);
  for (const node of nodes) {
    const id = node.manifest.id as Id;
    const at = orderIds.indexOf(id);
    if (at < 0) continue;
    for (const req of node.manifest.requires ?? []) {
      if (!ids.includes(req as Id)) return false;
      if (errorIds.includes(req as Id)) return false;
      if (!isDisabled(req as Id)) {
        const depAt = orderIds.indexOf(req as Id);
        if (depAt < 0 || depAt >= at) return false;
      }
    }
    for (const dep of node.manifest.after ?? []) {
      const depId = dep as Id;
      if (!ids.includes(depId) || errorIds.includes(depId) || isDisabled(depId)) continue;
      const depAt = orderIds.indexOf(depId);
      if (depAt >= 0 && depAt >= at) return false;
    }
    for (const target of node.manifest.before ?? []) {
      const targetId = target as Id;
      if (!ids.includes(targetId) || errorIds.includes(targetId) || isDisabled(targetId)) continue;
      const targetAt = orderIds.indexOf(targetId);
      if (targetAt >= 0 && targetAt <= at) return false;
    }
  }
  return true;
};

export const quarantineMatchesErrors = () => !resolved || quarantineCount === errorIds.length;

export const errorsCarryReasons = () => !resolved || errorsHaveReasons;

export const cycleErrorsMatchScenario = () => {
  if (!resolved) return true;
  if (scenario === 'cycle') return cycleErrors === errorIds.length && errorIds.length === 3;
  return cycleErrors === 0;
};

const sharedLayerRankHolds =
  LAYER_RANK === PLUGIN_LAYER_RANK &&
  pluginLayerRank('kernel') === PLUGIN_LAYER_RANK.kernel &&
  pluginLayerRank('builtin') === PLUGIN_LAYER_RANK.builtin &&
  pluginLayerRank('harness') === PLUGIN_LAYER_RANK.harness &&
  pluginLayerRank('user') === PLUGIN_LAYER_RANK.user &&
  pluginLayerRank('override') === PLUGIN_LAYER_RANK.override;

export const scenarioExpectations = () => {
  if (!sharedLayerRankHolds) return false;
  if (!resolved) return true;
  const defaults = !disabledA && !disabledB && !disabledC && overrideA === 0 && overrideB === 0;
  if (defaults) {
    if (scenario === 'chain') {
      return sameIds(orderIds, ['a', 'b', 'c']) && errorIds.length === 0;
    }
    if (scenario === 'tie') {
      return sameIds(orderIds, ['b', 'c', 'a']) && errorIds.length === 0;
    }
    if (scenario === 'layer_priority') {
      return sameIds(orderIds, ['a', 'b']) && errorIds.length === 0;
    }
    if (scenario === 'dedupe') {
      return sameIds(orderIds, ['a']) && errorIds.length === 0;
    }
    if (scenario === 'missing_dep') {
      return orderIds.length === 0 && sameIdSet(errorIds, ['a', 'b']);
    }
    if (scenario === 'soft_edges') {
      return sameIds(orderIds, ['a', 'b', 'c']) && errorIds.length === 0;
    }
    if (scenario === 'cycle') {
      return orderIds.length === 0 && sameIdSet(errorIds, ['a', 'b', 'c']);
    }
    if (scenario === 'disabled_dep') {
      return sameIds(orderIds, ['a', 'b', 'c']) && errorIds.length === 0;
    }
    if (scenario === 'override') {
      return sameIds(orderIds, ['b', 'a']) && errorIds.length === 0;
    }
    return sameIds(orderIds, ['b', 'a']) && errorIds.length === 0;
  }
  if (
    scenario === 'disabled_dep' &&
    disabledA &&
    !disabledB &&
    !disabledC &&
    overrideA === 0 &&
    overrideB === 0
  ) {
    return sameIds(orderIds, ['b', 'c']) && errorIds.length === 0;
  }
  if (scenario === 'chain' && !disabledA && disabledB && !disabledC && overrideA === 0 && overrideB === 0) {
    return sameIds(orderIds, ['a', 'c']) && errorIds.length === 0;
  }
  if (
    scenario === 'override' &&
    overrideA === 3 &&
    overrideB === 0 &&
    !disabledA &&
    !disabledB &&
    !disabledC
  ) {
    return sameIds(orderIds, ['a', 'b']) && errorIds.length === 0;
  }
  if (
    scenario === 'override' &&
    overrideA === 0 &&
    overrideB === 3 &&
    !disabledA &&
    !disabledB &&
    !disabledC
  ) {
    return sameIds(orderIds, ['b', 'a']) && errorIds.length === 0;
  }
  return true;
};
