/**
 * Async hook pipeline (chain of responsibility) exposed to plugins as
 * `ctx.hooks`.
 *
 * Hooks intercept the kernel's server-side seams — session creation, prompt
 * dispatch, event publication, recall injection, and plugin/workspace/pane
 * mutations — so a plugin can validate, enrich, wrap, or short-circuit
 * behavior without editing host routes.
 *
 * A before hook is `(payload, next) => Promise<Partial<Payload> | HookVeto | void>`:
 * it may return a rewritten payload (merged by `runBefore`), call `next(...)`
 * to hand control to lower-priority hooks, or return `{ cancel: true, reason? }`
 * to veto (honored when the spec allows veto). After hooks may transform the
 * result payload but never veto. Notify hooks observe only; `runNotify` ignores
 * any returned rewrite. Built-in names, payloads, timing, veto and mutable-key
 * metadata live in `hook-specs.ts`; `plugin.${string}` stays open-ended.
 *
 * Deterministic ordering: higher `priority` runs first (outermost), ties break
 * on registration sequence. That mirrors the runtime rule for translators and
 * UI overrides, so "user plugins run before built-ins" holds everywhere.
 */

import { isRecord } from '../shared/primitives.ts';
import {
  type BuiltinHookName,
  HOOK_SPECS,
  type HookName,
  type HookPayloadMap,
  type HookSpec,
  type PluginHookName,
} from './hook-specs.ts';

export type * from './hook-specs.ts';
export { HOOK_SPECS } from './hook-specs.ts';

/** A shared veto verdict returned by a pipeline handler. */
export type HookVeto = { readonly cancel: true; readonly reason?: string };

const DEFAULT_HOOK_VETO_REASON = 'operation cancelled by plugin hook';
const CONTROL_KEYS = new Set(['cancel', 'reason']);

/** Shared type guard for `{ cancel: true }` hook verdicts. */
export function isHookVeto(value: unknown): value is HookVeto {
  return isRecord(value) && value['cancel'] === true;
}

/** Error thrown by typed before-hooks when no domain-specific `cancelError` is supplied. */
export class HookVetoError extends Error {
  readonly code = 'HOOK_VETO';
  readonly reason: string;

  constructor(reason: string = DEFAULT_HOOK_VETO_REASON) {
    super(reason);
    this.name = 'HookVetoError';
    this.reason = reason;
  }
}

/** Factory for the default veto error (custom hosts map vetoes to domain errors). */
export function createHookVetoError(reason?: string): HookVetoError {
  return new HookVetoError(reason ?? DEFAULT_HOOK_VETO_REASON);
}

export interface RunBeforeOptions {
  /** Maps a veto to the host's domain error (e.g. HTTP 409). */
  readonly cancelError?: (reason: string) => Error;
  /** Fallback reason when a handler returns `{ cancel: true }` without one. */
  readonly defaultCancelReason?: string;
}

/** A chainable hook. Return `next(payload)` to continue, or a payload to stop. */
export type HookHandler<P = unknown> = (payload: P, next: (nextPayload?: P) => Promise<P>) => Promise<P>;

export interface HookRegistrationOptions {
  /** Diagnostic identity (often the owning plugin id). */
  readonly id?: string;
  /** Higher runs first. Default 0. */
  readonly priority?: number;
  /**
   * What a throwing handler means. Default: the error propagates, so a policy hook fails closed.
   * `'skip'` opts out: the error is dropped and the chain continues as if this hook returned nothing.
   */
  readonly onError?: 'skip';
}

type HookSpecMeta = Pick<HookSpec<object>, 'kind' | 'mutable' | 'veto' | 'phase'>;

const hookSpecTable: Readonly<Record<string, HookSpecMeta>> = HOOK_SPECS;

const specFor = (name: HookName): HookSpecMeta | undefined => hookSpecTable[name];

/**
 * Shallow-merge a hook rewrite over the payload. Only keys listed in the
 * spec's `mutable` allow-list may be rewritten when present; otherwise all
 * non-control keys are accepted. `cancel`/`reason` are control keys and are
 * never copied into the payload.
 */
function mergeHookPayload<P>(payload: P, hooked: unknown, spec: HookSpecMeta | undefined): P {
  if (!isRecord(payload) || !isRecord(hooked)) return payload;
  const allowed = spec?.mutable === undefined ? undefined : new Set(spec.mutable);
  const next: Record<string, unknown> = { ...payload };
  for (const [key, value] of Object.entries(hooked)) {
    if (allowed !== undefined) {
      if (!allowed.has(key)) continue;
    } else if (CONTROL_KEYS.has(key)) {
      continue;
    }
    next[key] = value;
  }
  return next as P;
}

const runBeforeCore = async <P>(
  hooks: ServerHookPipeline | undefined,
  name: HookName,
  payload: P,
  options: RunBeforeOptions = {},
): Promise<P> => {
  if (hooks === undefined) return payload;
  if (hooks.has !== undefined && !hooks.has(name)) return payload;
  const spec = specFor(name);
  const hooked = await hooks.run(name, payload);
  if (spec?.kind === 'notify') return payload;
  if (isHookVeto(hooked)) {
    if (spec?.veto !== false) {
      const reason = hooked.reason ?? options.defaultCancelReason ?? DEFAULT_HOOK_VETO_REASON;
      throw options.cancelError !== undefined ? options.cancelError(reason) : createHookVetoError(reason);
    }
    return payload;
  }
  return mergeHookPayload(payload, hooked, spec);
};

const runAfterCore = async <P>(
  hooks: ServerHookPipeline | undefined,
  name: HookName,
  payload: P,
): Promise<P> => {
  if (hooks === undefined) return payload;
  if (hooks.has !== undefined && !hooks.has(name)) return payload;
  const spec = specFor(name);
  const hooked = await hooks.run(name, payload);
  if (spec?.kind === 'notify') return payload;
  return mergeHookPayload(payload, hooked, spec);
};

/**
 * Run a built-in `before*` hook chain and return the merged payload. A
 * `{ cancel: true, reason? }` verdict throws `cancelError(reason)` (or
 * `HookVetoError`); handler errors propagate. Missing pipeline/handlers return
 * the exact input object.
 */
export function runBefore<K extends BuiltinHookName>(
  hooks: ServerHookPipeline | undefined,
  name: K,
  payload: HookPayloadMap[K],
  opts?: RunBeforeOptions,
): Promise<HookPayloadMap[K]>;
export function runBefore<P = unknown>(
  hooks: ServerHookPipeline | undefined,
  name: PluginHookName,
  payload: P,
  opts?: RunBeforeOptions,
): Promise<P>;
export async function runBefore<P>(
  hooks: ServerHookPipeline | undefined,
  name: HookName,
  payload: P,
  opts: RunBeforeOptions = {},
): Promise<P> {
  return runBeforeCore(hooks, name, payload, opts);
}

/**
 * Run a built-in `after*` hook chain and return the merged payload. After
 * hooks cannot veto; errors from a handler propagate. Missing pipeline/handlers
 * return the exact input object.
 */
export function runAfter<K extends BuiltinHookName>(
  hooks: ServerHookPipeline | undefined,
  name: K,
  payload: HookPayloadMap[K],
): Promise<HookPayloadMap[K]>;
export function runAfter<P = unknown>(
  hooks: ServerHookPipeline | undefined,
  name: PluginHookName,
  payload: P,
): Promise<P>;
export async function runAfter<P>(
  hooks: ServerHookPipeline | undefined,
  name: HookName,
  payload: P,
): Promise<P> {
  return runAfterCore(hooks, name, payload);
}

/**
 * Run a notify-only hook chain. Returned rewrites/vetoes are ignored; the
 * original payload is returned and handler errors propagate.
 */
export function runNotify<K extends BuiltinHookName>(
  hooks: ServerHookPipeline | undefined,
  name: K,
  payload: HookPayloadMap[K],
): Promise<HookPayloadMap[K]>;
export function runNotify<P = unknown>(
  hooks: ServerHookPipeline | undefined,
  name: PluginHookName,
  payload: P,
): Promise<P>;
export async function runNotify<P>(
  hooks: ServerHookPipeline | undefined,
  name: HookName,
  payload: P,
): Promise<P> {
  if (hooks === undefined) return payload;
  if (hooks.has !== undefined && !hooks.has(name)) return payload;
  await hooks.run(name, payload);
  return payload;
}

export interface OperationPipelineOptions<
  TBefore extends Record<string, unknown> = Record<string, unknown>,
  TAfter extends Record<string, unknown> = Record<string, unknown>,
  TResult = TAfter,
> {
  readonly hooks?: ServerHookPipeline | undefined;
  readonly beforeHook: HookName;
  readonly afterHook: HookName;
  readonly input: TBefore;
  readonly cancelError?: (reason: string) => Error;
  /** Fallback veto reason when a before hook omits `reason`. */
  readonly defaultCancelReason?: string;
  readonly run: (
    resolvedInput: TBefore,
  ) => Promise<{ readonly result: TResult; readonly afterPayload: TAfter }>;
}

/** Separate operation result and transformable after-payload returned by `executeHookedOperation`. */
export interface HookedOperationResult<TResult, TAfter> {
  readonly result: TResult;
  readonly afterPayload: TAfter;
}

/**
 * Uniform operation wrapper that executes `beforeHook` (spec-driven transform
 * and veto via `runBefore`), runs `run`, and invokes `afterHook` (spec-driven
 * transform via `runAfter`). The operation `result` is never mutated and is
 * returned alongside the (post-hook) `afterPayload`; the after-payload fields
 * are also spread at the top level for existing call sites.
 */
export async function executeHookedOperation<
  TBefore extends Record<string, unknown>,
  TAfter extends Record<string, unknown>,
  TResult = TAfter,
>(
  opts: OperationPipelineOptions<TBefore, TAfter, TResult>,
): Promise<TAfter & HookedOperationResult<TResult, TAfter>> {
  const resolved =
    opts.hooks === undefined
      ? opts.input
      : await runBeforeCore(opts.hooks, opts.beforeHook, opts.input, {
          ...(opts.cancelError !== undefined ? { cancelError: opts.cancelError } : {}),
          ...(opts.defaultCancelReason !== undefined
            ? { defaultCancelReason: opts.defaultCancelReason }
            : {}),
        });
  const { result, afterPayload } = await opts.run(resolved);
  const finalAfter =
    opts.hooks === undefined ? afterPayload : await runAfterCore(opts.hooks, opts.afterHook, afterPayload);
  return { ...finalAfter, result, afterPayload: finalAfter };
}

/** Typed built-in/plugin-namespace runner exposed as `runSpec`. */
export interface TypedHookRunner {
  <K extends BuiltinHookName>(name: K, payload: HookPayloadMap[K]): Promise<HookPayloadMap[K]>;
  <P = unknown>(name: PluginHookName, payload: P): Promise<P>;
}

export interface ServerHookPipeline {
  /** Register a handler; returns an unsubscribe function (used by `onStop`). */
  use<P = unknown>(name: HookName, handler: HookHandler<P>, options?: HookRegistrationOptions): () => void;
  /** True when at least one handler is registered for `name`. */
  has?(name: HookName): boolean;
  /** Run the full chain for `name`, outermost (highest priority) first. */
  run<P = unknown>(name: HookName, payload: P): Promise<P>;
  /** Typed built-in/plugin-namespace run: returns the spec payload without a call-site cast. */
  runSpec?: TypedHookRunner;
  /** Registered hook names with at least one handler. */
  names(): HookName[];
  /** Registered handler ids for `name`, in execution order. */
  handlers(name: HookName): readonly string[];
  /** Total number of live registrations across all hooks. */
  size(): number;
}

/** Handler erased to `unknown` so the registry needs no double cast per registration. */
type ErasedHookHandler = (
  payload: unknown,
  next: (nextPayload?: unknown) => Promise<unknown>,
) => Promise<unknown>;

interface Entry {
  readonly id: string;
  readonly priority: number;
  readonly seq: number;
  readonly handler: ErasedHookHandler;
}

const EMPTY_ENTRIES: readonly Entry[] = [];

export function createServerHookPipeline(): ServerHookPipeline {
  const registry = new Map<HookName, Entry[]>();
  const sortedCache = new Map<HookName, readonly Entry[]>();
  let seq = 0;
  let total = 0;

  // Zero-handler runs are a pure identity: reuse the resolved promise for a
  // repeated identical payload instead of allocating a fresh one per call
  // (the common publish/request path with no plugins installed). Only the
  // most recent payload is retained.
  let lastEmptyPayload: unknown;
  let hasLastEmptyPayload = false;
  let lastEmptyPromise: Promise<unknown> | null = null;
  const resolvedFor = (payload: unknown): Promise<unknown> => {
    if (hasLastEmptyPayload && payload === lastEmptyPayload && lastEmptyPromise !== null) {
      return lastEmptyPromise;
    }
    hasLastEmptyPayload = true;
    lastEmptyPayload = payload;
    lastEmptyPromise = Promise.resolve(payload);
    return lastEmptyPromise;
  };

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

  const run = <P = unknown>(name: HookName, payload: P): Promise<P> => {
    if (total === 0) return resolvedFor(payload) as Promise<P>;
    const list = sortedCache.get(name);
    if (list === undefined || list.length === 0) {
      return resolvedFor(payload) as Promise<P>;
    }

    // Non-async dispatch: invoking the handler synchronously and chaining
    // with `.then` saves one microtask hop per level versus an async
    // function per level, while preserving call order, sync-throw-to-
    // rejection behavior, and the bare-`next()` forwarding rule below.
    const dispatch = (index: number, current: unknown): Promise<unknown> => {
      const entry = list[index];
      if (entry === undefined) return Promise.resolve(current);
      let forwardedResult: Promise<unknown> | undefined;
      const next = (nextPayload?: unknown): Promise<unknown> => {
        // Call-once per hook invocation: a second `next()` must not re-enter
        // lower handlers or repeat their side effects; later calls ignore
        // their payload and reuse the first forwarded result.
        forwardedResult ??= dispatch(index + 1, nextPayload === undefined ? current : nextPayload);
        return forwardedResult;
      };
      let result: Promise<unknown>;
      try {
        result = Promise.resolve(entry.handler(current, next));
      } catch (error) {
        return Promise.reject(error);
      }
      return result.then((value) => {
        // An explicit return wins; a bare `next()` (no return) forwards the
        // downstream value; a handler that does neither passes the payload on.
        if (value !== undefined) return value;
        if (forwardedResult !== undefined) return forwardedResult;
        return current;
      });
    };
    return dispatch(0, payload) as Promise<P>;
  };

  const runSpec = <P = unknown>(name: HookName, payload: P): Promise<P> => run(name, payload);

  return {
    use<P = unknown>(name: HookName, handler: HookHandler<P>, options: HookRegistrationOptions = {}) {
      const entry: Entry = {
        id: options.id ?? `hook-${seq}`,
        priority: options.priority ?? 0,
        seq: seq++,
        // Adapt the typed handler to the erased registry signature once, at
        // registration, so dispatch needs no casts on the hot path.
        handler: (payload, next) => {
          const adapted = (nextPayload?: P) => next(nextPayload) as Promise<P>;
          if (options.onError !== 'skip') return handler(payload as P, adapted);
          return Promise.resolve()
            .then(() => handler(payload as P, adapted))
            .catch(() => next());
        },
      };
      const list = registry.get(name) ?? [];
      list.push(entry);
      registry.set(name, list);
      rebuildSorted(name);
      total += 1;

      let active = true;
      return () => {
        if (!active) return;
        active = false;
        const current = registry.get(name);
        if (!current) return;
        const idx = current.indexOf(entry);
        if (idx >= 0) current.splice(idx, 1);
        total -= 1;
        if (current.length === 0) registry.delete(name);
        rebuildSorted(name);
      };
    },

    has(name) {
      if (total === 0) return false;
      const cached = sortedCache.get(name);
      return cached !== undefined && cached.length > 0;
    },

    run,

    runSpec: runSpec as TypedHookRunner,

    names() {
      return [...registry.keys()];
    },

    handlers(name) {
      return (sortedCache.get(name) ?? EMPTY_ENTRIES).map((entry) => entry.id);
    },

    size() {
      return total;
    },
  };
}
