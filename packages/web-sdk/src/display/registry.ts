/**
 * The Unified Display Translation Adapter runtime.
 *
 * A `DisplayAdapter` is an ordered chain of `DisplayTranslator`s. Resolution:
 *
 *   1. keep only translators that match the input (domain/kind/surface + `match`);
 *   2. order them by `priority` **descending** (plugin translators > 0 run before
 *      the built-ins at 0), breaking ties by `id` for determinism;
 *   3. invoke the first, handing it a `next()` continuation so it may delegate to,
 *      enrich, or wrap the rest of the chain.
 *
 * `register` returns an unsubscribe function so a plugin can be hot-unloaded and
 * leave no translator behind. Nothing here touches React, so it is testable in a
 * plain `node:test` file and reusable by any host.
 */
import type { DisplayInput, DisplayTranslator, DisplayUnit } from './types.ts';

export interface DisplayAdapter {
  readonly translators: readonly DisplayTranslator[];
  /** Translate one input, or `null` when no translator claims it. */
  translate(input: DisplayInput, sdk?: unknown): DisplayUnit | null;
  /** Add a translator at runtime; returns an unsubscribe. */
  register(translator: DisplayTranslator): () => void;
  /** Subscribe to translator registration/removal changes. */
  subscribe(listener: () => void): () => void;
  /** Monotonic snapshot version for useSyncExternalStore. */
  getSnapshot(): number;
}

function matches(translator: DisplayTranslator, input: DisplayInput): boolean {
  if (translator.domains !== undefined && !translator.domains.includes(input.domain)) return false;
  if (translator.kinds !== undefined && !translator.kinds.includes(input.kind)) return false;
  if (translator.surfaces !== undefined && !translator.surfaces.includes(input.surface)) return false;
  if (translator.match !== undefined && !translator.match(input)) return false;
  return true;
}

/** Sort a copy: higher priority first, then ascending id for a stable order. */
export function orderTranslators(translators: readonly DisplayTranslator[]): DisplayTranslator[] {
  return [...translators].sort((a, b) => {
    const byPriority = (b.priority ?? 0) - (a.priority ?? 0);
    if (byPriority !== 0) return byPriority;
    return a.id.localeCompare(b.id);
  });
}

export function createDisplayAdapter(initial: readonly DisplayTranslator[] = []): DisplayAdapter {
  const list = [...initial];
  let ordered = orderTranslators(list);
  const listeners = new Set<() => void>();
  let version = 0;

  const notify = (): void => {
    ordered = orderTranslators(list);
    version += 1;
    for (const listener of listeners) {
      listener();
    }
  };

  return {
    get translators() {
      return ordered;
    },

    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    getSnapshot() {
      return version;
    },

    register(translator) {
      list.push(translator);
      notify();
      return () => {
        const index = list.indexOf(translator);
        if (index >= 0) {
          list.splice(index, 1);
          notify();
        }
      };
    },

    translate(input, sdk) {
      const chain: DisplayTranslator[] = [];
      for (const translator of ordered) {
        if (matches(translator, input)) chain.push(translator);
      }
      let index = 0;
      const next = (): DisplayUnit | null => {
        const translator = chain[index++];
        if (translator === undefined) return null;
        // A translator that throws must not take the whole render down; treat it
        // as a miss so the next link (usually the built-in) still runs.
        try {
          return translator.translate(input, next, sdk) ?? null;
        } catch {
          return next();
        }
      };
      return next();
    },
  };
}
