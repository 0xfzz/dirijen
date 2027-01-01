import { toError } from '@dirijen/protocol';
import type { ReactNode } from 'react';
import { isProtectedSurface } from '../../contracts/surfaces.ts';
import type { PluginLayer } from '../../plugins/manifest.ts';
import { pluginLayerRank } from '../../shared/extension-registry.ts';
import { createObservableStore } from '../../shared/observable-store.ts';

export type ComponentOverrideMode = 'wrap' | 'replace' | 'disable';

export interface ComponentOverrideRegistration {
  readonly id: string;
  readonly targetId: string;
  readonly mode: ComponentOverrideMode;
  readonly priority: number;
  readonly pluginId: string;
  /** Precedence tier; higher layers win equal-priority overrides. */
  readonly layer?: PluginLayer | undefined;
  /** Ambient SDK handle automatically injected by `<Overridable>`. */
  readonly sdk?: unknown;
  readonly component?: (props: Record<string, unknown>) => ReactNode;
  readonly wrapper?: (
    props: { Original: (props: Record<string, unknown>) => ReactNode } & Record<string, unknown>,
  ) => ReactNode;
}

export interface SlotItem {
  readonly id: string;
  readonly slotId: string;
  readonly order: number;
  readonly pluginId: string;
  /** Ambient SDK handle automatically injected by `<Slot>`. */
  readonly sdk?: unknown;
  readonly when?: (context: unknown) => boolean;
  readonly render: (context: unknown) => ReactNode;
}

export type SlotItemErrorReporter = (event: { readonly pluginId: string; readonly error: Error }) => void;

export interface PluginUiRegistry {
  subscribe(listener: () => void): () => void;
  getSnapshot(): number;
  registerComponentOverride(registration: ComponentOverrideRegistration): () => void;
  getComponentOverrides(targetId: string): readonly ComponentOverrideRegistration[];
  /** Changes only when this target's overrides change. */
  versionOf(targetId: string): number;
  registerSlotItem(item: SlotItem): () => void;
  getSlotItems(slotId: string, context: unknown, onError?: SlotItemErrorReporter): readonly SlotItem[];
  dispose(): void;
}

/**
 * A `when` predicate is plugin code evaluated while the host renders, before any
 * per-item error boundary exists. A throw must disable only that plugin's item,
 * never escape into the host's render and blank the whole screen.
 */
function evaluateWhen(item: SlotItem, context: unknown, onError?: SlotItemErrorReporter): boolean {
  if (item.when === undefined) return true;
  try {
    return item.when(context);
  } catch (error) {
    onError?.({ pluginId: item.pluginId, error: toError(error) });
    return false;
  }
}

export function createPluginUiRegistry(): PluginUiRegistry {
  const componentOverrides = new Map<string, ComponentOverrideRegistration[]>();
  const slotItems = new Map<string, SlotItem[]>();
  const targetVersions = new Map<string, number>();
  let versionStore = createObservableStore(0, { dedupe: true });

  const emitRuntimeChange = (): void => {
    versionStore.update((current) => current + 1);
  };

  const emitTargetChange = (targetId: string): void => {
    targetVersions.set(targetId, (targetVersions.get(targetId) ?? 0) + 1);
    emitRuntimeChange();
  };

  return {
    subscribe(listener) {
      return versionStore.subscribe(listener);
    },
    getSnapshot: () => versionStore.getSnapshot(),
    registerComponentOverride(registration) {
      if (isProtectedSurface(registration.targetId)) return () => undefined;
      const list = componentOverrides.get(registration.targetId) ?? [];
      list.push(registration);
      componentOverrides.set(registration.targetId, list);
      emitTargetChange(registration.targetId);
      return () => {
        const current = componentOverrides.get(registration.targetId);
        if (!current) return;
        const next = current.filter((entry) => entry !== registration);
        if (next.length === 0) componentOverrides.delete(registration.targetId);
        else componentOverrides.set(registration.targetId, next);
        emitTargetChange(registration.targetId);
      };
    },
    versionOf: (targetId) => targetVersions.get(targetId) ?? 0,
    getComponentOverrides(targetId) {
      return [...(componentOverrides.get(targetId) ?? [])].sort(
        (a, b) =>
          b.priority - a.priority ||
          pluginLayerRank(b.layer ?? 'user') - pluginLayerRank(a.layer ?? 'user') ||
          a.pluginId.localeCompare(b.pluginId),
      );
    },
    registerSlotItem(item) {
      const list = slotItems.get(item.slotId) ?? [];
      list.push(item);
      slotItems.set(item.slotId, list);
      emitRuntimeChange();
      return () => {
        const current = slotItems.get(item.slotId);
        if (!current) return;
        const next = current.filter((entry) => entry !== item);
        if (next.length === 0) slotItems.delete(item.slotId);
        else slotItems.set(item.slotId, next);
        emitRuntimeChange();
      };
    },
    getSlotItems(slotId, context, onError) {
      return [...(slotItems.get(slotId) ?? [])]
        .filter((item) => evaluateWhen(item, context, onError))
        .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
    },
    dispose() {
      componentOverrides.clear();
      targetVersions.clear();
      slotItems.clear();
      const nextVersion = versionStore.getSnapshot() + 1;
      versionStore.dispose();
      versionStore = createObservableStore(nextVersion, { dedupe: true });
    },
  };
}
