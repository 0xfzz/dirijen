import type {
  AdapterInfo,
  AdapterNativeResponse,
  AdapterSummary,
  Model,
  Session,
  Workspace,
} from '@dirijen/web-sdk';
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
  EmptyState,
  IconButton,
  Input,
  Textarea,
  useToast,
} from '@dirijen/web-sdk/ui';
import { deriveTitleFromText } from '@dirijen/web-sdk/ui/format';
import {
  ArrowsClockwise,
  ArrowUp,
  CaretRight,
  ClockCounterClockwise,
  FolderOpen,
  ListBullets,
  PencilSimple,
  Plus,
  Terminal,
  X,
} from '@phosphor-icons/react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAdapterApi, useSessionApi, useSystemApi, useWorkspaceApi } from '../hooks/app-context.tsx';
import { shouldShowFieldError, validateRequiredText } from '../lib/form-validation.ts';
import { rememberSessionTitle } from '../sidebar/session-title.ts';
import { type Refusal, RefusalNotice, refusalOf } from './controls/refusal.tsx';
import { AssistantModelPopover } from './new-session/assistant-model-popover.tsx';
import { readLastTarget, saveLastTarget } from './new-session/last-target.ts';
import { ModePill } from './new-session/mode-pill.tsx';
import { NativeResumeTab } from './new-session/native-resume-tab.tsx';
import { TargetSelectors } from './new-session/target-selectors.tsx';

const STARTER_PROMPTS = [
  {
    id: 'explore',
    title: 'Map this repository',
    hint: 'Architecture, entry points, and test commands',
    prompt:
      'Inspect this repository and summarize its architecture, key modules, and how to build and run tests.',
  },
  {
    id: 'diff',
    title: 'Review local changes',
    hint: 'Check uncommitted diffs for bugs or edge cases',
    prompt:
      'Review the current uncommitted git changes and highlight any bugs, regressions, or missing tests.',
  },
  {
    id: 'tests',
    title: 'Diagnose failing checks',
    hint: 'Run tests or typechecks and trace root causes',
    prompt: 'Run the relevant test and check suite, diagnose any failures, and propose or apply a clean fix.',
  },
  {
    id: 'recent',
    title: 'Catch up on recent commits',
    hint: 'Summarize recent history and open work',
    prompt:
      'Inspect recent git commits and summarize what changed recently along with any pending follow-ups.',
  },
] as const;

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
  const workspaceApi = useWorkspaceApi();
  const adapterApi = useAdapterApi();
  const systemApi = useSystemApi();
  const toast = useToast();
  const touchOrCompact = useTouchOrCompact();
  const promptRef = useRef<HTMLTextAreaElement>(null);

  const initialSaved = useMemo(() => readLastTarget(), []);

  const [adapterId, setAdapterId] = useState(() => adapters[0]?.id ?? '');
  const [adapter, setAdapter] = useState<AdapterInfo | undefined>(undefined);
  const [models, setModels] = useState<Model[] | undefined>(undefined);
  const [modelsLoading, setModelsLoading] = useState(false);

  const [workspaceId, setWorkspaceId] = useState(() => {
    if (draft?.workspaceId && workspaces.some((w) => w.id === draft.workspaceId)) {
      return draft.workspaceId;
    }
    if (initialSaved.workspaceId && workspaces.some((w) => w.id === initialSaved.workspaceId)) {
      return initialSaved.workspaceId;
    }
    return workspaces[0]?.id ?? '';
  });
  const [creatingWorkspace, setCreatingWorkspace] = useState(() => workspaces.length === 0);
  const [newWorkspaceName, setNewWorkspaceName] = useState(() => (workspaces.length === 0 ? 'Default' : ''));

  const [cwd, setCwd] = useState(() => {
    if (draft?.cwd && draft.cwd.trim() !== '') return draft.cwd;
    if (!draft?.workspaceId && initialSaved.cwd && initialSaved.cwd.trim() !== '') {
      return initialSaved.cwd;
    }
    return serverCwd;
  });

  const [prompt, setPrompt] = useState('');
  const [title, setTitle] = useState('');
  const [showTitleInput, setShowTitleInput] = useState(false);
  const [model, setModel] = useState('');
  const [freeModel, setFreeModel] = useState('');
  const [modelQuery, setModelQuery] = useState('');
  const [mode, setMode] = useState('');
  const [freeMode, setFreeMode] = useState('');

  const [folderPopoverOpen, setFolderPopoverOpen] = useState(false);
  const [workspacePopoverOpen, setWorkspacePopoverOpen] = useState(false);
  const [browserOpen, setBrowserOpen] = useState(false);
  const [assistantPopoverOpen, setAssistantPopoverOpen] = useState(false);
  const [modePopoverOpen, setModePopoverOpen] = useState(false);
  const [activeSubpanel, setActiveSubpanel] = useState<'resume' | 'starters' | null>(() =>
    draft?.tab === 'resume' ? 'resume' : null,
  );

  const [resumeScope, setResumeScope] = useState<'all' | 'folder'>('all');
  const [resumeQuery, setResumeQuery] = useState('');
  const [past, setPast] = useState<AdapterNativeResponse | undefined>(undefined);
  const [pastLoading, setPastLoading] = useState(false);
  const [resumingId, setResumingId] = useState<string | null>(null);

  const [submitting, setSubmitting] = useState(false);
  const [workspaceTouched, setWorkspaceTouched] = useState(false);
  const [cwdTouched, setCwdTouched] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const [refusal, setRefusal] = useState<Refusal | null>(null);

  const lastDraftNonceRef = useRef(draft?.nonce ?? 0);

  // Sync adapter default when adapters list finishes loading.
  useEffect(() => {
    if (adapterId === '' && adapters[0] !== undefined) setAdapterId(adapters[0].id);
  }, [adapterId, adapters]);

  // Sync workspace selection when workspaces finish loading or get deleted.
  useEffect(() => {
    if (workspaces.length === 0) {
      setWorkspaceId('');
      setCreatingWorkspace(true);
      setNewWorkspaceName((curr) => (curr === '' ? 'Default' : curr));
      return;
    }

    if (
      creatingWorkspace &&
      !workspaceTouched &&
      (newWorkspaceName === '' || newWorkspaceName === 'Default')
    ) {
      setCreatingWorkspace(false);
      setNewWorkspaceName('');
    }

    if (workspaceId === '' || !workspaces.some((w) => w.id === workspaceId)) {
      const saved = readLastTarget();
      const preferred =
        saved.workspaceId && workspaces.some((w) => w.id === saved.workspaceId)
          ? saved.workspaceId
          : workspaces[0]?.id;
      if (preferred !== undefined) setWorkspaceId(preferred);
    }
  }, [creatingWorkspace, newWorkspaceName, workspaceId, workspaceTouched, workspaces]);

  // Fill working folder from serverCwd if still blank once server info arrives.
  useEffect(() => {
    if (cwd.trim() === '' && serverCwd !== '') setCwd(serverCwd);
  }, [cwd, serverCwd]);

  // Apply explicit incoming draft requests (from sidebar "+ New chat", workspace "+", or worktree creation).
  useEffect(() => {
    if (draft === undefined || draft.nonce === lastDraftNonceRef.current) return;
    lastDraftNonceRef.current = draft.nonce;

    setTitle('');
    setShowTitleInput(false);
    setPrompt('');
    setRefusal(null);
    setAttempted(false);
    setWorkspaceTouched(false);
    setCwdTouched(false);
    setFolderPopoverOpen(false);
    setWorkspacePopoverOpen(false);
    setBrowserOpen(false);
    setAssistantPopoverOpen(false);
    setModePopoverOpen(false);
    setActiveSubpanel(draft.tab === 'resume' ? 'resume' : null);

    if (draft.workspaceId && workspaces.some((w) => w.id === draft.workspaceId)) {
      setWorkspaceId(draft.workspaceId);
      setCreatingWorkspace(false);
    }
    if (draft.cwd !== undefined && draft.cwd.trim() !== '') {
      setCwd(draft.cwd);
    }
    if (draft.tab !== 'resume') {
      requestAnimationFrame(() => promptRef.current?.focus());
    }
  }, [draft, workspaces]);

  // Load adapter capabilities and models for the chosen assistant.
  useEffect(() => {
    if (adapterId === '') {
      setAdapter(undefined);
      setModels(undefined);
      setModelsLoading(false);
      return;
    }

    let live = true;
    setModelsLoading(true);
    void Promise.all([adapterApi.adapter(adapterId), adapterApi.adapterModels(adapterId)])
      .then(([declaration, list]) => {
        if (!live) return;
        setAdapter(declaration);
        setModels(list);
      })
      .catch((error: unknown) => {
        if (!live) return;
        setRefusal(refusalOf(error));
      })
      .finally(() => {
        if (live) setModelsLoading(false);
      });

    return () => {
      live = false;
    };
  }, [adapterApi, adapterId]);

  const canResume = adapter?.session.importable === true;
  useEffect(() => {
    if (activeSubpanel !== 'resume' || adapterId === '' || !canResume) {
      if (!canResume) setPast(undefined);
      return;
    }
    const folder = cwd.trim();
    if (resumeScope === 'folder' && folder === '') {
      setPast([]);
      return;
    }

    let live = true;
    setPastLoading(true);
    void adapterApi
      .adapterNative(adapterId, resumeScope === 'folder' ? { cwd: folder } : {})
      .then((list) => {
        if (live) setPast(list);
      })
      .catch(() => {
        if (live) setPast(undefined);
      })
      .finally(() => {
        if (live) setPastLoading(false);
      });

    return () => {
      live = false;
    };
  }, [activeSubpanel, adapterApi, adapterId, canResume, cwd, resumeScope]);

  const loadDirs = useCallback((path?: string) => systemApi.fsDirs(path), [systemApi]);
  const createDir = useCallback(
    (parent: string, name: string) => systemApi.fsMkdir({ parent, name }),
    [systemApi],
  );

  const folderChoices = useMemo(() => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const candidate of [serverCwd, ...recentFolders]) {
      if (!candidate || candidate.trim() === '' || seen.has(candidate)) continue;
      seen.add(candidate);
      out.push(candidate);
    }
    return out.slice(0, 8);
  }, [recentFolders, serverCwd]);

  const selectedWorkspace = useMemo(
    () => workspaces.find((ws) => ws.id === workspaceId),
    [workspaceId, workspaces],
  );

  const filteredPast = useMemo(() => {
    const list = past ?? [];
    const q = resumeQuery.trim().toLowerCase();
    if (q === '') return list;
    return list.filter(
      (item) =>
        (item.title ?? '').toLowerCase().includes(q) ||
        item.nativeId.toLowerCase().includes(q) ||
        (item.cwd ?? '').toLowerCase().includes(q),
    );
  }, [past, resumeQuery]);

  if (adapters.length === 0) {
    return (
      <div className="mx-auto w-full max-w-lg px-4 py-8">
        <EmptyState
          surface="card"
          icon={<Terminal size={18} aria-hidden="true" />}
          title="No AI assistants detected"
          hint="Install and sign in to a coding assistant (Claude, Codex, Gemini, OpenCode, or Pi), then click Refresh."
          action={
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onRefresh}
              disabled={refreshing}
              className="gap-1.5"
            >
              <ArrowsClockwise size={14} className={refreshing ? 'animate-spin' : ''} aria-hidden="true" />
              <span>{refreshing ? 'Refreshing…' : 'Refresh'}</span>
            </Button>
          }
        />
      </div>
    );
  }

  const modes = adapter?.permissions.modes ?? [];
  const modelChoices = models ?? [];
  const waitingForModels = modelsLoading || (adapterId !== '' && models === undefined);
  const usesFreeModel = modelChoices.length === 0;
  const usesFreeMode = modes.length === 0;

  const chosenModel = usesFreeModel ? freeModel.trim() : model;
  const chosenMode = usesFreeMode ? freeMode.trim() : mode;

  const isCreatingWorkspace = workspaces.length === 0 || creatingWorkspace;
  const rawWorkspaceError = isCreatingWorkspace
    ? validateRequiredText(newWorkspaceName, 'Workspace name')
    : workspaceId === ''
      ? 'Please select a workspace.'
      : null;
  const rawCwdError = validateRequiredText(cwd, 'Working folder');
  const workspaceError = shouldShowFieldError(workspaceTouched, attempted, rawWorkspaceError);
  const folderError = shouldShowFieldError(cwdTouched, attempted, rawCwdError);

  const chooseAdapter = (next: string): void => {
    setAdapterId(next);
    setModel('');
    setFreeModel('');
    setModelQuery('');
    setMode('');
    setFreeMode('');
    setPast(undefined);
    setRefusal(null);
  };

  const cycleMode = (): void => {
    if (usesFreeMode || modes.length === 0) return;
    const cycle = ['', ...modes.map((choice) => choice.id)];
    const currentIndex = cycle.indexOf(mode);
    const next = cycle[(currentIndex + 1) % cycle.length] ?? '';
    setMode(next);
  };

  const resolveTargetWorkspaceId = async (): Promise<string> => {
    if (isCreatingWorkspace) {
      const createdWs = await workspaceApi.createWorkspace({ name: newWorkspaceName.trim() });
      onWorkspaceCreated?.(createdWs);
      return createdWs.id;
    }
    return workspaceId;
  };

  const startConversation = async (): Promise<void> => {
    if (submitting || adapterId === '') return;
    setAttempted(true);

    if (rawWorkspaceError !== null) {
      setWorkspacePopoverOpen(true);
      requestAnimationFrame(() => {
        document.getElementById('new-session-workspace-name')?.focus();
      });
      return;
    }
    if (rawCwdError !== null) {
      setBrowserOpen(false);
      setFolderPopoverOpen(true);
      requestAnimationFrame(() => {
        document.getElementById('new-session-cwd')?.focus();
      });
      return;
    }

    const targetCwd = cwd.trim();
    const trimmedPrompt = prompt.trim();
    const trimmedTitle = title.trim();

    setSubmitting(true);
    setRefusal(null);
    try {
      const resolvedWsId = await resolveTargetWorkspaceId();
      const derivedTitle =
        trimmedTitle !== ''
          ? trimmedTitle
          : trimmedPrompt === ''
            ? null
            : deriveTitleFromText(trimmedPrompt, 72);

      const created = await sessionApi.createSession({
        adapterId,
        cwd: targetCwd,
        workspaceId: resolvedWsId,
        ...(derivedTitle !== null ? { title: derivedTitle } : {}),
        ...(chosenModel !== '' ? { model: chosenModel } : {}),
        ...(chosenMode !== '' ? { permissionMode: chosenMode } : {}),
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
      setNewWorkspaceName('');
      setWorkspaceTouched(false);
      setCwdTouched(false);
      setAttempted(false);
      onSessionCreated?.(created);
      toast.push(trimmedPrompt === '' ? 'Conversation created.' : 'Conversation started.', 'success');
    } catch (caught) {
      setRefusal(refusalOf(caught));
    } finally {
      setSubmitting(false);
    }
  };

  const resumeConversation = (
    nativeId: string,
    nativeCwd: string | undefined,
    nativeTitle: string | undefined,
  ): void => {
    const targetCwd = (nativeCwd && nativeCwd.trim() !== '' ? nativeCwd : cwd).trim();
    if (resumingId !== null || targetCwd === '') return;
    setAttempted(true);
    if (rawWorkspaceError !== null) {
      setWorkspacePopoverOpen(true);
      requestAnimationFrame(() => {
        document.getElementById('new-session-workspace-name')?.focus();
      });
      return;
    }

    setResumingId(nativeId);
    setRefusal(null);
    void resolveTargetWorkspaceId()
      .then((resolvedWsId) =>
        sessionApi.resumeNative({
          adapterId,
          nativeId,
          cwd: targetCwd,
          workspaceId: resolvedWsId,
          ...(nativeTitle ? { title: nativeTitle } : {}),
        }),
      )
      .then((opened) => {
        saveLastTarget(opened.workspaceId, targetCwd);
        onSessionCreated?.(opened);
        toast.push('Conversation resumed.', 'success');
      })
      .catch((error: unknown) => setRefusal(refusalOf(error)))
      .finally(() => setResumingId(null));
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

  const hasPromptText = prompt.trim() !== '';

  return (
    <div className="mx-auto w-full max-w-[var(--chat-content-max-width)] px-3 py-6 @[480px]/thread:px-6 @[480px]/thread:py-10">
      <TargetSelectors
        workspaces={workspaces}
        selectedWorkspaceId={workspaceId}
        selectedWorkspace={selectedWorkspace}
        creatingWorkspace={creatingWorkspace}
        newWorkspaceName={newWorkspaceName}
        workspaceError={workspaceError}
        folderChoices={folderChoices}
        cwd={cwd}
        folderError={folderError}
        serverCwd={serverCwd}
        folderPopoverOpen={folderPopoverOpen}
        workspacePopoverOpen={workspacePopoverOpen}
        browserOpen={browserOpen}
        loadDirs={loadDirs}
        createDir={createDir}
        onFolderPopoverOpenChange={setFolderPopoverOpen}
        onWorkspacePopoverOpenChange={setWorkspacePopoverOpen}
        onBrowserOpenChange={setBrowserOpen}
        onChooseWorkspace={(nextId) => {
          setWorkspaceId(nextId);
          setCreatingWorkspace(false);
        }}
        onToggleCreateWorkspace={(creating) => {
          setCreatingWorkspace(creating);
          if (creating && newWorkspaceName === '') setNewWorkspaceName('');
        }}
        onNewWorkspaceNameChange={setNewWorkspaceName}
        onWorkspaceBlur={() => setWorkspaceTouched(true)}
        onCwdChange={setCwd}
        onCwdBlur={() => setCwdTouched(true)}
        onCreateWorktree={onCreateWorktree}
      />

      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void startConversation();
        }}
        className="overflow-hidden rounded-2xl border border-control-border bg-card shadow-composer transition-[border-color,box-shadow] duration-(--duration-fast) ease-(--ease-standard) hover:border-control-border-hover focus-within:border-ring/70 focus-within:ring-[3px] focus-within:ring-ring/15"
      >
        {showTitleInput || title.trim() !== '' ? (
          <div className="flex items-center gap-2 border-b border-border/50 px-3.5 py-2 @[520px]/thread:px-4">
            <PencilSimple size={13} className="shrink-0 text-muted-foreground" aria-hidden="true" />
            <Input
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
              if (event.key === 'Tab' && event.shiftKey && !usesFreeMode && modes.length > 0) {
                event.preventDefault();
                cycleMode();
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
                    requestAnimationFrame(() => document.getElementById('new-session-title')?.focus());
                  }}
                >
                  <PencilSimple size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                  <span className="text-ui-sm">Set custom title…</span>
                </DropdownMenuItem>
                <DropdownMenuItem
                  onSelect={() => {
                    setBrowserOpen(true);
                    setFolderPopoverOpen(true);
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
              open={assistantPopoverOpen}
              onOpenChange={setAssistantPopoverOpen}
              adapters={adapters}
              adapterId={adapterId}
              onAdapterChange={chooseAdapter}
              waitingForModels={waitingForModels}
              usesFreeModel={usesFreeModel}
              model={model}
              freeModel={freeModel}
              modelQuery={modelQuery}
              modelChoices={modelChoices}
              onModelChange={setModel}
              onFreeModelChange={setFreeModel}
              onModelQueryChange={setModelQuery}
            />

            {hasPromptText ? (
              <Button
                type="submit"
                variant="default"
                size="icon-sm"
                shape="pill"
                disabled={submitting || adapterId === ''}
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
                disabled={submitting || adapterId === ''}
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
          open={modePopoverOpen}
          onOpenChange={setModePopoverOpen}
          usesFreeMode={usesFreeMode}
          mode={mode}
          freeMode={freeMode}
          modes={modes}
          onModeChange={setMode}
          onFreeModeChange={setFreeMode}
        />

        <Button
          type="button"
          variant={activeSubpanel === 'resume' ? 'secondary' : 'outline'}
          size="xs"
          shape="pill"
          aria-expanded={activeSubpanel === 'resume'}
          onClick={() => setActiveSubpanel((prev) => (prev === 'resume' ? null : 'resume'))}
          className="h-7 px-3 text-ui-xs font-medium text-muted-foreground hover:text-foreground"
        >
          <span>Resume existing</span>
        </Button>

        <Button
          type="button"
          variant={activeSubpanel === 'starters' ? 'secondary' : 'outline'}
          size="xs"
          shape="pill"
          aria-expanded={activeSubpanel === 'starters'}
          onClick={() => setActiveSubpanel((prev) => (prev === 'starters' ? null : 'starters'))}
          className="h-7 px-3 text-ui-xs font-medium text-muted-foreground hover:text-foreground"
        >
          <span>Starters</span>
        </Button>
      </div>

      {activeSubpanel === 'resume' ? (
        <section className="mt-3 overflow-hidden rounded-xl border border-border/80 bg-card/80">
          <div className="flex items-center justify-between border-b border-border/60 bg-muted/20 px-3 py-2">
            <h3 className="text-ui-xs font-medium text-foreground">
              Resume past {adapter?.name ?? adapterId} conversation
            </h3>
            <IconButton
              label="Close resume list"
              size="icon-sm"
              onClick={() => setActiveSubpanel(null)}
              className="size-6 text-muted-foreground hover:text-foreground"
            >
              <X size={12} aria-hidden="true" />
            </IconButton>
          </div>
          <div className="space-y-2.5 p-3">
            <NativeResumeTab
              adapter={adapter}
              canResume={canResume}
              resumeQuery={resumeQuery}
              resumeScope={resumeScope}
              cwd={cwd}
              pastLoading={pastLoading}
              filteredPast={filteredPast}
              resumingId={resumingId}
              onResumeQueryChange={setResumeQuery}
              onResumeScopeChange={setResumeScope}
              onResume={resumeConversation}
            />
          </div>
        </section>
      ) : activeSubpanel === 'starters' ? (
        <section className="mt-3 overflow-hidden rounded-xl border border-border/80 bg-card/80">
          <div className="flex items-center justify-between border-b border-border/60 bg-muted/20 px-3 py-2">
            <h3 className="text-ui-xs font-medium text-foreground">Starter prompts</h3>
            <IconButton
              label="Close starter prompts"
              size="icon-sm"
              onClick={() => setActiveSubpanel(null)}
              className="size-6 text-muted-foreground hover:text-foreground"
            >
              <X size={12} aria-hidden="true" />
            </IconButton>
          </div>
          <div className="divide-y divide-border/50">
            {STARTER_PROMPTS.map((item) => (
              <Button
                key={item.id}
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => applyStarterPrompt(item.prompt)}
                className="h-auto w-full justify-between gap-2 rounded-none px-3 py-2 text-left font-normal hover:bg-accent/40"
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-ui-xs font-medium text-foreground">{item.title}</span>
                  <span className="block truncate text-ui-2xs text-muted-foreground">{item.hint}</span>
                </span>
                <CaretRight size={12} className="shrink-0 text-subtle-foreground" aria-hidden="true" />
              </Button>
            ))}
          </div>
        </section>
      ) : null}
    </div>
  );
}
