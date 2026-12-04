/**
 * The browser entry — the module `build.mjs` compiles to `/app.js`.
 *
 * Applies stored theme listeners, verifies/refreshes authentication state before
 * opening `/api/events`, renders the Login gate when unauthenticated, and mounts
 * the workspace shell once signed in.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ToastProvider } from '@/components/toast-provider.tsx';
import { TooltipProvider } from '@/components/ui/tooltip.tsx';
import { createClient } from '@/lib/api.ts';
import { LoginScreen } from './auth/login-screen.tsx';
import { GalleryPage } from './gallery/gallery-page.tsx';
import { AppProvider } from './hooks/app-context.tsx';
import { createEventHub, type EventHub } from './hooks/event-hub.ts';
import { useVisualViewportSync } from './hooks/use-visual-viewport.ts';
import { Shell } from './shell.tsx';
import { initTheme } from './theme/index.ts';

const GALLERY_PATHS = new Set(['/__ui-gallery', '/gallery']);

function isGalleryPath(pathname: string): boolean {
  return GALLERY_PATHS.has(pathname);
}

function readUrlSessionId(): string | null {
  if (typeof window === 'undefined') return null;
  const value = new URLSearchParams(window.location.search).get('session');
  return value && value.trim() !== '' ? value : null;
}

function writeUrlState(pathname: string, sessionId: string | null, push = false): void {
  if (typeof window === 'undefined') return;
  const url = new URL(window.location.href);
  url.pathname = pathname;
  if (isGalleryPath(pathname) || sessionId === null || sessionId === '') url.searchParams.delete('session');
  else url.searchParams.set('session', sessionId);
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

  const [galleryOpen, setGalleryOpen] = useState<boolean>(() =>
    typeof window !== 'undefined' ? isGalleryPath(window.location.pathname) : false,
  );
  const [selectedId, setSelectedId] = useState<string | null>(() => readUrlSessionId());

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

  const onSelect = useCallback((sessionId: string | null) => {
    setSelectedId(sessionId);
    writeUrlState('/', sessionId);
  }, []);

  const openGallery = useCallback(() => {
    setGalleryOpen(true);
    writeUrlState('/__ui-gallery', null, true);
  }, []);

  const closeGallery = useCallback(() => {
    setGalleryOpen(false);
    writeUrlState('/', selectedId, true);
  }, [selectedId]);

  useEffect(() => {
    const onPopState = (): void => {
      setGalleryOpen(isGalleryPath(window.location.pathname));
      setSelectedId(readUrlSessionId());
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
    <TooltipProvider delayDuration={350}>
      <ToastProvider>
        {authPhase === 'login' ? (
          <LoginScreen
            authApi={client}
            sessionExpired={sessionExpired}
            onAuthenticated={handleAuthenticated}
          />
        ) : authPhase === 'checking' || events === null ? (
          <div data-slot="auth-booting" className="min-h-dvh bg-background text-foreground" />
        ) : (
          <AppProvider services={{ client, events }}>
            {galleryOpen ? (
              <GalleryPage onBack={closeGallery} />
            ) : (
              <Shell
                selectedId={selectedId}
                onSelect={onSelect}
                onOpenGallery={openGallery}
                onLogout={authEnabled ? handleLogout : undefined}
              />
            )}
          </AppProvider>
        )}
      </ToastProvider>
    </TooltipProvider>
  );
}

const container = document.getElementById('root');
if (container === null) {
  throw new Error('index.html must contain a mount node with id="root"');
}

createRoot(container).render(<App />);
