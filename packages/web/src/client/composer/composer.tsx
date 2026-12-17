import {
  type AdapterInfo,
  buildPromptReference,
  findReferenceTokenIndex,
  type Message,
  type PromptReference,
  type Session,
} from '@dirijen/web-sdk';
import {
  type AdapterApi,
  type AttachmentsApi,
  completionProviderExtensionPoint,
  type SessionApi,
  type SystemApi,
  shouldSubmitPromptOnEnter,
  subscribeComposerPromptDispatch,
  TextBufferCapabilityToken,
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
import { hasDraggedSessionType, readDraggedSession } from '../sidebar/session-drag.ts';
import { sessionKnownTitle } from '../sidebar/session-title.ts';
import { useAdapterInfo } from '../thread/controls/adapter-info.ts';
import { availability, steerAvailability } from '../thread/controls/capability.ts';
import { RefusalNotice } from '../thread/controls/refusal.tsx';
import { AutocompletePopover } from './autocomplete-popover.tsx';
import { buildSessionPromptReferenceFromSession } from './completion-logic.ts';
import {
  type CompletionProvider,
  createSlashCommandProvider,
  createWorkspaceFileProvider,
  findMentionMatch,
} from './completion-providers.tsx';
import { ComposerShell } from './composer-shell.tsx';
import {
  ComposerReferencesBar,
  ComposerToolbar,
  hasDraggedReferenceType,
  readDraggedReferenceId,
} from './composer-toolbar.tsx';
import { PromptEditor, type PromptSurfaceHandle } from './prompt-editor.tsx';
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
  onOptimisticSubmit,
}: ComposerProps) {
  const touchOrCompact = useTouchOrCompact();
  const initialTouchOrCompactRef = useRef(touchOrCompact);
  const [mentionQuery, setMentionQuery] = useState('');

  const textareaRef = useRef<PromptSurfaceHandle>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const focusTextareaOnMenuCloseRef = useRef(false);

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
  const sessionCwd = session?.cwd;
  const sessionWorkspaceId = session?.workspaceId;
  const fileProvider = useMemo(
    () =>
      createWorkspaceFileProvider(
        client,
        sessionCwd === undefined
          ? undefined
          : ({
              cwd: sessionCwd,
              ...(sessionWorkspaceId !== undefined ? { workspaceId: sessionWorkspaceId } : {}),
            } as Pick<Session, 'cwd' | 'workspaceId'>),
        setMentionQuery,
        (file) => {
          const ref = buildPromptReference({
            kind: 'file',
            label: file.fullPath,
            name: file.name,
            token: `@${file.mentionPath}`,
          });
          if (ref !== null) registerPromptReference(ref);
        },
      ),
    [client, registerPromptReference, sessionCwd, sessionWorkspaceId],
  );

  const pluginCompletionContributions = useExtensionContributions(completionProviderExtensionPoint);
  const customCompletionProvider = useMemo<CompletionProvider<unknown>>(() => {
    const entries = pluginCompletionContributions.map((contribution) => ({
      contribution,
      provider: contribution.spec.createProvider({ session }),
    }));
    const findMatchOwner = (text: string, cursor: number) => {
      for (const item of entries) {
        const matched = item.provider.match(text, cursor);
        if (matched !== null) return { ...item, matched };
      }
      return null;
    };
    let activeEntry = entries[0];
    return {
      id: activeEntry?.provider.id ?? 'plugin-completion',
      label: activeEntry?.provider.label ?? 'Suggestions',
      ariaLabel: activeEntry?.provider.ariaLabel ?? 'Suggestions',
      shortcutHint: activeEntry?.provider.shortcutHint ?? 'Tab · Enter',
      ...(activeEntry?.provider.maxHeightClass
        ? { maxHeightClass: activeEntry.provider.maxHeightClass }
        : {}),
      ...(activeEntry?.provider.debounceMs !== undefined
        ? { debounceMs: activeEntry.provider.debounceMs }
        : {}),
      keyOf: (item) => (activeEntry ? activeEntry.provider.keyOf(item) : String(item)),
      match: (text, cursor) => {
        if (entries.length === 0) return null;
        const owner = findMatchOwner(text, cursor);
        if (owner !== null) {
          activeEntry = { contribution: owner.contribution, provider: owner.provider };
        }
        return owner?.matched ?? null;
      },
      loadItems: (match, signal) => (activeEntry ? activeEntry.provider.loadItems(match, signal) : []),
      emptyMessage: (loading) => (activeEntry ? activeEntry.provider.emptyMessage(loading) : ''),
      ...(activeEntry?.provider.shouldAcceptTabOrEnter
        ? {
            shouldAcceptTabOrEnter: (item: unknown, text: string) =>
              activeEntry?.provider.shouldAcceptTabOrEnter?.(item, text) ?? true,
          }
        : {}),
      apply: (item, match, text) =>
        activeEntry ? activeEntry.provider.apply(item, match, text) : { text, caret: match.end },
      renderItem: (item) => {
        if (!activeEntry) return null;
        const { provider, contribution } = activeEntry;
        return (
          <PluginErrorBoundary
            pluginId={contribution.pluginId}
            resetKey={`${contribution.pluginId}:${provider.id}`}
          >
            {renderWithPluginSdk(contribution.sdk, provider.renderItem(item))}
          </PluginErrorBoundary>
        );
      },
    };
  }, [pluginCompletionContributions, session]);

  const slashMenu = useProviderAutocomplete(slashProvider, {
    text: draftSync.text,
    cursorPos: draftSync.cursorPos,
    hideWhenEmpty: true,
    onApply: draftSync.focusWithCaret,
  });

  const mentionMenu = useProviderAutocomplete(fileProvider, {
    text: draftSync.text,
    cursorPos: draftSync.cursorPos,
    disabled: slashMenu.open,
    onApply: draftSync.focusWithCaret,
  });

  const customMenu = useProviderAutocomplete(customCompletionProvider, {
    text: draftSync.text,
    cursorPos: draftSync.cursorPos,
    disabled: slashMenu.open || mentionMenu.open || pluginCompletionContributions.length === 0,
    onApply: draftSync.focusWithCaret,
  });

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
      sendDirect(draftSync.text, effectiveBusy);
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

  const triggerMentionAtCursor = (): void => {
    const surface = textareaRef.current;
    const caret = surface?.getSelectionRange().start ?? draftSync.text.length;
    if (findMentionMatch(draftSync.text, caret) !== null && session?.cwd !== undefined) {
      mentionMenu.reset();
      surface?.focus();
      return;
    }
    const before = draftSync.text.slice(0, caret);
    const after = draftSync.text.slice(caret);
    const needsLeadingSpace = before !== '' && !/[\s([{'"`,]$/.test(before);
    const insert = needsLeadingSpace ? ' @' : '@';
    mentionMenu.reset();
    draftSync.focusWithCaret(`${before}${insert}${after}`, before.length + insert.length);
  };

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
          event.target instanceof Element &&
          event.target.closest('[data-ui="composer-orphan-references"]') !== null;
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
  const canSubmit = sending === null && !uploadingAny && !hasAttachmentErrors && hasContent;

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

        {slashMenu.open ? (
          <AutocompletePopover
            provider={slashMenu.provider}
            items={slashMenu.items}
            activeIndex={slashMenu.activeIndex}
            loading={slashMenu.loading}
            onHoverIndex={slashMenu.setActiveIndex}
            onSelect={slashMenu.accept}
          />
        ) : null}

        {mentionMenu.open ? (
          <AutocompletePopover
            provider={mentionMenu.provider}
            items={mentionMenu.items}
            activeIndex={mentionMenu.activeIndex}
            loading={mentionMenu.loading}
            dataQuery={mentionQuery}
            onHoverIndex={mentionMenu.setActiveIndex}
            onSelect={mentionMenu.accept}
          />
        ) : null}

        {customMenu.open ? (
          <AutocompletePopover
            provider={customMenu.provider}
            items={customMenu.items}
            activeIndex={customMenu.activeIndex}
            loading={customMenu.loading}
            onHoverIndex={customMenu.setActiveIndex}
            onSelect={customMenu.accept}
          />
        ) : null}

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

              <div className="px-3.5 pt-2.5 pb-1 @[520px]/thread:px-4 @[520px]/thread:pt-3">
                <PromptEditor
                  ref={textareaRef}
                  text={draftSync.text}
                  references={references}
                  cwd={session?.cwd}
                  placeholder={placeholder}
                  ariaLabel="Prompt"
                  enterKeyHint={touchOrCompact ? 'enter' : 'send'}
                  onPaste={handlePaste}
                  onCursorChange={draftSync.setCursorPos}
                  onMoveReference={placePromptReferenceInText}
                  onRemoveReference={removePromptReference}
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
                    mentionMenu.reset();
                    resetCustomMenu();
                  }}
                  onKeyDown={(event) => {
                    if (slashMenu.handleKeyDown(event)) return;
                    if (mentionMenu.handleKeyDown(event)) return;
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
                      send(busy ? 'queue' : undefined);
                    }
                  }}
                />
              </div>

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
                  onSend: send,
                  onStop: stop,
                }}
                draftControls={{
                  draftCount: drafts.length,
                  mentionMenuOpen: mentionMenu.open,
                  imagesAvail,
                  fileInputRef,
                  textareaRef,
                  focusTextareaOnMenuCloseRef,
                  onTriggerMention: triggerMentionAtCursor,
                  onTriggerSlash: triggerSlashMenu,
                  onSelectPastPrompt: (chosenText) => draftSync.focusWithCaret(chosenText, chosenText.length),
                  onSelectSessionReference: addPromptReference,
                }}
              />
            </ComposerShell>
          )}
        />

        <Slot id="composer.below" context={{ sessionId, session, busy }} />
      </div>
    </div>
  );
}
