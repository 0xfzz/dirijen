import { toError } from '@dirijen/protocol';
import type { ReactNode } from 'react';

export type ComponentOverrideMode = 'wrap' | 'replace' | 'disable';

export interface ComponentOverrideRegistration {
  readonly id: string;
  readonly targetId: string;
  readonly mode: ComponentOverrideMode;
  readonly priority: number;
  readonly pluginId: string;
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

const componentOverrides = new Map<string, ComponentOverrideRegistration[]>();
const slotItems = new Map<string, SlotItem[]>();
const runtimeListeners = new Set<() => void>();
let runtimeVersion = 0;

function emitRuntimeChange(): void {
  runtimeVersion += 1;
  for (const listener of runtimeListeners) {
    listener();
  }
}

export function subscribePluginUiRuntime(listener: () => void): () => void {
  runtimeListeners.add(listener);
  return () => {
    runtimeListeners.delete(listener);
  };
}

export function getPluginUiRuntimeSnapshot(): number {
  return runtimeVersion;
}

export function registerComponentOverride(registration: ComponentOverrideRegistration): () => void {
  const list = componentOverrides.get(registration.targetId) ?? [];
  list.push(registration);
  componentOverrides.set(registration.targetId, list);
  emitRuntimeChange();
  return () => {
    const current = componentOverrides.get(registration.targetId);
    if (!current) return;
    const next = current.filter((entry) => entry !== registration);
    if (next.length === 0) componentOverrides.delete(registration.targetId);
    else componentOverrides.set(registration.targetId, next);
    emitRuntimeChange();
  };
}

export function getComponentOverrides(targetId: string): readonly ComponentOverrideRegistration[] {
  return [...(componentOverrides.get(targetId) ?? [])].sort(
    (a, b) => b.priority - a.priority || a.pluginId.localeCompare(b.pluginId),
  );
}

export function registerSlotItem(item: SlotItem): () => void {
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
}

export type SlotItemErrorReporter = (event: { readonly pluginId: string; readonly error: Error }) => void;

export function getSlotItems(
  slotId: string,
  context: unknown,
  onError?: SlotItemErrorReporter,
): readonly SlotItem[] {
  return [...(slotItems.get(slotId) ?? [])]
    .filter((item) => evaluateWhen(item, context, onError))
    .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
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
