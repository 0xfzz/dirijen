/**
 * The delivery port for attention notifications.
 *
 * The inbox depends on this, never on the Notification API, so another channel
 * (Web Push, a native shell) can be added as a second implementation.
 */

export type NotificationPermissionState = 'unsupported' | 'default' | 'denied' | 'granted';

/** What is shown. It must not carry session content (see `announce-model.ts`). */
export interface AttentionNotice {
  readonly title: string;
  readonly body: string;
  /** Replaces an earlier notification with the same tag. */
  readonly tag: string;
}

export interface AttentionNotifier {
  permission(): NotificationPermissionState;
  /** Call from a user gesture: browsers refuse or ignore the prompt otherwise. */
  requestPermission(): Promise<NotificationPermissionState>;
  deliver(notice: AttentionNotice, onActivate: () => void): Promise<void>;
}

/** Whether the person is looking at this page, and how to bring it forward. */
export interface PageFocusPort {
  isFocused(): boolean;
  focus(): void;
}
