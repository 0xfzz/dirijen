/**
 * Injectable keydown binding port used by feature hooks instead of raw
 * `window.addEventListener('keydown')`, with a feature-detected browser default.
 * Matchers use the shared keybinding chord semantics (`mod+f` = Ctrl/Cmd+F).
 */

export interface KeyboardListenerTarget {
  addEventListener(type: 'keydown', listener: (event: KeyboardEvent) => void): void;
  removeEventListener(type: 'keydown', listener: (event: KeyboardEvent) => void): void;
}

export interface KeyboardPort {
  bindKeydown(listener: (event: KeyboardEvent) => void): () => void;
}

export function createKeyboardPort(target?: KeyboardListenerTarget | null): KeyboardPort {
  return {
    bindKeydown(listener) {
      const resolved = target ?? defaultKeyboardTarget();
      if (resolved === null) return () => {};
      resolved.addEventListener('keydown', listener);
      return () => resolved.removeEventListener('keydown', listener);
    },
  };
}

function defaultKeyboardTarget(): KeyboardListenerTarget | null {
  const candidate = globalThis as {
    readonly addEventListener?: KeyboardListenerTarget['addEventListener'];
    readonly removeEventListener?: KeyboardListenerTarget['removeEventListener'];
    readonly window?: {
      readonly addEventListener?: KeyboardListenerTarget['addEventListener'];
      readonly removeEventListener?: KeyboardListenerTarget['removeEventListener'];
    };
  };
  if (
    typeof candidate.addEventListener === 'function' &&
    typeof candidate.removeEventListener === 'function'
  ) {
    return {
      addEventListener: candidate.addEventListener.bind(globalThis),
      removeEventListener: candidate.removeEventListener.bind(globalThis),
    };
  }
  const win = candidate.window;
  if (
    win !== undefined &&
    typeof win.addEventListener === 'function' &&
    typeof win.removeEventListener === 'function'
  ) {
    return {
      addEventListener: win.addEventListener.bind(win),
      removeEventListener: win.removeEventListener.bind(win),
    };
  }
  return null;
}
