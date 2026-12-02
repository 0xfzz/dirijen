/**
 * The browser entry — the module `build.mjs` compiles to `/app.js`.
 *
 * It does four things and nothing else: apply the stored theme, build the typed
 * wire client, open the one event stream, and render the shell into `#root`.
 * All state below is shell-level (which conversation is open); everything else
 * is a hook under `hooks/`.
 */
import { useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ToastProvider } from '@/components/toast-provider.tsx';
import { TooltipProvider } from '@/components/ui/tooltip.tsx';
import { createClient } from '@/lib/api.ts';
import { GalleryPage } from './gallery/gallery-page.tsx';
import { AppProvider } from './hooks/app-context.tsx';
import { createEventHub } from './hooks/event-hub.ts';
import { useVisualViewportSync } from './hooks/use-visual-viewport.ts';
import { Shell } from './shell.tsx';
import { initTheme } from './theme/index.ts';

const client = createClient();
const events = createEventHub(client);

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

function App() {
  const [galleryOpen, setGalleryOpen] = useState<boolean>(() =>
    typeof window !== 'undefined' ? isGalleryPath(window.location.pathname) : false,
  );
  const [selectedId, setSelectedId] = useState<string | null>(() => readUrlSessionId());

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

  // The theme module owns `.dark`; index.html already applied it pre-paint, so
  // this only starts following the OS while the user has no explicit choice.
  useEffect(() => {
    initTheme();
  }, []);

  useVisualViewportSync();

  return (
    <TooltipProvider delayDuration={350}>
      <ToastProvider>
        <AppProvider services={{ client, events }}>
          {galleryOpen ? (
            <GalleryPage onBack={closeGallery} />
          ) : (
            <Shell selectedId={selectedId} onSelect={onSelect} onOpenGallery={openGallery} />
          )}
        </AppProvider>
      </ToastProvider>
    </TooltipProvider>
  );
}

const container = document.getElementById('root');
if (container === null) {
  throw new Error('index.html must contain a mount node with id="root"');
}

createRoot(container).render(<App />);
