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
  readonly focusStep: (current: HTMLElement, delta: 1 | -1) => boolean;
}

const SidebarRowFocusContext = createContext<SidebarRowFocusRegistry | null>(null);

const NOOP_FOCUS = {
  focusEdge: (): boolean => false,
  focusStep: (): boolean => false,
} as const;

function sortedConnectedRows(set: Set<HTMLElement>): HTMLElement[] {
  const rows = [...set].filter((element) => element.isConnected);
  // Registered refs can mount/reorder independently; follow DOM order when
  // the comparator is available so "first" is visually first.
  rows.sort((a, b) => {
    if (a === b) return 0;
    const position = a.compareDocumentPosition(b);
    if ((position & 4) !== 0) return -1; // DOCUMENT_POSITION_FOLLOWING
    if ((position & 2) !== 0) return 1; // DOCUMENT_POSITION_PRECEDING
    return 0;
  });
  return rows;
}

export function SidebarRowFocusProvider({ children }: { readonly children: ReactNode }) {
  const rowsRef = useRef<Set<HTMLElement>>(new Set());

  const register = useCallback((element: HTMLElement): (() => void) => {
    rowsRef.current.add(element);
    return () => {
      rowsRef.current.delete(element);
    };
  }, []);

  const focusEdge = useCallback((edge: SidebarRowEdge): boolean => {
    const rows = sortedConnectedRows(rowsRef.current);
    const target = edge === 'first' ? rows[0] : rows[rows.length - 1];
    if (target === undefined) return false;
    target.focus();
    return true;
  }, []);

  const focusStep = useCallback((current: HTMLElement, delta: 1 | -1): boolean => {
    const rows = sortedConnectedRows(rowsRef.current);
    const idx = rows.indexOf(current);
    if (idx < 0 || rows.length === 0) return false;
    const next = rows[(idx + delta + rows.length) % rows.length];
    if (next === undefined) return false;
    next.focus();
    return true;
  }, []);

  const value = useMemo<SidebarRowFocusRegistry>(
    () => ({ register, focusEdge, focusStep }),
    [focusEdge, focusStep, register],
  );
  return <SidebarRowFocusContext.Provider value={value}>{children}</SidebarRowFocusContext.Provider>;
}

/** Arrow-key target lookup for the sidebar search field and rows (no-op outside provider). */
export function useSidebarRowFocus(): Pick<SidebarRowFocusRegistry, 'focusEdge' | 'focusStep'> {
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
