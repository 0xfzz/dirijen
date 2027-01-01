import {
  type AdapterInfo,
  findReferenceTokenIndex,
  type Message,
  type PromptReference,
  type Session,
} from '@dirijen/web-sdk';
import {
  type AdapterApi,
  type AttachmentsApi,
  type ComposerAttachmentCapability,
  ComposerAttachmentCapabilityToken,
  type CoordinationApi,
  drainPendingComposerArtifacts,
  type PluginsApi,
  type SessionApi,
  type SystemApi,
  shouldSubmitPromptOnEnter,
  subscribeComposerArtifacts,
  subscribeComposerPromptDispatch,
  TextBufferCapabilityToken,
  type WireClient,
} from '@dirijen/web-sdk/client';
import { useTouchOrCompact } from '@dirijen/web-sdk/client/hooks/use-compact-viewport';
import { useProvideScopedCapability, useToast } from '@dirijen/web-sdk/ui';
import { type DragEvent, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { handOverRefusal, planDelegationSend } from '../delegation/delegation-send.ts';
import { useSessionDropActions } from '../delegation/use-session-drop-actions.ts';
import { subscribeComposerPrefill } from '../lib/openui-config.ts';
import { hasBlockingCoordinationIssue } from '../lib/preflight.ts';
import { useShellActions } from '../lib/shell-actions.ts';
import { hasDraggedSessionType } from '../sidebar/session-drag.ts';
import { useAdapterInfo } from '../thread/controls/adapter-info.ts';
import { availability, steerAvailability } from '../thread/controls/capability.ts';
import { createSlashCommandProvider } from './completion-providers.tsx';
import { overlayMaxHeightForAnchor } from './composer-constants.ts';
import { hasDraggedReferenceType, readDraggedReferenceId } from './composer-toolbar.tsx';
import { useMentionPalette } from './mention-palette.tsx';
import { withInlineMentionReferences } from './mentions/mention-references.ts';
import type { PromptSurfaceHandle } from './prompt-editor.tsx';
import type { SessionMentionDialogClient } from './session-mention-dialog.tsx';
import { useAttachmentDrafts } from './use-attachment-drafts.ts';
import { useProviderAutocomplete } from './use-autocomplete.ts';
import { useComposerMentionRequests } from './use-composer-mention-requests.ts';
import { useComposerMentions } from './use-composer-mentions.ts';
import { useComposerPreflight } from './use-composer-preflight.ts';
import { type OptimisticPromptMeta, useComposerSubmit } from './use-composer-submit.ts';
import { usePluginCompletions } from './use-plugin-completions.tsx';
import { usePromptDraftSync } from './use-prompt-draft-sync.ts';

export type ComposerClient = Pick<SystemApi, 'fsFiles'> &
  AttachmentsApi &
  Pick<AdapterApi, 'adapter' | 'adapterModels' | 'adapterQuota'> &
  Pick<
    SessionApi,
    | 'rename'
    | 'prompt'
    | 'interrupt'
    | 'setModel'
    | 'setMode'
    | 'setEffort'
    | 'mcpServers'
    | 'getDraft'
    | 'saveDraft'
    | 'deleteDraft'
    | 'promptHistory'
  > &
  SessionMentionDialogClient & {
    readonly session?: SessionApi['session'] | undefined;
    readonly sessions?: SessionApi['sessions'] | undefined;
    readonly coordinationCatalog?: CoordinationApi['coordinationCatalog'] | undefined;
    readonly coordinationParticipants?: CoordinationApi['coordinationParticipants'] | undefined;
    readonly coordinationRun?: CoordinationApi['coordinationRun'] | undefined;
    readonly coordinationRecipes?: CoordinationApi['coordinationRecipes'] | undefined;
    readonly agentToolsPlugins?: PluginsApi['agentToolsPlugins'] | undefined;
    readonly call?: WireClient['call'] | undefined;
  };

export interface ComposerProps {
  client: ComposerClient;
  /** Optional explicit transcript override (defaults to the thread snapshot store). */
  messages?: readonly Message[] | undefined;
  sessionId: string;
  session?: Session | undefined;
  /** A turn is running: Send becomes Queue / Steer / Stop. */
  busy: boolean;
  /** Optional: an embedder that already holds the adapter declaration can pass it. */
  adapter?: AdapterInfo | undefined;
  /** Optional host content (such as active split-pane selector) rendered inside the top tray lip. */
  topTray?: ReactNode | undefined;
  /** Host content floated above the composer card, centred (the split target chip). */
  above?: ReactNode | undefined;
  /** True when the prompt goes to one of several split panes; names the target in the placeholder. */
  multiTarget?: boolean | undefined;
  /** Opens Agent Catalog settings for preflight/palette repair links. */
  onOpenCatalog?: (() => void) | undefined;
  /**
   * Optimistic submit hook (remote-first): append the user bubble locally
   * before the prompt request; returns a rollback discard or null.
   */
  onOptimisticSubmit?:
    | ((
        sessionId: string,
        text: string,
        attachments: Array<{ id: string; name: string; mediaType: string }>,
        clientRequestId: string,
        meta?: OptimisticPromptMeta,
      ) => (() => void) | null)
    | undefined;
}

/**
 * The composer card: prompt textarea + drag/drop/paste attachments + pluggable
 * autocomplete (`/` commands, `@` files) + Model/Mode chips + Send / Queue / Steer / Stop.
 */
/**
 * Composer controller: draft sync, attachment staging, mention/palette
 * controllers, submission guard, drag/drop routes, and dialog state. The
 * rendered composer organism consumes this model through narrow slots.
 */
export function useComposerController({
  client,
  messages,
  sessionId,
  session,
  busy,
  adapter: injectedAdapter,
  topTray,
  above,
  multiTarget = false,
  onOpenCatalog,
  onOptimisticSubmit,
}: ComposerProps) {
  const touchOrCompact = useTouchOrCompact();
  const shellActions = useShellActions();
  const initialTouchOrCompactRef = useRef(touchOrCompact);

  const textareaRef = useRef<PromptSurfaceHandle>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const focusTextareaOnMenuCloseRef = useRef(false);
  const overlayAnchorRef = useRef<HTMLDivElement>(null);
  const [overlayMaxHeight, setOverlayMaxHeight] = useState<number | undefined>(undefined);

  const composerSubmitRef = useRef<(opts?: { readonly onBusy?: 'queue' | 'steer' }) => void>(() => {});
  const commands = useMemo(() => session?.commands ?? [], [session?.commands]);
  const slashProvider = useMemo(() => createSlashCommandProvider(commands), [commands]);

  const draftSync = usePromptDraftSync({
    client,
    sessionId,
    messages,
    textareaRef,
    slashProvider,
    submit: (opts) => composerSubmitRef.current(opts),
  });

  const directAdapter = useAdapterInfo(
    client,
    injectedAdapter === undefined ? session?.adapterId : undefined,
  );
  const adapter = injectedAdapter ?? directAdapter.adapter;
  const adapterRefusal = directAdapter.refusal;
  const steer = steerAvailability(adapter);
  const imagesAvail = availability(adapter, 'images');
  const handOverRefused = handOverRefusal(adapter);

  const clearRefusalRef = useRef<() => void>(() => {});
  const clearError = useCallback(() => clearRefusalRef.current(), []);
  const {
    drafts,
    dragOver,
    readyAttachments,
    uploadingAny,
    hasAttachmentErrors,
    stageFiles,
    removeDraft,
    addUploadedDraft,
    removeUploadedDraftsByAttachmentId,
    consumeSubmittedDrafts,
    restoreSubmittedDrafts,
    handlePaste,
    handleDragEnter,
    handleDragOver,
    handleDragLeave,
    handleDrop,
  } = useAttachmentDrafts(client, sessionId, imagesAvail, clearError);

  const onApplyMention = useCallback(
    (nextText: string, nextCaret: number) => {
      draftSync.commitDraftText(nextText, nextCaret);
      clearRefusalRef.current();
    },
    [draftSync.commitDraftText],
  );

  useEffect(() => {
    return subscribeComposerPrefill(sessionId, (prompt) => {
      draftSync.focusWithCaret(prompt, prompt.length);
      clearRefusalRef.current();
    });
  }, [draftSync.focusWithCaret, sessionId]);

  const onReferencesChange = useCallback(
    (nextRefs: readonly PromptReference[]) => {
      draftSync.commitDraftReferences(nextRefs);
    },
    [draftSync.commitDraftReferences],
  );

  const {
    references,
    addPromptReference,
    insertReferenceAt,
    registerPromptReference,
    updatePromptReference,
    removePromptReference,
    pruneMissingReferences,
    reorderPromptReferences,
    stepPromptReference,
    placePromptReferenceInText,
    removeReferenceTokenFromText,
    clearReferences,
    restoreReferences,
    replaceReferences,
  } = useComposerMentions(
    sessionId,
    draftSync.text,
    textareaRef,
    onApplyMention,
    draftSync.initialReferences,
    onReferencesChange,
  );
  draftSync.replaceReferencesRef.current = replaceReferences;

  const { pluginPaletteSources, customCompletionProvider, hasPluginCompletions } =
    usePluginCompletions(session);
  const slashMenu = draftSync.slashMenu;

  const mentionClient = useMemo(
    () => ({
      ...(client.sessions !== undefined ? { sessions: client.sessions } : {}),
      fsFiles: client.fsFiles,
      ...(client.coordinationCatalog !== undefined
        ? { coordinationCatalog: client.coordinationCatalog }
        : {}),
      ...(client.coordinationParticipants !== undefined
        ? { coordinationParticipants: client.coordinationParticipants }
        : {}),
      ...(client.coordinationRecipes !== undefined
        ? { coordinationRecipes: client.coordinationRecipes }
        : {}),
      ...(client.agentToolsPlugins !== undefined ? { agentToolsPlugins: client.agentToolsPlugins } : {}),
      ...(client.call !== undefined ? { call: client.call } : {}),
    }),
    [
      client.sessions,
      client.fsFiles,
      client.coordinationCatalog,
      client.coordinationParticipants,
      client.coordinationRecipes,
      client.agentToolsPlugins,
      client.call,
    ],
  );
  const mentionPalette = useMentionPalette({
    text: draftSync.text,
    cursorPos: draftSync.cursorPos,
    client: mentionClient,
    ...(session !== undefined ? { session } : {}),
    disabled: slashMenu.open,
    pluginSources: pluginPaletteSources,
    references,
    onApply: draftSync.focusWithCaret,
    onRegisterReference: registerPromptReference,
  });

  const customMenu = useProviderAutocomplete(customCompletionProvider, {
    text: draftSync.text,
    cursorPos: draftSync.cursorPos,
    disabled: slashMenu.open || mentionPalette.open || !hasPluginCompletions,
    onApply: draftSync.focusWithCaret,
  });

  const anyOverlayOpen = slashMenu.open || mentionPalette.open || customMenu.open;
  useEffect(() => {
    if (!anyOverlayOpen) return;
    const update = (): void => {
      const rect = overlayAnchorRef.current?.getBoundingClientRect();
      if (rect === undefined) return;
      setOverlayMaxHeight(overlayMaxHeightForAnchor(rect.top));
    };
    update();
    window.addEventListener('resize', update);
    window.visualViewport?.addEventListener('resize', update);
    window.visualViewport?.addEventListener('scroll', update);
    return () => {
      window.removeEventListener('resize', update);
      window.visualViewport?.removeEventListener('resize', update);
      window.visualViewport?.removeEventListener('scroll', update);
    };
  }, [anyOverlayOpen]);

  const comboControls = slashMenu.open
    ? 'composer-slash-listbox'
    : mentionPalette.open
      ? 'composer-mention-listbox'
      : customMenu.open
        ? 'composer-custom-listbox'
        : undefined;
  const comboActiveDescendant = slashMenu.open
    ? `composer-slash-listbox-opt-${slashMenu.activeIndex}`
    : customMenu.open
      ? `composer-custom-listbox-opt-${customMenu.activeIndex}`
      : mentionPalette.open && mentionPalette.activeKey !== null
        ? `mention-opt-${mentionPalette.activeKey}`
        : undefined;

  const { targetCount, preflightIssues, coordinationBlocked } = useComposerPreflight(
    client,
    session,
    references,
  );
  const delegationPlan = useMemo(
    () =>
      planDelegationSend(
        draftSync.text,
        withInlineMentionReferences(draftSync.text, references),
        handOverRefused,
      ),
    [draftSync.text, references, handOverRefused],
  );
  const resetSlashMenu = slashMenu.reset;
  const resetCustomMenu = customMenu.reset;
  const { refusal, clearRefusal, sending, stopping, send, sendDirect, stop } = useComposerSubmit({
    client,
    sessionId,
    session,
    text: draftSync.text,
    references,
    readyAttachments,
    uploadingAny,
    hasAttachmentErrors,
    handOverRefused,
    onResetMenus: resetSlashMenu,
    onClearAfterSubmit: draftSync.clearAfterSubmit,
    onClearReferences: clearReferences,
    onConsumeSubmittedDrafts: consumeSubmittedDrafts,
    ...(onOptimisticSubmit !== undefined ? { onOptimisticSubmit } : {}),
    // Failed submit: restore the complete pre-submit draft — raw text,
    // reference chips, and the consumed attachment drafts — not just text.
    onRestoreDraft: (snapshot) => {
      draftSync.focusWithCaret(snapshot.text, snapshot.text.length);
      restoreReferences(snapshot.references);
      restoreSubmittedDrafts(snapshot.attachments);
    },
  });
  clearRefusalRef.current = clearRefusal;

  const sendWithGuard = useCallback(
    (onBusy?: 'queue' | 'steer') => {
      if (hasBlockingCoordinationIssue(preflightIssues)) return;
      send(onBusy);
    },
    [preflightIssues, send],
  );

  // Focus composer when a new session's Composer mounts on non-compact viewports.
  useEffect(() => {
    if (initialTouchOrCompactRef.current) return;
    textareaRef.current?.focus();
  }, []);

  composerSubmitRef.current = (opts) => {
    const effectiveBusy = busy ? (opts?.onBusy ?? 'queue') : undefined;
    sendWithGuard(effectiveBusy);
  };
  const composerCapability = draftSync.capability;

  useProvideScopedCapability(TextBufferCapabilityToken, composerCapability, {
    workspaceId: session?.workspaceId,
    sessionId,
    surface: 'composer',
    targetId: `composer:${sessionId}`,
  });

  const uploadComposerAttachment = useCallback(
    (input: { blob: Blob; name: string; mediaType?: string | undefined }) =>
      client.uploadAttachment(input.blob, {
        name: input.name,
        sessionId,
        ...(input.mediaType !== undefined ? { mediaType: input.mediaType } : {}),
      }),
    [client, sessionId],
  );
  const addComposerAttachment = useCallback(
    (uploaded: Parameters<typeof addUploadedDraft>[0]) => addUploadedDraft(uploaded),
    [addUploadedDraft],
  );
  const addComposerReference = useCallback(
    (reference: PromptReference): boolean => {
      // Artifact/plugin mentions are authored to live inline in the prompt so
      // users can type around them and reorder context by moving the chip.
      addPromptReference(reference);
      return true;
    },
    [addPromptReference],
  );
  const appendComposerContext = useCallback(
    (text: string) => {
      if (text.trim() === '') return false;
      composerCapability.append(text);
      composerCapability.focus();
      return true;
    },
    [composerCapability],
  );
  const removeComposerAttachment = useCallback(
    async (id: string): Promise<void> => {
      removeUploadedDraftsByAttachmentId(id);
      await client.deleteAttachment(id).catch(() => undefined);
    },
    [client, removeUploadedDraftsByAttachmentId],
  );
  const attachmentCapability = useMemo<ComposerAttachmentCapability>(
    () => ({
      sessionId,
      uploadAttachment: uploadComposerAttachment,
      addUploadedAttachment: addComposerAttachment,
      addPromptReference: addComposerReference,
      appendContext: appendComposerContext,
      removeUploadedAttachment: removeComposerAttachment,
    }),
    [
      addComposerAttachment,
      addComposerReference,
      appendComposerContext,
      removeComposerAttachment,
      sessionId,
      uploadComposerAttachment,
    ],
  );
  useProvideScopedCapability(ComposerAttachmentCapabilityToken, attachmentCapability, {
    workspaceId: session?.workspaceId,
    sessionId,
    surface: 'composer',
    targetId: `composer:${sessionId}`,
  });

  // Consume artifacts queued by full-page plugins while no composer was mounted.
  useEffect(() => {
    const consume = (): void => {
      void drainPendingComposerArtifacts(attachmentCapability);
    };
    consume();
    return subscribeComposerArtifacts(consume);
  }, [attachmentCapability]);

  // Legacy fallback for headless tests that call `dispatchComposerPrompt` directly.
  useEffect(() => {
    return subscribeComposerPromptDispatch((req) => {
      if (req.mode === 'send') {
        const effectiveBusy = busy ? (req.onBusy ?? 'queue') : undefined;
        sendDirect(req.text, effectiveBusy);
        return;
      }
      if (req.mode === 'append') {
        composerCapability.append(req.text);
        return;
      }
      composerCapability.replace(req.text);
    });
  }, [busy, composerCapability, sendDirect]);

  const {
    triggerMentionAtCursor,
    triggerSlashMenu,
    spawnAgentOpen,
    setSpawnAgentOpen,
    delegateSessionOpen,
    setDelegateSessionOpen,
  } = useComposerMentionRequests({
    client,
    session,
    draftSync,
    textareaRef,
    slashMenu,
    mentionPalette,
    customMenu,
    references,
    addPromptReference,
    updatePromptReference,
  });

  const toast = useToast();
  const refuseDrop = useCallback((reason: string) => toast.push(reason, 'info'), [toast]);
  const sessionDrop = useSessionDropActions({
    sessionId,
    loadSession: client.session,
    insertReferenceAt,
    onRefused: refuseDrop,
    handOverRefused,
  });
  const { enter: enterSessionDrag, leave: leaveSessionDrag, drop: dropSession } = sessionDrop;
  const dropSessionPayloadAt = useCallback(
    (event: DragEvent<HTMLElement>, explicitCaret?: number): boolean =>
      dropSession(event, undefined, explicitCaret),
    [dropSession],
  );

  const handleShellDragEnter = useCallback(
    (event: DragEvent<HTMLElement>): void => {
      if (hasDraggedReferenceType(event.dataTransfer)) {
        event.preventDefault();
        return;
      }
      if (hasDraggedSessionType(event.dataTransfer)) {
        event.preventDefault();
        enterSessionDrag();
        return;
      }
      handleDragEnter(event);
    },
    [enterSessionDrag, handleDragEnter],
  );

  const handleShellDragOver = useCallback(
    (event: DragEvent<HTMLElement>): void => {
      if (hasDraggedReferenceType(event.dataTransfer)) {
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
        return;
      }
      if (hasDraggedSessionType(event.dataTransfer)) {
        event.preventDefault();
        event.dataTransfer.dropEffect = 'copy';
        return;
      }
      handleDragOver(event);
    },
    [handleDragOver],
  );

  const handleShellDragLeave = useCallback(
    (event: DragEvent<HTMLElement>): void => {
      if (hasDraggedReferenceType(event.dataTransfer)) {
        event.preventDefault();
        return;
      }
      if (hasDraggedSessionType(event.dataTransfer)) {
        event.preventDefault();
        leaveSessionDrag();
        return;
      }
      handleDragLeave(event);
    },
    [handleDragLeave, leaveSessionDrag],
  );

  const handleShellDrop = useCallback(
    (event: DragEvent<HTMLElement>): void => {
      if (hasDraggedReferenceType(event.dataTransfer)) {
        const refId = readDraggedReferenceId(event.dataTransfer);
        const insideOrphanBar =
          event.target instanceof Element && event.target.closest('[data-ui="composer-references"]') !== null;
        if (!insideOrphanBar && refId !== null) {
          event.preventDefault();
          const caret = textareaRef.current?.offsetFromPoint(event.clientX, event.clientY);
          placePromptReferenceInText(refId, caret);
        }
        return;
      }
      if (dropSessionPayloadAt(event)) return;
      handleDrop(event);
    },
    [dropSessionPayloadAt, handleDrop, placePromptReferenceInText],
  );

  const orphanReferences = useMemo(
    () => references.filter((ref) => findReferenceTokenIndex(draftSync.text, ref.token) < 0),
    [draftSync.text, references],
  );

  const hasText = draftSync.text.trim() !== '';
  const hasContent = hasText || readyAttachments.length > 0 || references.length > 0;
  const canSubmit =
    sending === null &&
    !uploadingAny &&
    !hasAttachmentErrors &&
    hasContent &&
    !coordinationBlocked &&
    delegationPlan.kind !== 'blocked';

  const openCatalog =
    onOpenCatalog ??
    (shellActions === undefined ? undefined : () => shellActions.openSettingsSection('coordination-catalog'));

  const placeholder = busy
    ? steer.available
      ? 'Queue a follow-up or steer…'
      : 'Queue a follow-up…'
    : multiTarget
      ? 'Message split…'
      : touchOrCompact
        ? 'Ask anything…'
        : 'Ask a follow-up, @file, or /command…';
  return {
    sessionId,
    session,
    busy,
    topTray,
    above,
    touchOrCompact,
    textareaRef,
    fileInputRef,
    focusTextareaOnMenuCloseRef,
    overlayAnchorRef,
    overlayMaxHeight,
    draftSync,
    adapter,
    adapterRefusal,
    steer,
    imagesAvail,
    drafts,
    dragOver,
    sessionDrop,
    stageFiles,
    removeDraft,
    handlePaste,
    slashMenu,
    slashProvider,
    mentionPalette,
    pluginPaletteSources,
    customMenu,
    anyOverlayOpen,
    comboControls,
    comboActiveDescendant,
    references,
    addPromptReference,
    insertReferenceAt,
    delegationPlan,
    handOverRefused,
    updatePromptReference,
    removePromptReference,
    pruneMissingReferences,
    reorderPromptReferences,
    stepPromptReference,
    placePromptReferenceInText,
    removeReferenceTokenFromText,
    commands,
    preflightIssues,
    coordinationBlocked,
    targetCount,
    refusal,
    clearRefusal,
    sending,
    stopping,
    sendWithGuard,
    stop,
    canSubmit,
    hasContent,
    uploadingAny,
    hasAttachmentErrors,
    orphanReferences,
    openCatalog,
    placeholder,
    dropSessionPayloadAt,
    handleShellDragEnter,
    handleShellDragOver,
    handleShellDragLeave,
    handleShellDrop,
    resetCustomMenu,
    triggerMentionAtCursor,
    triggerSlashMenu,
    spawnAgentOpen,
    setSpawnAgentOpen,
    delegateSessionOpen,
    setDelegateSessionOpen,
    client,
    messages,
    shouldSubmitPromptOnEnter,
  };
}

export type ComposerController = ReturnType<typeof useComposerController>;
