/**
 * Narrow DOM adapter for measuring the live composer shell from the floating
 * crew lifecycle surface. Keeping the global lookup here isolates the only
 * document query in the lifecycle views behind an injectable port.
 */
export interface ComposerShellPort {
  findShell(): HTMLElement | null;
}

export const browserComposerShellPort: ComposerShellPort = {
  findShell(): HTMLElement | null {
    if (typeof document === 'undefined') return null;
    return document.querySelector<HTMLElement>('[data-ui="composer-shell"]');
  },
};
