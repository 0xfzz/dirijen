// Theme preference: an explicit light/dark choice is persisted; "system"
// clears that choice and follows prefers-color-scheme. `.dark` on <html> is
// the only visual hook. The generated pre-paint script reads the same storage
// keys/query/class from `theme-contract.ts`, so module and prepaint cannot drift.
import {
  createBrowserStorage,
  getRegisteredThemes as getDefaultRegisteredThemes,
  readStorageItem,
  removeStorageItem,
  writeStorageItem,
} from '@dirijen/web-sdk/client';
import {
  parseStoredThemePreference,
  type RegisteredThemeLike,
  registeredThemeClassPlan,
  resolveTheme,
  type Theme,
  type ThemePreference,
  themeStorageAction,
} from '../lib/theme-preference.ts';
import {
  DARK_CLASS,
  DEFAULT_THEME_PREFERENCE,
  LIGHT_QUERY,
  REGISTERED_THEME_STORAGE_KEY,
  THEME_STORAGE_KEY,
} from './theme-contract.ts';

export type { Theme, ThemePreference } from '../lib/theme-preference.ts';
export { resolveTheme } from '../lib/theme-preference.ts';
export { REGISTERED_THEME_STORAGE_KEY, THEME_STORAGE_KEY } from './theme-contract.ts';

export interface ThemeSnapshot {
  readonly preference: ThemePreference;
  readonly registeredThemeId: string | null;
}

const SERVER_SNAPSHOT: ThemeSnapshot = Object.freeze({
  preference: DEFAULT_THEME_PREFERENCE,
  registeredThemeId: null,
});
let snapshot: ThemeSnapshot | null = null;
const storeListeners = new Set<() => void>();

function hasDom(): boolean {
  return typeof window !== 'undefined' && typeof document !== 'undefined';
}

function readSnapshotFromStorage(): ThemeSnapshot {
  return {
    preference: storedThemePreference() ?? DEFAULT_THEME_PREFERENCE,
    registeredThemeId: storedRegisteredThemeId(),
  };
}

function commitSnapshot(next: ThemeSnapshot): void {
  if (
    snapshot !== null &&
    snapshot.preference === next.preference &&
    snapshot.registeredThemeId === next.registeredThemeId
  ) {
    return;
  }
  snapshot = Object.freeze(next);
  for (const listener of [...storeListeners]) listener();
}

export function subscribeThemeStore(listener: () => void): () => void {
  storeListeners.add(listener);
  return () => {
    storeListeners.delete(listener);
  };
}

export function themeStoreSnapshot(): ThemeSnapshot {
  if (!hasDom()) return SERVER_SNAPSHOT;
  if (snapshot === null) snapshot = Object.freeze(readSnapshotFromStorage());
  return snapshot;
}

export function themeStoreServerSnapshot(): ThemeSnapshot {
  return SERVER_SNAPSHOT;
}

export function storedThemePreference(): ThemePreference | null {
  return parseStoredThemePreference(readStorageItem(createBrowserStorage(), THEME_STORAGE_KEY));
}

export function storedRegisteredThemeId(): string | null {
  return readStorageItem(createBrowserStorage(), REGISTERED_THEME_STORAGE_KEY);
}

export function systemTheme(): Theme {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return 'dark';
  return window.matchMedia(LIGHT_QUERY).matches ? 'light' : 'dark';
}

export function activeTheme(): Theme {
  if (typeof document === 'undefined') return 'light';
  return document.documentElement.classList.contains(DARK_CLASS) ? 'dark' : 'light';
}

/** Observe class mutations on <html> so imperative embeds track light/dark switches. */
export function subscribeTheme(listener: () => void): () => void {
  if (typeof document === 'undefined') return () => {};
  const observer = new MutationObserver(() => listener());
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
  return () => observer.disconnect();
}

export function applyRegisteredThemeClasses(
  selectedId: string | null,
  themes: readonly RegisteredThemeLike[] = getDefaultRegisteredThemes(),
): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  const plan = registeredThemeClassPlan(themes, selectedId);
  for (const className of plan.remove) {
    root.classList.remove(className);
  }
  if (plan.add !== null) root.classList.add(plan.add);
}

export function setRegisteredTheme(
  themeId: string | null,
  themes: readonly RegisteredThemeLike[] = getDefaultRegisteredThemes(),
): void {
  const base = themeStoreSnapshot();
  const storage = createBrowserStorage();
  if (themeId === null) removeStorageItem(storage, REGISTERED_THEME_STORAGE_KEY);
  else writeStorageItem(storage, REGISTERED_THEME_STORAGE_KEY, themeId);
  applyRegisteredThemeClasses(themeId, themes);
  if (hasDom()) commitSnapshot({ ...base, registeredThemeId: themeId });
}

export function applyTheme(theme: Theme): void {
  if (typeof document === 'undefined') return;
  document.documentElement.classList.toggle(DARK_CLASS, theme === 'dark');
}

export function setThemePreference(preference: ThemePreference): void {
  const base = themeStoreSnapshot();
  const storage = createBrowserStorage();
  const action = themeStorageAction(preference);
  if (action.op === 'remove') removeStorageItem(storage, THEME_STORAGE_KEY);
  else writeStorageItem(storage, THEME_STORAGE_KEY, action.value);
  applyTheme(resolveTheme(preference, systemTheme()));
  if (hasDom()) commitSnapshot({ ...base, preference });
}

/** Call once at startup, after the pre-paint script has already applied the class. */
export function initTheme(): void {
  if (!hasDom()) return;
  applyTheme(resolveTheme(storedThemePreference(), systemTheme()));
  applyRegisteredThemeClasses(storedRegisteredThemeId());
  commitSnapshot(readSnapshotFromStorage());
  // Follow the OS only while the user has not made an explicit choice.
  const media = window.matchMedia(LIGHT_QUERY);
  media.addEventListener('change', () => {
    if (storedThemePreference() === null) applyTheme(systemTheme());
  });
}
