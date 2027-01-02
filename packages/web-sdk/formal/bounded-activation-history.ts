/**
 * Explicit history bound for formal models whose production activation epoch
 * increases indefinitely. This limits test actions, never production behavior
 * or the lifecycle assertions evaluated on the reachable states.
 */
export const MAX_ATTEMPTS_PER_PLUGIN = 2;

export interface BoundedActivationHistory {
  admit(operation: string, pluginId: string): boolean;
  /** Whether `admit` would now refuse; lets a model count only calls that ran. */
  exhausted(operation: string, pluginId: string): boolean;
  holds(): boolean;
}

/**
 * One initial attempt and one retry/reactivation per operation and plugin.
 * Naming the plugins fixes the counter order, so the same counts reached in a
 * different order are one state.
 */
export function createBoundedActivationHistory(plugins: readonly string[] = []): BoundedActivationHistory {
  const attempts = new Map<string, number>(
    plugins.flatMap((id) => [
      [`enable:${id}`, 0],
      [`disable:${id}`, 0],
    ]),
  );
  return {
    admit(operation, pluginId) {
      const key = `${operation}:${pluginId}`;
      const attempted = (attempts.get(key) ?? 0) + 1;
      if (attempted > MAX_ATTEMPTS_PER_PLUGIN) return false;
      attempts.set(key, attempted);
      return true;
    },
    exhausted(operation, pluginId) {
      return (attempts.get(`${operation}:${pluginId}`) ?? 0) >= MAX_ATTEMPTS_PER_PLUGIN;
    },
    holds() {
      for (const attempted of attempts.values()) {
        if (attempted < 0 || attempted > MAX_ATTEMPTS_PER_PLUGIN) return false;
      }
      return true;
    },
  };
}
