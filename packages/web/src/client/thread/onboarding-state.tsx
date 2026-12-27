import type { AdapterSummary, Command, McpServerStatus, Session, Workspace } from '@dirijen/web-sdk';
import { shouldSubmitPromptOnEnter, TextBufferCapabilityToken } from '@dirijen/web-sdk/client';
import { useTouchOrCompact } from '@dirijen/web-sdk/client/hooks/use-compact-viewport';
import { useProvideScopedCapability } from '@dirijen/web-sdk/client/plugins/react';
import {
  Badge,
  Button,
  IconButton,
  Input,
  ListFrame,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Textarea,
} from '@dirijen/web-sdk/ui';
import { deriveTitleFromText } from '@dirijen/web-sdk/ui/format';
import { ArrowUp, PencilSimple, PlugsConnected, X } from '@phosphor-icons/react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AutocompletePopover } from '../composer/autocomplete-popover.tsx';
import { createSlashCommandProvider } from '../composer/completion-providers.tsx';
import { ComposerShell } from '../composer/composer-shell.tsx';
import { useComposerInputEngine } from '../composer/use-composer-input-engine.ts';
import { useAdapterApi, useSessionApi } from '../hooks/app-context.tsx';
import { formatGitBranchLabel, useSessionGitContext } from '../hooks/use-git-context.ts';
import { rememberSessionTitle } from '../sidebar/session-title.ts';
import { ContextMeter } from './controls/context-meter.tsx';
import { type Refusal, RefusalNotice, refusalOf } from './controls/refusal.tsx';
import { AssistantModelPopover } from './new-session/assistant-model-popover.tsx';
import { EffortPill, effortSelectionLabel } from './new-session/effort-pill.tsx';
import { saveLastTarget } from './new-session/last-target.ts';
import { ModePill } from './new-session/mode-pill.tsx';
import {
  OnboardingCompactDialogs,
  OnboardingConversationMenu,
} from './new-session/onboarding-composer-menus.tsx';
import { NoAssistantsEmptyState, OnboardingSubpanel } from './new-session/onboarding-subpanel.tsx';
import { TargetSelectors } from './new-session/target-selectors.tsx';
import { useNativeResume } from './new-session/use-native-resume.ts';
import { useOnboardingTarget } from './new-session/use-onboarding-target.ts';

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
  onRefresh,
  draft,
  onWorkspaceCreated,
  onCreateWorktree,
  onSessionCreated,
  onManageHarnesses,
}: OnboardingProps) {
  const adapterApi = useAdapterApi();
  const sessionApi = useSessionApi();
  const touchOrCompact = useTouchOrCompact();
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
  const selectedModelWindow = useMemo(() => {
    const id = target.chosenModel;
    const match = id
      ? target.modelChoices.find((m) => m.id === id)
      : (target.modelChoices.find((m) => m.default) ?? target.modelChoices[0]);
    return match?.contextWindow;
  }, [target.chosenModel, target.modelChoices]);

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
      const derivedTitle =
        trimmedTitle !== ''
          ? trimmedTitle
          : trimmedPrompt === ''
            ? null
            : deriveTitleFromText(trimmedPrompt, 72);

      const created = await sessionApi.createSession({
        adapterId: target.adapterId,
        cwd: targetCwd,
        workspaceId: resolvedWsId,
        ...(derivedTitle !== null ? { title: derivedTitle } : {}),
        ...(target.chosenModel !== '' ? { model: target.chosenModel } : {}),
        ...(target.chosenMode !== '' ? { permissionMode: target.chosenMode } : {}),
        ...(target.chosenEffort !== '' ? { effort: target.chosenEffort } : {}),
      });

      saveLastTarget(created.workspaceId, targetCwd);
      if (trimmedTitle === '' && derivedTitle !== null) {
        rememberSessionTitle(created.id, derivedTitle);
      }
      // Prompt BEFORE handing the session over, then hand over a FRESH
      // snapshot: `created` predates the prompt, so its `idle` state would
      // overwrite the live `working` patch and the first turn would never
      // show as running until a full page refresh.
      let opened = created;
      if (trimmedPrompt !== '') {
        const accepted = await sessionApi.prompt(created.id, { text: trimmedPrompt });
        const fresh = await sessionApi.session(created.id).catch(() => undefined);
        opened = fresh ?? { ...created, state: accepted.state };
      }

      promptInput.setText('', 0, { notify: false });
      setTitle('');
      setShowTitleInput(false);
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
  const currentModeLabel = target.usesFreeMode
    ? target.freeMode.trim() || 'Harness default'
    : (target.modes.find((choice) => choice.id === target.mode)?.name ?? target.mode) || 'Harness default';
  const currentEffortLabel = effortSelectionLabel(target.chosenEffort, target.effortLevels);

  return (
    <div
      data-thread-container=""
      className="@container/thread mx-auto w-full max-w-(--chat-content-max-width) px-4 py-6 @[520px]/thread:px-6 @[520px]/thread:py-10"
    >
      <div className="mb-5 text-center select-none">
        <h2 className="text-balance type-hero text-foreground">What would you like to work on?</h2>
        <p className="mt-1 text-ui-sm text-muted-foreground">
          Pick a workspace and ask anything, or resume an existing thread.
        </p>
      </div>

      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void startConversation();
        }}
        className="contents"
      >
        <div className="relative">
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
            tray={
              <TargetSelectors
                workspace={{ ...target.workspaceController, onCreateWorktree }}
                folder={target.folderController}
                branch={branchLabel}
              />
            }
            trayContext={{
              workspaceId: target.workspaceController.selectedId,
              surface: 'onboarding',
              busy: submitting,
            }}
          >
            {showTitleInput || title.trim() !== '' ? (
              <div className="flex items-center gap-2 border-b border-border-subtle px-3.5 py-2 @[520px]/thread:px-4">
                <PencilSimple size={13} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                <Input
                  ref={titleInputRef}
                  id="new-session-title"
                  aria-label="Conversation title"
                  value={title}
                  onChange={(event) => setTitle(event.target.value)}
                  placeholder="Custom conversation title (optional)"
                  autoComplete="off"
                  className="h-7 min-w-0 flex-1 border-0 bg-transparent px-0 text-ui-sm shadow-none focus-visible:ring-0 touch-or-compact:text-ui-xl"
                />
                <IconButton
                  label="Hide title input"
                  size="icon-sm"
                  onClick={() => {
                    setTitle('');
                    setShowTitleInput(false);
                  }}
                  className="size-6 shrink-0 text-muted-foreground touch-or-compact:size-9 hover:text-foreground"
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

            <div className="px-3.5 pt-2.5 pb-1 @[520px]/thread:px-4 @[520px]/thread:pt-3">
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
                    hasPromptText &&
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
                placeholder="Ask, plan, or describe a task… (leave blank for an empty chat)"
                aria-label="First prompt"
                role="combobox"
                aria-expanded={slashMenu.open}
                aria-controls={slashMenu.open ? 'onboarding-slash-listbox' : undefined}
                aria-autocomplete="list"
                aria-activedescendant={
                  slashMenu.open ? `onboarding-slash-listbox-opt-${slashMenu.activeIndex}` : undefined
                }
                rows={1}
                className="min-h-14 max-h-48 text-ui-md touch-or-compact:text-ui-xl short-landscape:max-h-24 @[540px]/thread:min-h-16"
              />
            </div>

            <div className="flex flex-nowrap items-center justify-between gap-1.5 px-2 pt-1 pb-2 @[520px]/thread:gap-2 @[520px]/thread:px-2.5">
              <div className="flex min-w-0 flex-1 flex-nowrap items-center gap-0.5 overflow-x-auto scrollbar-none [&::-webkit-scrollbar]:hidden touch-or-compact:gap-1.5 @[440px]/thread:gap-1">
                <OnboardingConversationMenu
                  target={target}
                  showTitleInput={showTitleInput}
                  submitting={submitting}
                  previewCommands={previewCommands}
                  previewMcpCount={previewMcp.length}
                  currentModeLabel={currentModeLabel}
                  currentEffortLabel={currentEffortLabel}
                  supportsEffort={target.supportsEffort}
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

                <AssistantModelPopover
                  open={target.assistantPopoverOpen}
                  onOpenChange={target.setAssistantPopoverOpen}
                  adapters={adapters}
                  adapterId={target.adapterId}
                  onAdapterChange={(next) => {
                    target.chooseAdapter(next);
                    resume.resetPast();
                    setSubmitRefusal(null);
                  }}
                  waitingForModels={target.waitingForModels}
                  usesFreeModel={target.usesFreeModel}
                  model={target.model}
                  freeModel={target.freeModel}
                  modelQuery={target.modelQuery}
                  modelChoices={target.modelChoices}
                  onModelChange={target.setModel}
                  onFreeModelChange={target.setFreeModel}
                  onModelQueryChange={target.setModelQuery}
                  mcpServers={previewMcp}
                />

                <ModePill
                  open={target.modePopoverOpen}
                  onOpenChange={target.setModePopoverOpen}
                  usesFreeMode={target.usesFreeMode}
                  mode={target.mode}
                  freeMode={target.freeMode}
                  modes={target.modes}
                  onModeChange={target.setMode}
                  onFreeModeChange={target.setFreeMode}
                />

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

              <div className="flex shrink-0 items-center gap-1.5">
                {previewMcp.length > 0 ? (
                  <Popover>
                    <PopoverTrigger
                      variant="ghost"
                      size="xs"
                      shape="pill"
                      aria-label={`MCP servers (${previewMcp.length})`}
                      title="Preview configured MCP servers"
                      className="hidden gap-1 px-1.5 text-ui-xs text-muted-foreground hover:text-foreground @[480px]/thread:inline-flex"
                    >
                      <PlugsConnected size={13} aria-hidden="true" />
                      <span className="hidden @[480px]/thread:inline">MCP</span>
                      <Badge variant="secondary" size="xs" mono className="tabular-nums">
                        {previewMcp.length}
                      </Badge>
                    </PopoverTrigger>
                    <PopoverContent align="end" side="top" className="w-80 popover-max-w-sm p-3">
                      <div className="space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-ui-xs font-medium text-muted-foreground">Configured MCP</span>
                          <Badge variant="secondary" size="sm" mono>
                            {previewMcp.length}
                          </Badge>
                        </div>
                        <ListFrame as="ul" maxHeight="sm" className="bg-background/50">
                          {previewMcp.map((srv) => (
                            <li
                              key={srv.name}
                              className="flex items-center justify-between gap-2 px-3 py-1.5"
                            >
                              <span className="truncate type-identifier text-foreground">{srv.name}</span>
                              <Badge variant="secondary" size="sm">
                                {srv.scope ?? srv.transport ?? 'configured'}
                              </Badge>
                            </li>
                          ))}
                        </ListFrame>
                      </div>
                    </PopoverContent>
                  </Popover>
                ) : null}
                <div className="hidden @[480px]/thread:flex">
                  <ContextMeter
                    {...(selectedModelWindow ? { usage: { contextWindow: selectedModelWindow } } : {})}
                    messages={[]}
                    busy={false}
                    compact
                  />
                </div>
                {!hasPromptText ? (
                  <Button
                    type="submit"
                    variant="outline"
                    size="xs"
                    shape="pill"
                    loading={submitting}
                    disabled={target.adapterId === ''}
                    aria-label="Start blank conversation"
                    title="Start a blank conversation"
                    className="hidden h-7 gap-1 px-2.5 text-ui-xs font-medium text-muted-foreground hover:text-foreground touch-or-compact:h-9 @[480px]/thread:inline-flex"
                  >
                    <span className="@[420px]/thread:hidden">Blank</span>
                    <span className="hidden @[420px]/thread:inline">Start blank</span>
                  </Button>
                ) : null}
                <IconButton
                  type="submit"
                  variant={hasPromptText ? 'default' : 'secondary'}
                  size="icon-sm"
                  shape="pill"
                  loading={submitting}
                  disabled={target.adapterId === ''}
                  label={hasPromptText ? 'Send and start conversation' : 'Create conversation'}
                  shortcut={hasPromptText ? '⏎' : undefined}
                  className="size-8 shrink-0 touch-or-compact:size-9"
                >
                  <ArrowUp size={15} aria-hidden="true" />
                </IconButton>
              </div>
            </div>
          </ComposerShell>
        </div>
      </form>

      <OnboardingSubpanel
        activeSubpanel={activeSubpanel}
        adapter={target.adapter}
        adapterId={target.adapterId}
        canResume={resume.canResume}
        resumeQuery={resume.resumeQuery}
        resumeScope={resume.resumeScope}
        cwd={target.folderController.cwd}
        pastLoading={resume.pastLoading}
        filteredPast={resume.filteredPast}
        resumingId={resume.resumingId}
        onResumeQueryChange={resume.setResumeQuery}
        onResumeScopeChange={resume.setResumeScope}
        onResume={resume.resumeConversation}
        onSelectStarter={applyStarterPrompt}
        onClose={() => setActiveSubpanel(null)}
      />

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
