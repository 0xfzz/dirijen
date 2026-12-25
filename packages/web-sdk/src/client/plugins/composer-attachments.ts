import type {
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

/** Take every live queued artifact in FIFO order. */
export function takePendingComposerArtifacts(now?: number): PendingComposerArtifact[] {
  return getDefaultClientRuntime().composer.take(now);
}

export function discardPendingComposerArtifact(id: string): boolean {
  return getDefaultClientRuntime().composer.discard(id);
}

export function pendingComposerArtifactCount(now?: number): number {
  return getDefaultClientRuntime().composer.count(now);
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
