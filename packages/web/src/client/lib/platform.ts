/** True on Apple platforms (macOS, iOS, iPadOS). */
export const IS_APPLE_PLATFORM =
  typeof navigator !== 'undefined' && /mac|iphone|ipad|ipod/i.test(navigator.userAgent ?? '');

/** Primary modifier key glyph (`⌘` on Apple platforms, `Ctrl` otherwise). */
export function modKeyLabel(): '⌘' | 'Ctrl' {
  return IS_APPLE_PLATFORM ? '⌘' : 'Ctrl';
}
