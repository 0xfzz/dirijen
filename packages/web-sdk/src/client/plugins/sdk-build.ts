import type { StreamItem } from '../../contracts/api.ts';
import type { DisplayAdapter } from '../../display/registry.ts';
import type { PluginLayer } from '../../plugins/manifest.ts';
import type { ClientRuntime } from './runtime.ts';
import type { SdkGate } from './sdk-capability-matrix.ts';
import type { ClientPluginSdk } from './sdk-types.ts';

/** Shared construction context passed to each SDK namespace factory. */
export interface SdkFactoryContext {
  readonly runtime: ClientRuntime;
  readonly displayAdapter: DisplayAdapter;
  readonly pluginId: string;
  readonly layer: PluginLayer;
  readonly gate: SdkGate;
  readonly track: (dispose: () => void) => () => void;
  readonly getSdk: () => ClientPluginSdk;
  readonly resolvedClient: PluginClientSource | undefined;
  readonly eventsHub:
    | { readonly subscribe: (listener: (item: StreamItem) => void) => () => void }
    | undefined;
}

export interface PluginClientSource {
  readonly call?: unknown;
  readonly openSseStream?: unknown;
  readonly openBinaryStream?: unknown;
  readonly saveSettings?: unknown;
  readonly kvGet?: unknown;
  readonly kvSet?: unknown;
  readonly kvDelete?: unknown;
}

export function createTrackedDisposers(): {
  track: (dispose: () => void) => () => void;
  disposeAll: () => void;
  size: () => number;
} {
  const disposers = new Set<() => void>();
  const track = (dispose: () => void): (() => void) => {
    disposers.add(dispose);
    return () => {
      if (disposers.delete(dispose)) dispose();
    };
  };
  return {
    track,
    disposeAll() {
      for (const dispose of [...disposers].reverse()) {
        try {
          dispose();
        } catch {
          // Best-effort plugin cleanup.
        }
      }
      disposers.clear();
    },
    size: () => disposers.size,
  };
}
