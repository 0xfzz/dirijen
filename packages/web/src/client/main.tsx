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
import { AppProvider } from './hooks/app-context.tsx';
import { createEventHub } from './hooks/event-hub.ts';
import { Shell } from './shell.tsx';
import { initTheme } from './theme/index.ts';

const client = createClient();
const events = createEventHub(client);

function App() {
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const onSelect = useCallback((sessionId: string | null) => {
    setSelectedId(sessionId);
  }, []);

  // The theme module owns `.dark`; index.html already applied it pre-paint, so
  // this only starts following the OS while the user has no explicit choice.
  useEffect(() => {
    initTheme();
  }, []);

  return (
    <TooltipProvider delayDuration={350}>
      <ToastProvider>
        <AppProvider services={{ client, events }}>
          <Shell selectedId={selectedId} onSelect={onSelect} />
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
