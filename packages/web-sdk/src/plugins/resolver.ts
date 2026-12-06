/**
 * Deterministic plugin load-order resolver (PRD §7.2).
 *
 * Pure data in, pure data out: discovery hands over `DiscoveredPlugin`s, and
 * this module returns a total order plus an explicit quarantine list. **No plugin
 * code is executed here** — resolution happens before any `onLoad`, so a hostile
 * or broken manifest can never run while the graph is being built.
 *
 * Ordering is reproducible on every machine:
 *   1. layer rank tiers (`kernel` < `builtin` < `harness` < `user` < `override`),
 *   2. a Kahn topological sort over `requires` (hard) / `after` and `before` (soft),
 *   3. a stable tie-break of `(layerRank, -priority, id)`.
 *
 * Failure is contained, never fatal: a missing hard dependency quarantines only
 * the dependent (transitively), and a cycle marks exactly the nodes that cannot
 * be ordered `error` while the rest of the graph still boots.
 */

import {
  type DirijenPluginManifest,
  type DiscoveredPlugin,
  PLUGIN_SOURCE_RANK,
  type PluginLayer,
} from './manifest.ts';

/** Tier for each layer, lowest boots first. */
const LAYER_RANK: Readonly<Record<PluginLayer, number>> = {
  kernel: 0,
  builtin: 1,
  harness: 2,
  user: 3,
  override: 4,
};

export type ResolvedPluginStatus = 'ok' | 'error';

export interface ResolvedPlugin {
  readonly id: string;
  readonly layer: PluginLayer;
  readonly layerRank: number;
  /** Effective priority: the DB/CLI override when set, else the manifest's. */
  readonly priority: number;
  readonly manifest: DirijenPluginManifest;
  readonly root: string;
  readonly source: DiscoveredPlugin['source'];
  readonly status: ResolvedPluginStatus;
  /** Human-readable quarantine reason, present iff `status === 'error'`. */
  readonly error?: string;
  /** Cycle path (`a -> b -> a`) when this node is part of one. */
  readonly cycle?: string;
}

export interface PluginResolution {
  /** Bootable plugins in load order; `order[i]` is load index `i`. */
  readonly order: readonly ResolvedPlugin[];
  /** Quarantined plugins (missing dependency or cycle). */
  readonly errors: readonly ResolvedPlugin[];
}

export interface ResolveOptions {
  /** Per-plugin priority overrides persisted by the kernel (`plugin.priority_override`). */
  readonly priorityOverrides?: ReadonlyMap<string, number>;
  /** Plugins disabled in SQLite: excluded from `order`, not from the graph. */
  readonly disabledIds?: ReadonlySet<string>;
  /** Reports each quarantine decision so the kernel can log it. */
  readonly onQuarantine?: (plugin: ResolvedPlugin, reason: string) => void;
}

const EMPTY = new Set<string>();

/**
 * Rank a discovery by `(source, layer, -priority, id)`. Lower wins: a host
 * source beats a user source, a trusted tier beats an untrusted one, and higher
 * declared priority breaks the remaining tie. This makes dedupe independent of
 * the caller's ordering.
 */
function discoveryRank(a: DiscoveredPlugin, b: DiscoveredPlugin): number {
  return (
    PLUGIN_SOURCE_RANK[a.source] - PLUGIN_SOURCE_RANK[b.source] ||
    LAYER_RANK[a.layer] - LAYER_RANK[b.layer] ||
    (b.manifest.priority ?? 0) - (a.manifest.priority ?? 0) ||
    (a.manifest.id < b.manifest.id ? -1 : a.manifest.id > b.manifest.id ? 1 : 0)
  );
}

/** Keep the highest-precedence discovery when two sources declare the same id. */
function dedupeById(plugins: readonly DiscoveredPlugin[]): DiscoveredPlugin[] {
  const byId = new Map<string, DiscoveredPlugin>();
  for (const plugin of plugins) {
    const existing = byId.get(plugin.manifest.id);
    if (existing === undefined || discoveryRank(plugin, existing) < 0) {
      byId.set(plugin.manifest.id, plugin);
    }
  }
  return [...byId.values()];
}

function effectivePriority(
  manifest: DirijenPluginManifest,
  overrides: ResolveOptions['priorityOverrides'],
): number {
  const override = overrides?.get(manifest.id);
  return override ?? manifest.priority ?? 0;
}

/** `(layerRank asc, priority desc, id asc)` — the deterministic ready-queue order. */
function compareReady(a: ResolvedPlugin, b: ResolvedPlugin): number {
  return a.layerRank - b.layerRank || b.priority - a.priority || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/** Follow one cycle in the residual graph and return `a -> b -> a`. */
function findCyclePath(nodes: readonly string[], outgoing: ReadonlyMap<string, readonly string[]>): string {
  const inResidual = new Set(nodes);
  const seen = new Set<string>();
  for (const start of nodes) {
    if (seen.has(start)) continue;
    const path: string[] = [];
    const onPath = new Map<string, number>();
    let current: string | undefined = start;
    while (current !== undefined && inResidual.has(current)) {
      if (onPath.has(current)) {
        const from = onPath.get(current) ?? 0;
        return [...path.slice(from), current].join(' -> ');
      }
      seen.add(current);
      onPath.set(current, path.length);
      path.push(current);
      current = (outgoing.get(current) ?? []).find((next) => inResidual.has(next));
    }
  }
  return nodes.join(' -> ');
}

/**
 * Resolve `requires` / `after` / `before` into a boot order.
 *
 * Edges always point from prerequisite to dependent, so Kahn's algorithm emits
 * dependencies first. `requires` on an absent plugin is a hard failure for the
 * dependent; `after`/`before` naming an absent plugin is a silent no-op.
 */
export function resolvePluginOrder(
  discovered: readonly DiscoveredPlugin[],
  options: ResolveOptions = {},
): PluginResolution {
  const unique = dedupeById(discovered);
  const byId = new Map(unique.map((plugin) => [plugin.manifest.id, plugin]));
  const disabled = options.disabledIds ?? EMPTY;

  const priorityOverrides = options.priorityOverrides;
  const resolved = new Map<string, ResolvedPlugin>();
  for (const plugin of unique) {
    const layer = plugin.layer;
    resolved.set(plugin.manifest.id, {
      id: plugin.manifest.id,
      layer,
      layerRank: LAYER_RANK[layer],
      priority: effectivePriority(plugin.manifest, priorityOverrides),
      manifest: plugin.manifest,
      root: plugin.root,
      source: plugin.source,
      status: 'ok',
    });
  }

  const quarantine = (id: string, reason: string): void => {
    const node = resolved.get(id);
    if (!node || node.status === 'error') return;
    const errored: ResolvedPlugin = { ...node, status: 'error', error: reason };
    resolved.set(id, errored);
    options.onQuarantine?.(errored, reason);
  };

  // --- hard dependency validation (transitive: a dependent of a quarantined
  // plugin is itself unsatisfiable). ---
  let changed = true;
  while (changed) {
    changed = false;
    for (const plugin of unique) {
      const id = plugin.manifest.id;
      const current = resolved.get(id);
      if (!current || current.status === 'error') continue;
      for (const dep of plugin.manifest.requires ?? []) {
        const depNode = resolved.get(dep);
        if (!depNode) {
          quarantine(id, `missing required plugin '${dep}'`);
          changed = true;
          break;
        }
        if (depNode.status === 'error') {
          quarantine(id, `required plugin '${dep}' is unavailable`);
          changed = true;
          break;
        }
      }
    }
  }

  // --- build the DAG over survivors, excluding disabled nodes from order but
  // keeping them as satisfiable dependency targets. ---
  const ids = unique.map((plugin) => plugin.manifest.id).filter((id) => resolved.get(id)?.status === 'ok');
  const indegree = new Map<string, number>(ids.map((id) => [id, 0]));
  const outgoing = new Map<string, string[]>(ids.map((id) => [id, []]));
  const edgeSet = new Set<string>();

  const addEdge = (from: string, to: string): void => {
    if (from === to) return;
    const key = `${from}\u0000${to}`;
    if (edgeSet.has(key)) return;
    edgeSet.add(key);
    outgoing.get(from)?.push(to);
    indegree.set(to, (indegree.get(to) ?? 0) + 1);
  };

  for (const plugin of unique) {
    const id = plugin.manifest.id;
    const node = resolved.get(id);
    if (!node || node.status === 'error') continue;
    for (const dep of plugin.manifest.requires ?? []) addEdge(dep, id);
    for (const dep of plugin.manifest.after ?? []) {
      if (byId.has(dep) && resolved.get(dep)?.status === 'ok') addEdge(dep, id);
    }
    for (const target of plugin.manifest.before ?? []) {
      if (byId.has(target) && resolved.get(target)?.status === 'ok') addEdge(id, target);
    }
  }

  // --- Kahn with a deterministically sorted ready set. ---
  const ready: ResolvedPlugin[] = ids
    .filter((id) => (indegree.get(id) ?? 0) === 0)
    .map((id) => resolved.get(id))
    .filter((node): node is ResolvedPlugin => node !== undefined)
    .sort(compareReady);

  const ordered: ResolvedPlugin[] = [];
  const settled = new Set<string>();

  while (ready.length > 0) {
    const node = ready.shift() as ResolvedPlugin;
    if (!disabled.has(node.id)) ordered.push(node);
    settled.add(node.id);
    for (const next of outgoing.get(node.id) ?? []) {
      indegree.set(next, (indegree.get(next) ?? 0) - 1);
      if ((indegree.get(next) ?? 0) === 0) {
        const nextNode = resolved.get(next);
        if (nextNode) {
          // Insert in sorted position so the ready set stays ordered.
          const at = ready.findIndex((candidate) => compareReady(nextNode, candidate) < 0);
          if (at < 0) ready.push(nextNode);
          else ready.splice(at, 0, nextNode);
        }
      }
    }
  }

  // --- anything left is in, or downstream of, a cycle. ---
  const residual = ids.filter((id) => !settled.has(id));

  // Build the residual-only edge view for cycle extraction.
  const residualSet = new Set(residual);
  const residualOutgoing = new Map<string, readonly string[]>();
  for (const id of residual) {
    residualOutgoing.set(
      id,
      (outgoing.get(id) ?? []).filter((next) => residualSet.has(next)),
    );
  }

  // Residual is non-empty only because of at least one cycle; `findCyclePath`
  // walks the whole residual set and returns the first cycle it reaches, which
  // is a stable `a -> b -> a` message for every node left unordered (nodes
  // downstream of the cycle are reported against the same cycle).
  if (residual.length > 0) {
    const cycle = findCyclePath(residual, residualOutgoing);
    for (const id of residual) {
      const node = resolved.get(id);
      if (!node) continue;
      const errored: ResolvedPlugin = {
        ...node,
        status: 'error',
        error: `dependency cycle detected: ${cycle}`,
        cycle,
      };
      resolved.set(id, errored);
      options.onQuarantine?.(errored, errored.error ?? '');
    }
  }

  const errors = [...resolved.values()].filter((node) => node.status === 'error');
  return { order: ordered, errors };
}
