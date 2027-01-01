import type { UploadedAttachment } from '../../contracts/api.ts';
import type {
  AttachOnePendingComposerArtifactOptions,
  ComposerArtifactDescriptorResolver,
  DrainPendingComposerArtifactsOptions,
  PendingComposerArtifact,
} from './composer-attachments-core.ts';
import { getDefaultClientRuntime } from './legacy-runtime.ts';
import type { ComposerAttachmentCapability } from './scope-tree-core.ts';

export * from './composer-attachments-core.ts';

export function enqueueComposerArtifact(
  input: Omit<PendingComposerArtifact, 'id' | 'createdAt'>,
  now?: number,
): string {
  return getDefaultClientRuntime().composer.enqueue(input, now);
}

export function subscribeComposerArtifacts(listener: () => void): () => void {
  return getDefaultClientRuntime().composer.subscribeArtifacts(listener);
}

export function pendingComposerArtifactsSnapshot(): readonly PendingComposerArtifact[] {
  return getDefaultClientRuntime().composer.snapshot();
}

export function peekPendingComposerArtifacts(now?: number): PendingComposerArtifact[] {
  return getDefaultClientRuntime().composer.peek(now);
}

/** Take every live queued artifact in FIFO order. */
export function takePendingComposerArtifacts(now?: number): PendingComposerArtifact[] {
  return getDefaultClientRuntime().composer.take(now);
}

export function discardPendingComposerArtifact(id: string): boolean {
  return getDefaultClientRuntime().composer.discard(id);
}

export function clearPendingComposerArtifactTarget(id: string): boolean {
  return getDefaultClientRuntime().composer.clearTarget(id);
}

export function pendingComposerArtifactCount(now?: number): number {
  return getDefaultClientRuntime().composer.count(now);
}

export function registerComposerArtifactResolver(
  kind: string,
  resolver: ComposerArtifactDescriptorResolver,
): () => void {
  return getDefaultClientRuntime().composer.registerDescriptorResolver(kind, resolver);
}

export function hydratePendingComposerArtifacts(now?: number): Promise<void> {
  return getDefaultClientRuntime().composer.hydrate(now);
}

export function attachPendingComposerArtifact(
  id: string,
  capability: ComposerAttachmentCapability,
  options: AttachOnePendingComposerArtifactOptions = {},
): Promise<UploadedAttachment | null> {
  return getDefaultClientRuntime().composer.attachOne(id, capability, options);
}

/**
 * Drain queued artifacts in FIFO order, serialized per composer capability so a
 * second enqueue while the first upload is in flight cannot overtake it.
 */
export function drainPendingComposerArtifacts(
  capability: ComposerAttachmentCapability,
  options: DrainPendingComposerArtifactsOptions = {},
): Promise<void> {
  return getDefaultClientRuntime().composer.drain(capability, options);
}
