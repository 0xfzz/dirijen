/**
 * `defineSurface`: wire a component into the plugin override system.
 *
 * With nothing registered the surface renders the component directly, adding no
 * DOM, so it is safe inside tables and lists. Every prop flows to the component,
 * including the ones a plugin edits on `<Original>`.
 */
import { createElement, type ReactNode } from 'react';
import type { ExperimentalSurfaceId, StableSurfaceId, SurfaceProps } from '../../contracts/surfaces.ts';
import { renderOverrides } from './override-chain.ts';
import { useTargetOverrides } from './use-target-overrides.ts';

function SurfaceHost({
  targetId,
  view,
  viewProps,
}: {
  readonly targetId: string;
  readonly view: (props: object) => ReactNode;
  readonly viewProps: object;
}): ReactNode {
  const overrides = useTargetOverrides(targetId);
  const render = (next: object): ReactNode => createElement(view, next);
  if (overrides.length === 0) return render(viewProps);
  return renderOverrides(overrides, render, viewProps as Record<string, unknown>);
}

/** A fixed id, or one derived from the props for `page.*` and `settings.*`. */
type SurfaceIdOf<Id extends string, P> = Id | ((props: P) => Id);

export function defineSurface<Id extends StableSurfaceId, P extends SurfaceProps[Id]>(
  id: Id,
  component: (props: P) => ReactNode,
): (props: P) => ReactNode;
/** Returns the component's own type, so generic and optional props survive. */
export function defineSurface<C extends (props: never) => ReactNode>(
  id: SurfaceIdOf<ExperimentalSurfaceId, Parameters<C>[0]>,
  component: C,
): C;
export function defineSurface(
  id: SurfaceIdOf<string, never>,
  component: (props: never) => ReactNode,
): (props: never) => ReactNode {
  const view = component as (props: object) => ReactNode;
  const idOf = typeof id === 'function' ? (id as (props: object) => string) : () => id;
  const surface = (props: object): ReactNode =>
    createElement(SurfaceHost, { targetId: idOf(props), view, viewProps: props });
  surface.displayName = `defineSurface(${typeof id === 'function' ? component.name : id})`;
  return surface;
}
