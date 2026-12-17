import type { Session, Workspace } from '@dirijen/web-sdk';
import type {
  AdapterApi,
  AttachmentsApi,
  AttentionApi,
  EventsApi,
  FilesApi,
  GitApi,
  LogsApi,
  PaneApi,
  PolicyApi,
  SessionApi,
  SystemApi,
  WireClient,
  WorkspaceApi,
} from '@dirijen/web-sdk/client';
import { createContext, type ReactNode, useContext } from 'react';
import type { AdapterMetaRegistry } from '../lib/harness-meta.tsx';
import { AdapterMetaProvider, adapterMetaRegistry } from '../lib/harness-meta.tsx';
import type { EventHub } from './event-hub.ts';

/**
 * The services every screen needs: the typed wire client, the live event
 * stream, and the harness identity registry. Passed through context so the
 * transcript, the composer, and the sidebar do not depend on module globals.
 */
export interface AppServices {
  client: WireClient;
  events: EventHub;
  adapterMeta?: AdapterMetaRegistry;
}

const AppContext = createContext<AppServices | null>(null);

export function AppProvider({ services, children }: { services: AppServices; children: ReactNode }) {
  return (
    <AppContext.Provider value={services}>
      <AdapterMetaProvider registry={services.adapterMeta ?? adapterMetaRegistry}>
        {children}
      </AdapterMetaProvider>
    </AppContext.Provider>
  );
}

export function useApp(): AppServices {
  const services = useContext(AppContext);
  if (services === null) throw new Error('useApp must be used inside <AppProvider>');
  return services;
}

/** Like `useApp`, but returns null in standalone renders/tests without a provider. */
export function useOptionalApp(): AppServices | null {
  return useContext(AppContext);
}

export function useSystemApi(): SystemApi {
  return useApp().client;
}

export function useAdapterApi(): AdapterApi {
  return useApp().client;
}

export function useWorkspaceApi(): WorkspaceApi {
  return useApp().client;
}

export function usePaneApi(): PaneApi {
  return useApp().client;
}

export function useAttachmentsApi(): AttachmentsApi {
  return useApp().client;
}

export function useSessionApi(): SessionApi {
  return useApp().client;
}

export function useFilesApi(): FilesApi {
  return useApp().client;
}

export function useGitApi(): GitApi {
  return useApp().client;
}

export function useAttentionApi(): AttentionApi {
  return useApp().client;
}

export function usePolicyApi(): PolicyApi {
  return useApp().client;
}

export function useLogsApi(): LogsApi {
  return useApp().client;
}

export function useEventsApi(): EventsApi {
  return useApp().client;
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
