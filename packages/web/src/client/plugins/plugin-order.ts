/**
 * Pure plugin ordering and browser-safe-mode URL decisions.
 *
 * Extracted from `plugins/use-plugins-manager.ts` so list reordering bounds and
 * the safeMode query toggle can be modeled without React or window navigation.
 */
export interface OrderedPlugin {
  readonly id: string;
}

/** Move one plugin by `delta` positions; out-of-range moves are no-ops (null). */
export function movePluginOrder<T extends OrderedPlugin>(
  plugins: readonly T[],
  index: number,
  delta: -1 | 1,
): T[] | null {
  const nextIndex = index + delta;
  if (index < 0 || index >= plugins.length || nextIndex < 0 || nextIndex >= plugins.length) return null;
  const ordered = [...plugins];
  const [moved] = ordered.splice(index, 1);
  if (moved === undefined) return null;
  ordered.splice(nextIndex, 0, moved);
  return ordered;
}

/** Toggle `?safeMode=1` on a current browser URL and return the target href. */
export function safeModeToggleHref(currentHref: string, browserSafeMode: boolean): string {
  const url = new URL(currentHref);
  if (browserSafeMode) url.searchParams.delete('safeMode');
  else url.searchParams.set('safeMode', '1');
  return url.toString();
}
