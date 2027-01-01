import type { DelegationDto } from '@dirijen/web-sdk';
import { useEffect, useSyncExternalStore } from 'react';
import { coordinationBridgeFor } from '../coordination/event-bridge.ts';
import { useOptionalApp } from '../hooks/app-context.tsx';
import { type DelegationBadge, delegationBadges } from './delegation-selectors.ts';
import { type DelegationSnapshot, DelegationStore, EMPTY_DELEGATION_SNAPSHOT } from './delegation-store.ts';

type AppContextValue = NonNullable<ReturnType<typeof useOptionalApp>>;

const storesByClient = new WeakMap<object, DelegationStore>();

function storeFor(app: AppContextValue | null): DelegationStore | null {
  // Hosts and fixtures without the delegation port simply have no delegations.
  if (app === null || typeof app.client.delegations !== 'function') return null;
  let store = storesByClient.get(app.client);
  if (store === undefined) {
    store = new DelegationStore(app.client, coordinationBridgeFor(app.events));
    storesByClient.set(app.client, store);
  }
  return store;
}

export interface DelegationsView extends DelegationSnapshot {
  readonly refresh: () => Promise<void>;
}

const NO_REFRESH = async (): Promise<void> => undefined;

export function useDelegations(): DelegationsView {
  const store = storeFor(useOptionalApp());

  useEffect(() => store?.retain(), [store]);

  const snapshot = useSyncExternalStore(
    (listener) => store?.subscribe(listener) ?? (() => undefined),
    () => store?.getSnapshot() ?? EMPTY_DELEGATION_SNAPSHOT,
    () => EMPTY_DELEGATION_SNAPSHOT,
  );
  return { ...snapshot, refresh: store === null ? NO_REFRESH : () => store.refresh() };
}

const badgeCache = new WeakMap<readonly DelegationDto[], ReadonlyMap<string, DelegationBadge>>();

/** The chats a hovered or focused row delegates to or from. */
let highlighted: ReadonlySet<string> = new Set();
const highlightListeners = new Set<() => void>();

export function highlightDelegationPartners(sessionIds: readonly string[]): void {
  if (sessionIds.length === 0 && highlighted.size === 0) return;
  highlighted = new Set(sessionIds);
  for (const listener of highlightListeners) listener();
}

const subscribeHighlight = (listener: () => void): (() => void) => {
  highlightListeners.add(listener);
  return () => {
    highlightListeners.delete(listener);
  };
};

export interface SessionDelegationMark {
  /** `null` when this chat has no pending task in either direction. */
  readonly badge: DelegationBadge | null;
  /** Name of the chat that sent the task, when `badge.fromSessionId` is set. */
  readonly fromTitle: string | null;
  /** A partner row is hovered or focused. */
  readonly partnerActive: boolean;
}

export function useSessionDelegationMark(sessionId: string): SessionDelegationMark {
  const { delegations, sessions } = useDelegations();
  let badges = badgeCache.get(delegations);
  if (badges === undefined) {
    badges = delegationBadges(delegations);
    badgeCache.set(delegations, badges);
  }
  const partnerActive = useSyncExternalStore(
    subscribeHighlight,
    () => highlighted.has(sessionId),
    () => false,
  );
  const badge = badges.get(sessionId) ?? null;
  const from = badge?.fromSessionId ?? null;
  return {
    badge,
    fromTitle: from === null ? null : (sessions.get(from)?.title ?? 'another chat'),
    partnerActive,
  };
}
