import type { AdapterInfo, Message, PromptReference, Session } from '@dirijen/web-sdk';
import {
  type AdapterApi,
  type AttachmentsApi,
  completionProviderExtensionPoint,
  type SessionApi,
  type SystemApi,
  shouldSubmitPromptOnEnter,
  subscribeComposerPromptDispatch,
  type TextBufferCapability,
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
  Textarea,
  useProvideScopedCapability,
} from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { UploadSimple } from '@phosphor-icons/react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAdapterInfo } from '../thread/controls/adapter-info.ts';
import { availability, steerAvailability } from '../thread/controls/capability.ts';
import { RefusalNotice } from '../thread/controls/refusal.tsx';
import { AutocompletePopover } from './autocomplete-popover.tsx';
import {
  type CompletionProvider,
  createSlashCommandProvider,
  createWorkspaceFileProvider,
  findMentionMatch,
} from './completion-providers.tsx';
import { ComposerReferencesBar, ComposerToolbar } from './composer-toolbar.tsx';
import { useAttachmentDrafts } from './use-attachment-drafts.ts';
import { useProviderAutocomplete } from './use-autocomplete.ts';
import { useComposerMentions } from './use-composer-mentions.ts';
import { useComposerSubmit } from './use-composer-submit.ts';
import { usePromptDraftSync } from './use-prompt-draft-sync.ts';

export type ComposerClient = Pick<SystemApi, 'fsFiles'> &
  AttachmentsApi &
  Pick<AdapterApi, 'adapter' | 'adapterModels'> &
  Pick<
    SessionApi,
    | 'rename'
    | 'prompt'
    | 'interrupt'
    | 'setModel'
    | 'setMode'
    | 'mcpServers'
    | 'getDraft'
    | 'saveDraft'
    | 'deleteDraft'
    | 'promptHistory'
  >;

interface ComposerProps {
  client: ComposerClient;
  /** The live transcript, for the context meter. */
  messages: readonly Message[];
  sessionId: string;
  session?: Session | undefined;
  /** A turn is running: Send becomes Queue / Steer / Stop. */
  busy: boolean;
  /** Optional: an embedder that already holds the adapter declaration can pass it. */
  adapter?: AdapterInfo | undefined;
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

  const { references, removePromptReference, clearReferences, replaceReferences } = useComposerMentions(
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
  const fileProvider = useMemo(
    () =>
      createWorkspaceFileProvider(
        client,
        session === undefined ? undefined : { cwd: session.cwd, workspaceId: session.workspaceId },
        setMentionQuery,
      ),
    [client, session],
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
    const activeForText = findMatchOwner(draftSync.text, draftSync.cursorPos);
    const activeProvider = activeForText?.provider ?? entries[0]?.provider;
    const activeContribution = activeForText?.contribution ?? entries[0]?.contribution;
    return {
      id: activeProvider?.id ?? 'plugin-completion',
      label: activeProvider?.label ?? 'Suggestions',
      ariaLabel: activeProvider?.ariaLabel ?? 'Suggestions',
      shortcutHint: activeProvider?.shortcutHint ?? 'Tab · Enter',
      ...(activeProvider?.maxHeightClass ? { maxHeightClass: activeProvider.maxHeightClass } : {}),
      ...(activeProvider?.debounceMs !== undefined ? { debounceMs: activeProvider.debounceMs } : {}),
      keyOf: (item) => (activeProvider ? activeProvider.keyOf(item) : String(item)),
      match: (text, cursor) => {
        if (entries.length === 0) return null;
        return findMatchOwner(text, cursor)?.matched ?? null;
      },
      loadItems: (match, signal) => (activeProvider ? activeProvider.loadItems(match, signal) : []),
      emptyMessage: (loading) => (activeProvider ? activeProvider.emptyMessage(loading) : ''),
      ...(activeProvider?.shouldAcceptTabOrEnter
        ? {
            shouldAcceptTabOrEnter: (item: unknown, text: string) =>
              activeProvider.shouldAcceptTabOrEnter?.(item, text) ?? true,
          }
        : {}),
      apply: (item, match, text) =>
        activeProvider ? activeProvider.apply(item, match, text) : { text, caret: match.end },
      renderItem: (item) => {
        if (!activeProvider || !activeContribution) return null;
        return (
          <PluginErrorBoundary
            pluginId={activeContribution.pluginId}
            resetKey={`${activeContribution.pluginId}:${activeProvider.id}`}
          >
            {renderWithPluginSdk(activeContribution.sdk, activeProvider.renderItem(item))}
          </PluginErrorBoundary>
        );
      },
    };
  }, [draftSync.cursorPos, draftSync.text, pluginCompletionContributions, session]);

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
  });
  clearRefusalRef.current = clearRefusal;

  // Focus composer when a new session's Composer mounts on non-compact viewports.
  useEffect(() => {
    if (initialTouchOrCompactRef.current) return;
    textareaRef.current?.focus();
  }, []);

  const composerCapability = useMemo<TextBufferCapability>(
    () => ({
      getSnapshot: () => ({
        text: draftSync.text,
        selectionStart: textareaRef.current?.selectionStart ?? draftSync.text.length,
        selectionEnd: textareaRef.current?.selectionEnd ?? draftSync.text.length,
      }),
      replace: (text) => {
        draftSync.focusWithCaret(text, text.length);
      },
      insertAtCursor: (chunk) => {
        const el = textareaRef.current;
        const start = el?.selectionStart ?? draftSync.text.length;
        const end = el?.selectionEnd ?? start;
        const nextText = `${draftSync.text.slice(0, start)}${chunk}${draftSync.text.slice(end)}`;
        draftSync.focusWithCaret(nextText, start + chunk.length);
      },
      append: (chunk) => {
        const existing = draftSync.text;
        const needsBreak = existing.trim() !== '' && !/[\s\n]$/.test(existing);
        const separator = needsBreak ? (chunk.includes('\n') ? '\n' : ' ') : '';
        const nextText = `${existing}${separator}${chunk}`;
        draftSync.focusWithCaret(nextText, nextText.length);
      },
      submit: (opts) => {
        const effectiveBusy = busy ? (opts?.onBusy ?? 'queue') : undefined;
        sendDirect(draftSync.text, effectiveBusy);
      },
      focus: () => {
        textareaRef.current?.focus();
      },
    }),
    [busy, draftSync, sendDirect],
  );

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
    <div className="shrink-0 bg-background pb-[env(safe-area-inset-bottom)]">
      <div className="relative mx-auto w-full max-w-[var(--chat-content-max-width)] px-4 pt-1 pb-4 max-compact:px-3 max-compact:pb-2">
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
            <section
              aria-label="Message composer"
              onDragEnter={handleDragEnter}
              onDragOver={handleDragOver}
              onDragLeave={handleDragLeave}
              onDrop={handleDrop}
              className={cn(
                'relative rounded-2xl border bg-card shadow-elev-2 transition-[border-color,box-shadow] duration-(--duration-fast) ease-(--ease-standard) hover:border-control-border-hover focus-within:border-ring/70 focus-within:ring-[3px] focus-within:ring-ring/15',
                dragOver ? 'border-ring bg-accent/25' : 'border-control-border',
              )}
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
                  mentionMenuOpen: mentionMenu.open,
                  imagesAvail,
                  fileInputRef,
                  textareaRef,
                  focusTextareaOnMenuCloseRef,
                  onTriggerMention: triggerMentionAtCursor,
                  onTriggerSlash: triggerSlashMenu,
                  onSelectPastPrompt: (chosenText) => draftSync.focusWithCaret(chosenText, chosenText.length),
                }}
              />
            </section>
          )}
        />

        <Slot id="composer.below" context={{ sessionId, session, busy }} />
      </div>
    </div>
  );
}
