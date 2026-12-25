/**
 * Registered row refs for sidebar keyboard navigation.
 *
 * Search-input arrow keys focus the first/last session row through this
 * registry instead of scraping `document.querySelectorAll` across the page.
 */
import { createContext, type ReactNode, useCallback, useContext, useMemo, useRef } from 'react';

export type SidebarRowEdge = 'first' | 'last';

interface SidebarRowFocusRegistry {
  readonly register: (element: HTMLElement) => () => void;
  readonly focusEdge: (edge: SidebarRowEdge) => boolean;
}

const SidebarRowFocusContext = createContext<SidebarRowFocusRegistry | null>(null);

const NOOP_FOCUS = {
  focusEdge: (): boolean => false,
} as const;

export function SidebarRowFocusProvider({ children }: { readonly children: ReactNode }) {
  const rowsRef = useRef<Set<HTMLElement>>(new Set());

  const register = useCallback((element: HTMLElement): (() => void) => {
    rowsRef.current.add(element);
    return () => {
      rowsRef.current.delete(element);
    };
  }, []);

  const focusEdge = useCallback((edge: SidebarRowEdge): boolean => {
    const rows = [...rowsRef.current].filter((element) => element.isConnected);
    if (rows.length === 0) return false;
    // Registered refs can mount/reorder independently; follow DOM order when
    // the comparator is available so "first" is visually first.
    rows.sort((a, b) => {
      if (a === b) return 0;
      const position = a.compareDocumentPosition(b);
      if ((position & 4) !== 0) return -1; // DOCUMENT_POSITION_FOLLOWING
      if ((position & 2) !== 0) return 1; // DOCUMENT_POSITION_PRECEDING
      return 0;
    });
    const target = edge === 'first' ? rows[0] : rows[rows.length - 1];
    if (target === undefined) return false;
    target.focus();
    return true;
  }, []);

  const value = useMemo<SidebarRowFocusRegistry>(() => ({ register, focusEdge }), [focusEdge, register]);
  return <SidebarRowFocusContext.Provider value={value}>{children}</SidebarRowFocusContext.Provider>;
}

/** Arrow-key target lookup for the sidebar search field (no-op outside provider). */
export function useSidebarRowFocus(): Pick<SidebarRowFocusRegistry, 'focusEdge'> {
  return useContext(SidebarRowFocusContext) ?? NOOP_FOCUS;
}

/** Callback-ref registration for a session row button. */
export function useRegisterSidebarRow(): (element: HTMLElement | null) => void {
  const registry = useContext(SidebarRowFocusContext);
  const cleanupRef = useRef<(() => void) | null>(null);
  return useCallback(
    (element: HTMLElement | null): void => {
      cleanupRef.current?.();
      cleanupRef.current = null;
      if (element !== null && registry !== null) {
        cleanupRef.current = registry.register(element);
      }
    },
    [registry],
  );
}
