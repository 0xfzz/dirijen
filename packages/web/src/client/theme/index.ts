// Theme preference: an explicit light/dark choice is persisted; "system"
// clears that choice and follows prefers-color-scheme. `.dark` on <html> is
// the only visual hook. index.html applies the same contract before the CSS
// loads; packages/web/index.html carries the matching storage key, query and
// class, so the pre-paint script and this module cannot drift.

import {
  createBrowserStorage,
  getRegisteredThemes,
  readStorageItem,
  removeStorageItem,
  writeStorageItem,
} from '@dirijen/web-sdk/client';
import {
  parseStoredThemePreference,
  registeredThemeClassPlan,
  resolveTheme,
  type Theme,
  type ThemePreference,
  themeStorageAction,
} from '../lib/theme-preference.ts';

export type { Theme, ThemePreference } from '../lib/theme-preference.ts';
export { resolveTheme } from '../lib/theme-preference.ts';

export const THEME_STORAGE_KEY = 'dirijen-web:theme';
export const REGISTERED_THEME_STORAGE_KEY = 'dirijen-web:registered-theme';

const LIGHT_QUERY = '(prefers-color-scheme: light)';
const DARK_CLASS = 'dark';

export function storedThemePreference(): ThemePreference | null {
  return parseStoredThemePreference(readStorageItem(createBrowserStorage(), THEME_STORAGE_KEY));
}

export function storedRegisteredThemeId(): string | null {
  return readStorageItem(createBrowserStorage(), REGISTERED_THEME_STORAGE_KEY);
}

export function systemTheme(): Theme {
  return window.matchMedia(LIGHT_QUERY).matches ? 'light' : 'dark';
}

export function activeTheme(): Theme {
  return document.documentElement.classList.contains(DARK_CLASS) ? 'dark' : 'light';
}

/** Observe class mutations on <html> so imperative embeds track light/dark switches. */
export function subscribeTheme(listener: () => void): () => void {
  const observer = new MutationObserver(() => listener());
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
  return () => observer.disconnect();
}

export function applyRegisteredThemeClasses(selectedId: string | null): void {
  const root = document.documentElement;
  const plan = registeredThemeClassPlan(getRegisteredThemes(), selectedId);
  for (const className of plan.remove) {
    root.classList.remove(className);
  }
  if (plan.add !== null) root.classList.add(plan.add);
}

export function setRegisteredTheme(themeId: string | null): void {
  const storage = createBrowserStorage();
  if (themeId === null) removeStorageItem(storage, REGISTERED_THEME_STORAGE_KEY);
  else writeStorageItem(storage, REGISTERED_THEME_STORAGE_KEY, themeId);
  applyRegisteredThemeClasses(themeId);
}

export function applyTheme(theme: Theme): void {
  document.documentElement.classList.toggle(DARK_CLASS, theme === 'dark');
}

export function setThemePreference(preference: ThemePreference): void {
  const storage = createBrowserStorage();
  const action = themeStorageAction(preference);
  if (action.op === 'remove') removeStorageItem(storage, THEME_STORAGE_KEY);
  else writeStorageItem(storage, THEME_STORAGE_KEY, action.value);
  applyTheme(resolveTheme(preference, systemTheme()));
}

/** Call once at startup, after the pre-paint script has already applied the class. */
export function initTheme(): void {
  applyTheme(resolveTheme(storedThemePreference(), systemTheme()));
  applyRegisteredThemeClasses(storedRegisteredThemeId());
  // Follow the OS only while the user has not made an explicit choice.
  const media = window.matchMedia(LIGHT_QUERY);
  media.addEventListener('change', () => {
    if (storedThemePreference() === null) applyTheme(systemTheme());
  });
}
