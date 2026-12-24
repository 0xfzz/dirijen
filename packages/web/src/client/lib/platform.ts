import { isAppleUserAgent, modKeyLabelFor } from './platform-detect.ts';

/** True on Apple platforms (macOS, iOS, iPadOS). */
export const IS_APPLE_PLATFORM =
  typeof navigator !== 'undefined' && isAppleUserAgent(navigator.userAgent ?? '');

/** Primary modifier key glyph (`⌘` on Apple platforms, `Ctrl` otherwise). */
export function modKeyLabel(): '⌘' | 'Ctrl' {
  return modKeyLabelFor(IS_APPLE_PLATFORM);
}
