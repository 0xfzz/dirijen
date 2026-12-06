import type { AdapterInfo, Message, Session } from '@dirijen/web-sdk';
import { composePromptWithReferences } from '@dirijen/web-sdk';
import type {
  AdapterApi,
  AttachmentsApi,
  ComposerDraft,
  SessionApi,
  SystemApi,
} from '@dirijen/web-sdk/client';
import { runComposerInterceptors, shouldSubmitPromptOnEnter } from '@dirijen/web-sdk/client';
import { useTouchOrCompact } from '@dirijen/web-sdk/client/hooks/use-compact-viewport';
import { AttachmentStrip, Input, Overridable, Slot, Textarea, useToast } from '@dirijen/web-sdk/ui';
import { deriveTitleFromText } from '@dirijen/web-sdk/ui/format';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { UploadSimple } from '@phosphor-icons/react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useSessionSync } from '../hooks/app-context.tsx';
import {
  clearCachedDraft,
  readCachedDraft,
  subscribeComposerPromptLoad,
  writeCachedDraft,
} from '../lib/prompt-drafts.ts';
import { rememberSessionTitle } from '../sidebar/session-title.ts';
import { useAdapterInfo } from '../thread/controls/adapter-info.ts';
import { availability, steerAvailability } from '../thread/controls/capability.ts';
import { type Refusal, RefusalNotice, refusalOf } from '../thread/controls/refusal.tsx';
import { AutocompletePopover } from './autocomplete-popover.tsx';
import {
  createSlashCommandProvider,
  createWorkspaceFileProvider,
  findMentionMatch,
} from './completion-providers.tsx';
import { type BusyBehaviour, ComposerReferencesBar, ComposerToolbar } from './composer-toolbar.tsx';
import { useAttachmentDrafts } from './use-attachment-drafts.ts';
import { useProviderAutocomplete } from './use-autocomplete.ts';
import { useComposerMentions } from './use-composer-mentions.ts';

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
  const toast = useToast();
  const touchOrCompact = useTouchOrCompact();
  const { upsertSession } = useSessionSync();
  const initialDraft = useMemo(() => readCachedDraft(sessionId), [sessionId]);
  const [text, setText] = useState(() => initialDraft.text);
  const [cursorPos, setCursorPos] = useState(() => initialDraft.text.length);
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  const [sending, setSending] = useState<BusyBehaviour | 'send' | null>(null);
  const [stopping, setStopping] = useState(false);
  const [mentionQuery, setMentionQuery] = useState('');
  const [pastPrompts, setPastPrompts] = useState<string[]>([]);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const focusTextareaOnMenuCloseRef = useRef(false);
  const localDirtyRef = useRef(false);
  const draftStateRef = useRef({
    text: initialDraft.text,
    references: initialDraft.references,
  });
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const historyIndexRef = useRef(-1);
  const historyStashRef = useRef('');

  const persistDraftServer = useCallback(
    (nextText: string, nextRefs: readonly import('@dirijen/web-sdk').PromptReference[]) => {
      if (saveTimerRef.current !== null) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      saveTimerRef.current = setTimeout(() => {
        saveTimerRef.current = null;
        void client.saveDraft(sessionId, { text: nextText, references: [...nextRefs] }).catch(() => {});
      }, 300);
    },
    [client, sessionId],
  );

  const commitDraftText = useCallback(
    (nextText: string): void => {
      localDirtyRef.current = true;
      historyIndexRef.current = -1;
      draftStateRef.current.text = nextText;
      setText(nextText);
      writeCachedDraft(sessionId, nextText, draftStateRef.current.references);
      persistDraftServer(nextText, draftStateRef.current.references);
    },
    [persistDraftServer, sessionId],
  );

  const resizeTextarea = useCallback((el: HTMLTextAreaElement | null = textareaRef.current): void => {
    if (el === null) return;
    el.style.height = 'auto';
    const next = Math.min(192, Math.max(24, el.scrollHeight));
    el.style.height = `${next}px`;
  }, []);

  const focusWithCaret = useCallback(
    (nextText: string, nextCaret: number): void => {
      commitDraftText(nextText);
      setCursorPos(nextCaret);
      requestAnimationFrame(() => {
        const el = textareaRef.current;
        if (el !== null) {
          el.focus();
          el.setSelectionRange(nextCaret, nextCaret);
          resizeTextarea(el);
        }
      });
    },
    [commitDraftText, resizeTextarea],
  );

  const directAdapter = useAdapterInfo(
    client,
    injectedAdapter === undefined ? session?.adapterId : undefined,
  );
  const adapter = injectedAdapter ?? directAdapter.adapter;
  const adapterRefusal = directAdapter.refusal;
  const steer = steerAvailability(adapter);
  const imagesAvail = availability(adapter, 'images');

  const clearError = useCallback(() => setRefusal(null), []);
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

  const { references, removePromptReference, clearReferences, replaceReferences } = useComposerMentions(
    sessionId,
    text,
    textareaRef,
    useCallback(
      (nextText: string, nextCaret: number) => {
        commitDraftText(nextText);
        setCursorPos(nextCaret);
        setRefusal(null);
      },
      [commitDraftText],
    ),
    initialDraft.references,
    useCallback(
      (nextRefs: readonly import('@dirijen/web-sdk').PromptReference[]) => {
        localDirtyRef.current = true;
        draftStateRef.current.references = nextRefs;
        writeCachedDraft(sessionId, draftStateRef.current.text, nextRefs);
        persistDraftServer(draftStateRef.current.text, nextRefs);
      },
      [persistDraftServer, sessionId],
    ),
  );

  // Hydrate server-persisted draft + past prompt list on mount, and flush pending draft edits on unmount.
  useEffect(() => {
    let live = true;
    void client
      .getDraft(sessionId)
      .then((remote) => {
        if (!live || localDirtyRef.current) return;
        const cached = readCachedDraft(sessionId);
        if (remote.updatedAt > cached.updatedAt && (remote.text !== '' || remote.references.length > 0)) {
          draftStateRef.current = { text: remote.text, references: remote.references };
          writeCachedDraft(sessionId, remote.text, remote.references, remote.updatedAt);
          setText(remote.text);
          setCursorPos(remote.text.length);
          replaceReferences(remote.references);
        }
      })
      .catch(() => {});

    void client
      .promptHistory({ sessionId, limit: 40 })
      .then((entries) => {
        if (!live) return;
        setPastPrompts(entries.map((entry) => entry.text));
      })
      .catch(() => {});

    return () => {
      live = false;
      if (saveTimerRef.current !== null) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
        if (localDirtyRef.current) {
          void client
            .saveDraft(sessionId, {
              text: draftStateRef.current.text,
              references: [...draftStateRef.current.references],
            })
            .catch(() => {});
        }
      }
    };
  }, [client, replaceReferences, sessionId]);

  useEffect(() => {
    return subscribeComposerPromptLoad((incomingText) => {
      focusWithCaret(incomingText, incomingText.length);
    });
  }, [focusWithCaret]);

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

  const slashMenu = useProviderAutocomplete(slashProvider, {
    text,
    cursorPos,
    hideWhenEmpty: true,
    onApply: (nextText, nextCaret) => {
      focusWithCaret(nextText, nextCaret);
    },
  });

  const mentionMenu = useProviderAutocomplete(fileProvider, {
    text,
    cursorPos,
    disabled: slashMenu.open,
    onApply: (nextText, nextCaret) => {
      focusWithCaret(nextText, nextCaret);
    },
  });

  // Focus composer and size textarea when a new session's Composer mounts.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (!window.matchMedia('(min-width: 768px)').matches) return;
    textareaRef.current?.focus();
  }, []);

  useLayoutEffect(() => {
    resizeTextarea(textareaRef.current);
  });

  const triggerMentionAtCursor = (): void => {
    const el = textareaRef.current;
    const caret = el?.selectionStart ?? text.length;
    if (findMentionMatch(text, caret) !== null && session?.cwd !== undefined) {
      mentionMenu.reset();
      el?.focus();
      return;
    }
    const before = text.slice(0, caret);
    const after = text.slice(caret);
    const needsLeadingSpace = before !== '' && !/[\s([{'"`,]$/.test(before);
    const insert = needsLeadingSpace ? ' @' : '@';
    mentionMenu.reset();
    focusWithCaret(`${before}${insert}${after}`, before.length + insert.length);
  };

  const triggerSlashMenu = (): void => {
    const nextText = text.startsWith('/') ? text : `/${text}`;
    slashMenu.reset();
    focusWithCaret(nextText, nextText.length);
  };

  const hasText = text.trim() !== '';
  const hasContent = hasText || readyAttachments.length > 0 || references.length > 0;
  const canSubmit = sending === null && !uploadingAny && !hasAttachmentErrors && hasContent;

  const send = (onBusy?: BusyBehaviour): void => {
    const trimmed = text.trim();
    if (sending !== null || uploadingAny || hasAttachmentErrors) return;
    if (trimmed === '' && readyAttachments.length === 0 && references.length === 0) return;

    const composedText = references.length > 0 ? composePromptWithReferences(trimmed, references) : trimmed;

    setSending(onBusy ?? 'send');
    setRefusal(null);
    slashMenu.reset();

    if (
      session !== undefined &&
      (session.title === undefined || session.title.trim() === '') &&
      !composedText.startsWith('/')
    ) {
      const titleSeed =
        trimmed !== ''
          ? trimmed
          : references.length > 0
            ? references.map((item) => item.name).join(', ')
            : readyAttachments.map((item) => item.name).join(', ');
      const derived = deriveTitleFromText(titleSeed, 72);
      if (derived !== null) {
        rememberSessionTitle(session.id, derived);
        void client
          .rename(session.id, { title: derived })
          .then(upsertSession)
          .catch(() => {});
      }
    }

    const submittedKeys = new Set(readyAttachments.map((item) => item.key));
    const attachmentsPayload = readyAttachments.map((item) => ({
      id: item.uploaded.id,
      name: item.uploaded.name,
      mediaType: item.uploaded.mediaType,
    }));

    const initialDraft: ComposerDraft = {
      text: composedText,
      references: [...references],
      attachments: attachmentsPayload,
      onBusy,
    };

    void runComposerInterceptors(initialDraft, async (finalDraft) => {
      const nextText = typeof finalDraft.text === 'string' ? finalDraft.text : composedText;
      const nextAttachments = Array.isArray(finalDraft.attachments)
        ? (finalDraft.attachments as typeof attachmentsPayload)
        : attachmentsPayload;
      const accepted = await client.prompt(sessionId, {
        ...(nextText !== '' ? { text: nextText } : {}),
        ...(onBusy === undefined ? {} : { onBusy }),
        ...(nextAttachments.length > 0 ? { attachments: nextAttachments } : {}),
      });
      if (saveTimerRef.current !== null) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      localDirtyRef.current = false;
      historyIndexRef.current = -1;
      draftStateRef.current = { text: '', references: [] };
      clearCachedDraft(sessionId);
      setText('');
      setCursorPos(0);
      clearReferences();
      consumeSubmittedDrafts(submittedKeys);
      if (trimmed !== '') {
        setPastPrompts((prev) => (prev[0] === trimmed ? prev : [trimmed, ...prev.slice(0, 39)]));
      }
      if (accepted.queued === true) toast.push('Queued behind current turn.', 'info');
      else if (onBusy === 'steer') toast.push('Sent into the running turn.', 'info');
    })
      .catch((error: unknown) => setRefusal(refusalOf(error)))
      .finally(() => setSending(null));
  };

  const stop = (): void => {
    if (stopping) return;
    setStopping(true);
    setRefusal(null);
    void client
      .interrupt(sessionId)
      .then(() => toast.push('Interrupt requested.', 'info'))
      .catch((error: unknown) => setRefusal(refusalOf(error)))
      .finally(() => setStopping(false));
  };

  const placeholder = busy
    ? steer.available
      ? 'Queue a follow-up or steer…'
      : 'Queue a follow-up…'
    : 'Ask anything…';

  return (
    <div className="shrink-0 bg-background pb-[env(safe-area-inset-bottom)]">
      <div className="relative mx-auto w-full max-w-[var(--chat-content-max-width)] px-4 pt-1 pb-4 max-compact:px-3 max-compact:pb-3">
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
                  value={text}
                  onPaste={handlePaste}
                  onClick={(event) => {
                    setCursorPos(event.currentTarget.selectionStart ?? text.length);
                  }}
                  onSelect={(event) => {
                    setCursorPos(event.currentTarget.selectionStart ?? text.length);
                  }}
                  onChange={(event) => {
                    commitDraftText(event.target.value);
                    setCursorPos(event.target.selectionStart ?? event.target.value.length);
                    slashMenu.reset();
                    mentionMenu.reset();
                  }}
                  onKeyDown={(event) => {
                    if (slashMenu.handleKeyDown(event)) return;
                    if (mentionMenu.handleKeyDown(event)) return;

                    if (
                      (event.key === 'ArrowUp' || event.key === 'ArrowDown') &&
                      !event.shiftKey &&
                      !event.metaKey &&
                      !event.ctrlKey &&
                      !event.altKey
                    ) {
                      const caret = event.currentTarget.selectionStart ?? 0;
                      const selEnd = event.currentTarget.selectionEnd ?? caret;
                      const items =
                        pastPrompts.length > 0
                          ? pastPrompts
                          : messages
                              .filter((m) => m.role === 'user')
                              .flatMap((m) =>
                                m.blocks
                                  .filter((b): b is { type: 'text'; text: string } => b.type === 'text')
                                  .map((b) => b.text.trim())
                                  .filter((t) => t !== ''),
                              )
                              .reverse();
                      if (event.key === 'ArrowUp' && caret === 0 && selEnd === 0 && items.length > 0) {
                        event.preventDefault();
                        if (historyIndexRef.current === -1) {
                          historyStashRef.current = text;
                          historyIndexRef.current = 0;
                        } else if (historyIndexRef.current + 1 < items.length) {
                          historyIndexRef.current += 1;
                        }
                        const chosen = items[historyIndexRef.current] ?? '';
                        draftStateRef.current.text = chosen;
                        setText(chosen);
                        setCursorPos(0);
                        writeCachedDraft(sessionId, chosen, draftStateRef.current.references);
                        requestAnimationFrame(() => {
                          const el = textareaRef.current;
                          if (el) {
                            el.setSelectionRange(0, 0);
                            resizeTextarea(el);
                          }
                        });
                        return;
                      }
                      if (event.key === 'ArrowDown' && historyIndexRef.current >= 0) {
                        event.preventDefault();
                        const nextIdx = historyIndexRef.current - 1;
                        historyIndexRef.current = nextIdx;
                        const restored = nextIdx < 0 ? historyStashRef.current : (items[nextIdx] ?? '');
                        draftStateRef.current.text = restored;
                        setText(restored);
                        setCursorPos(restored.length);
                        writeCachedDraft(sessionId, restored, draftStateRef.current.references);
                        requestAnimationFrame(() => {
                          const el = textareaRef.current;
                          if (el) {
                            el.setSelectionRange(restored.length, restored.length);
                            resizeTextarea(el);
                          }
                        });
                        return;
                      }
                    }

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
                client={client}
                session={session}
                adapter={adapter}
                messages={messages}
                commands={commands}
                busy={busy}
                sending={sending}
                stopping={stopping}
                canSubmit={canSubmit}
                hasContent={hasContent}
                uploadingAny={uploadingAny}
                hasAttachmentErrors={hasAttachmentErrors}
                draftCount={drafts.length}
                mentionMenuOpen={mentionMenu.open}
                imagesAvail={imagesAvail}
                steer={steer}
                fileInputRef={fileInputRef}
                textareaRef={textareaRef}
                focusTextareaOnMenuCloseRef={focusTextareaOnMenuCloseRef}
                onTriggerMention={triggerMentionAtCursor}
                onTriggerSlash={triggerSlashMenu}
                onSelectPastPrompt={(chosenText) => focusWithCaret(chosenText, chosenText.length)}
                onSend={send}
                onStop={stop}
              />
            </section>
          )}
        />

        <Slot id="composer.below" context={{ sessionId, session, busy }} />
      </div>
    </div>
  );
}
