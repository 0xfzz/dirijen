import type { ExtensionContributionInput, ExtensionPoint, OverlayPageSpec } from '@dirijen/web-sdk/client';
import { lazy, type ReactNode, Suspense } from 'react';
import { BootLoadingScreen } from './boot-screen.tsx';
import { BUILTIN_PAGE_ROUTES, type PageRouteSpec } from './route.ts';

type OverlayRender = (ctx: { readonly pageId: string; readonly onBack: () => void }) => ReactNode;

const LazyGalleryPage = lazy(() =>
  import('../gallery/gallery-page.tsx').then((mod) => ({ default: mod.GalleryPage })),
);
const LazyPluginsManagerPage = lazy(() =>
  import('../plugins/manager-page.tsx').then((mod) => ({ default: mod.PluginsManagerPage })),
);

/** Lazy renderers keyed by built-in page id; route metadata comes from `BUILTIN_PAGE_ROUTES`. */
export const BUILTIN_OVERLAY_RENDERERS: Readonly<Record<string, OverlayRender | undefined>> = {
  gallery: ({ onBack }) => (
    <Suspense fallback={<BootLoadingScreen />}>
      <LazyGalleryPage onBack={onBack} />
    </Suspense>
  ),
  plugins: ({ onBack }) => (
    <Suspense fallback={<BootLoadingScreen />}>
      <LazyPluginsManagerPage onBack={onBack} />
    </Suspense>
  ),
};

/**
 * Single built-in overlay-page declaration derived from the router's route
 * table, so path/alias/route-kind metadata cannot drift between parser and
 * extension contribution.
 */
export function builtinOverlayPageContributions(
  routes: readonly PageRouteSpec[] = BUILTIN_PAGE_ROUTES,
  renderers: Readonly<Record<string, OverlayRender | undefined>> = BUILTIN_OVERLAY_RENDERERS,
): readonly ExtensionContributionInput<OverlayPageSpec>[] {
  return routes.map((route, index) => {
    const render = renderers[route.id];
    if (render === undefined) {
      throw new Error(`Missing built-in overlay renderer for route "${route.id}"`);
    }
    return {
      id: route.id,
      pluginId: 'host',
      layer: 'builtin',
      priority: 0,
      order: (index + 1) * 10,
      spec: {
        id: route.id,
        path: route.path,
        ...(route.aliases === undefined ? {} : { aliases: route.aliases }),
        ...(route.legacyKind === undefined ? {} : { legacyKind: route.legacyKind }),
        render,
      },
    };
  });
}

const registeredPoints = new WeakSet<object>();

export function ensureBuiltinOverlayPages(point: ExtensionPoint<OverlayPageSpec>): void {
  if (registeredPoints.has(point)) return;
  registeredPoints.add(point);
  for (const contribution of builtinOverlayPageContributions()) {
    point.contribute(contribution);
  }
}
