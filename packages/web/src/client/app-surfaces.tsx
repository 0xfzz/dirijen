/** The top-level screens (login, app root, overlay pages), as plugin surfaces. */

import { renderWithPluginSdk } from '@dirijen/web-sdk/client/plugins/react';
import { defineSurface, PluginErrorBoundary, Slot } from '@dirijen/web-sdk/ui';
import { type ComponentProps, lazy, Suspense } from 'react';
import { hostClientRuntime as runtime } from './lib/client-runtime.ts';
import { BootLoadingScreen } from './router/boot-screen.tsx';
import type { Route } from './router/route.ts';
import { Shell } from './shell.tsx';

const LazyLoginScreen = lazy(() =>
  import('./auth/login-screen.tsx').then((mod) => ({ default: mod.LoginScreen })),
);

export const LoginSurface = defineSurface('app.login', (props: ComponentProps<typeof LazyLoginScreen>) => (
  <Suspense fallback={<BootLoadingScreen />}>
    <LazyLoginScreen {...props} />
  </Suspense>
));

interface OverlayPageProps {
  readonly pageId: string;
  readonly onBack: () => void;
}

function OverlayPage({ pageId, onBack }: OverlayPageProps) {
  const contribution = runtime.extensions.points.overlayPage.find(pageId);
  if (contribution === undefined) return null;
  const rendered = contribution.spec.render({ pageId, onBack });
  if (contribution.layer === 'builtin') return rendered;
  return (
    <div data-slot="plugin-overlay-page" className="flex h-dvh min-h-0 flex-col overflow-hidden">
      <PluginErrorBoundary pluginId={contribution.pluginId} resetKey={`${contribution.pluginId}:${pageId}`}>
        {renderWithPluginSdk(contribution.sdk, rendered)}
      </PluginErrorBoundary>
    </div>
  );
}

const OverlayPageSurface = defineSurface(
  (props: OverlayPageProps): `page.${string}` => `page.${props.pageId}`,
  OverlayPage,
);

interface AppRootProps {
  readonly route: Route;
  readonly activePageId: string | null;
  readonly onSelect: (sessionId: string | null) => void;
  readonly openPlugins: () => void;
  readonly openGallery: () => void;
  readonly closeOverlay: () => void;
  readonly onLogout?: (() => void) | undefined;
}

function AppRoot({
  route,
  activePageId,
  onSelect,
  openPlugins,
  openGallery,
  closeOverlay,
  onLogout,
}: AppRootProps) {
  return (
    <>
      <Slot
        id="nav.pages"
        context={{
          selectedId: route.kind === 'session' ? route.sessionId : null,
          route,
          pluginsOpen: activePageId === 'plugins',
          galleryOpen: activePageId === 'gallery',
          openPlugins,
          openGallery,
          onSelect,
        }}
      />
      {activePageId !== null ? (
        <OverlayPageSurface pageId={activePageId} onBack={closeOverlay} />
      ) : (
        <Shell
          route={route}
          onSelect={onSelect}
          onOpenPlugins={openPlugins}
          onOpenGallery={openGallery}
          onLogout={onLogout}
        />
      )}
    </>
  );
}

export const AppRootSurface = defineSurface('app.root', AppRoot);
