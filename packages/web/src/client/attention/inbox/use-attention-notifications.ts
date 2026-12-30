/**
 * The opt-in preference for attention notifications, and announcing new asks
 * while this tab is not focused.
 */
import type { AttentionRequest } from '@dirijen/web-sdk';
import {
  createBrowserStorage,
  type KeyValueStorage,
  readStorageItem,
  writeStorageItem,
} from '@dirijen/web-sdk/client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ATTENTION_NOTIFICATIONS_STORAGE_KEY } from '../../lib/storage-keys.ts';
import { attentionNotice } from './announce-model.ts';
import { type AttentionAnnouncer, createAttentionAnnouncer } from './announcer.ts';
import { browserPageFocus, createBrowserNotifier } from './browser-notifier.ts';
import type { AttentionNotifier, NotificationPermissionState, PageFocusPort } from './notification-port.ts';

export type NotificationStatus = 'unsupported' | 'blocked' | 'on' | 'off';

export interface NotificationControls {
  readonly status: NotificationStatus;
  /** Flip the opt-in; asks the browser for permission, so call it from a click. */
  readonly toggle: () => Promise<NotificationStatus>;
}

export interface NotificationPorts {
  readonly notifier: AttentionNotifier;
  readonly page: PageFocusPort;
  readonly storage: KeyValueStorage;
}

export function browserNotificationPorts(): NotificationPorts {
  return { notifier: createBrowserNotifier(), page: browserPageFocus, storage: createBrowserStorage() };
}

const optedIn = (storage: KeyValueStorage): boolean =>
  readStorageItem(storage, ATTENTION_NOTIFICATIONS_STORAGE_KEY) === 'on';

export function notificationStatus(
  permission: NotificationPermissionState,
  preference: boolean,
): NotificationStatus {
  if (permission === 'unsupported') return 'unsupported';
  if (permission === 'denied') return 'blocked';
  return preference && permission === 'granted' ? 'on' : 'off';
}

export function useAttentionNotifications({
  pending,
  loaded,
  ports,
  onActivate,
}: {
  readonly pending: readonly AttentionRequest[];
  /** The first fetch has committed; what it held is not news. */
  readonly loaded: boolean;
  readonly ports: NotificationPorts;
  readonly onActivate: (ask: AttentionRequest) => void;
}): NotificationControls {
  const { notifier, page, storage } = ports;
  const [, setRevision] = useState(0);
  const onActivateRef = useRef(onActivate);
  onActivateRef.current = onActivate;
  const announcerRef = useRef<AttentionAnnouncer<AttentionRequest> | null>(null);

  useEffect(() => {
    const announcer = createAttentionAnnouncer<AttentionRequest>({
      announce: (due) => {
        const notice = attentionNotice(due);
        const oldest = due[0];
        if (notice === null || oldest === undefined || page.isFocused() || !optedIn(storage)) return;
        void notifier
          .deliver(notice, () => {
            page.focus();
            onActivateRef.current(oldest);
          })
          .catch(() => undefined);
      },
    });
    announcerRef.current = announcer;
    return () => {
      announcer.dispose();
      announcerRef.current = null;
    };
  }, [notifier, page, storage]);

  useEffect(() => {
    if (loaded) announcerRef.current?.update(pending);
  }, [loaded, pending]);

  const status = notificationStatus(notifier.permission(), optedIn(storage));

  const toggle = useCallback(async (): Promise<NotificationStatus> => {
    const enable = notificationStatus(notifier.permission(), optedIn(storage)) !== 'on';
    const permission = enable ? await notifier.requestPermission() : notifier.permission();
    const preference = enable && permission === 'granted';
    writeStorageItem(storage, ATTENTION_NOTIFICATIONS_STORAGE_KEY, preference ? 'on' : 'off');
    setRevision((revision) => revision + 1);
    return notificationStatus(permission, preference);
  }, [notifier, storage]);

  return useMemo(() => ({ status, toggle }), [status, toggle]);
}
