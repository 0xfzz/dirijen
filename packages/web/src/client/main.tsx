/**
 * The browser entry — the module `build.mjs` compiles to `/app.js`.
 *
 * Applies stored theme listeners, verifies/refreshes authentication state before
 * opening `/api/events`, renders the Login gate when unauthenticated, and mounts
 * the workspace shell once signed in.
 */

import * as WebSdk from '@dirijen/web-sdk';
import * as WebSdkClient from '@dirijen/web-sdk/client';
import { createClient, createClientPluginSdk } from '@dirijen/web-sdk/client';
import { useVisualViewportSync } from '@dirijen/web-sdk/client/hooks/use-visual-viewport';
import * as WebSdkDisplay from '@dirijen/web-sdk/display';
import * as WebSdkUi from '@dirijen/web-sdk/ui';
import { Overridable, Slot, ToastProvider, TooltipProvider } from '@dirijen/web-sdk/ui';
import * as WebSdkUiFormat from '@dirijen/web-sdk/ui/format';
import * as WebSdkUiUtils from '@dirijen/web-sdk/ui/utils';
import { IconContext } from '@phosphor-icons/react';
import * as React from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as ReactJsxRuntime from 'react/jsx-runtime';
import * as ReactDOM from 'react-dom';
import * as ReactDomClient from 'react-dom/client';
import { createRoot } from 'react-dom/client';
import { LoginScreen } from './auth/login-screen.tsx';
import { defaultDisplayAdapter } from './display/adapter.tsx';
import { GalleryPage } from './gallery/gallery-page.tsx';
import { AppProvider } from './hooks/app-context.tsx';
import { createEventHub, type EventHub } from './hooks/event-hub.ts';
import { bootstrapPlugins } from './plugins/bootstrap.ts';
import { PluginsManagerPage } from './plugins/manager-page.tsx';
import { registerServiceWorker } from './pwa/register.ts';
import { Shell } from './shell.tsx';
import { initTheme } from './theme/index.ts';
import {
  applyPaneStateToUrl,
  type PaneLayoutState,
  resolveInitialPaneState,
  saveStoredPaneState,
} from './thread/panes.ts';

const GALLERY_PATHS = new Set(['/__ui-gallery', '/gallery']);
const PLUGINS_PATHS = new Set(['/plugins']);
const ICON_CONTEXT_VALUE = { weight: 'duotone' } as const;

function isGalleryPath(pathname: string): boolean {
  return GALLERY_PATHS.has(pathname);
}

function isPluginsPath(pathname: string): boolean {
  return PLUGINS_PATHS.has(pathname);
}

function readInitialPanes(): PaneLayoutState {
  if (typeof window === 'undefined') return { paneIds: [], activeId: null };
  return resolveInitialPaneState(window.location.search);
}

function writeUrlState(pathname: string, panes: PaneLayoutState, push = false): void {
  if (typeof window === 'undefined') return;
  const url = new URL(window.location.href);
  url.pathname = pathname;
  if (isGalleryPath(pathname) || isPluginsPath(pathname)) {
    url.searchParams.delete('session');
    url.searchParams.delete('panes');
    url.searchParams.delete('pane');
  } else {
    applyPaneStateToUrl(url, panes);
    saveStoredPaneState(panes);
  }
  const next = `${url.pathname}${url.search}${url.hash}`;
  if (next !== `${window.location.pathname}${window.location.search}${window.location.hash}`) {
    if (push) window.history.pushState(null, '', next);
    else window.history.replaceState(null, '', next);
  }
}

type AuthPhase = 'checking' | 'login' | 'ready';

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
  const [pluginsReady, setPluginsReady] = useState(false);

  const [galleryOpen, setGalleryOpen] = useState<boolean>(() =>
    typeof window !== 'undefined' ? isGalleryPath(window.location.pathname) : false,
  );
  const [pluginsOpen, setPluginsOpen] = useState<boolean>(() =>
    typeof window !== 'undefined' ? PLUGINS_PATHS.has(window.location.pathname) : false,
  );
  const [paneState, setPaneState] = useState<PaneLayoutState>(() => readInitialPanes());
  const selectedId = paneState.activeId;

  useEffect(() => {
    onExpireRef.current = () => {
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
          setSessionExpired(false);
          setAuthPhase('ready');
          return;
        }
        // Always obtain a fresh in-memory Bearer access token (and rotate refresh cookie)
        // when boot starts with an existing HttpOnly refresh session.
        const refreshed = await client.refreshSession({ silent: true });
        if (!active) return;
        if (refreshed || status.authenticated) {
          setSessionExpired(false);
          setAuthPhase('ready');
        } else {
          setSessionExpired(false);
          setAuthPhase('login');
        }
      } catch {
        if (!active) return;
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
    if (authPhase !== 'ready' || events === null) {
      setPluginsReady(false);
      return;
    }
    let active = true;
    void bootstrapPlugins({
      client,
      sdkFactory: (pluginId) => createClientPluginSdk({ displayAdapter: defaultDisplayAdapter, pluginId }),
    })
      .catch(() => {})
      .finally(() => {
        if (active) setPluginsReady(true);
      });
    return () => {
      active = false;
    };
  }, [authPhase, client, events]);

  const handleAuthenticated = useCallback(() => {
    setSessionExpired(false);
    setAuthEnabled(true);
    setAuthPhase('ready');
  }, []);

  const handleLogout = useCallback(() => {
    void client.logout().finally(() => {
      setSessionExpired(false);
      setAuthPhase('login');
    });
  }, [client]);

  const updatePaneState = useCallback((next: PaneLayoutState) => {
    setPaneState(next);
    writeUrlState('/', next);
  }, []);

  const onSelect = useCallback((sessionId: string | null) => {
    const trimmed = sessionId?.trim() ?? '';
    const next: PaneLayoutState =
      trimmed !== '' ? { paneIds: [trimmed], activeId: trimmed } : { paneIds: [], activeId: null };
    setPaneState(next);
    writeUrlState('/', next);
  }, []);

  const openGallery = useCallback(() => {
    setGalleryOpen(true);
    writeUrlState('/__ui-gallery', { paneIds: [], activeId: null }, true);
  }, []);

  const closeGallery = useCallback(() => {
    setGalleryOpen(false);
    writeUrlState('/', paneState, true);
  }, [paneState]);

  const openPlugins = useCallback(() => {
    setPluginsOpen(true);
    setGalleryOpen(false);
    writeUrlState('/plugins', { paneIds: [], activeId: null }, true);
  }, []);

  const closePlugins = useCallback(() => {
    setPluginsOpen(false);
    writeUrlState('/', paneState, true);
  }, [paneState]);

  useEffect(() => {
    const onPopState = (): void => {
      const path = window.location.pathname;
      setGalleryOpen(isGalleryPath(path));
      setPluginsOpen(isPluginsPath(path));
      if (!isGalleryPath(path) && !isPluginsPath(path)) {
        setPaneState(readInitialPanes());
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  // The theme module owns `.dark`; prepaint script already applied it before CSS.
  useEffect(() => {
    initTheme();
  }, []);

  useVisualViewportSync();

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
          ) : authPhase === 'checking' || events === null || !pluginsReady ? (
            <div
              data-slot="auth-booting"
              className="min-h-dvh bg-background pt-[env(safe-area-inset-top)] text-foreground"
            />
          ) : (
            <AppProvider services={{ client, events }}>
              <Overridable
                id="app.root"
                fallback={() => (
                  <>
                    <Slot
                      id="nav.pages"
                      context={{
                        selectedId,
                        pluginsOpen,
                        galleryOpen,
                        openPlugins,
                        openGallery,
                        onSelect,
                      }}
                    />
                    {galleryOpen ? (
                      <GalleryPage onBack={closeGallery} />
                    ) : pluginsOpen ? (
                      <PluginsManagerPage onBack={closePlugins} />
                    ) : (
                      <Shell
                        selectedId={selectedId}
                        paneIds={paneState.paneIds}
                        paneLayout={paneState}
                        onSelect={onSelect}
                        onPaneStateChange={updatePaneState}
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

const HOST_MODULES: Record<string, unknown> = {
  react: React,
  'react-dom': ReactDOM,
  'react-dom/client': ReactDomClient,
  'react/jsx-runtime': ReactJsxRuntime,
  'react/jsx-dev-runtime': {
    Fragment: ReactJsxRuntime.Fragment,
    jsxDEV: (type: unknown, props: unknown, key: unknown, isStaticChildren?: boolean) =>
      (isStaticChildren ? ReactJsxRuntime.jsxs : ReactJsxRuntime.jsx)(
        type as never,
        props as never,
        key as never,
      ),
  },
  '@dirijen/web-sdk': WebSdk,
  '@dirijen/web-sdk/display': WebSdkDisplay,
  '@dirijen/web-sdk/ui': WebSdkUi,
  '@dirijen/web-sdk/ui/utils': WebSdkUiUtils,
  '@dirijen/web-sdk/ui/format': WebSdkUiFormat,
  '@dirijen/web-sdk/client': WebSdkClient,
};

(window as unknown as { __DIRIJEN_HOST__?: unknown }).__DIRIJEN_HOST__ = {
  version: '0.1.0',
  modules: HOST_MODULES,
  resolve(specifier: string) {
    return HOST_MODULES[specifier] ?? null;
  },
};

const container = document.getElementById('root');
if (container === null) {
  throw new Error('index.html must contain a mount node with id="root"');
}

createRoot(container).render(<App />);
registerServiceWorker();
