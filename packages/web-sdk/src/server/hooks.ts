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

import type {
  CatalogProfileDto,
  CoordMessageDto,
  CoordParticipantDto,
  CoordRunDto,
  CoordStateEntryDto,
  CoordWorkspaceDto,
} from '../contracts/coordination.ts';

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
  | 'sessions.beforeSearch'
  | 'sessions.afterSearch'
  | 'sessions.beforeRecall'
  | 'sessions.afterRecall'
  | 'sessions.beforeView'
  | 'sessions.afterView'
  | 'recall.beforeInject'
  | 'recall.afterInject'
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
  | 'plugin.beforeReload'
  | 'plugin.afterReload'
  | 'plugin.beforeReorder'
  | 'plugin.afterReorder'
  | 'plugin.beforeUpdateSettings'
  | 'plugin.afterUpdateSettings'
  | 'plugin.beforeUninstall'
  | 'plugin.afterUninstall'
  | 'adapter.beforeInstall'
  | 'adapter.afterInstall'
  | 'adapter.beforeEnable'
  | 'adapter.afterEnable'
  | 'adapter.beforeDisable'
  | 'adapter.afterDisable'
  | 'adapter.beforeReload'
  | 'adapter.afterReload'
  | 'adapter.beforeProbe'
  | 'adapter.afterProbe'
  | 'adapter.beforeLogin'
  | 'adapter.afterLogin'
  | 'adapter.beforeUpdateSettings'
  | 'adapter.afterUpdateSettings'
  | 'adapter.beforeUninstall'
  | 'adapter.afterUninstall'
  | 'adapter.beforeIntegrationInstall'
  | 'adapter.afterIntegrationInstall'
  | 'messages.beforeRespond'
  | 'events.onPublish'
  | 'coord.beforeSpawn'
  | 'coord.afterSpawn'
  | 'coord.beforeMessage'
  | 'coord.afterMessage'
  | 'coord.beforeIntegrate'
  | 'coord.afterIntegrate'
  | 'coord.onSettled'
  | 'coord.beforeCancel'
  | 'coord.afterCancel'
  | 'coord.beforeEscalate'
  | 'coord.beforeRunCreate'
  | 'coord.afterRunCreate'
  | 'coord.onRunClosed'
  | 'coord.beforeStateWrite'
  | 'coord.afterStateWrite'
  | 'coord.beforeStateDelete'
  | 'coord.afterStateDelete'
  | 'coord.beforeCatalogUpsert'
  | 'coord.afterCatalogUpsert'
  | 'coord.beforeCatalogRemove'
  | 'coord.afterCatalogRemove'
  // Plugin-owned hooks are namespaced as `plugin.<id>.<event>`.
  | `plugin.${string}`;

/**
 * Optional strongly-typed payloads for built-in core hooks. Unmapped hooks fall
 * back to `Record<string, unknown>` / generic `P` while mapped hooks get full
 * payload autocomplete without breaking existing untyped call sites.
 */
export interface HookPayloadMap {
  'session.beforeCreate': { body: Record<string, unknown>; cancel?: boolean; reason?: string };
  'session.afterCreate': { session: Record<string, unknown> };
  'session.beforePrompt': {
    sessionId: string;
    body: Record<string, unknown>;
    cancel?: boolean;
    reason?: string;
  };
  'session.afterPrompt': { sessionId: string; turn?: unknown; body?: Record<string, unknown> };
  'attention.onRequest': { sessionId: string; request: unknown };
  'attention.beforeAnswer': {
    requestId: string;
    body: Record<string, unknown>;
    cancel?: boolean;
    reason?: string;
  };
  'attention.afterAnswer': { requestId: string; outcome: unknown };
  'messages.beforeRespond': { sessionId: string; messages: readonly unknown[]; [key: string]: unknown };
  'events.onPublish': {
    item?: unknown;
    stream?: string;
    pluginId?: string;
    event?: { type?: string; data?: unknown };
    sessionId?: string | null;
    cancel?: boolean;
  };
  'plugin.beforeInstall': {
    pluginId: string;
    sourcePath: string;
    overwrite: boolean;
    manifest: unknown;
    cancel?: boolean;
    reason?: string;
  };
  'plugin.afterInstall': { plugin: unknown; restartRequired: boolean };
  'plugin.beforeEnable': { pluginId: string; cancel?: boolean; reason?: string };
  'plugin.afterEnable': { plugin: unknown; restartRequired: boolean };
  'plugin.beforeDisable': { pluginId: string; cancel?: boolean; reason?: string };
  'plugin.afterDisable': { plugin: unknown; restartRequired: boolean };
  'plugin.beforeReload': { pluginId: string; cancel?: boolean; reason?: string };
  'plugin.afterReload': { plugin: unknown; rev?: string };
  'plugin.beforeUpdateSettings': {
    pluginId: string;
    settings: Record<string, unknown>;
    cancel?: boolean;
    reason?: string;
  };
  'plugin.afterUpdateSettings': { plugin: unknown };
  'adapter.beforeInstall': {
    adapterId: string;
    source: string;
    overwrite: boolean;
    preview: boolean;
    settings?: Record<string, unknown>;
    cancel?: boolean;
    reason?: string;
  };
  /** Harnesses never need a restart to apply, so `restartRequired` is always false. */
  'adapter.afterInstall': { adapter: unknown; restartRequired: false };
  'adapter.beforeEnable': { adapterId: string; cancel?: boolean; reason?: string };
  'adapter.afterEnable': { adapter: unknown; restartRequired: false };
  'adapter.beforeDisable': { adapterId: string; force: boolean; cancel?: boolean; reason?: string };
  'adapter.afterDisable': { adapter: unknown; restartRequired: false };
  'adapter.beforeReload': { adapterId: string; cancel?: boolean; reason?: string };
  'adapter.afterReload': { adapter: unknown; restartRequired: false };
  'adapter.beforeProbe': { adapterId: string; cancel?: boolean; reason?: string };
  'adapter.afterProbe': { adapter: unknown; restartRequired: false };
  'adapter.beforeLogin': { adapterId: string; cancel?: boolean; reason?: string };
  'adapter.afterLogin': { adapterId: string; result: unknown };
  'adapter.beforeUpdateSettings': {
    adapterId: string;
    settings: Record<string, unknown>;
    cancel?: boolean;
    reason?: string;
  };
  'adapter.afterUpdateSettings': { adapter: unknown; restartRequired: false };
  'adapter.beforeUninstall': { adapterId: string; cancel?: boolean; reason?: string };
  'adapter.afterUninstall': { adapterId: string; removed: boolean };
  'adapter.beforeIntegrationInstall': {
    adapterIds: string[];
    integrationIds: string[];
    cwd?: string;
    cancel?: boolean;
    reason?: string;
  };
  'adapter.afterIntegrationInstall': { results: unknown[] };
  'session.beforeAction': { sessionId: string; action: string; [key: string]: unknown };
  'session.afterAction': { sessionId: string; action: string; outcome?: unknown; [key: string]: unknown };
  /** Search query is a plain record so plugins may widen filters without a host schema change. */
  'sessions.beforeSearch': {
    query: Record<string, unknown>;
    cancel?: boolean;
    reason?: string;
  };
  'sessions.afterSearch': { query: Record<string, unknown>; hits: unknown[] };
  'sessions.beforeRecall': {
    sessionId: string;
    opts: Record<string, unknown>;
    cancel?: boolean;
    reason?: string;
  };
  'sessions.afterRecall': { sessionId: string; digest: unknown };
  'sessions.beforeView': {
    sessionId: string;
    opts: Record<string, unknown>;
    cancel?: boolean;
    reason?: string;
  };
  'sessions.afterView': { sessionId: string; view: unknown };
  'recall.beforeInject': {
    sessionId: string;
    text?: string;
    preview?: unknown;
    references?: unknown[];
    recall?: unknown;
    cancel?: boolean;
    reason?: string;
  };
  'recall.afterInject': {
    sessionId: string;
    preview?: unknown;
    references?: unknown[];
    context?: string;
  };
  'coord.beforeSpawn': {
    input: Record<string, unknown>;
    resolved: {
      profileId?: string;
      adapterId: string;
      model: string | null;
      costTier: string;
      effort?: string;
    };
    rootId: string;
    cancel?: boolean;
    reason?: string;
  };
  'coord.afterSpawn': { participant: CoordParticipantDto };
  'coord.beforeMessage': { input: Record<string, unknown>; cancel?: boolean; reason?: string };
  'coord.afterMessage': { message: CoordMessageDto };
  'coord.beforeIntegrate': {
    participant: CoordParticipantDto;
    lease: CoordWorkspaceDto;
    strategy: string;
    cancel?: boolean;
    reason?: string;
  };
  'coord.afterIntegrate': {
    participant: CoordParticipantDto;
    lease: CoordWorkspaceDto;
    strategy: string;
    status: string;
  };
  'coord.onSettled': {
    participant: CoordParticipantDto;
    source: 'explicit_cli' | 'implicit_turn_end' | 'error' | 'timeout' | 'cancel';
  };
  'coord.beforeCancel': {
    participant: CoordParticipantDto;
    reason?: string;
    cascade?: boolean;
    cancel?: boolean;
  };
  'coord.afterCancel': { participant: CoordParticipantDto; reason?: string };
  'coord.beforeEscalate': {
    participant: CoordParticipantDto;
    request: unknown;
    cancel?: boolean;
    reason?: string;
  };
  'coord.beforeRunCreate': {
    input: Record<string, unknown>;
    cancel?: boolean;
    reason?: string;
  };
  'coord.afterRunCreate': { run: CoordRunDto };
  'coord.onRunClosed': { run: CoordRunDto };
  'coord.beforeStateWrite': {
    rootId: string;
    key: string;
    value: unknown;
    updatedBy?: string;
    expectedVersion?: number;
    cancel?: boolean;
    reason?: string;
  };
  'coord.afterStateWrite': { entry: CoordStateEntryDto };
  'coord.beforeStateDelete': {
    rootId: string;
    key: string;
    expectedVersion?: number;
    cancel?: boolean;
    reason?: string;
  };
  'coord.afterStateDelete': { rootId: string; key: string; deleted: boolean };
  'coord.beforeCatalogUpsert': {
    id: string;
    body: Record<string, unknown>;
    cancel?: boolean;
    reason?: string;
  };
  'coord.afterCatalogUpsert': { entry: CatalogProfileDto };
  'coord.beforeCatalogRemove': {
    id: string;
    scope?: string;
    cwd?: string;
    cancel?: boolean;
    reason?: string;
  };
  'coord.afterCatalogRemove': { id: string; removed: boolean };
}

export type HookPayloadFor<K extends HookName> = K extends keyof HookPayloadMap ? HookPayloadMap[K] : unknown;

/** A chainable hook. Return `next(payload)` to continue, or a payload to stop. */
export type HookHandler<P = unknown> = (payload: P, next: (nextPayload?: P) => Promise<P>) => Promise<P>;

export interface HookRegistrationOptions {
  /** Diagnostic identity (often the owning plugin id). */
  readonly id?: string;
  /** Higher runs first. Default 0. */
  readonly priority?: number;
}

export interface OperationPipelineOptions<
  TBefore extends Record<string, unknown>,
  TAfter extends Record<string, unknown>,
  TResult,
> {
  readonly hooks?: ServerHookPipeline | undefined;
  readonly beforeHook: HookName;
  readonly afterHook: HookName;
  readonly input: TBefore;
  readonly cancelError?: (reason: string) => Error;
  readonly run: (
    resolvedInput: TBefore,
  ) => Promise<{ readonly result: TResult; readonly afterPayload: TAfter }>;
}

/**
 * Uniform operation wrapper that executes `beforeHook` (supporting payload
 * transforms and `{ cancel, reason }` vetoes), runs `run`, and invokes `afterHook`.
 */
export async function executeHookedOperation<
  TBefore extends Record<string, unknown>,
  TAfter extends Record<string, unknown>,
  TResult = TAfter,
>(opts: OperationPipelineOptions<TBefore, TAfter, TResult>): Promise<TAfter> {
  let resolved = opts.input;
  if (opts.hooks !== undefined) {
    const hooked = (await opts.hooks.run(opts.beforeHook, resolved)) as
      | (Partial<TBefore> & { cancel?: boolean; reason?: string })
      | undefined;
    if (hooked?.cancel === true) {
      throw opts.cancelError
        ? opts.cancelError(hooked.reason ?? 'operation cancelled by plugin hook')
        : new Error(hooked.reason ?? 'operation cancelled by plugin hook');
    }
    if (typeof hooked === 'object' && hooked !== null) {
      resolved = { ...resolved, ...hooked };
    }
  }

  const { afterPayload } = await opts.run(resolved);
  if (opts.hooks === undefined) return afterPayload;

  const hookedAfter = await opts.hooks.run(opts.afterHook, afterPayload);
  return typeof hookedAfter === 'object' && hookedAfter !== null
    ? { ...afterPayload, ...(hookedAfter as Partial<TAfter>) }
    : afterPayload;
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

  return {
    use<P = unknown>(name: HookName, handler: HookHandler<P>, options: HookRegistrationOptions = {}) {
      const entry: Entry = {
        id: options.id ?? `hook-${seq}`,
        priority: options.priority ?? 0,
        seq: seq++,
        // Adapt the typed handler to the erased registry signature once, at
        // registration, so dispatch needs no casts on the hot path.
        handler: (payload, next) =>
          handler(payload as P, (nextPayload?: P) => next(nextPayload) as Promise<P>),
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

    run(name, payload) {
      if (total === 0) return resolvedFor(payload) as Promise<typeof payload>;
      const list = sortedCache.get(name);
      if (list === undefined || list.length === 0) {
        return resolvedFor(payload) as Promise<typeof payload>;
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
      return dispatch(0, payload) as Promise<typeof payload>;
    },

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
