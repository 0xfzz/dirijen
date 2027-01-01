/**
 * Renders the overrides registered for one target: disable, replace, then the
 * wrapper chain. Shared by `<Overridable>` and `defineSurface`.
 */
import { createContext, createElement, type ReactNode, useContext } from 'react';
import { renderWithPluginSdk } from '../../client/plugins/react-context.ts';
import { PluginErrorBoundary } from './plugin-error-boundary.tsx';
import type { ComponentOverrideRegistration } from './plugin-runtime-registry-core.ts';

type NodeProps = Record<string, unknown>;
type Render = (props: NodeProps) => ReactNode;

const NextContext = createContext<Render | null>(null);

/**
 * The one `Original` component handed to plugins. Its identity never changes, so
 * the host subtree is not remounted when a parent re-renders.
 */
function OriginalProxy(props: NodeProps): ReactNode {
  const renderNext = useContext(NextContext);
  return renderNext !== null ? renderNext(props) : null;
}

/** Props given to `<Original>` are merged over the current ones, so `<Original />` keeps them all. */
function mergeProps(current: NodeProps, next: NodeProps): NodeProps {
  const { Original: _original, ...edits } = next;
  return { ...current, ...edits };
}

/** Stable component around the host render callback so inline arrows keep one element type. */
function HostLeaf({
  render,
  nodeProps,
}: {
  readonly render: Render;
  readonly nodeProps: NodeProps;
}): ReactNode {
  return render(nodeProps);
}

interface ChainProps {
  readonly wrappers: readonly ComponentOverrideRegistration[];
  readonly index: number;
  readonly replacer: ComponentOverrideRegistration | undefined;
  readonly render: Render;
  readonly nodeProps: NodeProps;
}

function provideNext(renderNext: Render, child: ReactNode): ReactNode {
  return createElement(NextContext.Provider, { value: renderNext }, child);
}

function ReplacedLeaf({ replacer, render, nodeProps }: ChainProps): ReactNode {
  if (replacer?.component === undefined) return createElement(HostLeaf, { render, nodeProps });
  const renderHost: Render = (next) =>
    createElement(HostLeaf, { render, nodeProps: mergeProps(nodeProps, next) });
  return createElement(
    PluginErrorBoundary,
    { pluginId: replacer.pluginId, resetKey: `${replacer.pluginId}:${String(nodeProps['id'] ?? '')}` },
    renderWithPluginSdk(
      replacer.sdk,
      provideNext(renderHost, createElement(replacer.component, { ...nodeProps, Original: OriginalProxy })),
    ),
  );
}

function ChainNode(chain: ChainProps): ReactNode {
  const entry = chain.wrappers[chain.index];
  if (entry?.wrapper === undefined) return createElement(ReplacedLeaf, chain);

  const renderNext: Render = (next) =>
    createElement(ChainNode, {
      ...chain,
      index: chain.index + 1,
      nodeProps: mergeProps(chain.nodeProps, next),
    });

  return createElement(
    PluginErrorBoundary,
    { pluginId: entry.pluginId, resetKey: `${entry.pluginId}:${entry.id}` },
    renderWithPluginSdk(
      entry.sdk,
      provideNext(renderNext, createElement(entry.wrapper, { ...chain.nodeProps, Original: OriginalProxy })),
    ),
  );
}

/** `null` when any registration disables the target. */
export function renderOverrides(
  registrations: readonly ComponentOverrideRegistration[],
  render: Render,
  nodeProps: NodeProps,
): ReactNode {
  if (registrations.some((entry) => entry.mode === 'disable')) return null;
  return createElement(ChainNode, {
    wrappers: registrations.filter((entry) => entry.mode === 'wrap' && entry.wrapper !== undefined),
    index: 0,
    replacer: registrations.find((entry) => entry.mode === 'replace' && entry.component !== undefined),
    render,
    nodeProps,
  });
}
