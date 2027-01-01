/**
 * A component whose code is fetched the first time it renders (or on
 * `preload`). Deliberately not `React.lazy`: React holds a Suspense fallback
 * for about 300 ms before revealing, even when the code is already there.
 */
import { type ComponentType, type ReactNode, useEffect, useState } from 'react';

export interface DeferredView<P> {
  (props: P): ReactNode;
  /** Fetch the code ahead of the first render. */
  preload(): Promise<unknown>;
}

const preloaders = new Set<() => Promise<unknown>>();

/** Fetch ahead of need. A failure is reported by the view itself when it renders. */
export function preloadInBackground(preload: () => Promise<unknown>): void {
  void preload().catch(() => undefined);
}

/** Fetch every deferred view, so the next interaction renders at once. */
export function preloadDeferredViews(): void {
  for (const preload of preloaders) preloadInBackground(preload);
}

interface Source<P> {
  readonly preload: () => Promise<ComponentType<P>>;
  /** The component, once fetched. */
  readonly current: () => ComponentType<P> | undefined;
  readonly fallback: (props: P) => ReactNode;
}

/** Bound to its source, this is the view: hooks first, then the component once fetched. */
function useDeferredSlot<P extends object>(source: Source<P>, props: P): ReactNode {
  // Held in state so one instance never changes its element type and remounts.
  const [state, setState] = useState<{ Component?: ComponentType<P> | undefined; error?: unknown }>(() => ({
    Component: source.current(),
  }));
  const { Component, error } = state;
  useEffect(() => {
    if (Component !== undefined) return;
    let live = true;
    source.preload().then(
      (next) => live && setState({ Component: next }),
      (failure: unknown) => live && setState({ error: failure }),
    );
    return () => {
      live = false;
    };
  }, [Component, source]);
  if (error !== undefined) throw error;
  return Component === undefined ? source.fallback(props) : <Component {...props} />;
}

export function deferredView<P extends object>(
  load: () => Promise<ComponentType<P>>,
  fallback: (props: P) => ReactNode = () => null,
): DeferredView<P> {
  let loaded: ComponentType<P> | undefined;
  let pending: Promise<ComponentType<P>> | undefined;
  const preload = (): Promise<ComponentType<P>> => {
    pending ??= load().then(
      (component) => {
        loaded = component;
        return component;
      },
      (error: unknown) => {
        pending = undefined;
        throw error;
      },
    );
    return pending;
  };
  const source: Source<P> = { preload, current: () => loaded, fallback };

  preloaders.add(preload);
  const view = (useDeferredSlot<P>).bind(null, source) as (props: P) => ReactNode;
  return Object.assign(view, { preload });
}
