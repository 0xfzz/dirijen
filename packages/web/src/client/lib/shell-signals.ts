/**
 * Typed cross-tree signals for the shell.
 *
 * These used to be untyped `window.dispatchEvent(new CustomEvent('dirijen:…'))`
 * strings: a typo in the producer or the listener failed silently, and the payload
 * was `unknown` at every hop. One module owns the vocabulary instead.
 */

type Listener<T> = (value: T) => void;

function createSignal<T>() {
  const listeners = new Set<Listener<T>>();
  return {
    emit(value: T): void {
      for (const listener of [...listeners]) listener(value);
    },
    subscribe(listener: Listener<T>): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/** "Focus the sidebar conversation filter" (⌘K). */
export const focusSearchSignal = createSignal<void>();

/** "The touch pane-swipe mode changed elsewhere; re-read it." */
export const paneSwipeModeSignal = createSignal<void>();
