/**
 * Generic pending composer attachments/context for plugin pages that render
 * outside the Shell (so no composer is mounted while the plugin page is open).
 *
 * A request carries the file bytes and a context renderer. Once the composer
 * mounts for a session it uploads the file through the scoped capability (so
 * the host stages it under that session's `.ansambel/attachments/`), renders
 * the context from the returned attachment metadata, and attaches both.
 */
import type { UploadedAttachment } from '../../contracts/api.ts';
import type { PromptReference } from '../../contracts/prompt-reference.ts';
import type { ComposerAttachmentCapability } from './scope-tree.ts';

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

const listeners = new Set<Listener>();
let queue: PendingComposerArtifact[] = [];
let nextId = 1;

function notify(): void {
  for (const listener of listeners) listener();
}

function pruneExpired(now: number): void {
  queue = queue.filter((item) => now - item.createdAt < PENDING_COMPOSER_ARTIFACT_TTL_MS);
}

export function enqueueComposerArtifact(
  input: Omit<PendingComposerArtifact, 'id' | 'createdAt'>,
  now = Date.now(),
): string {
  pruneExpired(now);
  const id = `composer-artifact-${nextId++}`;
  queue.push({ ...input, id, createdAt: now });
  notify();
  return id;
}

export function subscribeComposerArtifacts(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Take every live queued artifact in FIFO order. */
export function takePendingComposerArtifacts(now = Date.now()): PendingComposerArtifact[] {
  pruneExpired(now);
  if (queue.length === 0) return [];
  const taken = queue;
  queue = [];
  notify();
  return taken;
}

export function discardPendingComposerArtifact(id: string): boolean {
  const before = queue.length;
  queue = queue.filter((item) => item.id !== id);
  if (queue.length === before) return false;
  notify();
  return true;
}

export function pendingComposerArtifactCount(now = Date.now()): number {
  pruneExpired(now);
  return queue.length;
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

const drainChains = new WeakMap<ComposerAttachmentCapability, Promise<void>>();

export interface DrainPendingComposerArtifactsOptions {
  readonly now?: number | undefined;
  readonly onError?: ((error: unknown, artifact: PendingComposerArtifact) => void) | undefined;
}

/**
 * Drain queued artifacts in FIFO order, serialized per composer capability so a
 * second enqueue while the first upload is in flight cannot overtake it.
 */
export function drainPendingComposerArtifacts(
  capability: ComposerAttachmentCapability,
  options: DrainPendingComposerArtifactsOptions = {},
): Promise<void> {
  const previous = drainChains.get(capability) ?? Promise.resolve();
  const next = previous
    .catch(() => undefined)
    .then(async () => {
      const pending = takePendingComposerArtifacts(options.now);
      for (const artifact of pending) {
        try {
          await attachComposerArtifact(capability, artifact);
        } catch (error) {
          options.onError?.(error, artifact);
        }
      }
    })
    .finally(() => {
      if (drainChains.get(capability) === next) drainChains.delete(capability);
    });
  drainChains.set(capability, next);
  return next;
}

/** Test helper: clear queued artifacts without running them. */
export function clearPendingComposerArtifactsForTest(): void {
  queue = [];
  notify();
}
