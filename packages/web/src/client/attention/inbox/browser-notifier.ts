/**
 * Notification API adapter. Browsers that refuse `new Notification()` (Android)
 * go through the service worker, which reports the click back with a message.
 */
import type { AttentionNotifier, PageFocusPort } from './notification-port.ts';

/** Message `pwa/sw.js` posts when one of its notifications is clicked. */
export const NOTIFICATION_CLICK_MESSAGE = 'dirijen:notification-click';

const NOTIFICATION_ICON = '/icons/icon-192.png';

export interface NotificationHandle {
  onclick: ((event: Event) => void) | null;
  close(): void;
}

export interface NotificationApi {
  readonly permission: NotificationPermission;
  requestPermission(): Promise<NotificationPermission>;
  new (title: string, options?: NotificationOptions): NotificationHandle;
}

export interface NotificationWorkerApi {
  getRegistration(): Promise<
    { showNotification(title: string, options?: NotificationOptions): Promise<void> } | undefined
  >;
  addEventListener(type: 'message', listener: (event: { readonly data?: unknown }) => void): void;
}

export interface NotificationHost {
  readonly api?: NotificationApi | undefined;
  readonly worker?: NotificationWorkerApi | undefined;
}

function browserHost(): NotificationHost {
  return {
    api: typeof Notification === 'undefined' ? undefined : Notification,
    worker: typeof navigator === 'undefined' ? undefined : navigator.serviceWorker,
  };
}

function clickedTag(data: unknown): string | null {
  if (typeof data !== 'object' || data === null || !('type' in data) || !('tag' in data)) return null;
  return data.type === NOTIFICATION_CLICK_MESSAGE && typeof data.tag === 'string' ? data.tag : null;
}

export function createBrowserNotifier(host: NotificationHost = browserHost()): AttentionNotifier {
  const { api, worker } = host;
  const activations = new Map<string, () => void>();
  let listening = false;

  const listenForClicks = (container: NotificationWorkerApi): void => {
    if (listening) return;
    listening = true;
    container.addEventListener('message', (event) => {
      const tag = clickedTag(event.data);
      if (tag !== null) activations.get(tag)?.();
    });
  };

  return {
    permission: () => api?.permission ?? 'unsupported',

    async requestPermission() {
      if (api === undefined) return 'unsupported';
      try {
        return await api.requestPermission();
      } catch {
        return api.permission;
      }
    },

    async deliver(notice, onActivate) {
      if (api === undefined || api.permission !== 'granted') return;
      const options = { body: notice.body, tag: notice.tag, icon: NOTIFICATION_ICON };
      try {
        const shown = new api(notice.title, options);
        shown.onclick = () => {
          shown.close();
          onActivate();
        };
      } catch {
        const registration = await worker?.getRegistration();
        if (worker === undefined || registration === undefined) return;
        listenForClicks(worker);
        activations.set(notice.tag, onActivate);
        await registration.showNotification(notice.title, options);
      }
    },
  };
}

export const browserPageFocus: PageFocusPort = {
  isFocused: () =>
    typeof document !== 'undefined' && document.visibilityState === 'visible' && document.hasFocus(),
  focus: () => {
    if (typeof window !== 'undefined') window.focus();
  },
};
