export type QuickPromptManageListener = (sessionId: string | undefined) => void;

/** Activation-scoped event channel replacing the old module-global listener set. */
export class QuickPromptManagerChannel {
  #listeners = new Set<QuickPromptManageListener>();
  #closed = false;

  subscribe(listener: QuickPromptManageListener): () => void {
    if (this.#closed) return () => {};
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  open(sessionId?: string): void {
    if (this.#closed) return;
    for (const listener of [...this.#listeners]) listener(sessionId);
  }

  clear(): void {
    this.#closed = true;
    this.#listeners.clear();
  }
}
