/**
 * Async hook pipeline (chain of responsibility) exposed to plugins as
 * `ctx.hooks`.
 *
 * Hooks intercept the kernel's server-side seams — session creation, prompt
 * dispatch, and event publication — so a plugin can validate, enrich, wrap, or
 * short-circuit behavior without editing host routes. Every hook is
 * `(payload, next) => Promise<payload>`: call `next()` to hand control to the
 * lower-priority hooks (and eventually the built-in behavior); return early to
 * take over.
 *
 * Deterministic ordering: higher `priority` runs first (outermost), ties break
 * on registration sequence. That mirrors the runtime rule for translators and
 * UI overrides, so "user plugins run before built-ins" holds everywhere.
 */

export type HookName =
  | 'session.beforeCreate'
  | 'session.afterCreate'
  | 'session.beforeUpdate'
  | 'session.afterUpdate'
  | 'session.beforeAction'
  | 'session.afterAction'
  | 'session.beforePrompt'
  | 'session.afterPrompt'
  | 'session.beforeDelete'
  | 'session.afterDelete'
  | 'session.beforeDraftSave'
  | 'session.afterDraftSave'
  | 'session.beforeDraftDelete'
  | 'session.afterDraftDelete'
  | 'attention.onRequest'
  | 'attention.beforeAnswer'
  | 'attention.afterAnswer'
  | 'workspace.beforeCreate'
  | 'workspace.afterCreate'
  | 'workspace.beforeUpdate'
  | 'workspace.afterUpdate'
  | 'workspace.beforeDelete'
  | 'workspace.afterDelete'
  | 'worktree.beforeCreate'
  | 'worktree.afterCreate'
  | 'worktree.beforeDelete'
  | 'worktree.afterDelete'
  | 'pane.beforeCreate'
  | 'pane.afterCreate'
  | 'pane.beforeUpdate'
  | 'pane.afterUpdate'
  | 'pane.beforeDelete'
  | 'pane.afterDelete'
  | 'attachment.beforeUpload'
  | 'attachment.afterUpload'
  | 'attachment.beforeDelete'
  | 'attachment.afterDelete'
  | 'policy.beforeUpdate'
  | 'policy.afterUpdate'
  | 'fs.beforeCreateDir'
  | 'fs.afterCreateDir'
  | 'plugin.beforeInstall'
  | 'plugin.afterInstall'
  | 'plugin.beforeEnable'
  | 'plugin.afterEnable'
  | 'plugin.beforeDisable'
  | 'plugin.afterDisable'
  | 'plugin.beforeReorder'
  | 'plugin.afterReorder'
  | 'plugin.beforeUpdateSettings'
  | 'plugin.afterUpdateSettings'
  | 'plugin.beforeUninstall'
  | 'plugin.afterUninstall'
  | 'messages.beforeRespond'
  | 'events.onPublish'
  // Plugin-owned hooks are namespaced as `plugin.<id>.<event>`.
  | `plugin.${string}`;

/** A chainable hook. Return `next(payload)` to continue, or a payload to stop. */
export type HookHandler<P = unknown> = (payload: P, next: (nextPayload?: P) => Promise<P>) => Promise<P>;

export interface HookRegistrationOptions {
  /** Diagnostic identity (often the owning plugin id). */
  readonly id?: string;
  /** Higher runs first. Default 0. */
  readonly priority?: number;
}

export interface ServerHookPipeline {
  /** Register a handler; returns an unsubscribe function (used by `onStop`). */
  use<P = unknown>(name: HookName, handler: HookHandler<P>, options?: HookRegistrationOptions): () => void;
  /** True when at least one handler is registered for `name`. */
  has?(name: HookName): boolean;
  /** Run the full chain for `name`, outermost (highest priority) first. */
  run<P = unknown>(name: HookName, payload: P): Promise<P>;
  /** Registered hook names with at least one handler. */
  names(): HookName[];
  /** Registered handler ids for `name`, in execution order. */
  handlers(name: HookName): readonly string[];
  /** Total number of live registrations across all hooks. */
  size(): number;
}

interface Entry {
  readonly id: string;
  readonly priority: number;
  readonly seq: number;
  readonly handler: HookHandler<never>;
}

const EMPTY_ENTRIES: readonly Entry[] = [];

export function createServerHookPipeline(): ServerHookPipeline {
  const registry = new Map<HookName, Entry[]>();
  const sortedCache = new Map<HookName, readonly Entry[]>();
  let seq = 0;

  const rebuildSorted = (name: HookName): void => {
    const list = registry.get(name);
    if (!list || list.length === 0) {
      sortedCache.delete(name);
      return;
    }
    // `priority` desc, then `seq` asc — stable and identical on every machine.
    sortedCache.set(
      name,
      [...list].sort((a, b) => b.priority - a.priority || a.seq - b.seq),
    );
  };

  return {
    use(name, handler, options = {}) {
      const entry: Entry = {
        id: options.id ?? `hook-${seq}`,
        priority: options.priority ?? 0,
        seq: seq++,
        handler: handler as unknown as HookHandler<never>,
      };
      const list = registry.get(name) ?? [];
      list.push(entry);
      registry.set(name, list);
      rebuildSorted(name);

      let active = true;
      return () => {
        if (!active) return;
        active = false;
        const current = registry.get(name);
        if (!current) return;
        const idx = current.indexOf(entry);
        if (idx >= 0) current.splice(idx, 1);
        if (current.length === 0) registry.delete(name);
        rebuildSorted(name);
      };
    },

    has(name) {
      const cached = sortedCache.get(name);
      return cached !== undefined && cached.length > 0;
    },

    run(name, payload) {
      const list = sortedCache.get(name) ?? EMPTY_ENTRIES;
      if (list.length === 0) return Promise.resolve(payload);

      const dispatch = async (index: number, current: unknown): Promise<unknown> => {
        const entry = list[index];
        if (!entry) return current;
        let forwarded = false;
        let forwardedResult: unknown;
        const next = (nextPayload?: unknown): Promise<unknown> => {
          forwarded = true;
          forwardedResult = dispatch(index + 1, nextPayload === undefined ? current : nextPayload);
          return forwardedResult as Promise<unknown>;
        };
        const result = await entry.handler(current as never, next as never);
        // An explicit return wins; a bare `next()` (no return) forwards the
        // downstream value; a handler that does neither passes the payload on.
        if (result !== undefined) return result;
        if (forwarded) return forwardedResult;
        return current;
      };
      return dispatch(0, payload) as Promise<typeof payload>;
    },

    names() {
      return [...registry.keys()];
    },

    handlers(name) {
      return (sortedCache.get(name) ?? EMPTY_ENTRIES).map((entry) => entry.id);
    },

    size() {
      let total = 0;
      for (const list of registry.values()) total += list.length;
      return total;
    },
  };
}
