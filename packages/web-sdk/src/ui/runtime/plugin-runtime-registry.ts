import { getDefaultClientRuntime } from '../../client/plugins/legacy-runtime.ts';
import type {
  ComponentOverrideRegistration,
  SlotItem,
  SlotItemErrorReporter,
} from './plugin-runtime-registry-core.ts';

export * from './plugin-runtime-registry-core.ts';

export function subscribePluginUiRuntime(listener: () => void): () => void {
  return getDefaultClientRuntime().ui.subscribe(listener);
}

export function getPluginUiRuntimeSnapshot(): number {
  return getDefaultClientRuntime().ui.getSnapshot();
}

export function registerComponentOverride(registration: ComponentOverrideRegistration): () => void {
  return getDefaultClientRuntime().ui.registerComponentOverride(registration);
}

export function getComponentOverrides(targetId: string): readonly ComponentOverrideRegistration[] {
  return getDefaultClientRuntime().ui.getComponentOverrides(targetId);
}

export function registerSlotItem(item: SlotItem): () => void {
  return getDefaultClientRuntime().ui.registerSlotItem(item);
}

export function getSlotItems(
  slotId: string,
  context: unknown,
  onError?: SlotItemErrorReporter,
): readonly SlotItem[] {
  return getDefaultClientRuntime().ui.getSlotItems(slotId, context, onError);
}
