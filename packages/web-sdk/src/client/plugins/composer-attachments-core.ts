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

export interface ComposerArtifactContent {
  readonly blob: Blob;
  readonly fileName: string;
  readonly mediaType?: string | undefined;
  /** Legacy path: append rendered context directly to the prompt draft. */
  readonly buildContext?: ((uploaded: UploadedAttachment) => string) | undefined;
  /** Structured mention path: attach a prettified reference (annotation, etc.). */
  readonly buildReference?: ((uploaded: UploadedAttachment) => PromptReference) | undefined;
}

export interface PendingComposerArtifact extends ComposerArtifactContent {
  readonly id: string;
  readonly createdAt: number;
}

type Listener = () => void;

export interface ComposerAttachmentRuntime {
  enqueue(input: Omit<PendingComposerArtifact, 'id' | 'createdAt'>, now?: number): string;
  subscribe(listener: Listener): () => void;
  take(now?: number): PendingComposerArtifact[];
  discard(id: string): boolean;
  count(now?: number): number;
  /** Drop every queued artifact without running it. */
  clear(): void;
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

export function createComposerAttachmentRuntime(
  options: { readonly clock?: () => number } = {},
): ComposerAttachmentRuntime {
  const clock = options.clock ?? (() => Date.now());
  let notifyBus = createEventBus<void>({ dedupe: true });
  let queue: PendingComposerArtifact[] = [];
  let nextId = 1;
  let drainChains = new WeakMap<ComposerAttachmentCapability, Promise<void>>();

  const notify = (): void => {
    notifyBus.publish(undefined);
  };

  const pruneExpired = (now: number): void => {
    queue = queue.filter((item) => now - item.createdAt < PENDING_COMPOSER_ARTIFACT_TTL_MS);
  };

  const runtime: ComposerAttachmentRuntime = {
    enqueue(input, now = clock()) {
      pruneExpired(now);
      const id = `composer-artifact-${nextId++}`;
      queue.push({ ...input, id, createdAt: now });
      notify();
      return id;
    },
    subscribe(listener) {
      return notifyBus.subscribe(listener);
    },
    take(now = clock()) {
      pruneExpired(now);
      if (queue.length === 0) return [];
      const taken = queue;
      queue = [];
      notify();
      return taken;
    },
    discard(id) {
      const before = queue.length;
      queue = queue.filter((item) => item.id !== id);
      if (queue.length === before) return false;
      notify();
      return true;
    },
    count(now = clock()) {
      pruneExpired(now);
      return queue.length;
    },
    clear() {
      queue = [];
      notify();
    },
    attach: attachComposerArtifact,
    drain(capability, drainOptions = {}) {
      const previous = drainChains.get(capability) ?? Promise.resolve();
      const next = previous
        .catch(() => undefined)
        .then(async () => {
          const pending = runtime.take(drainOptions.now);
          for (const artifact of pending) {
            try {
              await attachComposerArtifact(capability, artifact);
            } catch (error) {
              drainOptions.onError?.(error, artifact);
            }
          }
        })
        .finally(() => {
          if (drainChains.get(capability) === next) drainChains.delete(capability);
        });
      drainChains.set(capability, next);
      return next;
    },
    dispose() {
      queue = [];
      notifyBus.dispose();
      notifyBus = createEventBus<void>({ dedupe: true });
      drainChains = new WeakMap();
    },
  };
  return runtime;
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
  const uploaded = await capability.uploadAttachment({
    blob: input.blob,
    name: input.fileName,
    ...(input.mediaType !== undefined ? { mediaType: input.mediaType } : {}),
  });
  try {
    const reference = input.buildReference?.(uploaded);
    const context = reference === undefined ? (input.buildContext?.(uploaded) ?? '') : '';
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

export interface DrainPendingComposerArtifactsOptions {
  readonly now?: number | undefined;
  readonly onError?: ((error: unknown, artifact: PendingComposerArtifact) => void) | undefined;
}
