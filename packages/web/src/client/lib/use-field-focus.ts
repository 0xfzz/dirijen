import { type RefObject, useCallback } from 'react';

/**
 * Focus a field inside a scoped container (such as a `<form>`) without global
 * `document.getElementById(...)` lookups that can collide in multi-pane mode.
 */
export function useFieldFocus(containerRef: RefObject<HTMLElement | null>) {
  return useCallback(
    (fieldId: string): void => {
      const root = containerRef.current;
      if (root === null) return;
      const escaped =
        typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(fieldId) : fieldId;
      root.querySelector<HTMLElement>(`#${escaped}`)?.focus();
    },
    [containerRef],
  );
}
