/**
 * Explicit history bound for formal models whose production activation epoch
 * increases indefinitely. This limits test actions, never production behavior
 * or the lifecycle assertions evaluated on the reachable states.
 */
export const MAX_ATTEMPTS_PER_PLUGIN = 2;

export interface BoundedActivationHistory {
  admit(operation: string, pluginId: string): boolean;
  holds(): boolean;
}

/** One initial attempt and one retry/reactivation per operation and plugin. */
export function createBoundedActivationHistory(): BoundedActivationHistory {
  const attempts = new Map<string, number>();
  return {
    admit(operation, pluginId) {
      const key = `${operation}:${pluginId}`;
      const attempted = (attempts.get(key) ?? 0) + 1;
      if (attempted > MAX_ATTEMPTS_PER_PLUGIN) return false;
      attempts.set(key, attempted);
      return true;
    },
    holds() {
      for (const attempted of attempts.values()) {
        if (attempted < 1 || attempted > MAX_ATTEMPTS_PER_PLUGIN) return false;
      }
      return true;
    },
  };
}
