import { useCallback, useState } from 'react';
import {
  browserStorage,
  loadShellLayout,
  type ShellLayout,
  saveShellLayout,
} from '../runtime/shell-layout.ts';

export interface ShellLayoutState {
  /** The stored split, or `null` when the panel defaults should be used. */
  layout: ShellLayout | null;
  /** Persist a new split. Best-effort: a denied store leaves the UI usable. */
  remember: (next: ShellLayout) => void;
}

/** The wide-screen panel split, loaded once and persisted under `dirijen-web:`. */
export function useShellLayout(): ShellLayoutState {
  const [layout, setLayout] = useState<ShellLayout | null>(() => loadShellLayout(browserStorage()));
  const remember = useCallback((next: ShellLayout) => {
    saveShellLayout(browserStorage(), next);
    setLayout(next);
  }, []);
  return { layout, remember };
}
