import {
  createContext,
  createElement,
  Fragment,
  type ReactNode,
  useContext,
  useSyncExternalStore,
} from 'react';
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
import { PluginErrorBoundary } from './plugin-error-boundary.tsx';
import type { ComponentOverrideRegistration, SlotItem } from './plugin-runtime-registry.ts';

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

const OverridableNextContext = createContext<((props: Record<string, unknown>) => ReactNode) | null>(null);

function OriginalProxy(props: Record<string, unknown>): ReactNode {
  const renderNext = useContext(OverridableNextContext);
  return renderNext !== null ? renderNext(props) : null;
}

/**
 * Stable top-level component invoking host `fallback(props)` as a render
 * callback so inline `fallback={() => <JSX />}` arrows never change React
 * element identity across parent re-renders.
 */
function OverridableFallbackHost({
  render,
  nodeProps,
}: {
  readonly render: (props: Record<string, unknown>) => ReactNode;
  readonly nodeProps: Record<string, unknown>;
}): ReactNode {
  return render(nodeProps);
}

function OverridableLeaf({
  baseComponent,
  basePluginId,
  baseSdk,
  fallback,
  nodeProps,
}: {
  readonly baseComponent: (props: Record<string, unknown>) => ReactNode;
  readonly basePluginId?: string | undefined;
  readonly baseSdk?: unknown;
  readonly fallback: (props: Record<string, unknown>) => ReactNode;
  readonly nodeProps: Record<string, unknown>;
}): ReactNode {
  if (basePluginId === undefined) {
    return createElement(OverridableFallbackHost, { render: fallback, nodeProps });
  }
  return createElement(
    PluginErrorBoundary,
    { pluginId: basePluginId, resetKey: `${basePluginId}:${String(nodeProps['id'] ?? '')}` },
    renderWithPluginSdk(baseSdk, createElement(baseComponent, { ...nodeProps, Original: fallback })),
  );
}

function OverridableChainNode({
  wrappers,
  index,
  baseComponent,
  basePluginId,
  baseSdk,
  fallback,
  nodeProps,
}: {
  readonly wrappers: readonly ComponentOverrideRegistration[];
  readonly index: number;
  readonly baseComponent: (props: Record<string, unknown>) => ReactNode;
  readonly basePluginId?: string | undefined;
  readonly baseSdk?: unknown;
  readonly fallback: (props: Record<string, unknown>) => ReactNode;
  readonly nodeProps: Record<string, unknown>;
}): ReactNode {
  const entry = wrappers[index];
  if (entry?.wrapper === undefined) {
    return createElement(OverridableLeaf, { baseComponent, basePluginId, baseSdk, fallback, nodeProps });
  }

  const renderNext = (nextProps: Record<string, unknown>): ReactNode =>
    createElement(OverridableChainNode, {
      wrappers,
      index: index + 1,
      baseComponent,
      basePluginId,
      baseSdk,
      fallback,
      nodeProps: nextProps,
    });

  return createElement(
    PluginErrorBoundary,
    { pluginId: entry.pluginId, resetKey: `${entry.pluginId}:${entry.id}` },
    renderWithPluginSdk(
      entry.sdk,
      createElement(
        OverridableNextContext.Provider,
        { value: renderNext },
        createElement(entry.wrapper, { ...nodeProps, Original: OriginalProxy }),
      ),
    ),
  );
}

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
  fallback: Fallback,
  props = {},
  children,
}: {
  readonly id: string;
  readonly fallback: (props: Record<string, unknown>) => ReactNode;
  readonly props?: Record<string, unknown>;
  readonly children?: ReactNode;
}) {
  const runtime = useClientRuntime();
  useSyncExternalStore(runtime.ui.subscribe, runtime.ui.getSnapshot, runtime.ui.getSnapshot);

  const registrations = runtime.ui.getComponentOverrides(id);
  const disabled = registrations.some((entry) => entry.mode === 'disable');
  if (disabled) return null;

  const replacer = registrations.find((entry) => entry.mode === 'replace' && entry.component !== undefined);
  const wrappers = registrations.filter((entry) => entry.mode === 'wrap' && entry.wrapper !== undefined);
  const baseProps = children !== undefined ? { ...props, children } : { ...props };

  const baseComponent = replacer?.component ?? Fallback;
  const basePluginId = replacer?.component !== undefined ? replacer.pluginId : undefined;
  const baseSdk = replacer?.component !== undefined ? replacer.sdk : undefined;

  const node =
    wrappers.length > 0
      ? createElement(OverridableChainNode, {
          wrappers,
          index: 0,
          baseComponent,
          basePluginId,
          baseSdk,
          fallback: Fallback,
          nodeProps: baseProps,
        })
      : createElement(OverridableLeaf, {
          baseComponent,
          basePluginId,
          baseSdk,
          fallback: Fallback,
          nodeProps: baseProps,
        });

  return createElement('div', { 'data-overridable-target': id, className: 'contents' }, node);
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
