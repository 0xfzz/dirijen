/**
 * The browser entry — the module `build.mjs` compiles to `/app.js`.
 *
 * Applies stored theme listeners, verifies/refreshes authentication state before
 * opening `/api/events`, renders the Login gate when unauthenticated, and mounts
 * the workspace shell once signed in.
 */

import {
  createClient,
  createClientPluginSdk,
  overlayPageExtensionPoint,
  type WireClient,
} from '@dirijen/web-sdk/client';
import { useVisualViewportSync } from '@dirijen/web-sdk/client/hooks/use-visual-viewport';
import { renderWithPluginSdk, useExtensionContributions } from '@dirijen/web-sdk/client/plugins/react';
import type { PluginBootstrapEntry } from '@dirijen/web-sdk/contracts';
import { Overridable, PluginErrorBoundary, Slot, ToastProvider, TooltipProvider } from '@dirijen/web-sdk/ui';
import { IconContext } from '@phosphor-icons/react';
import { lazy, type ReactNode, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { LoginScreen } from './auth/login-screen.tsx';
import { defaultDisplayAdapter } from './display/adapter.tsx';
import { AppProvider } from './hooks/app-context.tsx';
import { createEventHub, type EventHub } from './hooks/event-hub.ts';
import {
  clearShellOfflineCache,
  clearShellOfflineCaches,
  currentShellOfflineCacheScope,
  rotateShellOfflineCacheScope,
  setShellOfflineCacheScope,
  setShellOfflineCacheScopeForSession,
  shellOfflineCacheScopes,
} from './lib/offline-cache.ts';
import { bootstrapPlugins, startPluginLifecycleSync } from './plugins/bootstrap.ts';
import { registerServiceWorker } from './pwa/register.ts';
import { isOverlayPageRoute, pageIdOfRoute } from './router/route.ts';
import { canonicalizeLocation, navigate, navigateHref, useRoute } from './router/use-route.ts';
import { Shell } from './shell.tsx';
import { ensureBuiltinSidebarViews } from './sidebar/builtin-views.ts';
import { initTheme } from './theme/index.ts';

const LazyGalleryPage = lazy(() =>
  import('./gallery/gallery-page.tsx').then((mod) => ({ default: mod.GalleryPage })),
);
const LazyPluginsManagerPage = lazy(() =>
  import('./plugins/manager-page.tsx').then((mod) => ({ default: mod.PluginsManagerPage })),
);

const ICON_CONTEXT_VALUE = { weight: 'regular' } as const;

type AuthPhase = 'checking' | 'login' | 'ready';

let builtinPagesRegistered = false;
function ensureBuiltinOverlayPages(): void {
  if (builtinPagesRegistered) return;
  builtinPagesRegistered = true;
  overlayPageExtensionPoint.contribute({
    id: 'gallery',
    pluginId: 'host',
    layer: 'builtin',
    priority: 0,
    order: 10,
    spec: {
      id: 'gallery',
      path: '/gallery',
      aliases: ['/__ui-gallery'],
      legacyKind: 'gallery',
      render: ({ onBack }) => (
        <Suspense fallback={null}>
          <LazyGalleryPage onBack={onBack} />
        </Suspense>
      ),
    },
  });
  overlayPageExtensionPoint.contribute({
    id: 'plugins',
    pluginId: 'host',
    layer: 'builtin',
    priority: 0,
    order: 20,
    spec: {
      id: 'plugins',
      path: '/plugins',
      legacyKind: 'plugins',
      render: ({ onBack }) => (
        <Suspense fallback={null}>
          <LazyPluginsManagerPage onBack={onBack} />
        </Suspense>
      ),
    },
  });
}

ensureBuiltinOverlayPages();
ensureBuiltinSidebarViews();

function renderOverlayPage(pageId: string, onBack: () => void): ReactNode {
  const contribution = overlayPageExtensionPoint.find(pageId);
  const overridableId = `page.${pageId}`;
  return (
    <Overridable
      id={overridableId}
      props={{ pageId, onBack }}
      fallback={() => {
        if (contribution === undefined) return null;
        const rendered = contribution.spec.render({ pageId, onBack });
        if (contribution.layer === 'builtin') return rendered;
        return (
          <div data-slot="plugin-overlay-page" className="flex h-dvh min-h-0 flex-col overflow-hidden">
            <PluginErrorBoundary
              pluginId={contribution.pluginId}
              resetKey={`${contribution.pluginId}:${pageId}`}
            >
              {renderWithPluginSdk(contribution.sdk, rendered)}
            </PluginErrorBoundary>
          </div>
        );
      }}
    />
  );
}

/**
 * Point the shell offline cache at the authenticated session before the
 * workspace mounts, so boot snapshots are only ever read/written under that
 * identity's scope. The scope derives from the server-issued session id
 * (`sid` refresh family) when the access token carries one; otherwise a
 * fresh opaque generation is rotated in (cold but never shared). The
 * previous scope's rows are dropped best-effort — the clear is bounded and
 * fail-closed, and scope isolation alone already hides them.
 */
function activateOfflineCacheScope(client: WireClient): void {
  const previousScope = currentShellOfflineCacheScope();
  const sessionId = client.sessionId?.() ?? null;
  const nextScope =
    sessionId !== null ? setShellOfflineCacheScopeForSession(sessionId) : rotateShellOfflineCacheScope();
  if (nextScope !== previousScope) {
    void clearShellOfflineCache(previousScope);
  }
}

/**
 * Detach the shell offline cache from the current identity (logout/expiry):
 * snapshot the scopes to drop, rotate synchronously to a never-reused
 * generation so nothing can paint under the old identity, then clear the
 * snapshot best-effort. The snapshot is frozen here — a fast next sign-in
 * selects its own scope afterwards and is never swept into this clear. A
 * clear that times out tombstones its epoch instead of leaking rows.
 */
function deactivateOfflineCacheScope(): void {
  const scopes = shellOfflineCacheScopes();
  rotateShellOfflineCacheScope();
  void clearShellOfflineCaches(scopes);
}

function App() {
  const onExpireRef = useRef<() => void>(() => {});

  const client = useMemo(
    () =>
      createClient({
        onUnauthenticated: () => {
          onExpireRef.current();
        },
      }),
    [],
  );

  const [authPhase, setAuthPhase] = useState<AuthPhase>('checking');
  const [authEnabled, setAuthEnabled] = useState(false);
  const [sessionExpired, setSessionExpired] = useState(false);
  const [events, setEvents] = useState<EventHub | null>(null);

  const overlayPageContributions = useExtensionContributions(overlayPageExtensionPoint);
  void overlayPageContributions;
  const { route } = useRoute();
  // Gallery and plugin pages are overlays: remember the pane or conversation that
  // was open so their Back affordance returns there instead of to home.
  const lastMainHrefRef = useRef('/');

  useEffect(() => {
    // Legacy `?session=`/`?pane=` links are rewritten to their path form once, so
    // old bookmarks and plugin links keep working without a reload.
    canonicalizeLocation();
  }, []);

  useEffect(() => {
    if (!isOverlayPageRoute(route)) {
      lastMainHrefRef.current = `${window.location.pathname}${window.location.search}`;
    }
  }, [route]);

  useEffect(() => {
    onExpireRef.current = () => {
      // Cached boot rows belong to the expired identity: rotate the scope
      // synchronously and clear scope-wide (every identity instantiated
      // this session), fail-closed if storage stalls.
      deactivateOfflineCacheScope();
      setSessionExpired(true);
      setAuthPhase('login');
    };
  }, []);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const status = await client.authStatus();
        if (!active) return;
        setAuthEnabled(status.authEnabled);
        if (!status.authEnabled) {
          // No-auth local server: one stable identity, legacy scope.
          setShellOfflineCacheScope(null);
          setSessionExpired(false);
          setAuthPhase('ready');
          return;
        }
        // Always obtain a fresh in-memory Bearer access token (and rotate refresh cookie)
        // when boot starts with an existing HttpOnly refresh session.
        const refreshed = await client.refreshSession({ silent: true });
        if (!active) return;
        if (refreshed || status.authenticated) {
          // Scope the cache to this login's server session before mounting.
          activateOfflineCacheScope(client);
          setSessionExpired(false);
          setAuthPhase('ready');
        } else {
          deactivateOfflineCacheScope();
          setSessionExpired(false);
          setAuthPhase('login');
        }
      } catch {
        if (!active) return;
        deactivateOfflineCacheScope();
        setAuthPhase('login');
      }
    })();
    return () => {
      active = false;
    };
  }, [client]);

  useEffect(() => {
    if (authPhase !== 'ready') {
      setEvents(null);
      return;
    }
    const hub = createEventHub(client);
    setEvents(hub);
    return () => {
      hub.close();
    };
  }, [authPhase, client]);

  useEffect(() => {
    if (authPhase !== 'ready' || events === null) return;
    const sdkFactory = (pluginId: string, entry?: PluginBootstrapEntry) =>
      createClientPluginSdk({
        displayAdapter: defaultDisplayAdapter,
        pluginId,
        ...(entry?.layer !== undefined ? { layer: entry.layer } : {}),
        client,
        events,
      });
    const stopSync = startPluginLifecycleSync({ client, events, sdkFactory });
    // Plugins bootstrap concurrently with the shell's own boot data fetch
    // (not gated in front of first paint): plugin contributions appear as
    // soon as they register, saving a serial boot RTT.
    void bootstrapPlugins({
      client,
      sdkFactory,
    }).catch(() => {});
    return () => {
      stopSync();
    };
  }, [authPhase, client, events]);

  const handleAuthenticated = useCallback(() => {
    // Login just stored a fresh access token: scope the cache to the new
    // session synchronously, before the workspace can read any boot rows.
    activateOfflineCacheScope(client);
    setSessionExpired(false);
    setAuthEnabled(true);
    setAuthPhase('ready');
  }, [client]);

  const handleLogout = useCallback(() => {
    deactivateOfflineCacheScope();
    void client.logout().finally(() => {
      setSessionExpired(false);
      setAuthPhase('login');
    });
  }, [client]);

  const onSelect = useCallback((sessionId: string | null) => {
    const trimmed = sessionId?.trim() ?? '';
    navigate(trimmed === '' ? { kind: 'home' } : { kind: 'session', sessionId: trimmed });
  }, []);

  const openGallery = useCallback(() => navigate({ kind: 'gallery' }), []);
  const openPlugins = useCallback(() => navigate({ kind: 'plugins' }), []);

  // Overlay pages are pushed entries; their own Back affordance replaces the
  // overlay entry with the pane or conversation it was opened from, so the user
  // never lands on an empty home screen with their work gone.
  const closeOverlay = useCallback(() => {
    navigateHref(lastMainHrefRef.current, { replace: true });
  }, []);

  // The theme module owns `.dark`; prepaint script already applied it before CSS.
  useEffect(() => {
    initTheme();
  }, []);

  useVisualViewportSync();

  const activePageId = pageIdOfRoute(route);

  return (
    <IconContext.Provider value={ICON_CONTEXT_VALUE}>
      <TooltipProvider delayDuration={350}>
        <ToastProvider>
          {authPhase === 'login' ? (
            <Overridable
              id="app.login"
              fallback={() => (
                <LoginScreen
                  authApi={client}
                  sessionExpired={sessionExpired}
                  onAuthenticated={handleAuthenticated}
                />
              )}
            />
          ) : authPhase === 'checking' || events === null ? (
            <div
              data-slot="auth-booting"
              className="flex min-h-dvh items-center justify-center gap-2 bg-background pt-[env(safe-area-inset-top)] text-ui-sm text-muted-foreground"
            >
              <span
                className="size-4 animate-spin rounded-full border-2 border-muted-foreground/30 border-t-foreground"
                aria-hidden="true"
              />
              <span>Checking session…</span>
            </div>
          ) : (
            <AppProvider services={{ client, events }}>
              <Overridable
                id="app.root"
                fallback={() => (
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
                    {route.kind === 'plugins' ? (
                      <Shell
                        route={route}
                        onSelect={onSelect}
                        onOpenPlugins={openPlugins}
                        onOpenGallery={openGallery}
                        onLogout={authEnabled ? handleLogout : undefined}
                        initialSettingsTab="plugins"
                        onCloseSettings={closeOverlay}
                      />
                    ) : activePageId !== null ? (
                      renderOverlayPage(activePageId, closeOverlay)
                    ) : (
                      <Shell
                        route={route}
                        onSelect={onSelect}
                        onOpenPlugins={openPlugins}
                        onOpenGallery={openGallery}
                        onLogout={authEnabled ? handleLogout : undefined}
                      />
                    )}
                  </>
                )}
              />
            </AppProvider>
          )}
        </ToastProvider>
      </TooltipProvider>
    </IconContext.Provider>
  );
}

const container = document.getElementById('root');
if (container === null) {
  throw new Error('index.html must contain a mount node with id="root"');
}

createRoot(container).render(<App />);
registerServiceWorker();
