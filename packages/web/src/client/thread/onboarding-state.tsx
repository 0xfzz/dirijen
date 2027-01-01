import type { AdapterSummary, Command, McpServerStatus, Session, Workspace } from '@dirijen/web-sdk';
import { shouldSubmitPromptOnEnter, TextBufferCapabilityToken } from '@dirijen/web-sdk/client';
import {
  useCompactViewport,
  useMediaQuery,
  useTouchOrCompact,
} from '@dirijen/web-sdk/client/hooks/use-compact-viewport';
import { useProvideScopedCapability } from '@dirijen/web-sdk/client/plugins/react';
import { DirijenMark, IconButton, Input, Textarea, useToast } from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { ArrowUp, X } from '@phosphor-icons/react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { PendingArtifactsBar } from '../components/pending-artifacts-bar.tsx';
import {
  launchFirstTurnWithPending,
  useOnboardingPendingArtifacts,
} from '../components/use-pending-artifacts.ts';
import { AutocompletePopover } from '../composer/autocomplete-popover.tsx';
import { createSlashCommandProvider } from '../composer/completion-providers.tsx';
import { ComposerShell } from '../composer/composer-shell.tsx';
import { useComposerInputEngine } from '../composer/use-composer-input-engine.ts';
import { composerUsesPill } from '../composer/use-composer-layout.ts';
import { useAdapterApi, useAttachmentsApi, useSessionApi } from '../hooks/app-context.tsx';
import { formatGitBranchLabel, useSessionGitContext } from '../hooks/use-git-context.ts';
import { useHorizontalOverflow } from '../hooks/use-horizontal-overflow.ts';
import { NoAssistantsEmptyState } from '../shell/no-assistants-empty-state.tsx';
import { ResumeToggle } from '../shell/resume-toggle.tsx';
import { usePhoneViewport } from '../shell/use-phone-viewport.ts';
import { rememberSessionTitle } from '../sidebar/session-title.ts';
import { type Refusal, RefusalNotice, refusalOf } from './controls/refusal.tsx';
import { AssistantModelPopover } from './new-session/assistant-model-popover.tsx';
import { buildCompactSetupSummary } from './new-session/compact-setup-summary.ts';
import {
  createSessionPayload,
  sendFirstPrompt,
  sessionTitleFor,
} from './new-session/create-session-request.ts';
import { EffortPickerFields, EffortPill, effortSelectionLabel } from './new-session/effort-pill.tsx';
import { saveLastTarget } from './new-session/last-target.ts';
import { ModePill } from './new-session/mode-pill.tsx';
import {
  OnboardingCompactDialogs,
  OnboardingConversationMenu,
} from './new-session/onboarding-composer-menus.tsx';
import { OnboardingSubpanel, STARTER_PROMPTS } from './new-session/onboarding-subpanel.tsx';
import { TargetSelectors } from './new-session/target-selectors.tsx';
import { useNativeResume } from './new-session/use-native-resume.ts';
import { useOnboardingTarget } from './new-session/use-onboarding-target.ts';
import { StarterPromptStrip } from './thread-empty-canvas.tsx';

export interface NewSessionDraft {
  readonly nonce: number;
  readonly tab?: 'new' | 'resume' | undefined;
  readonly cwd?: string | undefined;
  readonly workspaceId?: string | undefined;
}

export interface OnboardingProps {
  adapters: readonly AdapterSummary[];
  sessions: readonly Session[];
  workspaces?: readonly Workspace[];
  serverCwd?: string;
  recentFolders?: readonly string[];
  refreshing: boolean;
  /** Set when the installed-harness list failed to load (drives the no-harness error state). */
  loadError?: string | null | undefined;
  onRefresh: () => void;
  /** Optional draft preset applied when navigating to a new conversation from the sidebar or worktree dialog. */
  draft?: NewSessionDraft | undefined;
  /** Optional: jump directly to an existing conversation. */
  onSelectSession?: ((sessionId: string) => void) | undefined;
  /** Called if a new workspace is created inline from the composer. */
  onWorkspaceCreated?: ((workspace: Workspace) => void) | undefined;
  /** Open the new git branch worktree dialog for the chosen workspace. */
  onCreateWorktree?: ((workspace: Workspace) => void) | undefined;
  /** Called with the session the form just created or resumed. */
  onSessionCreated?: ((session: Session) => void) | undefined;
  /** Open Settings → Harnesses from the "nothing installed" empty state. */
  onManageHarnesses?: (() => void) | undefined;
}

/**
 * Unified inline onboarding & new-session composer: top folder/workspace
 * selectors, clean rounded prompt card with assistant/model picker, permission
 * mode & resume/starter pills below, and inline resume/starter subpanels.
 */
export function OnboardingState({
  adapters,
  sessions,
  workspaces = [],
  serverCwd = '',
  recentFolders = [],
  refreshing,
  loadError,
  onRefresh,
  draft,
  onWorkspaceCreated,
  onCreateWorktree,
  onSessionCreated,
  onManageHarnesses,
}: OnboardingProps) {
  const adapterApi = useAdapterApi();
  const attachmentsApi = useAttachmentsApi();
  const sessionApi = useSessionApi();
  const toast = useToast();
  const pending = useOnboardingPendingArtifacts();
  const touchOrCompact = useTouchOrCompact();
  const phone = usePhoneViewport();
  // Wide screens raise the context controls out of the composer as a tab.
  const tabbed = !useCompactViewport();
  const shortLandscape = useMediaQuery('(max-height: 500px) and (orientation: landscape)');
  const promptRef = useRef<HTMLTextAreaElement>(null);
  const titleInputRef = useRef<HTMLInputElement>(null);
  const resetPromptRef = useRef<() => void>(() => {});
  const focusTextareaOnMenuCloseRef = useRef(false);
  const focusTitleOnMenuCloseRef = useRef(false);
  const submitRef = useRef<() => void>(() => {});

  const [title, setTitle] = useState('');
  const [showTitleInput, setShowTitleInput] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitRefusal, setSubmitRefusal] = useState<Refusal | null>(null);
  const [previewCommands, setPreviewCommands] = useState<readonly Command[]>([]);
  const [previewMcp, setPreviewMcp] = useState<readonly McpServerStatus[]>([]);
  const [activeSubpanel, setActiveSubpanel] = useState<'resume' | 'starters' | null>(() =>
    draft?.tab === 'resume' ? 'resume' : null,
  );
  const [compactModeOpen, setCompactModeOpen] = useState(false);
  const [compactEffortOpen, setCompactEffortOpen] = useState(false);
  const [compactMcpOpen, setCompactMcpOpen] = useState(false);

  const handleDraftApplied = useCallback((nextDraft: NewSessionDraft) => {
    setTitle('');
    setShowTitleInput(false);
    resetPromptRef.current();
    setSubmitRefusal(null);
    setActiveSubpanel(nextDraft.tab === 'resume' ? 'resume' : null);
    if (nextDraft.tab !== 'resume') {
      requestAnimationFrame(() => promptRef.current?.focus());
    }
  }, []);

  const target = useOnboardingTarget({
    adapters,
    workspaces,
    serverCwd,
    recentFolders,
    draft,
    onWorkspaceCreated,
    onDraftApplied: handleDraftApplied,
  });

  const previewCwd = target.folderController.cwd.trim();
  useEffect(() => {
    if (!target.adapterId) {
      setPreviewCommands([]);
      setPreviewMcp([]);
      return;
    }
    let cancelled = false;
    const cwdOpt = previewCwd ? { cwd: previewCwd } : {};
    void Promise.all([
      adapterApi.adapterCommands(target.adapterId, cwdOpt).catch(() => [] as Command[]),
      adapterApi.adapterMcpServers(target.adapterId, cwdOpt).catch(() => [] as McpServerStatus[]),
    ]).then(([cmds, mcps]) => {
      if (cancelled) return;
      setPreviewCommands(cmds);
      setPreviewMcp(mcps);
    });
    return () => {
      cancelled = true;
    };
  }, [adapterApi, target.adapterId, previewCwd]);

  const setupRowRef = useRef<HTMLDivElement>(null);
  const setupOverflows = useHorizontalOverflow(
    setupRowRef,
    `${adapters.length}:${target.workspaceController.selectedId}:${previewCwd}:${target.mode}`,
  );

  const slashProvider = useMemo(() => createSlashCommandProvider(previewCommands), [previewCommands]);
  const promptInput = useComposerInputEngine<Command>({
    surfaceRef: promptRef,
    autoGrow: true,
    completion: { provider: slashProvider, hideWhenEmpty: true },
    submit: () => submitRef.current(),
  });
  const prompt = promptInput.text;
  const slashMenu = promptInput.completion;
  resetPromptRef.current = () => promptInput.setText('', 0, { notify: false });

  const matchingSession = sessions.find(
    (candidate) => candidate.cwd === target.folderController.cwd.trim() && !candidate.archived,
  );
  const { gitContext } = useSessionGitContext(matchingSession);
  const branchLabel = formatGitBranchLabel(gitContext);

  const composerCapability = promptInput.capability;

  useProvideScopedCapability(TextBufferCapabilityToken, composerCapability, {
    surface: 'thread',
    targetId: 'onboarding-composer',
  });

  const validateWorkspaceOnly = useCallback(
    () => target.validateAndFocusTarget({ requireCwd: false }),
    [target.validateAndFocusTarget],
  );

  const resume = useNativeResume({
    active: activeSubpanel === 'resume',
    adapterId: target.adapterId,
    adapter: target.adapter,
    cwd: target.folderController.cwd,
    validateWorkspace: validateWorkspaceOnly,
    resolveTargetWorkspaceId: target.resolveTargetWorkspaceId,
    effort: target.chosenEffort,
    onSessionCreated,
    onRefusal: setSubmitRefusal,
  });

  if (adapters.length === 0) {
    return (
      <NoAssistantsEmptyState
        refreshing={refreshing}
        loadError={loadError}
        onRefresh={onRefresh}
        onManageHarnesses={onManageHarnesses}
      />
    );
  }

  const startConversation = async (options?: { readonly blank?: boolean }): Promise<void> => {
    if (submitting || target.adapterId === '') return;
    if (!target.validateAndFocusTarget({ requireCwd: true })) return;

    const targetCwd = target.folderController.cwd.trim();
    const trimmedPrompt = options?.blank ? '' : prompt.trim();
    const trimmedTitle = options?.blank ? '' : title.trim();

    setSubmitting(true);
    setSubmitRefusal(null);
    try {
      const resolvedWsId = await target.resolveTargetWorkspaceId();
      const derivedTitle = sessionTitleFor(trimmedTitle, trimmedPrompt);
      const created = await sessionApi.createSession(
        createSessionPayload(target, { workspaceId: resolvedWsId, cwd: targetCwd, title: derivedTitle }),
      );

      saveLastTarget(created.workspaceId, targetCwd);
      if (trimmedTitle === '' && derivedTitle !== null) {
        rememberSessionTitle(created.id, derivedTitle);
      }
      const opened = await launchFirstTurnWithPending({
        created,
        promptText: trimmedPrompt,
        staged: options?.blank ? [] : pending.stagedItems,
        attachmentsApi,
        onError: (message) => toast.push(message, 'destructive'),
        sendPrompt: (sess, text, extra) => sendFirstPrompt(sessionApi, sess, text, extra),
      });

      promptInput.setText('', 0, { notify: false });
      setTitle('');
      setShowTitleInput(false);
      pending.clearStaged();
      target.resetValidationAndDraftName();
      onSessionCreated?.(opened);
    } catch (caught) {
      setSubmitRefusal(refusalOf(caught));
    } finally {
      setSubmitting(false);
    }
  };

  submitRef.current = () => void startConversation();

  const applyStarterPrompt = (text: string): void => {
    promptInput.focusWithCaret(text, text.length, { forceSelection: true });
    setActiveSubpanel(null);
  };

  const refusal = submitRefusal ?? target.loadRefusal;
  const hasPromptText = prompt.trim() !== '';
  const hasLaunchContent = hasPromptText || pending.hasStaged;
  const hasTitleRow = showTitleInput || title.trim() !== '';
  const pill =
    !hasTitleRow &&
    refusal === null &&
    composerUsesPill({
      touchOrCompact,
      hasContent: hasLaunchContent,
      draftCount: 0,
    });
  const currentModeLabel = target.usesFreeMode
    ? target.freeMode.trim() || 'Harness default'
    : (target.modes.find((choice) => choice.id === target.mode)?.name ?? target.mode) || 'Harness default';
  const currentEffortLabel = effortSelectionLabel(target.chosenEffort, target.effortLevels);
  const compactSetup = buildCompactSetupSummary({ target });
  const { harness, approvalControl } = compactSetup;
  const conversationMenu = (
    <OnboardingConversationMenu
      target={target}
      showTitleInput={showTitleInput}
      submitting={submitting}
      previewCommands={previewCommands}
      previewMcpCount={previewMcp.length}
      currentModeLabel={currentModeLabel}
      currentEffortLabel={currentEffortLabel}
      titleInputRef={titleInputRef}
      promptRef={promptRef}
      focusTitleOnMenuCloseRef={focusTitleOnMenuCloseRef}
      focusTextareaOnMenuCloseRef={focusTextareaOnMenuCloseRef}
      onShowTitleInputChange={setShowTitleInput}
      onOpenModeDialog={() => setCompactModeOpen(true)}
      onOpenEffortDialog={() => setCompactEffortOpen(true)}
      onOpenMcpDialog={() => setCompactMcpOpen(true)}
      onStartBlank={() => void startConversation({ blank: true })}
      onToggleSubpanel={(panel) => setActiveSubpanel((prev) => (prev === panel ? null : panel))}
      onSelectSlashCommands={() => promptInput.focusWithCaret('/', 1)}
    />
  );

  const effortFieldProps = {
    idPrefix: 'new-session',
    effort: target.effort,
    freeEffort: target.freeEffort,
    levels: target.effortLevels,
    onEffortChange: target.setEffort,
    onFreeEffortChange: target.setFreeEffort,
  };
  const assistantModelProps = {
    open: target.assistantPopoverOpen,
    onOpenChange: target.setAssistantPopoverOpen,
    adapters,
    adapterId: target.adapterId,
    onAdapterChange: (next: string) => {
      target.chooseAdapter(next);
      resume.resetPast();
      setSubmitRefusal(null);
    },
    waitingForModels: target.waitingForModels,
    usesFreeModel: target.usesFreeModel,
    model: target.model,
    freeModel: target.freeModel,
    modelQuery: target.modelQuery,
    modelChoices: target.modelChoices,
    onModelChange: target.setModel,
    onFreeModelChange: target.setFreeModel,
    onModelQueryChange: target.setModelQuery,
    mcpServers: previewMcp,
    effort: {
      supportsEffort: target.supportsEffort,
      label: target.chosenEffort === '' ? undefined : currentEffortLabel,
      loading: target.waitingForModels,
      picker: <EffortPickerFields {...effortFieldProps} />,
      pagedPicker: <EffortPickerFields bare {...effortFieldProps} />,
    },
  };

  return (
    <div
      data-thread-container=""
      // Compact: the hero scrolls inside its own region so the composer stays docked.
      className="@container/thread mx-auto w-full max-w-202 px-4 py-6 @[520px]/thread:px-6 @[520px]/thread:py-10 max-compact:flex max-compact:h-full max-compact:min-h-0 max-compact:flex-1 max-compact:flex-col max-compact:py-0 short-landscape:py-0"
    >
      <div className="mb-6 flex w-full min-w-0 flex-col items-center gap-3 overflow-x-clip text-center select-none max-compact:mb-0 max-compact:min-h-0 max-compact:flex-1 max-compact:justify-center-safe max-compact:overflow-y-auto max-compact:pt-6 max-compact:pb-3 short-landscape:mb-1 short-landscape:gap-1.5 short-landscape:py-1.5 [@media(max-height:500px)]:gap-1.5 [@media(max-height:500px)]:pt-2">
        <DirijenMark size={shortLandscape ? 20 : touchOrCompact ? 32 : 36} />
        <h2
          className={cn(
            shortLandscape ? 'type-page-title' : touchOrCompact ? 'type-display-compact' : 'type-hero',
            'text-balance break-words text-foreground max-[359px]:text-ui-settings',
          )}
        >
          What would you like to build?
        </h2>
        <div className="w-full @[520px]/thread:hidden">
          <StarterPromptStrip
            starters={STARTER_PROMPTS}
            onSelect={applyStarterPrompt}
            dataUiPrefix="onboarding-starter"
          />
        </div>
      </div>

      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void startConversation();
        }}
        className="contents"
      >
        {/* Launch deck: one-row context tab over a spacious multi-line 760px composer card. */}
        <div
          className={cn(
            'mx-auto flex w-full max-w-190 shrink-0 flex-col gap-2 max-compact:order-last max-compact:pb-[max(0.5rem,env(safe-area-inset-bottom))]',
            tabbed && '@[520px]/thread:gap-0',
          )}
        >
          {/* Folder requirement is shown inline (FigCraft 03.8), not only inside the folder popover. */}
          {target.folderController.error === null ? null : (
            <p
              data-ui="new-session-folder-required"
              className="mb-1 px-1 text-center type-caption text-destructive"
            >
              Choose an existing working folder before sending.
            </p>
          )}

          <PendingArtifactsBar {...pending.barProps} sessions={sessions} />

          <div
            data-ui="new-session-context-bar"
            className={cn(
              'flex min-w-0 gap-2 @[520px]/thread:flex-row @[520px]/thread:items-center',
              phone ? 'items-stretch' : 'flex-col',
              tabbed
                ? '@[520px]/thread:composer-tab @[520px]/thread:gap-0.5'
                : '@[520px]/thread:justify-between',
            )}
          >
            <div
              ref={setupRowRef}
              className={cn(
                'flex w-full min-w-0 flex-1 flex-nowrap items-center justify-start gap-1.5 overflow-x-auto overscroll-x-contain scrollbar-none @[480px]/thread:w-auto @[480px]/thread:flex-none',
                setupOverflows && 'scroll-fade-r',
              )}
            >
              <TargetSelectors
                workspace={{ ...target.workspaceController, onCreateWorktree }}
                folder={target.folderController}
                branch={branchLabel}
                harness={harness}
                approval={approvalControl}
                bare={tabbed}
              />
              <div className="hidden shrink-0 @[520px]/thread:inline-flex">
                <ModePill
                  open={target.modePopoverOpen}
                  onOpenChange={target.setModePopoverOpen}
                  usesFreeMode={target.usesFreeMode}
                  mode={target.mode}
                  freeMode={target.freeMode}
                  modes={target.modes}
                  onModeChange={target.setMode}
                  onFreeModeChange={target.setFreeMode}
                  bare={tabbed}
                />
              </div>
            </div>
            <ResumeToggle
              shown={resume.canResume}
              phone={phone}
              bare={tabbed}
              onToggle={() => setActiveSubpanel((prev) => (prev === 'resume' ? null : 'resume'))}
            />
          </div>

          <div className="relative max-compact:border-t max-compact:border-border-subtle max-compact:pt-3">
            <div className="pointer-events-none absolute inset-x-0 bottom-full z-(--z-popover) [&>*]:pointer-events-auto">
              {slashMenu.open ? (
                <AutocompletePopover
                  provider={slashProvider}
                  items={slashMenu.items}
                  activeIndex={slashMenu.activeIndex}
                  loading={slashMenu.loading}
                  listboxId="onboarding-slash-listbox"
                  onHoverIndex={slashMenu.setActiveIndex}
                  onSelect={slashMenu.accept}
                />
              ) : null}
            </div>
            <ComposerShell
              ariaLabel="New conversation composer"
              className={cn(
                // Under the tab the edge stays put: the caret alone shows where typing goes.
                tabbed &&
                  '@[520px]/thread:hover:border-control-border @[520px]/thread:focus-within:border-control-border @[520px]/thread:focus-within:ring-0',
              )}
              trayContext={{
                workspaceId: target.workspaceController.selectedId,
                surface: 'onboarding',
                busy: submitting,
              }}
            >
              {hasTitleRow ? (
                <div className="flex items-center gap-2 border-b border-border-subtle py-1 pr-1.5 pl-3.5 @[520px]/thread:pl-4">
                  <Input
                    ref={titleInputRef}
                    id="new-session-title"
                    variant="bare"
                    aria-label="Conversation title"
                    value={title}
                    onChange={(event) => setTitle(event.target.value)}
                    placeholder="Title (optional)"
                    autoComplete="off"
                    className="text-ui-md font-medium"
                  />
                  <IconButton
                    label="Hide title input"
                    size="icon-sm"
                    onClick={() => {
                      setTitle('');
                      setShowTitleInput(false);
                    }}
                    className="size-6 shrink-0 text-muted-foreground touch-or-compact:size-11 hover:text-foreground"
                  >
                    <X size={12} aria-hidden="true" />
                  </IconButton>
                </div>
              ) : null}

              {refusal === null ? null : (
                <div className="border-b border-border-subtle px-3.5 py-2.5 @[520px]/thread:px-4">
                  <RefusalNotice refusal={refusal} />
                </div>
              )}

              {/* Matches regular Composer: single-row pill while empty on desktop, stacked 2-row card once typing or on compact/touch. */}
              <div
                data-ui="composer-body"
                data-layout={pill ? 'pill' : 'expanded'}
                className={pill ? 'flex h-12.5 min-w-0 items-center gap-2 px-2' : 'flex min-w-0 flex-col'}
              >
                {pill ? <div className="flex shrink-0 items-center gap-1">{conversationMenu}</div> : null}

                <div
                  className={cn(
                    'min-w-0 flex-1',
                    pill ? 'px-1 py-0' : 'px-3.5 pt-3 pb-1 touch-or-compact:pt-2.5',
                  )}
                >
                  <Textarea
                    ref={promptRef}
                    variant="bare"
                    value={prompt}
                    onChange={(event) => {
                      promptInput.handleUserChange(
                        event.target.value,
                        event.target.selectionStart ?? event.target.value.length,
                      );
                    }}
                    onSelect={(event) => {
                      promptInput.setCursorPos(event.currentTarget.selectionStart ?? prompt.length);
                    }}
                    onKeyDown={(event) => {
                      if (slashMenu.handleKeyDown(event)) return;
                      if (
                        event.key === 'Tab' &&
                        event.shiftKey &&
                        !target.usesFreeMode &&
                        target.modes.length > 0
                      ) {
                        event.preventDefault();
                        target.cycleMode();
                        return;
                      }
                      if (
                        hasLaunchContent &&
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
                        void startConversation();
                      }
                    }}
                    enterKeyHint={touchOrCompact ? 'enter' : 'send'}
                    placeholder={touchOrCompact ? 'Ask anything…' : 'Describe what you want to build or fix…'}
                    aria-label="First prompt"
                    role="combobox"
                    aria-expanded={slashMenu.open}
                    aria-controls={slashMenu.open ? 'onboarding-slash-listbox' : undefined}
                    aria-autocomplete="list"
                    aria-activedescendant={
                      slashMenu.open ? `onboarding-slash-listbox-opt-${slashMenu.activeIndex}` : undefined
                    }
                    rows={1}
                    className={cn(
                      'max-h-48 text-ui-md touch-or-compact:text-ui-xl short-landscape:max-h-24 [@media(max-height:500px)]:max-h-24',
                      pill ? 'min-h-8 py-1.5' : 'min-h-12',
                    )}
                  />
                </div>

                <div
                  className={cn(
                    'flex shrink-0 flex-nowrap items-center',
                    pill
                      ? 'justify-end gap-2'
                      : 'justify-between gap-1.5 pt-3 pr-2 pb-2 pl-3 touch-or-compact:gap-1.5 touch-or-compact:pt-2 touch-or-compact:pr-3 touch-or-compact:pb-2 @[520px]/thread:gap-2',
                  )}
                >
                  {pill ? null : <div className="flex shrink-0 items-center">{conversationMenu}</div>}

                  <div className="flex min-w-0 flex-nowrap items-center justify-end gap-1.5 @[480px]/thread:gap-2">
                    {pill ? <span aria-hidden="true" className="h-4 w-px shrink-0 bg-border" /> : null}

                    <AssistantModelPopover {...assistantModelProps} />

                    <div className="hidden">
                      <EffortPill
                        open={target.effortPopoverOpen}
                        onOpenChange={target.setEffortPopoverOpen}
                        effort={target.effort}
                        freeEffort={target.freeEffort}
                        levels={target.effortLevels}
                        supportsEffort={target.supportsEffort}
                        onEffortChange={target.setEffort}
                        onFreeEffortChange={target.setFreeEffort}
                      />
                    </div>

                    <IconButton
                      type="submit"
                      variant={hasLaunchContent || touchOrCompact ? 'default' : 'secondary'}
                      size="icon-sm"
                      shape="pill"
                      loading={submitting}
                      disabled={target.adapterId === ''}
                      label={hasLaunchContent ? 'Send and start conversation' : 'Create conversation'}
                      shortcut={hasLaunchContent ? '⏎' : undefined}
                      className="size-8 shrink-0 touch-or-compact:size-11"
                    >
                      <ArrowUp size={15} aria-hidden="true" />
                    </IconButton>
                  </div>
                </div>
              </div>
            </ComposerShell>
          </div>
        </div>
      </form>

      {activeSubpanel === null ? (
        <div className="mx-auto mt-3 hidden w-full max-w-190 @[520px]/thread:block">
          <StarterPromptStrip
            layout="cards"
            starters={STARTER_PROMPTS}
            onSelect={applyStarterPrompt}
            dataUiPrefix="onboarding-starter"
          />
        </div>
      ) : null}

      <div className="empty:hidden max-compact:max-h-1/2 max-compact:shrink-0 max-compact:overflow-y-auto">
        <OnboardingSubpanel
          phone={phone}
          activeSubpanel={activeSubpanel}
          adapter={target.adapter}
          adapterId={target.adapterId}
          canResume={resume.canResume}
          resumeQuery={resume.resumeQuery}
          resumeScope={resume.resumeScope}
          cwd={target.folderController.cwd}
          pastLoading={resume.pastLoading}
          pastError={resume.pastError}
          filteredPast={resume.filteredPast}
          resumingId={resume.resumingId}
          onResumeQueryChange={resume.setResumeQuery}
          onResumeScopeChange={resume.setResumeScope}
          onRetryPast={resume.retryPast}
          onResume={resume.resumeConversation}
          onSelectStarter={applyStarterPrompt}
          onClose={() => setActiveSubpanel(null)}
        />
      </div>

      <OnboardingCompactDialogs
        target={target}
        previewMcp={previewMcp}
        modeDialogOpen={compactModeOpen}
        effortDialogOpen={compactEffortOpen}
        mcpDialogOpen={compactMcpOpen}
        onModeDialogOpenChange={setCompactModeOpen}
        onEffortDialogOpenChange={setCompactEffortOpen}
        onMcpDialogOpenChange={setCompactMcpOpen}
      />
    </div>
  );
}
