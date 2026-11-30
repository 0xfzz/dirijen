import { createContext, type ReactNode, useContext } from 'react';
import type { Session, Workspace } from '../../shared/api.ts';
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

/**
 * Optional immediate mutation hooks supplied by `Shell`, so any control or
 * composer action applies the returned session/workspace at 0ms without a
 * round-trip reload. Defaults to no-ops if a component renders standalone.
 */
export interface SessionSync {
  upsertSession: (session: Session) => void;
  removeSession: (sessionId: string) => void;
  upsertWorkspace: (workspace: Workspace) => void;
}

const NOOP_SYNC: SessionSync = {
  upsertSession: () => {},
  removeSession: () => {},
  upsertWorkspace: () => {},
};

const SessionSyncContext = createContext<SessionSync>(NOOP_SYNC);

export function SessionSyncProvider({ sync, children }: { sync: SessionSync; children: ReactNode }) {
  return <SessionSyncContext.Provider value={sync}>{children}</SessionSyncContext.Provider>;
}

export function useSessionSync(): SessionSync {
  return useContext(SessionSyncContext);
}
