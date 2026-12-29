/** Notify one key-scoped listener set without coupling persistence to observer failures. */
export function notifyPluginScopeListener(
  listeners: ReadonlyMap<string, ReadonlySet<() => void>>,
  composite: string,
  onError: ((error: unknown) => void) | undefined,
): void {
  const handlers = listeners.get(composite);
  if (handlers === undefined) return;
  for (const listener of [...handlers]) {
    try {
      listener();
    } catch (error) {
      onError?.(error);
    }
  }
}
