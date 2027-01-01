/**
 * Generic pending composer attachments/context for plugin pages that render
 * outside the Shell (so no composer is mounted while the plugin page is open).
 *
 * A request carries the file bytes and a context renderer. Once the composer
 * mounts for a session it uploads the file through the scoped capability (so
 * the host stages it under that session's `.ansambel/attachments/`), renders
 * the context from the returned attachment metadata, and attaches both.
 * Each client runtime owns its queue, listeners, and drain chains.
 */
import type { UploadedAttachment } from '../../contracts/api.ts';
import type { PromptReference } from '../../contracts/prompt-reference.ts';
import { createEventBus } from '../../shared/observable-store.ts';
import type { ComposerAttachmentCapability } from './scope-tree-core.ts';

export const PENDING_COMPOSER_ARTIFACT_TTL_MS = 10 * 60 * 1000;
/** TTL for persisted pending artifacts backed by a durable `PendingArtifactStore`. */
export const PENDING_COMPOSER_ARTIFACT_PERSISTED_TTL_MS = 24 * 60 * 60 * 1000;

/** JSON-serializable plugin payload allowing pending artifacts to survive reload. */
export interface ComposerArtifactDescriptor {
  readonly kind: string;
  readonly data: Readonly<Record<string, unknown>>;
}

export type ComposerArtifactDescriptorResolver = (
  descriptor: ComposerArtifactDescriptor,
  uploaded: UploadedAttachment,
) => PromptReference | string | null;

export interface ComposerArtifactContent {
  readonly blob: Blob;
  readonly fileName: string;
  readonly mediaType?: string | undefined;
  /** Optional explicit destination session id; omitted means untargeted / Pending bar. */
  readonly targetSessionId?: string | undefined;
  /** Short human-readable label displayed in the Pending bar. */
  readonly label?: string | undefined;
  /** Secondary context shown in the Pending bar (e.g. URL or device name). */
  readonly detail?: string | undefined;
  /** Serializable descriptor used to rebuild references after a full page reload. */
  readonly descriptor?: ComposerArtifactDescriptor | undefined;
  /** Legacy path: append rendered context directly to the prompt draft. */
  readonly buildContext?: ((uploaded: UploadedAttachment) => string) | undefined;
  /** Structured mention path: attach a prettified reference (annotation, etc.). */
  readonly buildReference?: ((uploaded: UploadedAttachment) => PromptReference) | undefined;
}

export interface PendingComposerArtifact extends ComposerArtifactContent {
  readonly id: string;
  readonly createdAt: number;
}

/** Narrow persistence record — never contains JS closures. */
export interface PersistedComposerArtifactRecord {
  readonly id: string;
  readonly createdAt: number;
  readonly blob: Blob;
  readonly fileName: string;
  readonly mediaType?: string | undefined;
  readonly targetSessionId?: string | undefined;
  readonly label?: string | undefined;
  readonly detail?: string | undefined;
  readonly descriptor?: ComposerArtifactDescriptor | undefined;
}

/** Narrow port for persisting pending artifacts (IndexedDB in browser, memory in tests). */
export interface PendingArtifactStore {
  loadAll(): Promise<readonly PersistedComposerArtifactRecord[]>;
  put(record: PersistedComposerArtifactRecord): Promise<void>;
  remove(id: string): Promise<void>;
  clear(): Promise<void>;
}

type Listener = () => void;

export interface CreateComposerAttachmentRuntimeOptions {
  readonly clock?: () => number;
  readonly store?: PendingArtifactStore | undefined;
  readonly ttlMs?: number | undefined;
}

export interface AttachOnePendingComposerArtifactOptions {
  readonly now?: number | undefined;
  readonly onError?: ((error: unknown, artifact: PendingComposerArtifact) => void) | undefined;
}

export interface DrainPendingComposerArtifactsOptions {
  readonly now?: number | undefined;
  /** When true, only drain artifacts explicitly targeted to `capability.sessionId`. */
  readonly targetOnly?: boolean | undefined;
  /** When true, keep failed artifacts in the queue instead of discarding them. */
  readonly keepOnError?: boolean | undefined;
  readonly onError?: ((error: unknown, artifact: PendingComposerArtifact) => void) | undefined;
}

export interface ComposerAttachmentRuntime {
  enqueue(input: Omit<PendingComposerArtifact, 'id' | 'createdAt'>, now?: number): string;
  subscribe(listener: Listener): () => void;
  /** Referentially stable snapshot suitable for `useSyncExternalStore`. */
  snapshot(): readonly PendingComposerArtifact[];
  /** Return live queued artifacts without removing them. */
  peek(now?: number): PendingComposerArtifact[];
  take(now?: number): PendingComposerArtifact[];
  discard(id: string): boolean;
  /** Clear a dead/archived `targetSessionId` so the item surfaces as orphaned. */
  clearTarget(id: string): boolean;
  count(now?: number): number;
  /** Drop every queued artifact without running it. */
  clear(): void;
  /** Register a resolver that rebuilds a reference/context from a persisted descriptor. */
  registerDescriptorResolver(kind: string, resolver: ComposerArtifactDescriptorResolver): () => void;
  /** Hydrate persisted artifacts from the configured `PendingArtifactStore`. */
  hydrate(now?: number): Promise<void>;
  /** Install or replace the persistence adapter after runtime construction. */
  setArtifactStore(nextStore: PendingArtifactStore | undefined): void;
  /** Upload + attach a single queued artifact, removing it only after success. */
  attachOne(
    id: string,
    capability: ComposerAttachmentCapability,
    options?: AttachOnePendingComposerArtifactOptions,
  ): Promise<UploadedAttachment | null>;
  attach(
    capability: ComposerAttachmentCapability,
    input: ComposerArtifactContent,
  ): Promise<UploadedAttachment>;
  drain(
    capability: ComposerAttachmentCapability,
    options?: DrainPendingComposerArtifactsOptions,
  ): Promise<void>;
  dispose(): void;
}

function toPersistedRecord(item: PendingComposerArtifact): PersistedComposerArtifactRecord {
  return {
    id: item.id,
    createdAt: item.createdAt,
    blob: item.blob,
    fileName: item.fileName,
    ...(item.mediaType !== undefined ? { mediaType: item.mediaType } : {}),
    ...(item.targetSessionId !== undefined ? { targetSessionId: item.targetSessionId } : {}),
    ...(item.label !== undefined ? { label: item.label } : {}),
    ...(item.detail !== undefined ? { detail: item.detail } : {}),
    ...(item.descriptor !== undefined ? { descriptor: item.descriptor } : {}),
  };
}

const noop = (): void => {
  // Intentional no-op disposer.
};

function computeArtifactTtlMs(explicit: number | undefined, store: PendingArtifactStore | undefined): number {
  return (
    explicit ??
    (store !== undefined ? PENDING_COMPOSER_ARTIFACT_PERSISTED_TTL_MS : PENDING_COMPOSER_ARTIFACT_TTL_MS)
  );
}

function makeArtifactId(now: number, seq: number): string {
  return `composer-artifact-${now.toString(36)}-${seq}`;
}

function shouldPersistRecord(record: PendingComposerArtifact): boolean {
  return (
    record.descriptor !== undefined ||
    (record.buildReference === undefined && record.buildContext === undefined)
  );
}

function resolveArtifactPayload(
  resolvers: ReadonlyMap<string, ComposerArtifactDescriptorResolver>,
  input: ComposerArtifactContent,
  uploaded: UploadedAttachment,
): { readonly reference?: PromptReference | undefined; readonly context?: string | undefined } {
  if (input.buildReference !== undefined) return { reference: input.buildReference(uploaded) };
  if (input.buildContext !== undefined) return { context: input.buildContext(uploaded) };
  if (input.descriptor === undefined) return {};
  const resolver = resolvers.get(input.descriptor.kind);
  if (resolver === undefined) {
    throw new Error(
      `Artifact handler "${input.descriptor.kind}" is not ready yet. Try again after plugins finish loading.`,
    );
  }
  const resolved = resolver(input.descriptor, uploaded);
  if (resolved === null) {
    throw new Error(`Could not rebuild "${input.descriptor.kind}" reference from persisted artifact.`);
  }
  return typeof resolved === 'string' ? { context: resolved } : { reference: resolved };
}

function mergeHydratedRecords(
  current: readonly PendingComposerArtifact[],
  records: readonly PersistedComposerArtifactRecord[],
  now: number,
  ttlMs: number,
  store: PendingArtifactStore,
): PendingComposerArtifact[] | null {
  const seenIds = new Set(current.map((item) => item.id));
  const merged: PendingComposerArtifact[] = [];
  for (const record of records) {
    if (now - record.createdAt >= ttlMs) {
      void store.remove(record.id).catch(() => undefined);
      continue;
    }
    if (!seenIds.has(record.id)) merged.push({ ...record });
  }
  if (merged.length === 0) return null;
  merged.sort((a, b) => a.createdAt - b.createdAt);
  return [...merged, ...current];
}

async function runDrainPass(
  runtime: ComposerAttachmentRuntime,
  capability: ComposerAttachmentCapability,
  drainOptions: DrainPendingComposerArtifactsOptions,
  now: number,
  requeue: (artifact: PendingComposerArtifact) => void,
): Promise<void> {
  if (drainOptions.targetOnly === true) {
    const targets = runtime.peek(now).filter((item) => item.targetSessionId === capability.sessionId);
    for (const artifact of targets) {
      try {
        await runtime.attachOne(artifact.id, capability, { now });
      } catch (error) {
        if (drainOptions.keepOnError === false) runtime.discard(artifact.id);
        drainOptions.onError?.(error, artifact);
      }
    }
    return;
  }
  const pending = runtime.take(now);
  for (const artifact of pending) {
    try {
      await runtime.attach(capability, artifact);
    } catch (error) {
      if (drainOptions.keepOnError === true) requeue(artifact);
      drainOptions.onError?.(error, artifact);
    }
  }
}

function createArtifactPersistence(
  initialStore: PendingArtifactStore | undefined,
  explicitTtlMs: number | undefined,
) {
  let store = initialStore;
  let ttlMs = computeArtifactTtlMs(explicitTtlMs, store);
  return {
    getStore: () => store,
    getTtlMs: () => ttlMs,
    setStore(nextStore: PendingArtifactStore | undefined): void {
      store = nextStore;
      ttlMs = computeArtifactTtlMs(explicitTtlMs, nextStore);
    },
    persist(record: PendingComposerArtifact): void {
      if (store !== undefined && shouldPersistRecord(record)) {
        void store.put(toPersistedRecord(record)).catch(() => undefined);
      }
    },
    remove(id: string): void {
      if (store !== undefined) void store.remove(id).catch(() => undefined);
    },
    clear(): void {
      if (store !== undefined) void store.clear().catch(() => undefined);
    },
  };
}

export function createComposerAttachmentRuntime(
  options: CreateComposerAttachmentRuntimeOptions = {},
): ComposerAttachmentRuntime {
  const clock = options.clock ?? (() => Date.now());
  const persistence = createArtifactPersistence(options.store, options.ttlMs);
  let notifyBus = createEventBus<void>({ dedupe: true });
  let queue: PendingComposerArtifact[] = [];
  let cachedSnapshot: readonly PendingComposerArtifact[] = [];
  let nextId = 1;
  let drainChains = new WeakMap<ComposerAttachmentCapability, Promise<void>>();
  const inflightById = new Map<string, Promise<UploadedAttachment | null>>();
  const resolvers = new Map<string, ComposerArtifactDescriptorResolver>();
  let hydratePromise: Promise<void> | null = null;

  const rebuildSnapshot = (): void => {
    cachedSnapshot = queue.length === 0 ? [] : [...queue];
  };
  const notify = (): void => {
    rebuildSnapshot();
    notifyBus.publish(undefined);
  };
  const pruneExpired = (now: number): boolean => {
    const ttl = persistence.getTtlMs();
    const expired = queue.filter((item) => now - item.createdAt >= ttl);
    if (expired.length === 0) return false;
    queue = queue.filter((item) => now - item.createdAt < ttl);
    for (const item of expired) persistence.remove(item.id);
    rebuildSnapshot();
    return true;
  };
  const attachWithResolvers = (
    capability: ComposerAttachmentCapability,
    input: ComposerArtifactContent,
  ): Promise<UploadedAttachment> =>
    attachComposerArtifactInternal(capability, input, (item, uploaded) =>
      resolveArtifactPayload(resolvers, item, uploaded),
    );
  const runAttachOne = async (
    id: string,
    capability: ComposerAttachmentCapability,
    attachOptions: AttachOnePendingComposerArtifactOptions = {},
  ): Promise<UploadedAttachment | null> => {
    if (pruneExpired(attachOptions.now ?? clock())) notify();
    const artifact = queue.find((item) => item.id === id);
    if (artifact === undefined) return null;
    try {
      const uploaded = await attachWithResolvers(capability, artifact);
      queue = queue.filter((item) => item.id !== id);
      persistence.remove(id);
      notify();
      return uploaded;
    } catch (error) {
      attachOptions.onError?.(error, artifact);
      throw error;
    }
  };
  const requeue = (artifact: PendingComposerArtifact): void => {
    queue.push(artifact);
    persistence.persist(artifact);
    notify();
  };

  const runtime: ComposerAttachmentRuntime = {
    enqueue(input, now = clock()) {
      pruneExpired(now);
      const record: PendingComposerArtifact = { ...input, id: makeArtifactId(now, nextId++), createdAt: now };
      queue.push(record);
      persistence.persist(record);
      notify();
      return record.id;
    },
    subscribe: (listener) => notifyBus.subscribe(listener),
    snapshot: () => cachedSnapshot,
    peek(now = clock()) {
      if (pruneExpired(now)) notify();
      return [...queue];
    },
    take(now = clock()) {
      pruneExpired(now);
      if (queue.length === 0) return [];
      const taken = queue;
      queue = [];
      for (const item of taken) persistence.remove(item.id);
      notify();
      return taken;
    },
    discard(id) {
      const before = queue.length;
      queue = queue.filter((item) => item.id !== id);
      if (queue.length === before) return false;
      persistence.remove(id);
      notify();
      return true;
    },
    clearTarget(id) {
      const existing = queue.find((item) => item.id === id);
      if (existing === undefined || existing.targetSessionId === undefined) return false;
      const { targetSessionId: _dropped, ...rest } = existing;
      void _dropped;
      queue = queue.map((item) => (item.id === id ? rest : item));
      persistence.persist(rest);
      notify();
      return true;
    },
    count(now = clock()) {
      if (pruneExpired(now)) notify();
      return queue.length;
    },
    clear() {
      queue = [];
      persistence.clear();
      notify();
    },
    registerDescriptorResolver(kind, resolver) {
      const normalized = kind.trim();
      if (normalized === '') return noop;
      resolvers.set(normalized, resolver);
      return () => {
        if (resolvers.get(normalized) === resolver) resolvers.delete(normalized);
      };
    },
    hydrate(now = clock()) {
      const activeStore = persistence.getStore();
      if (activeStore === undefined) return Promise.resolve();
      if (hydratePromise !== null) return hydratePromise;
      hydratePromise = activeStore
        .loadAll()
        .then((records) => {
          const pruned = pruneExpired(now);
          const next = mergeHydratedRecords(queue, records, now, persistence.getTtlMs(), activeStore);
          if (next !== null) queue = next;
          if (pruned || next !== null) notify();
        })
        .catch(() => undefined);
      return hydratePromise;
    },
    setArtifactStore(nextStore) {
      persistence.setStore(nextStore);
      hydratePromise = null;
    },
    attachOne(id, capability, attachOptions = {}) {
      const existing = inflightById.get(id);
      if (existing !== undefined) return existing;
      const promise = runAttachOne(id, capability, attachOptions).finally(() => {
        if (inflightById.get(id) === promise) inflightById.delete(id);
      });
      inflightById.set(id, promise);
      return promise;
    },
    attach: attachWithResolvers,
    drain(capability, drainOptions = {}) {
      const previous = drainChains.get(capability) ?? Promise.resolve();
      const next = previous
        .catch(() => undefined)
        .then(() => runDrainPass(runtime, capability, drainOptions, drainOptions.now ?? clock(), requeue))
        .finally(() => {
          if (drainChains.get(capability) === next) drainChains.delete(capability);
        });
      drainChains.set(capability, next);
      return next;
    },
    dispose() {
      queue = [];
      cachedSnapshot = [];
      inflightById.clear();
      resolvers.clear();
      hydratePromise = null;
      notifyBus.dispose();
      notifyBus = createEventBus<void>({ dedupe: true });
      drainChains = new WeakMap();
    },
  };
  return runtime;
}

type InputResolver = (
  input: ComposerArtifactContent,
  uploaded: UploadedAttachment,
) => { readonly reference?: PromptReference | undefined; readonly context?: string | undefined };

async function attachComposerArtifactInternal(
  capability: ComposerAttachmentCapability,
  input: ComposerArtifactContent,
  resolve: InputResolver,
): Promise<UploadedAttachment> {
  const uploaded = await capability.uploadAttachment({
    blob: input.blob,
    name: input.fileName,
    ...(input.mediaType !== undefined ? { mediaType: input.mediaType } : {}),
  });
  try {
    const resolved = resolve(input, uploaded);
    const reference = resolved.reference;
    const context = reference === undefined ? (resolved.context ?? '') : '';
    if (!capability.addUploadedAttachment(uploaded)) {
      throw new Error('The target composer is no longer available.');
    }
    if (reference !== undefined) {
      if (capability.addPromptReference === undefined || !capability.addPromptReference(reference)) {
        throw new Error('Could not attach the artifact mention to the composer.');
      }
    } else if (context.trim() !== '' && !capability.appendContext(context)) {
      throw new Error('Could not append the attachment context to the composer.');
    }
    return uploaded;
  } catch (error) {
    await capability.removeUploadedAttachment(uploaded.id).catch(() => undefined);
    throw error;
  }
}

/**
 * Upload, add to the draft, render and attach its context as one transaction.
 * Prefer `buildReference` so the composer shows a structured mention chip
 * instead of appending raw context text; `buildContext` remains supported for
 * legacy artifact callers. Any failure rolls back the upload.
 */
export async function attachComposerArtifact(
  capability: ComposerAttachmentCapability,
  input: ComposerArtifactContent,
): Promise<UploadedAttachment> {
  return attachComposerArtifactInternal(capability, input, (item, uploaded) => {
    const reference = item.buildReference?.(uploaded);
    const context = reference === undefined ? (item.buildContext?.(uploaded) ?? '') : '';
    return {
      ...(reference !== undefined ? { reference } : {}),
      ...(context !== '' ? { context } : {}),
    };
  });
}
