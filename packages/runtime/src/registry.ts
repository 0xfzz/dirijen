/**
 * The adapter registry — Strategy + Registry, no `if` chains (ch. 7 §8.2).
 *
 * Pure lookup. **Loading** manifests from disk happens in `adapters/`, because
 * `core/` must not import `adapters/` (ch. 7 §8.8) — that is what keeps "no
 * vendor logic in core" mechanically true rather than aspirational.
 */
import type { AdapterInfo, AgentAdapter, ProbeResult } from '@dirijen/protocol';
import { AdapterNotFoundError, CONTRACT_VERSION, ContractMismatchError } from '@dirijen/protocol';

export interface Registry {
  register(adapter: AgentAdapter, source?: AdapterInfo['source']): void;
  /** Remove an adapter so a later turn fails with `ADAPTER_NOT_FOUND`. */
  unregister(id: string): boolean;
  get(id: string): AgentAdapter;
  has(id: string): boolean;
  list(): AgentAdapter[];
  ids(): string[];
  infos(): AdapterInfo[];
  /** Where an adapter came from, for `adapters.list()`. */
  sourceOf(id: string): AdapterInfo['source'];
}

export function createRegistry(): Registry {
  const adapters = new Map<string, AgentAdapter>();
  const sources = new Map<string, AdapterInfo['source']>();

  const registry: Registry = {
    register(adapter, source = 'user') {
      // Unknown contract majors are refused rather than guessed (ch. 8 §8.11).
      if (adapter.contract !== CONTRACT_VERSION) {
        throw new ContractMismatchError(adapter.contract, CONTRACT_VERSION);
      }
      if (!adapter.id) throw new ContractMismatchError(adapter.contract, CONTRACT_VERSION);
      adapters.set(adapter.id, adapter);
      sources.set(adapter.id, source);
    },
    unregister(id) {
      sources.delete(id);
      return adapters.delete(id);
    },
    get(id) {
      const adapter = adapters.get(id);
      if (!adapter) throw new AdapterNotFoundError(id, [...adapters.keys()].sort());
      return adapter;
    },
    has: (id) => adapters.has(id),
    list: () => [...adapters.values()].sort((a, b) => a.id.localeCompare(b.id)),
    ids: () => [...adapters.keys()].sort(),
    sourceOf: (id) => sources.get(id) ?? 'user',
    infos() {
      return registry.list().map((adapter) => toAdapterInfo(adapter, registry.sourceOf(adapter.id)));
    },
  };

  return registry;
}

/**
 * The public view of one adapter — `AdapterInfo`.
 *
 * ONE definition, called by both `adapters.list()` (unprobed) and
 * `adapters.get()` (probed), which is the point: the two views cannot drift. They
 * were two hand-written object literals before, and the copy-paste is exactly how
 * `permissions` went missing from both while `permissionModes()` sat unused on the
 * adapter interface.
 */
export function toAdapterInfo(
  adapter: AgentAdapter,
  source: AdapterInfo['source'],
  probe: ProbeResult | null = null,
): AdapterInfo {
  return {
    id: adapter.id,
    name: adapter.name,
    ...(adapter.description !== undefined ? { description: adapter.description } : {}),
    tier: adapter.tier,
    ...(adapter.homepage !== undefined ? { homepage: adapter.homepage } : {}),
    capabilities: adapter.capabilities,
    auth: adapter.auth,
    attention: adapter.attention,
    ...(adapter.usageProfile !== undefined ? { usageProfile: adapter.usageProfile } : {}),
    ...(adapter.onNoAnswer !== undefined ? { onNoAnswer: adapter.onNoAnswer } : {}),
    probe,
    source,
    models: {
      selectable: adapter.capabilities.selectModel !== false,
      listable: typeof adapter.models === 'function',
    },
    quota: { reportable: typeof adapter.quota === 'function' },
    permissions: { modes: adapter.permissionModes?.() ?? [] },
    effort: { levels: adapter.effortLevels?.() ?? [] },
    session: {
      longLived: typeof adapter.openSession === 'function',
      importable: typeof adapter.listNativeSessions === 'function',
      history: typeof adapter.readNativeHistory === 'function',
    },
  };
}
