import { useSyncExternalStore } from 'react';
import { useOptionalClientRuntime } from '../../client/plugins/react-context.ts';
import type { ComponentOverrideRegistration } from './plugin-runtime-registry-core.ts';

const NONE: readonly ComponentOverrideRegistration[] = [];
const noSubscription = () => () => undefined;

/**
 * Overrides registered for one target. Re-renders only when that target changes,
 * so one registration does not repaint every surface on screen.
 */
export function useTargetOverrides(targetId: string): readonly ComponentOverrideRegistration[] {
  const ui = useOptionalClientRuntime()?.ui;
  const version = () => ui?.versionOf(targetId) ?? 0;
  useSyncExternalStore(ui?.subscribe ?? noSubscription, version, version);
  return ui?.getComponentOverrides(targetId) ?? NONE;
}
