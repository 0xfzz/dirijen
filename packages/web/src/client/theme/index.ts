// Theme preference: an explicit light/dark choice is persisted; "system"
// clears that choice and follows prefers-color-scheme. `.dark` on <html> is
// the only visual hook. index.html applies the same contract before the CSS
// loads; packages/web/index.html carries the matching storage key, query and
// class, so the pre-paint script and this module cannot drift.

import {
  createBrowserStorage,
  readStorageItem,
  removeStorageItem,
  writeStorageItem,
} from '../lib/storage.ts';

export type Theme = 'light' | 'dark';
export type ThemePreference = Theme | 'system';

export const THEME_STORAGE_KEY = 'dirijen-web:theme';

const LIGHT_QUERY = '(prefers-color-scheme: light)';
const DARK_CLASS = 'dark';

export function storedThemePreference(): ThemePreference | null {
  const value = readStorageItem(createBrowserStorage(), THEME_STORAGE_KEY);
  return value === 'light' || value === 'dark' ? value : null;
}

export function systemTheme(): Theme {
  return window.matchMedia(LIGHT_QUERY).matches ? 'light' : 'dark';
}

export function resolveTheme(preference: ThemePreference | null, system: Theme): Theme {
  return preference === 'light' || preference === 'dark' ? preference : system;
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

export function applyTheme(theme: Theme): void {
  document.documentElement.classList.toggle(DARK_CLASS, theme === 'dark');
}

export function setThemePreference(preference: ThemePreference): void {
  const storage = createBrowserStorage();
  if (preference === 'system') removeStorageItem(storage, THEME_STORAGE_KEY);
  else writeStorageItem(storage, THEME_STORAGE_KEY, preference);
  applyTheme(resolveTheme(preference, systemTheme()));
}

/** Call once at startup, after the pre-paint script has already applied the class. */
export function initTheme(): void {
  applyTheme(resolveTheme(storedThemePreference(), systemTheme()));
  // Follow the OS only while the user has not made an explicit choice.
  const media = window.matchMedia(LIGHT_QUERY);
  media.addEventListener('change', () => {
    if (storedThemePreference() === null) applyTheme(systemTheme());
  });
}
