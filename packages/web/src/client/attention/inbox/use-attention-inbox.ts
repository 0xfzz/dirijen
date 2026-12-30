/**
 * Shell wiring for the inbox: opening an ask, the jump command and its
 * shortcut, and notifications.
 */
import type { AttentionRequest, Session, Workspace } from '@dirijen/web-sdk';
import { useClientRuntime } from '@dirijen/web-sdk/client/plugins/react';
import { useToast } from '@dirijen/web-sdk/ui';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { revealAttentionRequestInDom } from '../../panels/attention-focus.ts';
import type { AttentionInbox } from './inbox-context.tsx';
import { nextBlocked, selectWaiting } from './inbox-model.ts';
import { revealWhenMounted } from './reveal.ts';
import { browserNotificationPorts, useAttentionNotifications } from './use-attention-notifications.ts';

export const JUMP_NEXT_COMMAND_ID = 'attention.jumpNext';
export const JUMP_NEXT_CHORD = 'mod+j';

export interface AttentionInboxOptions {
  readonly pending: readonly AttentionRequest[];
  readonly loaded: boolean;
  readonly sessions: ReadonlyMap<string, Session>;
  readonly workspaces: readonly Workspace[];
  readonly selectedId: string | null;
  readonly paneSessionIds: readonly string[];
  readonly onFocusPane: (sessionId: string) => void;
  readonly onSelect: (sessionId: string) => void;
}

export function useAttentionInbox(options: AttentionInboxOptions): AttentionInbox {
  const { pending, loaded, sessions, workspaces } = options;
  const runtime = useClientRuntime();
  const toast = useToast();
  const [ports] = useState(browserNotificationPorts);
  const latestRef = useRef(options);
  latestRef.current = options;
  const cancelRevealRef = useRef<(() => void) | null>(null);
  useEffect(() => () => cancelRevealRef.current?.(), []);

  const open = useCallback((ask: AttentionRequest): void => {
    const { paneSessionIds, onFocusPane, onSelect } = latestRef.current;
    if (paneSessionIds.includes(ask.sessionId)) onFocusPane(ask.sessionId);
    else onSelect(ask.sessionId);
    cancelRevealRef.current?.();
    cancelRevealRef.current = revealWhenMounted(() => revealAttentionRequestInDom(ask.id));
  }, []);

  const jumpNext = useCallback((): void => {
    const current = latestRef.current;
    const target = nextBlocked(selectWaiting(current.pending, Date.now()), current.selectedId);
    if (target === undefined) toast.push('Nothing is waiting for you.', 'info');
    else open(target);
  }, [open, toast]);

  useEffect(() => {
    const disposers = [
      runtime.commands.register(
        {
          id: JUMP_NEXT_COMMAND_ID,
          title: 'Jump to next blocked agent',
          category: 'Navigation',
          handler: jumpNext,
        },
        { pluginId: 'host', layer: 'builtin', order: 15 },
      ),
      runtime.commands.registerKeybinding(
        {
          id: `builtin:${JUMP_NEXT_COMMAND_ID}`,
          commandId: JUMP_NEXT_COMMAND_ID,
          key: JUMP_NEXT_CHORD,
          allowInInput: true,
        },
        { pluginId: 'host', layer: 'builtin' },
      ),
    ];
    return () => {
      for (const dispose of disposers.reverse()) dispose();
    };
  }, [jumpNext, runtime]);

  const notifications = useAttentionNotifications({ pending, loaded, ports, onActivate: open });

  return useMemo(
    () => ({ pending, sessions, workspaces, open, jumpNext, notifications }),
    [jumpNext, notifications, open, pending, sessions, workspaces],
  );
}
