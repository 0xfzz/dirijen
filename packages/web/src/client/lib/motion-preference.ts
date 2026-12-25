/**
 * Pure animation-preference persistence and effective-motion resolution.
 *
 * Extracted from `theme/animations.ts` so storage parsing, pre-paint attribute
 * state, and the reduced-motion fallback can be modeled without a DOM.
 */
export { ANIMATIONS_STORAGE_KEY } from './storage-keys.ts';
export const ANIMATIONS_ATTRIBUTE = 'data-animations';
export const DEFAULT_ANIMATIONS_ENABLED = true;

export type AnimationsPreference = 'on' | 'off';

export function parseStoredAnimationsPreference(value: string | null): AnimationsPreference {
  return value === 'off' ? 'off' : 'on';
}

export function animationsEnabledFromStored(value: string | null): boolean {
  return parseStoredAnimationsPreference(value) === 'on';
}

export function animationsStorageValue(enabled: boolean): AnimationsPreference {
  return enabled ? 'on' : 'off';
}

/** Explicit on/off attribute value applied to <html> before paint. */
export function animationsAttributeValue(enabled: boolean): AnimationsPreference {
  return enabled ? 'on' : 'off';
}

/** User preference only disables motion; OS reduced-motion always wins too. */
export function effectiveAnimationsEnabled(userEnabled: boolean, prefersReducedMotion: boolean): boolean {
  return userEnabled && !prefersReducedMotion;
}
