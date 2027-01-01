import { createElement, Fragment, type ReactNode, useSyncExternalStore } from 'react';
import {
  ClientRuntimeProvider,
  PluginProvider,
  renderWithPluginSdk,
  ScopeProvider,
  useClientRuntime,
  useExtensionContributions,
  useHostStore,
  useOptionalClientRuntime,
  useOptionalPluginSdk,
  usePluginContext,
  usePluginSdk,
  usePluginSettings,
  usePluginStorage,
  useProvideScopedCapability,
  useScope,
  useScopedCapability,
} from '../../client/plugins/react-context.ts';
import { renderOverrides } from './override-chain.ts';
import { PluginErrorBoundary } from './plugin-error-boundary.tsx';
import type { SlotItem } from './plugin-runtime-registry.ts';
import { useTargetOverrides } from './use-target-overrides.ts';

export * from './plugin-runtime-registry.ts';
export {
  ClientRuntimeProvider,
  PluginProvider,
  renderWithPluginSdk,
  ScopeProvider,
  useClientRuntime,
  useExtensionContributions,
  useHostStore,
  useOptionalClientRuntime,
  useOptionalPluginSdk,
  usePluginContext,
  usePluginSdk,
  usePluginSettings,
  usePluginStorage,
  useProvideScopedCapability,
  useScope,
  useScopedCapability,
};

function SlotItemRunner({
  item,
  context,
}: {
  readonly item: SlotItem;
  readonly context: unknown;
}): ReactNode {
  return renderWithPluginSdk(item.sdk, item.render(context));
}

export function Overridable({
  id,
  fallback,
  props = {},
  children,
}: {
  readonly id: string;
  readonly fallback: (props: Record<string, unknown>) => ReactNode;
  readonly props?: Record<string, unknown>;
  readonly children?: ReactNode;
}) {
  const overrides = useTargetOverrides(id);
  const baseProps = children !== undefined ? { ...props, children } : { ...props };
  const node = renderOverrides(overrides, fallback, baseProps);
  return node === null
    ? null
    : createElement('div', { 'data-overridable-target': id, className: 'contents' }, node);
}

export function Slot({
  id,
  context,
  className,
  alwaysRender = false,
  fallback,
}: {
  readonly id: string;
  readonly context?: unknown;
  readonly className?: string;
  readonly alwaysRender?: boolean;
  readonly fallback?: ReactNode | ((context: unknown) => ReactNode) | undefined;
}) {
  const runtime = useClientRuntime();
  useSyncExternalStore(runtime.ui.subscribe, runtime.ui.getSnapshot, runtime.ui.getSnapshot);

  const items = runtime.ui.getSlotItems(id, context, (event) => {
    runtime.errors.report(event);
  });
  if (items.length === 0 && !alwaysRender && fallback === undefined) return null;
  if (items.length === 0) {
    const fallbackNode =
      typeof fallback === 'function' ? (fallback as (context: unknown) => ReactNode)(context) : fallback;
    return createElement('div', { 'data-slot-target': id, className }, fallbackNode);
  }

  return createElement(
    'div',
    { 'data-slot-target': id, className },
    items.map((item) =>
      createElement(
        Fragment,
        { key: item.id },
        createElement(
          PluginErrorBoundary,
          { pluginId: item.pluginId, resetKey: `${item.pluginId}:${item.id}` },
          createElement(SlotItemRunner, { item, context }),
        ),
      ),
    ),
  );
}
