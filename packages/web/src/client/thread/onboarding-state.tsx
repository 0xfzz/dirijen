import type { AdapterSummary, Command, McpServerStatus, Session, Workspace } from '@dirijen/web-sdk';
import { shouldSubmitPromptOnEnter, TextBufferCapabilityToken } from '@dirijen/web-sdk/client';
import { useTouchOrCompact } from '@dirijen/web-sdk/client/hooks/use-compact-viewport';
import { useProvideScopedCapability } from '@dirijen/web-sdk/client/plugins/react';
import {
  ActionMenuItems,
  Badge,
  Button,
  Dialog,
  DialogBody,
  DialogClose,
  DialogHeader,
  DialogTitle,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuPortal,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  IconButton,
  Input,
  Label,
  OptionListItem,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Textarea,
  useToast,
} from '@dirijen/web-sdk/ui';
import { deriveTitleFromText } from '@dirijen/web-sdk/ui/format';
import {
  ArrowUp,
  ClockCounterClockwise,
  FolderOpen,
  ListBullets,
  PencilSimple,
  PlugsConnected,
  Plus,
  ShieldCheck,
  X,
} from '@phosphor-icons/react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AutocompletePopover } from '../composer/autocomplete-popover.tsx';
import { createSlashCommandProvider } from '../composer/completion-providers.tsx';
import { ComposerShell, useComposerAutoGrow } from '../composer/composer-shell.tsx';
import { useProviderAutocomplete } from '../composer/use-autocomplete.ts';
import { useTextBufferCapability } from '../composer/use-text-buffer-capability.ts';
import { useAdapterApi, useSessionApi } from '../hooks/app-context.tsx';
import { formatGitBranchLabel, useSessionGitContext } from '../hooks/use-git-context.ts';
import { rememberSessionTitle } from '../sidebar/session-title.ts';
import { ContextMeter } from './controls/context-meter.tsx';
import { type Refusal, RefusalNotice, refusalOf } from './controls/refusal.tsx';
import { AssistantModelPopover } from './new-session/assistant-model-popover.tsx';
import { saveLastTarget } from './new-session/last-target.ts';
import { ModePill } from './new-session/mode-pill.tsx';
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
  const toast = useToast();
  const touchOrCompact = useTouchOrCompact();
  const promptRef = useRef<HTMLTextAreaElement>(null);
  const titleInputRef = useRef<HTMLInputElement>(null);
  const promptValueRef = useRef('');
  const focusTextareaOnMenuCloseRef = useRef(false);
  const focusTitleOnMenuCloseRef = useRef(false);
  const submitRef = useRef<() => void>(() => {});

  const [prompt, setPrompt] = useState('');
  const [cursorPos, setCursorPos] = useState(0);
  promptValueRef.current = prompt;
  useComposerAutoGrow(promptRef, prompt);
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
  const [compactMcpOpen, setCompactMcpOpen] = useState(false);

  const handleDraftApplied = useCallback((nextDraft: NewSessionDraft) => {
    setTitle('');
    setShowTitleInput(false);
    setPrompt('');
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
  const focusWithCaret = useCallback((nextText: string, nextCaret: number) => {
    promptValueRef.current = nextText;
    setPrompt(nextText);
    setCursorPos(nextCaret);
    requestAnimationFrame(() => {
      const el = promptRef.current;
      if (el !== null) {
        el.focus();
        el.setSelectionRange(nextCaret, nextCaret);
      }
    });
  }, []);
  const slashMenu = useProviderAutocomplete(slashProvider, {
    text: prompt,
    cursorPos,
    hideWhenEmpty: true,
    onApply: focusWithCaret,
  });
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

  const composerCapability = useTextBufferCapability({
    text: promptValueRef.current,
    element: promptRef.current,
    setText: (next, caret) => {
      promptValueRef.current = next;
      setPrompt(next);
      requestAnimationFrame(() => {
        const el = promptRef.current;
        if (el !== null) {
          el.focus();
          el.setSelectionRange(caret, caret);
        }
      });
    },
    submit: () => submitRef.current(),
  });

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

      setPrompt('');
      setTitle('');
      setShowTitleInput(false);
      target.resetValidationAndDraftName();
      onSessionCreated?.(opened);
      toast.push(trimmedPrompt === '' ? 'Conversation created.' : 'Conversation started.', 'success');
    } catch (caught) {
      setSubmitRefusal(refusalOf(caught));
    } finally {
      setSubmitting(false);
    }
  };

  submitRef.current = () => void startConversation();

  const applyStarterPrompt = (text: string): void => {
    promptValueRef.current = text;
    setPrompt(text);
    setActiveSubpanel(null);
    requestAnimationFrame(() => {
      const el = promptRef.current;
      if (el !== null) {
        el.focus();
        el.setSelectionRange(text.length, text.length);
      }
    });
  };

  const refusal = submitRefusal ?? target.loadRefusal;
  const hasPromptText = prompt.trim() !== '';
  const currentModeLabel = target.usesFreeMode
    ? target.freeMode.trim() || 'Harness default'
    : (target.modes.find((choice) => choice.id === target.mode)?.name ?? target.mode) || 'Harness default';

  return (
    <div
      data-thread-container=""
      className="@container/thread mx-auto w-full max-w-[var(--chat-content-max-width)] px-4 py-6 @[520px]/thread:px-6 @[520px]/thread:py-10"
    >
      <div className="mb-5 text-center select-none">
        <h2 className="text-ui-2xl font-semibold tracking-tight text-foreground">
          What would you like to work on?
        </h2>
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
              <div className="flex items-center gap-2 border-b border-border/50 px-3.5 py-2 @[520px]/thread:px-4">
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
              <div className="border-b border-border/50 px-3.5 py-2.5 @[520px]/thread:px-4">
                <RefusalNotice refusal={refusal} />
              </div>
            )}

            <div className="px-3.5 pt-2.5 pb-1 @[520px]/thread:px-4 @[520px]/thread:pt-3">
              <Textarea
                ref={promptRef}
                variant="bare"
                value={prompt}
                onChange={(event) => {
                  promptValueRef.current = event.target.value;
                  setPrompt(event.target.value);
                  setCursorPos(event.target.selectionStart ?? event.target.value.length);
                }}
                onSelect={(event) => {
                  setCursorPos(event.currentTarget.selectionStart ?? promptValueRef.current.length);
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
              <div className="flex min-w-0 flex-1 flex-nowrap items-center gap-0.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden touch-or-compact:gap-1.5 @[440px]/thread:gap-1">
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      type="button"
                      variant={showTitleInput ? 'secondary' : 'ghost'}
                      size="icon-sm"
                      shape="pill"
                      aria-label="Conversation options"
                      title="Conversation options"
                      className="size-7 shrink-0 text-muted-foreground touch-or-compact:size-9 hover:text-foreground"
                    >
                      <Plus size={14} aria-hidden="true" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuPortal>
                    <DropdownMenuContent
                      side="top"
                      align="start"
                      className="w-56"
                      onCloseAutoFocus={(event) => {
                        if (focusTitleOnMenuCloseRef.current) {
                          focusTitleOnMenuCloseRef.current = false;
                          event.preventDefault();
                          titleInputRef.current?.focus();
                          return;
                        }
                        if (focusTextareaOnMenuCloseRef.current) {
                          focusTextareaOnMenuCloseRef.current = false;
                          event.preventDefault();
                          promptRef.current?.focus();
                        }
                      }}
                    >
                      <DropdownMenuLabel>Conversation setup</DropdownMenuLabel>
                      <DropdownMenuItem
                        data-ui="new-session-title-option"
                        onSelect={() => {
                          focusTitleOnMenuCloseRef.current = true;
                          setShowTitleInput(true);
                          requestAnimationFrame(() => titleInputRef.current?.focus());
                        }}
                      >
                        <PencilSimple
                          size={14}
                          className="shrink-0 text-muted-foreground"
                          aria-hidden="true"
                        />
                        <span>Set custom title…</span>
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        onSelect={() => {
                          target.folderController.onBrowserOpenChange(true);
                          target.folderController.onPopoverOpenChange(true);
                        }}
                      >
                        <FolderOpen size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                        <span>Browse working folder…</span>
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        data-ui="new-session-mode-option"
                        disabled={submitting}
                        onSelect={() => setCompactModeOpen(true)}
                      >
                        <ShieldCheck
                          size={14}
                          className="shrink-0 text-muted-foreground"
                          aria-hidden="true"
                        />
                        <span className="flex-1">Approval mode</span>
                        <span className="max-w-24 truncate font-mono text-ui-2xs text-muted-foreground">
                          {currentModeLabel}
                        </span>
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        data-ui="new-session-mcp-option"
                        onSelect={() => setCompactMcpOpen(true)}
                      >
                        <PlugsConnected
                          size={14}
                          className="shrink-0 text-muted-foreground"
                          aria-hidden="true"
                        />
                        <span className="flex-1">MCP servers</span>
                        <span className="font-mono text-ui-2xs text-muted-foreground">
                          {previewMcp.length}
                        </span>
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        data-ui="new-session-start-blank-option"
                        disabled={submitting || target.adapterId === ''}
                        onSelect={() => void startConversation({ blank: true })}
                      >
                        <Plus size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                        <span className="flex-1">Start blank</span>
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        onSelect={() => setActiveSubpanel((prev) => (prev === 'resume' ? null : 'resume'))}
                      >
                        <ClockCounterClockwise
                          size={14}
                          className="shrink-0 text-muted-foreground"
                          aria-hidden="true"
                        />
                        <span>Resume past conversation…</span>
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        onSelect={() =>
                          setActiveSubpanel((prev) => (prev === 'starters' ? null : 'starters'))
                        }
                      >
                        <ListBullets
                          size={14}
                          className="shrink-0 text-muted-foreground"
                          aria-hidden="true"
                        />
                        <span>Starter prompts…</span>
                      </DropdownMenuItem>
                      {previewCommands.length > 0 ? (
                        <DropdownMenuItem
                          onSelect={() => {
                            focusTextareaOnMenuCloseRef.current = true;
                            focusWithCaret('/', 1);
                          }}
                        >
                          <span
                            className="flex size-[14px] shrink-0 items-center justify-center font-mono text-ui-xs font-semibold text-muted-foreground"
                            aria-hidden="true"
                          >
                            /
                          </span>
                          <span className="flex-1">Slash commands</span>
                          <span className="font-mono text-ui-2xs text-muted-foreground">
                            {previewCommands.length}
                          </span>
                        </DropdownMenuItem>
                      ) : null}
                      <ActionMenuItems location="onboarding.addMenu" scope={{ surface: 'onboarding' }} />
                    </DropdownMenuContent>
                  </DropdownMenuPortal>
                </DropdownMenu>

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
                    <PopoverContent align="end" side="top" className="w-[min(20rem,calc(100vw-16px))] p-3">
                      <div className="space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-ui-xs font-medium text-muted-foreground">Configured MCP</span>
                          <Badge variant="secondary" size="sm" className="font-mono">
                            {previewMcp.length}
                          </Badge>
                        </div>
                        <ul className="max-h-56 divide-y divide-border/60 overflow-y-auto rounded-lg border border-border/80 bg-background/50">
                          {previewMcp.map((srv) => (
                            <li
                              key={srv.name}
                              className="flex items-center justify-between gap-2 px-3 py-1.5"
                            >
                              <span className="truncate font-mono text-ui-xs text-foreground">
                                {srv.name}
                              </span>
                              <Badge variant="secondary" size="sm">
                                {srv.scope ?? srv.transport ?? 'configured'}
                              </Badge>
                            </li>
                          ))}
                        </ul>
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
                    disabled={submitting || target.adapterId === ''}
                    aria-label="Start blank conversation"
                    title="Start a blank conversation"
                    className="hidden h-7 gap-1 px-2.5 text-ui-xs font-medium text-muted-foreground hover:text-foreground touch-or-compact:h-9 @[480px]/thread:inline-flex"
                  >
                    {submitting ? (
                      <span>Starting…</span>
                    ) : (
                      <>
                        <span className="@[420px]/thread:hidden">Blank</span>
                        <span className="hidden @[420px]/thread:inline">Start blank</span>
                      </>
                    )}
                  </Button>
                ) : null}
                <Button
                  type="submit"
                  variant={hasPromptText ? 'default' : 'secondary'}
                  size="icon-sm"
                  shape="pill"
                  disabled={submitting || target.adapterId === ''}
                  aria-label={hasPromptText ? 'Send and start conversation' : 'Create conversation'}
                  title={hasPromptText ? 'Send and start conversation (⏎)' : 'Start a blank conversation'}
                  className="size-8 shrink-0 touch-or-compact:size-9"
                >
                  <ArrowUp size={15} aria-hidden="true" />
                </Button>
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

      <Dialog open={compactModeOpen} onOpenChange={setCompactModeOpen} aria-label="Approval mode">
        <DialogHeader>
          <DialogTitle className="flex-1">Approval mode</DialogTitle>
          <DialogClose label="Close approval mode" onClick={() => setCompactModeOpen(false)} />
        </DialogHeader>
        <DialogBody className="space-y-2.5">
          {target.usesFreeMode ? (
            <div className="space-y-1.5">
              <Label
                htmlFor="new-session-compact-mode-input"
                className="text-ui-xs font-medium text-foreground"
              >
                Mode id
              </Label>
              <div className="flex items-center gap-1.5">
                <Input
                  id="new-session-compact-mode-input"
                  value={target.freeMode}
                  onChange={(event) => target.setFreeMode(event.target.value)}
                  placeholder="Harness default"
                  spellCheck={false}
                  autoComplete="off"
                  className="h-8 text-ui-xs touch-or-compact:text-ui-xl"
                />
                {target.freeMode.trim() !== '' ? (
                  <Button type="button" variant="ghost" size="xs" onClick={() => target.setFreeMode('')}>
                    Reset
                  </Button>
                ) : null}
              </div>
            </div>
          ) : (
            <div className="flex max-h-64 flex-col gap-0.5 overflow-y-auto">
              <OptionListItem
                label="Harness default"
                selected={target.mode === ''}
                onClick={() => {
                  target.setMode('');
                  setCompactModeOpen(false);
                }}
              />
              {target.modes.map((choice) => (
                <OptionListItem
                  key={choice.id}
                  label={choice.name ?? choice.id}
                  description={choice.detail ?? undefined}
                  selected={target.mode === choice.id}
                  onClick={() => {
                    target.setMode(choice.id);
                    setCompactModeOpen(false);
                  }}
                />
              ))}
            </div>
          )}
        </DialogBody>
      </Dialog>

      <Dialog open={compactMcpOpen} onOpenChange={setCompactMcpOpen} aria-label="MCP servers">
        <DialogHeader>
          <DialogTitle className="flex-1">{`MCP servers (${previewMcp.length})`}</DialogTitle>
          <DialogClose label="Close MCP servers" onClick={() => setCompactMcpOpen(false)} />
        </DialogHeader>
        <DialogBody className="space-y-2.5">
          {previewMcp.length === 0 ? (
            <p className="text-ui-xs text-muted-foreground">No MCP servers configured for this harness.</p>
          ) : (
            <ul className="divide-y divide-border/60 overflow-y-auto rounded-lg border border-border/80 bg-background/50">
              {previewMcp.map((srv) => (
                <li key={srv.name} className="flex items-center justify-between gap-2 px-3 py-2">
                  <span className="truncate font-mono text-ui-xs text-foreground">{srv.name}</span>
                  <Badge variant="secondary" size="sm">
                    {srv.scope ?? srv.transport ?? 'configured'}
                  </Badge>
                </li>
              ))}
            </ul>
          )}
        </DialogBody>
      </Dialog>
    </div>
  );
}
