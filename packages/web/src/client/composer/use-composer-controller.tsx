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
  completionProviderExtensionPoint,
  drainPendingComposerArtifacts,
  type SessionApi,
  type SystemApi,
  shouldSubmitPromptOnEnter,
  subscribeComposerArtifacts,
  subscribeComposerPromptDispatch,
  TextBufferCapabilityToken,
  type WireClient,
} from '@dirijen/web-sdk/client';
import { useTouchOrCompact } from '@dirijen/web-sdk/client/hooks/use-compact-viewport';
import { renderWithPluginSdk, useExtensionContributions } from '@dirijen/web-sdk/client/plugins/react';
import { PluginErrorBoundary, useProvideScopedCapability } from '@dirijen/web-sdk/ui';
import { type DragEvent, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSessionGitContext } from '../hooks/use-git-context.ts';
import { subscribeMentionRequests, takePendingMentionRequests } from '../lib/composer-mention.ts';
import { hasBlockingCoordinationIssue, preflightCoordinationTargets } from '../lib/preflight.ts';
import { useShellActions } from '../lib/shell-actions.ts';
import { hasDraggedSessionType, readDraggedSession } from '../sidebar/session-drag.ts';
import { sessionKnownTitle } from '../sidebar/session-title.ts';
import { useAdapterInfo } from '../thread/controls/adapter-info.ts';
import { availability, steerAvailability } from '../thread/controls/capability.ts';
import { buildSessionPromptReferenceFromSession } from './completion-logic.ts';
import { type CompletionProvider, createSlashCommandProvider } from './completion-providers.tsx';
import { hasDraggedReferenceType, readDraggedReferenceId } from './composer-toolbar.tsx';
import { useMentionPalette } from './mention-palette.tsx';
import {
  buildAgentProfileReference,
  buildSessionAttachReference,
  findMentionPaletteMatch,
} from './mention-sources.ts';
import type { PromptSurfaceHandle } from './prompt-editor.tsx';
import type { SessionMentionDialogClient } from './session-mention-dialog.tsx';
import { useAttachmentDrafts } from './use-attachment-drafts.ts';
import { useProviderAutocomplete } from './use-autocomplete.ts';
import { useComposerMentions } from './use-composer-mentions.ts';
import { type OptimisticPromptMeta, useComposerSubmit } from './use-composer-submit.ts';
import { usePromptDraftSync } from './use-prompt-draft-sync.ts';
import { useTextBufferCapability } from './use-text-buffer-capability.ts';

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

  const draftSync = usePromptDraftSync({
    client,
    sessionId,
    messages,
    textareaRef,
  });

  const directAdapter = useAdapterInfo(
    client,
    injectedAdapter === undefined ? session?.adapterId : undefined,
  );
  const adapter = injectedAdapter ?? directAdapter.adapter;
  const adapterRefusal = directAdapter.refusal;
  const steer = steerAvailability(adapter);
  const imagesAvail = availability(adapter, 'images');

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
      draftSync.commitDraftText(nextText);
      draftSync.setCursorPos(nextCaret);
      clearRefusalRef.current();
    },
    [draftSync.commitDraftText, draftSync.setCursorPos],
  );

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

  const commands = useMemo(() => session?.commands ?? [], [session?.commands]);
  const slashProvider = useMemo(() => createSlashCommandProvider(commands), [commands]);

  const pluginCompletionContributions = useExtensionContributions(completionProviderExtensionPoint);
  const pluginEntries = useMemo(
    () =>
      pluginCompletionContributions.map((contribution) => ({
        contribution,
        provider: contribution.spec.createProvider({ session }),
      })),
    [pluginCompletionContributions, session],
  );
  const pluginPaletteSources = useMemo(
    () =>
      pluginEntries.map(({ contribution, provider }) => ({
        id: contribution.spec.id,
        label: provider.label,
        provider,
        renderItem: (item: unknown) => (
          <PluginErrorBoundary
            pluginId={contribution.pluginId}
            resetKey={`${contribution.pluginId}:${provider.id}`}
          >
            {renderWithPluginSdk(contribution.sdk, provider.renderItem(item))}
          </PluginErrorBoundary>
        ),
      })),
    [pluginEntries],
  );
  const customCompletionProvider = useMemo<CompletionProvider<unknown>>(() => {
    let activeIndex = 0;
    const findMatchOwner = (text: string, cursor: number) => {
      for (let index = 0; index < pluginEntries.length; index += 1) {
        const entry = pluginEntries[index];
        if (entry === undefined) continue;
        const matched = entry.provider.match(text, cursor);
        if (matched !== null) {
          activeIndex = index;
          return { ...entry, matched };
        }
      }
      return null;
    };
    const activeEntry = (): (typeof pluginEntries)[number] | undefined =>
      pluginEntries[activeIndex] ?? pluginEntries[0];
    return {
      id: pluginEntries[activeIndex]?.provider.id ?? 'plugin-completion',
      label: 'Suggestions',
      ariaLabel: 'Suggestions',
      shortcutHint: 'Tab · Enter',
      keyOf: (item) => {
        const entry = activeEntry();
        return entry ? `${entry.provider.id}:${entry.provider.keyOf(item)}` : String(item);
      },
      match: (text, cursor) => {
        if (pluginEntries.length === 0) return null;
        const owner = findMatchOwner(text, cursor);
        return owner?.matched ?? null;
      },
      loadItems: (match, signal) => activeEntry()?.provider.loadItems(match, signal) ?? [],
      emptyMessage: (loading) => activeEntry()?.provider.emptyMessage(loading) ?? '',
      ...(pluginEntries.some((entry) => entry.provider.shouldAcceptTabOrEnter !== undefined)
        ? {
            shouldAcceptTabOrEnter: (item: unknown, text: string) =>
              activeEntry()?.provider.shouldAcceptTabOrEnter?.(item, text) ?? true,
          }
        : {}),
      apply: (item, match, text) =>
        activeEntry()?.provider.apply(item, match, text) ?? { text, caret: match.end },
      renderItem: (item) => {
        const entry = activeEntry();
        if (!entry) return null;
        return (
          <PluginErrorBoundary
            pluginId={entry.contribution.pluginId}
            resetKey={`${entry.contribution.pluginId}:${entry.provider.id}`}
          >
            {renderWithPluginSdk(entry.contribution.sdk, entry.provider.renderItem(item))}
          </PluginErrorBoundary>
        );
      },
    };
  }, [pluginEntries]);

  const slashMenu = useProviderAutocomplete(slashProvider, {
    text: draftSync.text,
    cursorPos: draftSync.cursorPos,
    hideWhenEmpty: true,
    onApply: draftSync.focusWithCaret,
  });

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
      ...(client.call !== undefined ? { call: client.call } : {}),
    }),
    [
      client.sessions,
      client.fsFiles,
      client.coordinationCatalog,
      client.coordinationParticipants,
      client.call,
    ],
  );
  const mentionPalette = useMentionPalette({
    text: draftSync.text,
    cursorPos: draftSync.cursorPos,
    client: mentionClient,
    ...(session !== undefined ? { session } : {}),
    ...(session !== undefined ? { activeSession: session } : {}),
    disabled: slashMenu.open,
    pluginSources: pluginPaletteSources,
    onApply: draftSync.focusWithCaret,
    onRegisterReference: registerPromptReference,
  });

  const customMenu = useProviderAutocomplete(customCompletionProvider, {
    text: draftSync.text,
    cursorPos: draftSync.cursorPos,
    disabled: slashMenu.open || mentionPalette.open || pluginCompletionContributions.length === 0,
    onApply: draftSync.focusWithCaret,
  });

  const anyOverlayOpen = slashMenu.open || mentionPalette.open || customMenu.open;
  useEffect(() => {
    if (!anyOverlayOpen) return;
    const update = (): void => {
      const rect = overlayAnchorRef.current?.getBoundingClientRect();
      if (rect === undefined) return;
      const headerAllowance = 56;
      const available = Math.floor(rect.top - headerAllowance - 8);
      setOverlayMaxHeight(Math.max(120, Math.min(352, available)));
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

  const targetReferences = useMemo(
    () => references.filter((ref) => ref.kind === 'agent-session' || ref.kind === 'agent-profile'),
    [references],
  );
  const [preflightCatalog, setPreflightCatalog] = useState<
    Awaited<ReturnType<NonNullable<ComposerClient['coordinationCatalog']>>>['entries'] | undefined
  >(undefined);
  const [preflightRun, setPreflightRun] = useState<
    Awaited<ReturnType<NonNullable<ComposerClient['coordinationRun']>>> | undefined
  >(undefined);
  const targetCount = targetReferences.length;
  const sessionIdForPreflight = session?.id;
  const sessionCwdForPreflight = session?.cwd;
  useEffect(() => {
    if (targetCount === 0) {
      setPreflightCatalog(undefined);
      setPreflightRun(undefined);
      return;
    }
    let cancelled = false;
    void Promise.allSettled([
      client.coordinationCatalog !== undefined
        ? client
            .coordinationCatalog(
              sessionCwdForPreflight !== undefined ? { cwd: sessionCwdForPreflight } : undefined,
            )
            .then((res) => res.entries)
        : Promise.resolve(undefined),
      sessionIdForPreflight !== undefined && client.coordinationRun !== undefined
        ? client.coordinationRun(sessionIdForPreflight)
        : Promise.resolve(undefined),
    ]).then(([catalogResult, runResult]) => {
      if (cancelled) return;
      setPreflightCatalog(catalogResult.status === 'fulfilled' ? catalogResult.value : undefined);
      setPreflightRun(runResult.status === 'fulfilled' ? runResult.value : undefined);
    });
    return () => {
      cancelled = true;
    };
  }, [
    client.coordinationCatalog,
    client.coordinationRun,
    sessionCwdForPreflight,
    sessionIdForPreflight,
    targetCount,
  ]);
  const { gitContext } = useSessionGitContext(session);
  const preflightIssues = useMemo(
    () =>
      preflightCoordinationTargets(targetReferences, {
        ...(session !== undefined ? { activeSessionId: session.id } : {}),
        ...(gitContext !== undefined ? { isGitRepo: gitContext.isGitRepo } : {}),
        ...(preflightRun !== undefined
          ? { rootId: preflightRun.rootId, participants: preflightRun.participants }
          : {}),
        ...(preflightRun?.caps !== undefined ? { caps: preflightRun.caps } : {}),
        ...(preflightCatalog !== undefined ? { catalogEntries: preflightCatalog } : {}),
      }),
    [gitContext, preflightCatalog, preflightRun, session, targetReferences],
  );
  const coordinationBlocked = hasBlockingCoordinationIssue(preflightIssues);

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

  const composerCapability = useTextBufferCapability({
    text: draftSync.text,
    element: textareaRef.current?.element ?? null,
    getSelection: () =>
      textareaRef.current?.getSelectionRange() ?? {
        start: draftSync.text.length,
        end: draftSync.text.length,
      },
    setText: (next, caret) => draftSync.focusWithCaret(next, caret),
    submit: (opts) => {
      const effectiveBusy = busy ? (opts?.onBusy ?? 'queue') : undefined;
      sendWithGuard(effectiveBusy);
    },
  });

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

  const insertMentionTrigger = (trigger: string): void => {
    const surface = textareaRef.current;
    const caret = surface?.getSelectionRange().start ?? draftSync.text.length;
    if (findMentionPaletteMatch(draftSync.text, caret) !== null) {
      mentionPalette.reset();
      surface?.focus();
      return;
    }
    const before = draftSync.text.slice(0, caret);
    const after = draftSync.text.slice(caret);
    const needsLeadingSpace = before !== '' && !/[\s([{'"`,]$/.test(before);
    const insert = `${needsLeadingSpace ? ' ' : ''}${trigger}`;
    customMenu.reset();
    mentionPalette.reset();
    draftSync.focusWithCaret(`${before}${insert}${after}`, before.length + insert.length);
  };

  const triggerMentionAtCursor = (): void => {
    insertMentionTrigger('@');
  };

  const [spawnAgentOpen, setSpawnAgentOpen] = useState(false);
  const [delegateSessionOpen, setDelegateSessionOpen] = useState(false);

  const insertMentionTriggerRef = useRef(insertMentionTrigger);
  insertMentionTriggerRef.current = insertMentionTrigger;
  const sessionCwdForMentions = session?.cwd;
  useEffect(() => {
    const handleRequests = (): void => {
      const requests = takePendingMentionRequests();
      for (const request of requests) {
        if (request.kind === 'trigger') {
          insertMentionTriggerRef.current(request.trigger ?? '@');
          continue;
        }
        if (request.mentionKind === 'agent-session' && request.sessionId === undefined) {
          setDelegateSessionOpen(true);
          continue;
        }
        if (request.mentionKind === 'agent-session' && request.sessionId !== undefined) {
          const sessionId = request.sessionId;
          const fallback = buildSessionAttachReference({
            id: sessionId,
            adapterId: '',
            ...(request.label !== undefined ? { title: request.label } : {}),
          });
          if (fallback !== null) addPromptReference(fallback);
          if (client.session !== undefined && fallback !== null) {
            void client
              .session(sessionId)
              .then((fetched) => {
                const ref = buildSessionAttachReference(fetched);
                if (ref !== null) {
                  updatePromptReference(fallback.id, (current) => ({
                    ...current,
                    name: ref.name,
                    detail: ref.detail,
                    adapterId: ref.adapterId,
                  }));
                }
              })
              .catch(() => {});
          }
          continue;
        }
        if (request.mentionKind === 'agent-profile' && request.profileId === undefined) {
          setSpawnAgentOpen(true);
          continue;
        }
        if (request.mentionKind === 'agent-profile' && request.profileId !== undefined) {
          const profileId = request.profileId;
          const catalog = client.coordinationCatalog;
          if (catalog === undefined) {
            setSpawnAgentOpen(true);
            continue;
          }
          void catalog(sessionCwdForMentions !== undefined ? { cwd: sessionCwdForMentions } : undefined)
            .then((res) => {
              const profile = res.entries.find((entry) => entry.id === profileId);
              if (profile !== undefined) {
                const reference = buildAgentProfileReference(profile);
                if (reference !== null) addPromptReference(reference);
                else setSpawnAgentOpen(true);
              } else {
                setSpawnAgentOpen(true);
              }
            })
            .catch(() => {
              setSpawnAgentOpen(true);
            });
        }
      }
    };
    handleRequests();
    return subscribeMentionRequests(handleRequests);
  }, [addPromptReference, client, sessionCwdForMentions, updatePromptReference]);

  const triggerSlashMenu = (): void => {
    const nextText = draftSync.text.startsWith('/') ? draftSync.text : `/${draftSync.text}`;
    slashMenu.reset();
    draftSync.focusWithCaret(nextText, nextText.length);
  };

  const [sessionDragOver, setSessionDragOver] = useState(false);
  const sessionDragDepthRef = useRef(0);

  const dropSessionPayloadAt = useCallback(
    (event: DragEvent<HTMLElement>, explicitCaret?: number): boolean => {
      const payload = readDraggedSession(event.dataTransfer);
      if (payload === null && !hasDraggedSessionType(event.dataTransfer)) return false;
      event.preventDefault();
      sessionDragDepthRef.current = 0;
      setSessionDragOver(false);
      if (payload === null) return true;
      if (payload.adapterId !== undefined) {
        const reference = buildSessionPromptReferenceFromSession(
          {
            id: payload.sessionId,
            adapterId: payload.adapterId,
            ...(payload.title !== undefined ? { title: payload.title } : {}),
          },
          payload.title,
        );
        if (reference !== null) insertReferenceAt(reference, explicitCaret);
        return true;
      }
      void client.session?.(payload.sessionId).then((fetched) => {
        const reference = buildSessionPromptReferenceFromSession(fetched, sessionKnownTitle(fetched));
        if (reference !== null) insertReferenceAt(reference, explicitCaret);
      });
      return true;
    },
    [client, insertReferenceAt],
  );

  const handleShellDragEnter = useCallback(
    (event: DragEvent<HTMLElement>): void => {
      if (hasDraggedReferenceType(event.dataTransfer)) {
        event.preventDefault();
        return;
      }
      if (hasDraggedSessionType(event.dataTransfer)) {
        event.preventDefault();
        sessionDragDepthRef.current += 1;
        setSessionDragOver(true);
        return;
      }
      handleDragEnter(event);
    },
    [handleDragEnter],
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
        sessionDragDepthRef.current = Math.max(0, sessionDragDepthRef.current - 1);
        if (sessionDragDepthRef.current === 0) setSessionDragOver(false);
        return;
      }
      handleDragLeave(event);
    },
    [handleDragLeave],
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
    sending === null && !uploadingAny && !hasAttachmentErrors && hasContent && !coordinationBlocked;

  const openCatalog =
    onOpenCatalog ??
    (shellActions === undefined ? undefined : () => shellActions.openSettingsSection('coordination-catalog'));

  const placeholder = busy
    ? steer.available
      ? 'Queue a follow-up or steer…'
      : 'Queue a follow-up…'
    : 'Ask anything…';
  return {
    sessionId,
    session,
    busy,
    topTray,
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
    sessionDragOver,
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
