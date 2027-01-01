/**
 * Shared hooks for pending plugin artifacts (annotations queued from full pages)
 * across existing session composers and `/` (New chat).
 */
import {
  errorMessage,
  type PromptAttachmentInput,
  type PromptReference,
  type UploadedAttachment,
} from '@dirijen/web-sdk';
import {
  type AttachmentsApi,
  attachPendingComposerArtifact,
  type ComposerAttachmentCapability,
  clearPendingComposerArtifactTarget,
  discardPendingComposerArtifact,
  drainPendingComposerArtifacts,
  type PendingComposerArtifact,
  pendingComposerArtifactsSnapshot,
  subscribeComposerArtifacts,
} from '@dirijen/web-sdk/client';
import { useClientRuntime } from '@dirijen/web-sdk/client/plugins/react';
import type { useToast } from '@dirijen/web-sdk/ui';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';

/** Reactive subscription to pending composer artifacts + dead-target cleanup. */
export function usePendingArtifacts(): readonly PendingComposerArtifact[] {
  const runtime = useClientRuntime();
  const items = useSyncExternalStore(
    subscribeComposerArtifacts,
    pendingComposerArtifactsSnapshot,
    pendingComposerArtifactsSnapshot,
  );
  const hostState = useSyncExternalStore(
    runtime.hostStore.subscribe,
    runtime.hostStore.getState,
    runtime.hostStore.getState,
  );

  useEffect(() => {
    if (hostState.loading || items.length === 0) return;
    const liveIds = new Set(
      hostState.sessions.filter((session) => !session.archived).map((session) => session.id),
    );
    for (const item of items) {
      if (item.targetSessionId !== undefined && !liveIds.has(item.targetSessionId)) {
        clearPendingComposerArtifactTarget(item.id);
      }
    }
  }, [hostState.loading, hostState.sessions, items]);

  return items;
}

/** Targeted-only auto-attach + explicit Attach/Discard handlers for session composers. */
export function useComposerPendingArtifacts(
  attachmentCapability: ComposerAttachmentCapability,
  toast: ReturnType<typeof useToast>,
) {
  const items = usePendingArtifacts();
  const [busyIds, setBusyIds] = useState<ReadonlySet<string>>(() => new Set());
  const failedAutoIdsRef = useRef<Set<string>>(new Set());

  const attachOne = useCallback(
    async (id: string): Promise<void> => {
      failedAutoIdsRef.current.delete(id);
      setBusyIds((prev) => new Set(prev).add(id));
      try {
        await attachPendingComposerArtifact(id, attachmentCapability);
      } catch (error) {
        const artifact = items.find((item) => item.id === id);
        const title = artifact?.label?.trim() || artifact?.fileName || 'annotation';
        toast.push(`Could not attach "${title}": ${errorMessage(error)}`, 'destructive', {
          label: 'Retry',
          onClick: () => {
            void attachOne(id);
          },
        });
      } finally {
        setBusyIds((prev) => {
          if (!prev.has(id)) return prev;
          const next = new Set(prev);
          next.delete(id);
          return next;
        });
      }
    },
    [attachmentCapability, items, toast],
  );

  const attachAll = useCallback((): void => {
    const ids = items.map((item) => item.id);
    void (async () => {
      for (const id of ids) await attachOne(id);
    })();
  }, [attachOne, items]);

  const discardOne = useCallback((id: string): void => {
    failedAutoIdsRef.current.delete(id);
    discardPendingComposerArtifact(id);
  }, []);

  const discardAll = useCallback((): void => {
    for (const item of items) {
      failedAutoIdsRef.current.delete(item.id);
      discardPendingComposerArtifact(item.id);
    }
  }, [items]);

  // Only auto-attach items explicitly targeted to THIS session; everything
  // else remains visible in the PendingArtifactsBar.
  useEffect(() => {
    failedAutoIdsRef.current = new Set();
    const consume = (): void => {
      const hasEligible = items.some(
        (item) =>
          item.targetSessionId === attachmentCapability.sessionId && !failedAutoIdsRef.current.has(item.id),
      );
      if (!hasEligible) return;
      void drainPendingComposerArtifacts(attachmentCapability, {
        targetOnly: true,
        keepOnError: true,
        onError: (error, artifact) => {
          failedAutoIdsRef.current.add(artifact.id);
          const title = artifact.label?.trim() || artifact.fileName;
          toast.push(`Could not attach "${title}": ${errorMessage(error)}`, 'destructive', {
            label: 'Retry',
            onClick: () => {
              void attachOne(artifact.id);
            },
          });
        },
      });
    };
    consume();
    return subscribeComposerArtifacts(consume);
  }, [attachOne, attachmentCapability, items, toast]);

  return { items, busyIds, attachOne, attachAll, discardOne, discardAll };
}

/** Staging controls for pending artifacts on `/` (New chat) before a session exists. */
export function useOnboardingPendingArtifacts() {
  const items = usePendingArtifacts();
  const [stagedIds, setStagedIds] = useState<ReadonlySet<string>>(() => new Set());

  useEffect(() => {
    if (stagedIds.size === 0) return;
    const liveIds = new Set(items.map((item) => item.id));
    const next = new Set([...stagedIds].filter((id) => liveIds.has(id)));
    if (next.size !== stagedIds.size) setStagedIds(next);
  }, [items, stagedIds]);

  const stageOne = useCallback((id: string) => setStagedIds((prev) => new Set(prev).add(id)), []);
  const unstageOne = useCallback((id: string) => {
    setStagedIds((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
  }, []);
  const stageAll = useCallback(() => setStagedIds(new Set(items.map((item) => item.id))), [items]);
  const discardOne = useCallback((id: string) => {
    discardPendingComposerArtifact(id);
    setStagedIds((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
  }, []);
  const discardAll = useCallback(() => {
    for (const item of items) discardPendingComposerArtifact(item.id);
    setStagedIds(new Set());
  }, [items]);
  const clearStaged = useCallback(() => setStagedIds(new Set()), []);
  const stagedItems = items.filter((item) => stagedIds.has(item.id));

  const barProps = {
    items,
    stagedIds,
    onAttachOne: stageOne,
    onAttachAll: stageAll,
    onUnstageOne: unstageOne,
    onDiscardOne: discardOne,
    onDiscardAll: discardAll,
  };

  return {
    items,
    stagedIds,
    stagedItems,
    hasStaged: stagedItems.length > 0,
    barProps,
    stageOne,
    unstageOne,
    stageAll,
    discardOne,
    discardAll,
    clearStaged,
  };
}

export interface AttachedPendingBatch {
  readonly attachments: PromptAttachmentInput[];
  readonly references: PromptReference[];
  readonly contextBlocks: string[];
  readonly errors: Array<{ readonly title: string; readonly message: string }>;
}

/**
 * Upload staged pending artifacts into a newly created session and collect
 * their attachment envelopes and prompt references. Failed items remain in
 * the pending queue so nothing is lost.
 */
export async function attachPendingArtifactsToNewSession(
  attachmentsApi: AttachmentsApi,
  sessionId: string,
  staged: readonly PendingComposerArtifact[],
): Promise<AttachedPendingBatch> {
  const attachments: PromptAttachmentInput[] = [];
  const references: PromptReference[] = [];
  const contextBlocks: string[] = [];
  const errors: Array<{ readonly title: string; readonly message: string }> = [];

  for (const item of staged) {
    let uploadedItem: UploadedAttachment | null = null;
    let reference: PromptReference | null = null;
    let contextBlock = '';
    const capability: ComposerAttachmentCapability = {
      sessionId,
      uploadAttachment: (input) =>
        attachmentsApi.uploadAttachment(input.blob, {
          name: input.name,
          sessionId,
          ...(input.mediaType !== undefined ? { mediaType: input.mediaType } : {}),
        }),
      addUploadedAttachment: (uploaded) => {
        uploadedItem = uploaded;
        return true;
      },
      addPromptReference: (ref) => {
        reference = ref;
        return true;
      },
      appendContext: (text) => {
        contextBlock = text;
        return true;
      },
      removeUploadedAttachment: async (id) => {
        await attachmentsApi.deleteAttachment(id).catch(() => undefined);
      },
    };
    try {
      await attachPendingComposerArtifact(item.id, capability);
      if (uploadedItem !== null) {
        const saved: UploadedAttachment = uploadedItem;
        attachments.push({ id: saved.id, name: saved.name, mediaType: saved.mediaType });
      }
      if (reference !== null) references.push(reference);
      if (contextBlock.trim() !== '') contextBlocks.push(contextBlock.trim());
    } catch (error) {
      errors.push({ title: item.label?.trim() || item.fileName, message: errorMessage(error) });
    }
  }

  return { attachments, references, contextBlocks, errors };
}

/** Attach staged pending artifacts (if any) and send the first prompt for a new session. */
export async function launchFirstTurnWithPending<TSession extends { readonly id: string }>(options: {
  readonly created: TSession;
  readonly promptText: string;
  readonly staged: readonly PendingComposerArtifact[];
  readonly attachmentsApi: AttachmentsApi;
  readonly onError: (message: string) => void;
  readonly sendPrompt: (
    created: TSession,
    text: string,
    extra?: {
      readonly attachments?: PromptAttachmentInput[] | undefined;
      readonly references?: PromptReference[] | undefined;
    },
  ) => Promise<TSession>;
}): Promise<TSession> {
  const { created, promptText, staged, attachmentsApi, onError, sendPrompt } = options;
  if (staged.length === 0) {
    return promptText === '' ? created : sendPrompt(created, promptText);
  }
  const batch = await attachPendingArtifactsToNewSession(attachmentsApi, created.id, staged);
  for (const failed of batch.errors) {
    onError(`Could not attach "${failed.title}": ${failed.message} — kept in Pending annotations.`);
  }
  const combinedPrompt = [promptText, ...batch.contextBlocks].filter(Boolean).join('\n\n');
  const hasPayload = combinedPrompt !== '' || batch.attachments.length > 0 || batch.references.length > 0;
  if (!hasPayload) return created;
  return sendPrompt(created, combinedPrompt, {
    attachments: batch.attachments,
    references: batch.references,
  });
}
