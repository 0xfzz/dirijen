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
 * leave no translator behind. Translator failures are isolated and reported
 * through `onError` (configured on the adapter or a runtime) while the chain
 * still falls through to the next link.
 *
 * The same module owns the per-runtime node-renderer registry that maps a
 * `DisplayNode` type string to a renderer. Nothing here touches React, so it is
 * testable in a plain `node:test` file and reusable by any host.
 */
import { toError } from '@dirijen/protocol';
import type {
  DisplayErrorEvent,
  DisplayErrorHandler,
  DisplayInput,
  DisplayNodeRenderer,
  DisplayNodeRendererRegisterRequest,
  DisplayNodeRendererRegistration,
  DisplayNodeRendererRegistrationOptions,
  DisplayNodeRendererRegistry,
  DisplayNodeRenderersInitial,
  DisplayNodeRenderersSource,
  DisplayTranslator,
  DisplayUnit,
} from './types.ts';

export interface DisplayAdapterOptions {
  readonly onError?: DisplayErrorHandler;
}

export interface DisplayAdapter {
  readonly translators: readonly DisplayTranslator[];
  /** Translate one input, or `null` when no translator claims it. */
  translate(input: DisplayInput, sdk?: unknown, onError?: DisplayErrorHandler): DisplayUnit | null;
  /** Add a translator at runtime; returns an unsubscribe. */
  register(translator: DisplayTranslator): () => void;
  /** Subscribe to translator registration/removal changes. */
  subscribe(listener: () => void): () => void;
  /** Monotonic snapshot version for useSyncExternalStore. */
  getSnapshot(): number;
  /** Subscribe to translator failure events; returns an unsubscribe. */
  addErrorListener?(listener: DisplayErrorHandler): () => void;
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

function pluginIdFor(translator: DisplayTranslator): string | undefined {
  const pluginId = (translator as { readonly pluginId?: unknown }).pluginId;
  return typeof pluginId === 'string' && pluginId.length > 0 ? pluginId : undefined;
}

function errorEventFor(translator: DisplayTranslator, error: unknown): DisplayErrorEvent {
  const normalized = toError(error);
  const pluginId = pluginIdFor(translator);
  return pluginId === undefined ? { error: normalized } : { error: normalized, pluginId };
}

export function createDisplayAdapter(
  initial: readonly DisplayTranslator[] = [],
  options: DisplayAdapterOptions | DisplayErrorHandler = {},
): DisplayAdapter {
  const list = [...initial];
  let ordered = orderTranslators(list);
  const listeners = new Set<() => void>();
  const errorListeners = new Set<DisplayErrorHandler>();
  if (typeof options === 'function') {
    errorListeners.add(options);
  } else if (options.onError !== undefined) {
    errorListeners.add(options.onError);
  }
  let version = 0;

  const notify = (): void => {
    ordered = orderTranslators(list);
    version += 1;
    for (const listener of listeners) {
      listener();
    }
  };

  const emitError = (event: DisplayErrorEvent, explicit?: DisplayErrorHandler): void => {
    for (const listener of [...errorListeners]) {
      try {
        listener(event);
      } catch {
        // Error reporting must never break translation or the fallback chain.
      }
    }
    if (explicit !== undefined && !errorListeners.has(explicit)) {
      try {
        explicit(event);
      } catch {
        // See above: error hooks are isolated from the render path.
      }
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

    addErrorListener(listener) {
      errorListeners.add(listener);
      return () => {
        errorListeners.delete(listener);
      };
    },

    translate(input, sdk, onError) {
      const chain: DisplayTranslator[] = [];
      for (const translator of ordered) {
        try {
          if (matches(translator, input)) chain.push(translator);
        } catch (error) {
          emitError(errorEventFor(translator, error), onError);
        }
      }
      let index = 0;
      const next = (): DisplayUnit | null => {
        const translator = chain[index++];
        if (translator === undefined) return null;
        // A translator that throws must not take the whole render down; report
        // it and treat it as a miss so the next link (usually built-in) runs.
        try {
          return translator.translate(input, next, sdk) ?? null;
        } catch (error) {
          emitError(errorEventFor(translator, error), onError);
          return next();
        }
      };
      return next();
    },
  };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function isRegistrationEntry(value: unknown): value is DisplayNodeRendererRegistration {
  return isRecord(value) && typeof value['renderer'] === 'function';
}

function normalizeEntry(value: unknown): DisplayNodeRendererRegistration | undefined {
  if (typeof value === 'function') {
    return { renderer: value as DisplayNodeRenderer };
  }
  if (!isRegistrationEntry(value)) return undefined;
  const pluginId = value['pluginId'];
  return typeof pluginId === 'string' ? { renderer: value.renderer, pluginId } : { renderer: value.renderer };
}

export function isDisplayNodeRendererRegistry(value: unknown): value is DisplayNodeRendererRegistry {
  return (
    isRecord(value) &&
    typeof value['resolve'] === 'function' &&
    typeof value['register'] === 'function' &&
    typeof value['listTypes'] === 'function' &&
    typeof value['getSnapshot'] === 'function'
  );
}

function copyRegistration(registration: DisplayNodeRendererRegistration): DisplayNodeRendererRegistration {
  return registration.pluginId === undefined
    ? { renderer: registration.renderer }
    : { renderer: registration.renderer, pluginId: registration.pluginId };
}

/**
 * Create an isolated node-renderer registry keyed by display node `type`.
 * Later registrations for the same type win; unregistering restores the prior
 * renderer (so plugin overrides cleanly unload).
 */
export function createDisplayNodeRendererRegistry(
  initial?: DisplayNodeRenderersInitial,
): DisplayNodeRendererRegistry {
  const stacks = new Map<string, DisplayNodeRendererRegistration[]>();
  const listeners = new Set<() => void>();
  let version = 0;

  const notify = (): void => {
    version += 1;
    for (const listener of listeners) {
      listener();
    }
  };

  const assertType = (type: unknown): string => {
    if (typeof type !== 'string' || type.trim() === '') {
      throw new TypeError('Display node renderer type must be a non-empty string');
    }
    return type;
  };

  const add = (type: string, registration: DisplayNodeRendererRegistration, emit: boolean): (() => void) => {
    const stack = stacks.get(type);
    if (stack === undefined) stacks.set(type, [registration]);
    else stack.push(registration);
    if (emit) notify();
    let removed = false;
    return () => {
      if (removed) return;
      removed = true;
      const current = stacks.get(type);
      if (current === undefined) return;
      const index = current.lastIndexOf(registration);
      if (index < 0) return;
      current.splice(index, 1);
      if (current.length === 0) stacks.delete(type);
      notify();
    };
  };

  const loadSource = (source: DisplayNodeRenderersSource): void => {
    if (isDisplayNodeRendererRegistry(source)) {
      for (const type of source.listTypes()) {
        const entry = source.resolve(type);
        if (entry !== undefined) add(type, copyRegistration(entry), false);
      }
      return;
    }
    if (source instanceof Map) {
      for (const [type, entry] of source) {
        const registration = normalizeEntry(entry);
        if (registration !== undefined) add(assertType(type), registration, false);
      }
      return;
    }
    for (const [type, entry] of Object.entries(source)) {
      const registration = normalizeEntry(entry);
      if (registration !== undefined) add(assertType(type), registration, false);
    }
  };

  function register(
    type: string,
    renderer: DisplayNodeRenderer,
    options?: DisplayNodeRendererRegistrationOptions,
  ): () => void;
  function register(request: DisplayNodeRendererRegisterRequest): () => void;
  function register(
    typeOrRequest: string | DisplayNodeRendererRegisterRequest,
    renderer?: DisplayNodeRenderer,
    options?: DisplayNodeRendererRegistrationOptions,
  ): () => void {
    if (typeof typeOrRequest === 'string') {
      const type = assertType(typeOrRequest);
      if (typeof renderer !== 'function') {
        throw new TypeError('Display node renderer must be a function');
      }
      const pluginId = options?.pluginId;
      const registration: DisplayNodeRendererRegistration =
        pluginId !== undefined ? { renderer, pluginId } : { renderer };
      return add(type, registration, true);
    }
    const type = assertType(typeOrRequest.type);
    if (typeof typeOrRequest.renderer !== 'function') {
      throw new TypeError('Display node renderer must be a function');
    }
    const pluginId = typeOrRequest.pluginId;
    const registration: DisplayNodeRendererRegistration =
      pluginId !== undefined
        ? { renderer: typeOrRequest.renderer, pluginId }
        : { renderer: typeOrRequest.renderer };
    return add(type, registration, true);
  }

  const registry: DisplayNodeRendererRegistry = {
    get: (type) => registry.resolve(type)?.renderer,
    resolve: (type) => {
      const stack = stacks.get(type);
      return stack === undefined ? undefined : stack[stack.length - 1];
    },
    has: (type) => (stacks.get(type)?.length ?? 0) > 0,
    listTypes: () => [...stacks.keys()],
    register,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => version,
  };

  if (Array.isArray(initial)) {
    for (const request of initial as readonly DisplayNodeRendererRegisterRequest[]) {
      const registration = normalizeEntry(request);
      if (registration !== undefined) {
        add(assertType(request.type), registration, false);
      }
    }
  } else if (initial !== undefined) {
    loadSource(initial as DisplayNodeRenderersSource);
  }

  return registry;
}
