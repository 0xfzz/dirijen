/**
 * Single React controller for host theme state (color mode + plugin theme).
 *
 * Settings → Appearance and the shell/gallery `ThemeControl` consume this hook
 * so changing either surface updates the other immediately instead of each
 * keeping its own local copy of the persisted preference.
 */
import type { DirijenTheme } from '@dirijen/web-sdk/client';
import { useClientRuntime } from '@dirijen/web-sdk/client/plugins/react';
import { useEffect, useMemo, useSyncExternalStore } from 'react';
import type { ThemePreference } from '../lib/theme-preference.ts';
import {
  applyRegisteredThemeClasses,
  setRegisteredTheme,
  setThemePreference,
  subscribeThemeStore,
  themeStoreServerSnapshot,
  themeStoreSnapshot,
} from './index.ts';
import { THEME_OPTIONS, type ThemeOptionDescriptor } from './theme-contract.ts';

export interface ThemeController {
  readonly preference: ThemePreference;
  readonly registeredThemeId: string | null;
  readonly registeredThemes: readonly DirijenTheme[];
  readonly themeVersion: number;
  readonly options: readonly ThemeOptionDescriptor[];
  readonly setPreference: (preference: ThemePreference) => void;
  readonly setRegisteredTheme: (themeId: string | null) => void;
}

export function useThemeController(): ThemeController {
  const runtime = useClientRuntime();
  const snapshot = useSyncExternalStore(subscribeThemeStore, themeStoreSnapshot, themeStoreServerSnapshot);
  const themeVersion = useSyncExternalStore(
    runtime.theme.subscribe,
    runtime.theme.getSnapshot,
    runtime.theme.getSnapshot,
  );
  const registeredThemes = useMemo(() => {
    void themeVersion;
    return runtime.theme.getRegisteredThemes();
  }, [runtime, themeVersion]);

  useEffect(() => {
    applyRegisteredThemeClasses(snapshot.registeredThemeId, registeredThemes);
  }, [registeredThemes, snapshot.registeredThemeId]);

  return {
    preference: snapshot.preference,
    registeredThemeId: snapshot.registeredThemeId,
    registeredThemes,
    themeVersion,
    options: THEME_OPTIONS,
    setPreference: (preference) => setThemePreference(preference),
    setRegisteredTheme: (themeId) => setRegisteredTheme(themeId, registeredThemes),
  };
}
