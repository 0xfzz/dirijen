/**
 * Pure theme preference persistence and registered-theme class plan.
 *
 * Extracted from `theme/index.ts` so preference resolution, storage action,
 * and registered-theme class swapping can be modeled without a DOM.
 */
export type Theme = 'light' | 'dark';
export type ThemePreference = Theme | 'system';

export interface RegisteredThemeLike {
  readonly id: string;
  readonly className?: string | undefined;
}

export function resolveTheme(preference: ThemePreference | null, system: Theme): Theme {
  return preference === 'light' || preference === 'dark' ? preference : system;
}

/** A bare system preference is not persisted; only explicit light/dark is stored. */
export function parseStoredThemePreference(value: string | null): ThemePreference | null {
  return value === 'light' || value === 'dark' ? value : null;
}

export type ThemeStorageAction = { readonly op: 'remove' } | { readonly op: 'write'; readonly value: Theme };

/** `system` clears the stored choice and follows prefers-color-scheme again. */
export function themeStorageAction(preference: ThemePreference): ThemeStorageAction {
  return preference === 'system' ? { op: 'remove' } : { op: 'write', value: preference };
}

/** Remove every registered theme class, then add the selected theme's class (if any). */
export function registeredThemeClassPlan(
  registered: readonly RegisteredThemeLike[],
  selectedId: string | null,
): { readonly remove: string[]; readonly add: string | null } {
  const remove: string[] = [];
  for (const theme of registered) {
    if (theme.className !== undefined && theme.className !== '') remove.push(theme.className);
  }
  if (selectedId === null) return { remove, add: null };
  const active = registered.find((theme) => theme.id === selectedId);
  return { remove, add: active?.className ?? null };
}
