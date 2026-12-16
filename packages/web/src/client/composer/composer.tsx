import type { AdapterInfo, Message, PromptReference, Session } from '@dirijen/web-sdk';
import {
  type AdapterApi,
  type AttachmentsApi,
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
  Textarea,
  useProvideScopedCapability,
} from '@dirijen/web-sdk/ui';
import { UploadSimple } from '@phosphor-icons/react';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAdapterInfo } from '../thread/controls/adapter-info.ts';
import { availability, steerAvailability } from '../thread/controls/capability.ts';
import { RefusalNotice } from '../thread/controls/refusal.tsx';
import { AutocompletePopover } from './autocomplete-popover.tsx';
import { buildSessionPromptReference, type SessionSearchHit } from './completion-logic.ts';
import {
  type CompletionProvider,
  createSlashCommandProvider,
  createWorkspaceFileProvider,
  findMentionMatch,
} from './completion-providers.tsx';
import { ComposerShell } from './composer-shell.tsx';
import { ComposerReferencesBar, ComposerToolbar } from './composer-toolbar.tsx';
import { createCallSessionSearch, createSessionMentionProvider } from './session-mention-provider.tsx';
import { useAttachmentDrafts } from './use-attachment-drafts.ts';
import { useProviderAutocomplete } from './use-autocomplete.ts';
import { useComposerMentions } from './use-composer-mentions.ts';
import { useComposerSubmit } from './use-composer-submit.ts';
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
  > & {
    /** Wire transport for endpoints without a typed domain method yet (session search). */
    readonly call?: WireClient['call'];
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

  const textareaRef = useRef<HTMLTextAreaElement>(null);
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
    registerPromptReference,
    removePromptReference,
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
      ),
    [client, sessionCwd, sessionWorkspaceId],
  );

  const sessionSearch = useMemo(() => createCallSessionSearch(client.call), [client.call]);
  const registerSessionHit = useCallback(
    (hit: SessionSearchHit): void => {
      const reference = buildSessionPromptReference(hit);
      if (reference === null) return;
      // The provider's `apply` already replaced the trigger text with the
      // `@session:` token; register the chip without inserting a second one.
      registerPromptReference(reference);
    },
    [registerPromptReference],
  );
  const sessionProvider = useMemo(
    () => createSessionMentionProvider(sessionSearch, { onSelect: registerSessionHit }),
    [registerSessionHit, sessionSearch],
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

  const sessionMenu = useProviderAutocomplete(sessionProvider, {
    text: draftSync.text,
    cursorPos: draftSync.cursorPos,
    disabled: slashMenu.open || mentionMenu.open,
    onApply: draftSync.focusWithCaret,
  });

  const customMenu = useProviderAutocomplete(customCompletionProvider, {
    text: draftSync.text,
    cursorPos: draftSync.cursorPos,
    disabled:
      slashMenu.open || mentionMenu.open || sessionMenu.open || pluginCompletionContributions.length === 0,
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
    element: textareaRef.current,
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
    const el = textareaRef.current;
    const caret = el?.selectionStart ?? draftSync.text.length;
    if (findMentionMatch(draftSync.text, caret) !== null && session?.cwd !== undefined) {
      mentionMenu.reset();
      el?.focus();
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

        {sessionMenu.open ? (
          <AutocompletePopover
            provider={sessionMenu.provider}
            items={sessionMenu.items}
            activeIndex={sessionMenu.activeIndex}
            loading={sessionMenu.loading}
            onHoverIndex={sessionMenu.setActiveIndex}
            onSelect={sessionMenu.accept}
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
              dragOver={dragOver}
              onDragEnter={handleDragEnter}
              onDragOver={handleDragOver}
              onDragLeave={handleDragLeave}
              onDrop={handleDrop}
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

              {dragOver ? (
                <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-2xl border-2 border-dashed border-ring bg-background/85 backdrop-blur-xs">
                  <div className="flex items-center gap-2 rounded-full border border-border bg-card px-4 py-2 text-ui-sm font-medium text-foreground shadow-elev-2">
                    <UploadSimple size={16} aria-hidden="true" />
                    <span>
                      {imagesAvail.available
                        ? 'Drop images or files to attach'
                        : (imagesAvail.reason ?? 'Attachments are not supported by this harness')}
                    </span>
                  </div>
                </div>
              ) : null}

              <ComposerReferencesBar references={references} onRemove={removePromptReference} />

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
                <Textarea
                  ref={textareaRef}
                  variant="bare"
                  value={draftSync.text}
                  onPaste={handlePaste}
                  onClick={(event) => {
                    draftSync.setCursorPos(event.currentTarget.selectionStart ?? draftSync.text.length);
                  }}
                  onSelect={(event) => {
                    draftSync.setCursorPos(event.currentTarget.selectionStart ?? draftSync.text.length);
                  }}
                  onChange={(event) => {
                    draftSync.commitDraftText(event.target.value);
                    draftSync.setCursorPos(event.target.selectionStart ?? event.target.value.length);
                    slashMenu.reset();
                    mentionMenu.reset();
                    sessionMenu.reset();
                    resetCustomMenu();
                  }}
                  onKeyDown={(event) => {
                    if (slashMenu.handleKeyDown(event)) return;
                    if (mentionMenu.handleKeyDown(event)) return;
                    if (sessionMenu.handleKeyDown(event)) return;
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
                  enterKeyHint={touchOrCompact ? 'enter' : 'send'}
                  placeholder={placeholder}
                  rows={1}
                  aria-label="Prompt"
                  className="min-h-6 max-h-48 text-ui-md touch-or-compact:text-base @[520px]/thread:min-h-8"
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
                  mentionMenuOpen: mentionMenu.open || sessionMenu.open,
                  imagesAvail,
                  fileInputRef,
                  textareaRef,
                  focusTextareaOnMenuCloseRef,
                  onTriggerMention: triggerMentionAtCursor,
                  onTriggerSlash: triggerSlashMenu,
                  onSelectPastPrompt: (chosenText) => draftSync.focusWithCaret(chosenText, chosenText.length),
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
