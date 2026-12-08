import type { AdapterSummary, Session, Workspace } from '@dirijen/web-sdk';
import { shouldSubmitPromptOnEnter } from '@dirijen/web-sdk/client';
import { useTouchOrCompact } from '@dirijen/web-sdk/client/hooks/use-compact-viewport';
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  IconButton,
  Input,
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
  Plus,
  X,
} from '@phosphor-icons/react';
import { useCallback, useRef, useState } from 'react';
import { useSessionApi } from '../hooks/app-context.tsx';
import { rememberSessionTitle } from '../sidebar/session-title.ts';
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
}

/**
 * Unified inline onboarding & new-session composer: top folder/workspace
 * selectors, clean rounded prompt card with assistant/model picker, permission
 * mode & resume/starter pills below, and inline resume/starter subpanels.
 */
export function OnboardingState({
  adapters,
  workspaces = [],
  serverCwd = '',
  recentFolders = [],
  refreshing,
  onRefresh,
  draft,
  onWorkspaceCreated,
  onCreateWorktree,
  onSessionCreated,
}: OnboardingProps) {
  const sessionApi = useSessionApi();
  const toast = useToast();
  const touchOrCompact = useTouchOrCompact();
  const promptRef = useRef<HTMLTextAreaElement>(null);
  const titleInputRef = useRef<HTMLInputElement>(null);

  const [prompt, setPrompt] = useState('');
  const [title, setTitle] = useState('');
  const [showTitleInput, setShowTitleInput] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitRefusal, setSubmitRefusal] = useState<Refusal | null>(null);
  const [activeSubpanel, setActiveSubpanel] = useState<'resume' | 'starters' | null>(() =>
    draft?.tab === 'resume' ? 'resume' : null,
  );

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
    return <NoAssistantsEmptyState refreshing={refreshing} onRefresh={onRefresh} />;
  }

  const startConversation = async (): Promise<void> => {
    if (submitting || target.adapterId === '') return;
    if (!target.validateAndFocusTarget({ requireCwd: true })) return;

    const targetCwd = target.folderController.cwd.trim();
    const trimmedPrompt = prompt.trim();
    const trimmedTitle = title.trim();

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
      if (trimmedPrompt !== '') {
        await sessionApi.prompt(created.id, { text: trimmedPrompt });
      }

      setPrompt('');
      setTitle('');
      setShowTitleInput(false);
      target.resetValidationAndDraftName();
      onSessionCreated?.(created);
      toast.push(trimmedPrompt === '' ? 'Conversation created.' : 'Conversation started.', 'success');
    } catch (caught) {
      setSubmitRefusal(refusalOf(caught));
    } finally {
      setSubmitting(false);
    }
  };

  const applyStarterPrompt = (text: string): void => {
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

  return (
    <div className="mx-auto w-full max-w-[var(--chat-content-max-width)] px-3 py-6 @[480px]/thread:px-6 @[480px]/thread:py-10">
      <TargetSelectors
        workspace={{ ...target.workspaceController, onCreateWorktree }}
        folder={target.folderController}
      />

      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void startConversation();
        }}
        className="overflow-hidden rounded-2xl border border-control-border bg-card shadow-elev-2 transition-[border-color,box-shadow] duration-(--duration-fast) ease-(--ease-standard) hover:border-control-border-hover focus-within:border-ring/70 focus-within:ring-[3px] focus-within:ring-ring/15"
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
              className="h-7 min-w-0 flex-1 border-0 bg-transparent px-0 text-ui-sm shadow-none focus-visible:ring-0 touch-or-compact:text-base"
            />
            <IconButton
              label="Hide title input"
              size="icon-sm"
              onClick={() => {
                setTitle('');
                setShowTitleInput(false);
              }}
              className="size-6 shrink-0 text-muted-foreground hover:text-foreground"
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

        <div className="px-3.5 pt-3 pb-1.5 @[520px]/thread:px-4 @[520px]/thread:pt-3.5">
          <Textarea
            ref={promptRef}
            variant="bare"
            value={prompt}
            onChange={(event) => setPrompt(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Tab' && event.shiftKey && !target.usesFreeMode && target.modes.length > 0) {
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
            rows={3}
            className="min-h-20 max-h-56 text-ui-lg touch-or-compact:text-base @[540px]/thread:min-h-24"
          />
        </div>

        <div className="flex flex-nowrap items-center justify-between gap-2 px-2.5 pt-1 pb-2.5 @[520px]/thread:px-3">
          <div className="flex min-w-0 items-center gap-1">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant={showTitleInput ? 'secondary' : 'ghost'}
                  size="icon-sm"
                  shape="pill"
                  aria-label="Conversation options"
                  title="Conversation options"
                  className="text-muted-foreground hover:text-foreground"
                >
                  <Plus size={14} weight="bold" aria-hidden="true" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent side="top" align="start" className="w-56">
                <DropdownMenuLabel>Conversation setup</DropdownMenuLabel>
                <DropdownMenuItem
                  data-ui="new-session-title-option"
                  onSelect={() => {
                    setShowTitleInput(true);
                    requestAnimationFrame(() => titleInputRef.current?.focus());
                  }}
                >
                  <PencilSimple size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                  <span className="text-ui-sm">Set custom title…</span>
                </DropdownMenuItem>
                <DropdownMenuItem
                  onSelect={() => {
                    target.folderController.onBrowserOpenChange(true);
                    target.folderController.onPopoverOpenChange(true);
                  }}
                >
                  <FolderOpen size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                  <span className="text-ui-sm">Browse working folder…</span>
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
                  <span className="text-ui-sm">Resume past conversation…</span>
                </DropdownMenuItem>
                <DropdownMenuItem
                  onSelect={() => setActiveSubpanel((prev) => (prev === 'starters' ? null : 'starters'))}
                >
                  <ListBullets size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                  <span className="text-ui-sm">Starter prompts…</span>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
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
            />

            {hasPromptText ? (
              <Button
                type="submit"
                variant="default"
                size="icon-sm"
                shape="pill"
                disabled={submitting || target.adapterId === ''}
                aria-label="Send and start conversation"
                title="Send and start conversation (⏎)"
              >
                <ArrowUp size={14} weight="bold" aria-hidden="true" />
              </Button>
            ) : (
              <Button
                type="submit"
                variant="secondary"
                size="xs"
                shape="pill"
                disabled={submitting || target.adapterId === ''}
                aria-label="Create conversation"
                title="Start a blank conversation"
                className="h-7 gap-1 px-2.5 font-medium"
              >
                <Plus size={12} weight="bold" aria-hidden="true" />
                <span>{submitting ? 'Starting…' : 'Start blank'}</span>
              </Button>
            )}
          </div>
        </div>
      </form>

      <div className="mt-2.5 flex flex-wrap items-center gap-1.5 px-0.5">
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
    </div>
  );
}
