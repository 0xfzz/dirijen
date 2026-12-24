/**
 * Pure platform detection for `lib/platform.ts`.
 *
 * The production module captures the detected platform once at import time;
 * keeping the user-agent test pure lets Apple/non-Apple behavior be modeled.
 */
const APPLE_UA_RE = /mac|iphone|ipad|ipod/i;

/** True when a user agent names an Apple platform (macOS, iOS, iPadOS). */
export function isAppleUserAgent(userAgent: string | null | undefined): boolean {
  return typeof userAgent === 'string' && APPLE_UA_RE.test(userAgent);
}

/** Primary modifier key glyph for the detected platform. */
export function modKeyLabelFor(isApple: boolean): '⌘' | 'Ctrl' {
  return isApple ? '⌘' : 'Ctrl';
}
