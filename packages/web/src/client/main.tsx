/**
 * The browser entry — the module `build.mjs` compiles to `/app.js`.
 *
 * Applies stored theme listeners, verifies/refreshes authentication state before
 * opening `/api/events`, renders the Login gate when unauthenticated, and mounts
 * the workspace shell once signed in.
 */

import { createClient, createClientPluginSdk, type WireClient } from '@dirijen/web-sdk/client';
import { useVisualViewportSync } from '@dirijen/web-sdk/client/hooks/use-visual-viewport';
import { ClientRuntimeProvider, useExtensionContributions } from '@dirijen/web-sdk/client/plugins/react';
import type { PluginBootstrapEntry } from '@dirijen/web-sdk/contracts';
import { ToastProvider, TooltipProvider } from '@dirijen/web-sdk/ui';
import { IconContext } from '@phosphor-icons/react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { AppRootSurface, LoginSurface } from './app-surfaces.tsx';
import { AppProvider } from './hooks/app-context.tsx';
import { createEventHub, type EventHub } from './hooks/event-hub.ts';
import { hostClientRuntime as runtime } from './lib/client-runtime.ts';
import { preloadDeferredViews, preloadInBackground } from './lib/deferred.tsx';
import { ChatBody } from './lib/deferred-chat.tsx';
import {
  clearShellOfflineCache,
  clearShellOfflineCaches,
  currentShellOfflineCacheScope,
  rotateShellOfflineCacheScope,
  setShellOfflineCacheScope,
  setShellOfflineCacheScopeForSession,
  shellOfflineCacheScopes,
} from './lib/offline-cache.ts';
import { hydrateOpenUiConfig } from './lib/openui-config.ts';
import { bootstrapPlugins, startPluginLifecycleSync } from './plugins/bootstrap.ts';
import { registerServiceWorker } from './pwa/register.ts';
import { type AuthBootPhase, BootLoadingScreen, shouldHoldBootScreen } from './router/boot-screen.tsx';
import { ensureBuiltinOverlayPages } from './router/builtin-overlay-pages.tsx';
import { isOverlayPageRoute, pageIdOfRoute, parseRoute, routeHref } from './router/route.ts';
import { canonicalizeLocation, navigate, navigateHref, useRoute } from './router/use-route.ts';
import { lazyBuiltinSidebarViewRenderers } from './sidebar/builtin-view-renderers-lazy.tsx';
import { ensureBuiltinSidebarViews } from './sidebar/builtin-views.ts';
import { initAnimations } from './theme/animations.ts';
import { initTheme } from './theme/index.ts';

const ICON_CONTEXT_VALUE = { weight: 'regular' } as const;

ensureBuiltinOverlayPages(runtime.extensions.points.overlayPage);
ensureBuiltinSidebarViews(lazyBuiltinSidebarViewRenderers);

/** Idle time after sign-in before fetching the views nothing has asked for yet. */
const PRELOAD_DELAY_MS = 2_000;

/** Cap on waiting for plugin bootstrap so a hung plugin script never traps boot. */
const PLUGIN_BOOT_TIMEOUT_MS = 6_000;

// A link straight into a conversation: fetch its view alongside the data.
const bootRoute = parseRoute(window.location.pathname, window.location.search).kind;
if (bootRoute === 'session' || bootRoute === 'pane') preloadInBackground(ChatBody.preload);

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

  const [authPhase, setAuthPhase] = useState<AuthBootPhase>('checking');
  const [authEnabled, setAuthEnabled] = useState(false);
  const [sessionExpired, setSessionExpired] = useState(false);
  const [events, setEvents] = useState<EventHub | null>(null);
  const [pluginsSettled, setPluginsSettled] = useState(false);

  const overlayPageContributions = useExtensionContributions(runtime.extensions.points.overlayPage);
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
    // Use the parsed route href so a deep-linked plugin page that temporarily
    // parses as `home` before plugin bootstrap never poisons Back with `/android`.
    if (!isOverlayPageRoute(route)) {
      lastMainHrefRef.current = routeHref(route);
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

  // Attach the authenticated transport to the root runtime without replacing
  // the runtime/context (plugin registrations survive re-auth transitions).
  useEffect(() => {
    runtime.transport.setClient(client);
    return () => {
      runtime.transport.setClient(null);
    };
  }, [client]);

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
      setPluginsSettled(false);
      return;
    }
    let hub = createEventHub(client);
    runtime.transport.setEvents(hub);
    setEvents(hub);
    // Close the SSE socket on navigation/bfcache entry so Chromium does not hold
    // dead HTTP/1.1 connection slots across reloads (6-per-origin limit).
    const onPageHide = (): void => {
      runtime.transport.setEvents(null);
      hub.close();
    };
    const onPageShow = (event: PageTransitionEvent): void => {
      if (!event.persisted) return;
      hub = createEventHub(client);
      runtime.transport.setEvents(hub);
      setEvents(hub);
    };
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('pageshow', onPageShow);
    return () => {
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('pageshow', onPageShow);
      runtime.transport.setEvents(null);
      hub.close();
    };
  }, [authPhase, client]);

  useEffect(() => {
    if (authPhase !== 'ready' || events === null) return;
    let active = true;
    const sdkFactory = (pluginId: string, entry?: PluginBootstrapEntry) =>
      createClientPluginSdk({
        runtime,
        pluginId,
        ...(entry?.layer !== undefined ? { layer: entry.layer } : {}),
      });
    const stopSync = startPluginLifecycleSync({ client, events, sdkFactory, runtime });
    const stopOpenUiSync = hydrateOpenUiConfig(client, events);
    // Gate initial route paint until plugins settle (bounded by timeout) so
    // hard-refreshing any route never flashes Home or pops in plugin UI late.
    const timeoutId = window.setTimeout(() => {
      if (active) setPluginsSettled(true);
    }, PLUGIN_BOOT_TIMEOUT_MS);
    void Promise.all([
      bootstrapPlugins({
        client,
        sdkFactory,
        runtime,
      }),
      runtime.composer.hydrate(),
    ])
      .catch(() => {})
      .finally(() => {
        window.clearTimeout(timeoutId);
        if (active) setPluginsSettled(true);
      });
    return () => {
      active = false;
      window.clearTimeout(timeoutId);
      stopOpenUiSync();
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
    const current = `${window.location.pathname}${window.location.search}`;
    const target = lastMainHrefRef.current;
    navigateHref(target === current ? '/' : target, { replace: true });
  }, []);

  // The theme module owns `.dark`; prepaint script already applied it before CSS.
  useEffect(() => {
    initTheme();
    initAnimations();
  }, []);

  useVisualViewportSync();

  // Fetch the rest once the shell has settled, so the first use of each view is
  // instant and the service worker holds it for offline use.
  useEffect(() => {
    if (authPhase !== 'ready') return;
    const timer = setTimeout(preloadDeferredViews, PRELOAD_DELAY_MS);
    return () => clearTimeout(timer);
  }, [authPhase]);

  const activePageId = pageIdOfRoute(route);
  const holdBootScreen = shouldHoldBootScreen({
    authPhase,
    hasEvents: events !== null,
    pluginsSettled,
  });

  return (
    <ClientRuntimeProvider runtime={runtime}>
      <IconContext.Provider value={ICON_CONTEXT_VALUE}>
        <TooltipProvider delayDuration={350}>
          <ToastProvider>
            {authPhase === 'login' ? (
              <LoginSurface
                authApi={client}
                sessionExpired={sessionExpired}
                onAuthenticated={handleAuthenticated}
              />
            ) : holdBootScreen || events === null ? (
              <BootLoadingScreen />
            ) : (
              <AppProvider services={{ client, events }}>
                <AppRootSurface
                  route={route}
                  activePageId={activePageId}
                  onSelect={onSelect}
                  openPlugins={openPlugins}
                  openGallery={openGallery}
                  closeOverlay={closeOverlay}
                  onLogout={authEnabled ? handleLogout : undefined}
                />
              </AppProvider>
            )}
          </ToastProvider>
        </TooltipProvider>
      </IconContext.Provider>
    </ClientRuntimeProvider>
  );
}

const container = document.getElementById('root');
if (container === null) {
  throw new Error('index.html must contain a mount node with id="root"');
}

createRoot(container).render(<App />);
registerServiceWorker();
