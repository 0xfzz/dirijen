/**
 * Single source of truth for theme/animation persistence and pre-paint hooks.
 *
 * `prepaint.js` is rendered from this contract by `prepaint-source.ts`, and the
 * runtime modules (`store.ts`, `animations.ts`, `theme-controller.ts`) import
 * the same keys, queries, class/attribute names, and option labels.
 */
import {
  ANIMATIONS_ATTRIBUTE,
  ANIMATIONS_STORAGE_KEY,
  animationsAttributeValue,
} from '../lib/motion-preference.ts';
import { REGISTERED_THEME_STORAGE_KEY, THEME_STORAGE_KEY } from '../lib/storage-keys.ts';
import type { Theme, ThemePreference } from '../lib/theme-preference.ts';

export {
  ANIMATIONS_ATTRIBUTE,
  ANIMATIONS_STORAGE_KEY,
  animationsAttributeValue,
  REGISTERED_THEME_STORAGE_KEY,
  THEME_STORAGE_KEY,
};

export const DEFAULT_THEME_PREFERENCE: ThemePreference = 'system';
export const LIGHT_QUERY = '(prefers-color-scheme: light)';
export const DARK_CLASS = 'dark';
export const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';

export interface ThemeOptionDescriptor {
  readonly value: ThemePreference;
  /** Settings control label. */
  readonly label: string;
  /** Compact header-menu label. */
  readonly menuLabel: string;
  readonly hint: string;
}

export const THEME_OPTIONS = [
  { value: 'light', label: 'Light', menuLabel: 'Light', hint: 'Bright background' },
  { value: 'dark', label: 'Dark', menuLabel: 'Dark', hint: 'Dark background' },
  { value: 'system', label: 'System', menuLabel: 'System', hint: 'Match your device' },
] as const satisfies readonly ThemeOptionDescriptor[];

export function themeOptionFor(preference: ThemePreference): ThemeOptionDescriptor {
  return THEME_OPTIONS.find((option) => option.value === preference) ?? THEME_OPTIONS[2];
}

export function themeOptionLabel(
  preference: ThemePreference,
  surface: 'settings' | 'menu' = 'settings',
): string {
  const option = themeOptionFor(preference);
  return surface === 'menu' ? option.menuLabel : option.label;
}

/** Values embedded into the generated pre-paint script. */
export const PREPAINT_CONTRACT = {
  themeStorageKey: THEME_STORAGE_KEY,
  animationsStorageKey: ANIMATIONS_STORAGE_KEY,
  lightQuery: LIGHT_QUERY,
  darkClass: DARK_CLASS,
  lightStoredValue: 'light' satisfies Theme,
  darkStoredValue: 'dark' satisfies Theme,
  animationsAttribute: ANIMATIONS_ATTRIBUTE,
  animationsOnValue: animationsAttributeValue(true),
  animationsOffValue: animationsAttributeValue(false),
} as const;
