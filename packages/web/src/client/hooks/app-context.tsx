import { createContext, useContext, type ReactNode } from 'react';
import type { WireClient } from '../lib/api.ts';
import type { EventHub } from './event-hub.ts';

/**
 * The two things every screen needs: the typed wire client, and the one live
 * event stream. Passed through context so the transcript, the composer and the
 * sidebar do not thread them through ten levels of props.
 */
export interface AppServices {
  client: WireClient;
  events: EventHub;
}

const AppContext = createContext<AppServices | null>(null);

export function AppProvider({ services, children }: { services: AppServices; children: ReactNode }) {
  return <AppContext.Provider value={services}>{children}</AppContext.Provider>;
}

export function useApp(): AppServices {
  const services = useContext(AppContext);
  if (services === null) throw new Error('useApp must be used inside <AppProvider>');
  return services;
}
