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
  type CoordinationApi,
  completionProviderExtensionPoint,
  type SessionApi,
  type SystemApi,
  shouldSubmitPromptOnEnter,
  subscribeComposerPromptDispatch,
  TextBufferCapabilityToken,
  type WireClient,
} from '@dirijen/web-sdk/client';
import { useTouchOrCompact } from '@dirijen/web-sdk/client/hooks/use-compact-viewport';
import { renderWithPluginSdk, useExtensionContributions } from '@dirijen/web-sdk/client/plugins/react';
import {
  AttachmentStrip,
  Input,
  Overridable,
  PluginErrorBoundary,
  Slot,
  useProvideScopedCapability,
} from '@dirijen/web-sdk/ui';
import { ChatCircle, UploadSimple } from '@phosphor-icons/react';
import { type DragEvent, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { DelegationBar } from '../coordination/delegation-bar.tsx';
import { LiveCrewLifecycle } from '../coordination/lifecycle/live-crew-lifecycle.tsx';
import { useSessionGitContext } from '../hooks/use-git-context.ts';
import { subscribeMentionRequests, takePendingMentionRequests } from '../lib/composer-mention.ts';
import { hasBlockingCoordinationIssue, preflightCoordinationTargets } from '../lib/preflight.ts';
import { useShellActions } from '../lib/shell-actions.ts';
import { hasDraggedSessionType, readDraggedSession } from '../sidebar/session-drag.ts';
import { sessionKnownTitle } from '../sidebar/session-title.ts';
import { useAdapterInfo } from '../thread/controls/adapter-info.ts';
import { availability, steerAvailability } from '../thread/controls/capability.ts';
import { RefusalNotice } from '../thread/controls/refusal.tsx';
import { AutocompletePopover } from './autocomplete-popover.tsx';
import { buildSessionPromptReferenceFromSession } from './completion-logic.ts';
import { type CompletionProvider, createSlashCommandProvider } from './completion-providers.tsx';
import { ComposerShell } from './composer-shell.tsx';
import {
  ComposerReferencesBar,
  ComposerToolbar,
  hasDraggedReferenceType,
  readDraggedReferenceId,
} from './composer-toolbar.tsx';
import { DelegateSessionDialog } from './delegate-session-dialog.tsx';
import { MentionPalette, useMentionPalette } from './mention-palette.tsx';
import {
  buildAgentProfileReference,
  buildSessionAttachReference,
  findMentionPaletteMatch,
} from './mention-sources.ts';
import { PromptEditor, type PromptSurfaceHandle } from './prompt-editor.tsx';
import type { SessionMentionDialogClient } from './session-mention-dialog.tsx';
import { SpawnAgentDialog } from './spawn-agent-dialog.tsx';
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

interface ComposerProps {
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
export function Composer({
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

  return (
    <div className="relative shrink-0 bg-background pb-[env(safe-area-inset-bottom)]">
      <Slot
        id="composer.backdrop"
        context={{ sessionId, session, busy }}
        className="pointer-events-none absolute inset-0 z-0 overflow-hidden"
      />
      <div className="pointer-events-none relative z-10 mx-auto w-full max-w-[var(--chat-content-max-width)] px-4 pt-1 pb-4 max-compact:px-3 max-compact:pb-2 [&>*]:pointer-events-auto">
        <RefusalNotice refusal={refusal ?? adapterRefusal} className="mb-2" />
        <LiveCrewLifecycle placement="composer" sessionId={sessionId} />

        <div ref={overlayAnchorRef} className="relative">
          <div className="pointer-events-none absolute inset-x-0 bottom-full z-(--z-popover) [&>*]:pointer-events-auto">
            {slashMenu.open ? (
              <AutocompletePopover
                provider={slashProvider}
                items={slashMenu.items}
                activeIndex={slashMenu.activeIndex}
                loading={slashMenu.loading}
                listboxId="composer-slash-listbox"
                maxHeightPx={overlayMaxHeight}
                onHoverIndex={slashMenu.setActiveIndex}
                onSelect={slashMenu.accept}
              />
            ) : null}

            <MentionPalette
              palette={mentionPalette}
              pluginSources={pluginPaletteSources}
              maxHeightPx={overlayMaxHeight}
            />

            {customMenu.open ? (
              <AutocompletePopover
                provider={customMenu.provider}
                items={customMenu.items}
                activeIndex={customMenu.activeIndex}
                loading={customMenu.loading}
                listboxId="composer-custom-listbox"
                maxHeightPx={overlayMaxHeight}
                onHoverIndex={customMenu.setActiveIndex}
                onSelect={customMenu.accept}
              />
            ) : null}
          </div>

          <Slot id="composer.above" context={{ sessionId, session, busy }} />

          <Overridable
            id="composer.root"
            props={{ sessionId, session, busy }}
            fallback={() => (
              <ComposerShell
                dragOver={dragOver || sessionDragOver}
                onDragEnter={handleShellDragEnter}
                onDragOver={handleShellDragOver}
                onDragLeave={handleShellDragLeave}
                onDrop={handleShellDrop}
                tray={topTray}
                trayContext={{ sessionId, session, busy }}
              >
                <Input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  tabIndex={-1}
                  aria-hidden="true"
                  className="sr-only"
                  onChange={(event) => {
                    if (event.target.files) stageFiles(event.target.files);
                    event.target.value = '';
                  }}
                />

                {dragOver || sessionDragOver ? (
                  <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-2xl border-2 border-dashed border-ring bg-background/85 backdrop-blur-xs">
                    <div className="flex items-center gap-2 rounded-full border border-border bg-card px-4 py-2 text-ui-sm font-medium text-foreground shadow-elev-2">
                      {sessionDragOver ? (
                        <>
                          <ChatCircle size={16} aria-hidden="true" />
                          <span>Drop session to mention in prompt</span>
                        </>
                      ) : (
                        <>
                          <UploadSimple size={16} aria-hidden="true" />
                          <span>
                            {imagesAvail.available
                              ? 'Drop images or files to attach'
                              : (imagesAvail.reason ?? 'Attachments are not supported by this harness')}
                          </span>
                        </>
                      )}
                    </div>
                  </div>
                ) : null}

                {orphanReferences.length > 0 ? (
                  <ComposerReferencesBar
                    references={orphanReferences}
                    cwd={session?.cwd}
                    promptText={draftSync.text}
                    onRemove={removePromptReference}
                    onUpdateReference={updatePromptReference}
                    onReorder={reorderPromptReferences}
                    onMoveStep={stepPromptReference}
                    onPlaceInText={placePromptReferenceInText}
                    onRemoveFromText={removeReferenceTokenFromText}
                  />
                ) : null}

                {drafts.length > 0 ? (
                  <div className="border-b border-border/40 px-3.5 pt-3 pb-2.5">
                    <AttachmentStrip
                      variant="composer"
                      items={drafts.map((item) => ({
                        key: item.key,
                        name: item.name,
                        mediaType: item.mediaType,
                        size: item.size,
                        previewUrl:
                          item.localPreviewUrl ??
                          (item.uploaded ? client.attachmentUrl(item.uploaded.previewUrl) : undefined),
                        uploading: item.uploading,
                        error: item.error,
                      }))}
                      onRemove={removeDraft}
                    />
                  </div>
                ) : null}

                <DelegationBar
                  references={references}
                  issues={preflightIssues}
                  promptText={draftSync.text}
                  onUpdateReference={updatePromptReference}
                  onRemoveReference={removePromptReference}
                  {...(openCatalog !== undefined ? { onOpenCatalog: openCatalog } : {})}
                />

                <PromptEditor
                  ref={textareaRef}
                  text={draftSync.text}
                  references={references}
                  cwd={session?.cwd}
                  placeholder={placeholder}
                  ariaLabel="Prompt"
                  enterKeyHint={touchOrCompact ? 'enter' : 'send'}
                  comboboxExpanded={anyOverlayOpen}
                  comboboxControls={comboControls}
                  comboboxActiveDescendant={comboActiveDescendant}
                  onPaste={handlePaste}
                  onCursorChange={draftSync.setCursorPos}
                  onMoveReference={placePromptReferenceInText}
                  onRemoveReference={removePromptReference}
                  onRemoveFromText={removeReferenceTokenFromText}
                  onUpdateReference={updatePromptReference}
                  onDropSession={(event, caret) => {
                    void dropSessionPayloadAt(event, caret);
                  }}
                  onTextAndReferencesChange={(nextText, nextCaret, survivingIds) => {
                    draftSync.commitDraftText(nextText);
                    draftSync.setCursorPos(nextCaret);
                    if (survivingIds !== undefined) {
                      pruneMissingReferences(nextText, survivingIds);
                    }
                    slashMenu.reset();
                    mentionPalette.reset();
                    resetCustomMenu();
                  }}
                  onKeyDown={(event) => {
                    if (slashMenu.handleKeyDown(event)) return;
                    if (mentionPalette.handleKeyDown(event)) return;
                    if (customMenu.handleKeyDown(event)) return;
                    if (draftSync.handleHistoryKeyDown(event)) return;

                    if (
                      shouldSubmitPromptOnEnter(
                        {
                          key: event.key,
                          shiftKey: event.shiftKey,
                          metaKey: event.metaKey,
                          ctrlKey: event.ctrlKey,
                          isComposing: event.nativeEvent.isComposing,
                        },
                        touchOrCompact,
                      )
                    ) {
                      event.preventDefault();
                      sendWithGuard(busy ? 'queue' : undefined);
                    }
                  }}
                />

                <ComposerToolbar
                  sessionContext={{ client, session, adapter, messages, commands }}
                  submission={{
                    busy,
                    sending,
                    stopping,
                    canSubmit,
                    hasContent,
                    uploadingAny,
                    hasAttachmentErrors,
                    steer,
                    delegationCount: targetCount,
                    coordinationBlocked,
                    onSend: sendWithGuard,
                    onStop: stop,
                  }}
                  draftControls={{
                    draftCount: drafts.length,
                    mentionMenuOpen: mentionPalette.open,
                    imagesAvail,
                    fileInputRef,
                    textareaRef,
                    focusTextareaOnMenuCloseRef,
                    onTriggerMention: triggerMentionAtCursor,
                    onTriggerSlash: triggerSlashMenu,
                    onSelectPastPrompt: (chosenText) =>
                      draftSync.focusWithCaret(chosenText, chosenText.length),
                    onSelectSessionReference: addPromptReference,
                    onAddReference: addPromptReference,
                    ...(openCatalog !== undefined ? { onOpenCatalog: openCatalog } : {}),
                  }}
                />
              </ComposerShell>
            )}
          />
        </div>

        <Slot id="composer.below" context={{ sessionId, session, busy }} />
      </div>
      <LiveCrewLifecycle placement="float" sessionId={sessionId} />
      <SpawnAgentDialog
        open={spawnAgentOpen}
        onOpenChange={setSpawnAgentOpen}
        client={client}
        cwd={session?.cwd}
        onAddReference={addPromptReference}
        {...(openCatalog !== undefined ? { onOpenCatalog: openCatalog } : {})}
      />
      <DelegateSessionDialog
        open={delegateSessionOpen}
        onOpenChange={setDelegateSessionOpen}
        client={client}
        activeSession={session}
        onAddReference={addPromptReference}
      />
    </div>
  );
}
