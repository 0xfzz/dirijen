/**
 * The shell-owned inbox, offered to whichever surface renders it: the sidebar
 * today, or a plugin override.
 */
import type { AttentionRequest, Session, Workspace } from '@dirijen/web-sdk';
import { createContext, type ReactNode, useContext } from 'react';
import type { NotificationControls } from './use-attention-notifications.ts';

export interface AttentionInbox {
  readonly pending: readonly AttentionRequest[];
  readonly sessions: ReadonlyMap<string, Session>;
  readonly workspaces: readonly Workspace[];
  /** Show the session and bring its card into view. */
  readonly open: (ask: AttentionRequest) => void;
  /** Open the next blocked agent after the focused one. */
  readonly jumpNext: () => void;
  readonly notifications: NotificationControls;
}

const AttentionInboxContext = createContext<AttentionInbox | null>(null);

export function AttentionInboxProvider({
  inbox,
  children,
}: {
  readonly inbox: AttentionInbox;
  readonly children?: ReactNode | undefined;
}) {
  return <AttentionInboxContext.Provider value={inbox}>{children}</AttentionInboxContext.Provider>;
}

/** `null` when no shell provides one (embedders, isolated sidebar renders). */
export function useAttentionInboxContext(): AttentionInbox | null {
  return useContext(AttentionInboxContext);
}
