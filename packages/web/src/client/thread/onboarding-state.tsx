import {
  ArrowsClockwise,
  ArrowUp,
  CaretRight,
  Check,
  ClockCounterClockwise,
  FolderPlus,
  FolderSimple,
  Plus,
  SlidersHorizontal,
  Terminal,
  X,
} from '@phosphor-icons/react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ChoiceChipGroup } from '@/components/choice-chips.tsx';
import { EmptyState } from '@/components/empty-state.tsx';
import { IconButton } from '@/components/icon-button.tsx';
import { StatusDot, sessionTone } from '@/components/status-badge.tsx';
import { useToast } from '@/components/toast-provider.tsx';
import { Button } from '@/components/ui/button.tsx';
import { Input } from '@/components/ui/input.tsx';
import { Select, SelectItem } from '@/components/ui/select.tsx';
import { Textarea } from '@/components/ui/textarea.tsx';
import { cn } from '@/lib/utils.ts';
import type { AdapterSummary, Session, Workspace } from '../../shared/api.ts';
import { useSessionApi, useWorkspaceApi } from '../hooks/app-context.tsx';
import { useTouchOrCompact } from '../hooks/use-compact-viewport.ts';
import { deriveTitleFromText, folderName, formatRelativeTime, shortPath } from '../lib/format.ts';
import { shouldSubmitPromptOnEnter } from '../lib/responsive.ts';
import { type Refusal, RefusalNotice, refusalOf } from './controls/refusal.tsx';
import { NewSessionDialog } from './new-session-dialog.tsx';
import { rememberSessionTitle, sessionListTitle } from './session-title.ts';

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

export interface OnboardingProps {
  adapters: readonly AdapterSummary[];
  sessions: readonly Session[];
  workspaces?: readonly Workspace[];
  serverCwd?: string;
  recentFolders?: readonly string[];
  refreshing: boolean;
  onRefresh: () => void;
  /** Optional override: let the caller drive the new-conversation form. */
  onCreate?: (() => void) | undefined;
  /** Optional override: let the caller open the resume tab. */
  onResume?: (() => void) | undefined;
  /** Optional: jump directly to an existing conversation from the workbench. */
  onSelectSession?: ((sessionId: string) => void) | undefined;
  /** Called if a new workspace is created inline from the onboarding form. */
  onWorkspaceCreated?: ((workspace: Workspace) => void) | undefined;
  /** Called with the session the form just created or imported. */
  onSessionCreated?: ((session: Session) => void) | undefined;
}

/**
 * First-run and no-selection workbench: full-width composer with harness,
 * workspace, & folder selectors plus quick folder, recent session, and starter shortcuts.
 */
export function OnboardingState({
  adapters,
  sessions,
  workspaces = [],
  serverCwd = '',
  recentFolders = [],
  refreshing,
  onRefresh,
  onCreate,
  onResume,
  onSelectSession,
  onWorkspaceCreated,
  onSessionCreated,
}: OnboardingProps) {
  const client = useSessionApi();
  const workspaceClient = useWorkspaceApi();
  const toast = useToast();
  const touchOrCompact = useTouchOrCompact();
  const promptRef = useRef<HTMLTextAreaElement>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [dialogTab, setDialogTab] = useState<'new' | 'resume'>('new');

  const [adapterId, setAdapterId] = useState(() => adapters[0]?.id ?? '');
  const [workspaceId, setWorkspaceId] = useState(() => workspaces[0]?.id ?? '');
  const [creatingWorkspace, setCreatingWorkspace] = useState(() => workspaces.length === 0);
  const [newWorkspaceName, setNewWorkspaceName] = useState('');
  const [cwd, setCwd] = useState(serverCwd);
  const [prompt, setPrompt] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [refusal, setRefusal] = useState<Refusal | null>(null);

  useEffect(() => {
    if (adapterId === '' && adapters[0] !== undefined) setAdapterId(adapters[0].id);
  }, [adapterId, adapters]);

  useEffect(() => {
    if (workspaces.length === 0) {
      setWorkspaceId('');
      setCreatingWorkspace(true);
      setNewWorkspaceName((curr) => (curr === '' ? 'Default' : curr));
    } else if (workspaceId === '' || !workspaces.some((w) => w.id === workspaceId)) {
      const firstId = workspaces[0]?.id;
      if (firstId !== undefined) setWorkspaceId(firstId);
    }
  }, [workspaceId, workspaces]);

  useEffect(() => {
    if (cwd.trim() === '' && serverCwd !== '') setCwd(serverCwd);
  }, [cwd, serverCwd]);

  const folderChoices = useMemo(() => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const candidate of [serverCwd, ...recentFolders]) {
      if (!candidate || candidate.trim() === '' || seen.has(candidate)) continue;
      seen.add(candidate);
      out.push(candidate);
    }
    return out.slice(0, 6);
  }, [recentFolders, serverCwd]);

  const recentSessions = useMemo(
    () =>
      [...sessions].sort((a, b) => (b.updatedAt ?? b.createdAt) - (a.updatedAt ?? a.createdAt)).slice(0, 4),
    [sessions],
  );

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

  const hasWorkspaceTarget =
    workspaces.length === 0 || creatingWorkspace ? newWorkspaceName.trim() !== '' : workspaceId !== '';

  const startQuick = async (): Promise<void> => {
    const targetCwd = cwd.trim();
    const trimmedPrompt = prompt.trim();
    if (adapterId === '' || targetCwd === '' || !hasWorkspaceTarget || submitting) return;

    setSubmitting(true);
    setRefusal(null);
    try {
      let resolvedWsId = workspaceId;
      if (workspaces.length === 0 || creatingWorkspace) {
        const createdWs = await workspaceClient.createWorkspace({ name: newWorkspaceName.trim() });
        onWorkspaceCreated?.(createdWs);
        resolvedWsId = createdWs.id;
      }
      const derived = trimmedPrompt === '' ? null : deriveTitleFromText(trimmedPrompt, 72);
      const created = await client.createSession({
        adapterId,
        cwd: targetCwd,
        workspaceId: resolvedWsId,
        ...(derived !== null ? { title: derived } : {}),
      });
      if (derived !== null) rememberSessionTitle(created.id, derived);
      if (trimmedPrompt !== '') {
        await client.prompt(created.id, { text: trimmedPrompt });
      }
      setPrompt('');
      setNewWorkspaceName('');
      onSessionCreated?.(created);
      toast.push('Conversation started.', 'success');
    } catch (caught) {
      setRefusal(refusalOf(caught));
    } finally {
      setSubmitting(false);
    }
  };

  const openModal = (tab: 'new' | 'resume'): void => {
    if (tab === 'new' && onCreate !== undefined) {
      onCreate();
      return;
    }
    if (tab === 'resume' && onResume !== undefined) {
      onResume();
      return;
    }
    setDialogTab(tab);
    setDialogOpen(true);
  };

  const applyStarterPrompt = (text: string): void => {
    setPrompt(text);
    requestAnimationFrame(() => {
      const el = promptRef.current;
      if (el !== null) {
        el.focus();
        el.setSelectionRange(text.length, text.length);
      }
    });
  };

  const activeFolderLabel = cwd.trim() === '' ? 'No folder selected' : folderName(cwd.trim());
  const showRecentSessions = recentSessions.length > 0 && onSelectSession !== undefined;
  const showFoldersSection = folderChoices.length > 0;

  return (
    <>
      <div className="mx-auto w-full max-w-[var(--chat-content-max-width)] px-3 py-5 @[480px]/thread:px-6 @[480px]/thread:py-8">
        <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-ui-2xl font-semibold tracking-tight text-foreground">
              {sessions.length === 0 ? 'Welcome to Dirijen' : 'New conversation'}
            </h2>
            <p className="mt-0.5 text-ui-sm text-muted-foreground">
              Pick an assistant and working folder, or reopen a recent workspace thread.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={() => openModal('resume')}
              className="gap-1.5"
            >
              <ClockCounterClockwise size={13} aria-hidden="true" />
              <span>Resume…</span>
            </Button>
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={() => openModal('new')}
              className="gap-1.5"
            >
              <SlidersHorizontal size={13} aria-hidden="true" />
              <span>Model &amp; options…</span>
            </Button>
          </div>
        </div>

        <div className="overflow-hidden rounded-2xl border border-border bg-card shadow-composer">
          <div className="space-y-2.5 border-b border-border/60 bg-muted/25 px-3.5 py-2.5 @[480px]/thread:px-4">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
              <span className="text-ui-xs font-medium text-muted-foreground @[480px]/thread:w-16">
                Assistant
              </span>
              <ChoiceChipGroup
                aria-label="Select harness"
                selectedId={adapterId}
                onSelect={setAdapterId}
                showCheckWhenSelected
                density="compact"
                className="min-w-0 flex-1"
                items={adapters.map((adapter) => ({
                  id: adapter.id,
                  label: adapter.name,
                  badge: adapter.tier === 'T0' ? undefined : adapter.tier,
                }))}
              />
            </div>

            <div className="flex flex-col gap-2 @[480px]/thread:flex-row @[480px]/thread:items-center @[480px]/thread:gap-3">
              <span className="text-ui-xs font-medium text-muted-foreground @[480px]/thread:w-16 @[480px]/thread:shrink-0">
                Workspace
              </span>
              {workspaces.length === 0 || creatingWorkspace ? (
                <div className="flex min-w-0 flex-1 items-center gap-2">
                  <Input
                    value={newWorkspaceName}
                    onChange={(event) => setNewWorkspaceName(event.target.value)}
                    placeholder="Workspace name (e.g. Work, Personal)"
                    aria-label="New workspace name"
                    autoComplete="off"
                    className="h-7.5 min-w-0 flex-1 compact:text-ui-xs touch-or-compact:h-8 touch-or-compact:text-base"
                  />
                  {workspaces.length > 0 ? (
                    <IconButton
                      label="Choose existing workspace"
                      variant="outline"
                      size="icon-sm"
                      onClick={() => setCreatingWorkspace(false)}
                      className="size-7.5 shrink-0 touch-or-compact:size-8"
                    >
                      <X size={13} aria-hidden="true" />
                    </IconButton>
                  ) : null}
                </div>
              ) : (
                <div className="flex min-w-0 flex-1 items-center gap-2">
                  <div className="min-w-0 flex-1">
                    <Select
                      aria-label="Workspace"
                      value={workspaceId}
                      onValueChange={setWorkspaceId}
                      className="h-7.5 min-h-7.5 py-0.5 text-ui-xs touch-or-compact:h-8 touch-or-compact:min-h-8"
                    >
                      {workspaces.map((ws) => (
                        <SelectItem key={ws.id} value={ws.id}>
                          {ws.name}
                        </SelectItem>
                      ))}
                    </Select>
                  </div>
                  <IconButton
                    label="New workspace"
                    variant="outline"
                    size="icon-sm"
                    onClick={() => setCreatingWorkspace(true)}
                    className="size-7.5 shrink-0 touch-or-compact:size-8"
                  >
                    <FolderPlus size={13} aria-hidden="true" />
                  </IconButton>
                </div>
              )}
            </div>

            <div className="flex flex-col gap-2 @[480px]/thread:flex-row @[480px]/thread:items-center @[480px]/thread:gap-3">
              <span className="text-ui-xs font-medium text-muted-foreground @[480px]/thread:w-16 @[480px]/thread:shrink-0">
                Folder
              </span>
              <div className="flex min-w-0 flex-1 flex-col gap-2 @[480px]/thread:flex-row @[480px]/thread:items-center">
                <div className="relative flex min-w-0 flex-1 items-center">
                  <FolderSimple
                    size={14}
                    className="pointer-events-none absolute left-2.5 text-muted-foreground"
                    aria-hidden="true"
                  />
                  <Input
                    value={cwd}
                    onChange={(event) => setCwd(event.target.value)}
                    placeholder="/path/to/project"
                    aria-label="Working folder"
                    spellCheck={false}
                    autoComplete="off"
                    className="h-7.5 pl-8 font-mono compact:text-ui-xs touch-or-compact:h-8 touch-or-compact:text-base"
                  />
                </div>
                {folderChoices.length > 1 ? (
                  <div className="w-full shrink-0 @[480px]/thread:w-44">
                    <Select
                      aria-label="Recent folders"
                      placeholder="Recent folders…"
                      value={folderChoices.includes(cwd.trim()) ? cwd.trim() : ''}
                      onValueChange={(next) => {
                        if (next !== '') setCwd(next);
                      }}
                      className="h-7.5 min-h-7.5 py-0.5 text-ui-xs touch-or-compact:h-8 touch-or-compact:min-h-8"
                    >
                      <SelectItem value="">Recent folders…</SelectItem>
                      {folderChoices.map((path) => (
                        <SelectItem key={path} value={path} title={path}>
                          {folderName(path)}
                        </SelectItem>
                      ))}
                    </Select>
                  </div>
                ) : null}
              </div>
            </div>
          </div>

          {refusal === null ? null : (
            <div className="border-b border-border/50 px-3.5 py-2.5 @[480px]/thread:px-4">
              <RefusalNotice refusal={refusal} />
            </div>
          )}

          <div className="px-3.5 pt-3 pb-2 @[480px]/thread:px-4">
            <Textarea
              ref={promptRef}
              variant="bare"
              value={prompt}
              onChange={(event) => setPrompt(event.target.value)}
              onKeyDown={(event) => {
                if (
                  prompt.trim() !== '' &&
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
                  void startQuick();
                }
              }}
              enterKeyHint={touchOrCompact ? 'enter' : 'send'}
              placeholder="Ask a question, describe a task, or choose a starter below…"
              aria-label="First prompt"
              rows={3}
              className="min-h-24 max-h-56 text-ui-md touch-or-compact:text-base @[540px]/thread:min-h-28"
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/50 bg-muted/15 px-3.5 py-2 @[480px]/thread:px-4">
            <div className="flex min-w-0 items-center gap-2 font-mono text-ui-2xs text-subtle-foreground">
              <span className="truncate">{activeFolderLabel}</span>
              {touchOrCompact ? null : (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="hidden @[440px]/thread:inline">⏎ Send · ⇧⏎ Newline</span>
                  <span className="@[440px]/thread:hidden">⏎ Send</span>
                </>
              )}
            </div>
            <Button
              type="button"
              size="xs"
              variant={prompt.trim() === '' ? 'secondary' : 'default'}
              disabled={submitting || adapterId === '' || cwd.trim() === '' || !hasWorkspaceTarget}
              onClick={() => void startQuick()}
              className="gap-1.5 px-3"
            >
              {prompt.trim() === '' ? (
                <>
                  <Plus size={13} weight="bold" aria-hidden="true" />
                  <span>{submitting ? 'Starting…' : 'Open blank chat'}</span>
                </>
              ) : (
                <>
                  <ArrowUp size={13} weight="bold" aria-hidden="true" />
                  <span>{submitting ? 'Starting…' : 'Send & start'}</span>
                </>
              )}
            </Button>
          </div>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-3 @[600px]/thread:grid-cols-2">
          {showFoldersSection ? (
            <section className="flex flex-col overflow-hidden rounded-xl border border-border/80 bg-card/70">
              <div className="flex items-center justify-between border-b border-border/60 bg-muted/20 px-3 py-2">
                <h3 className="text-ui-xs font-medium text-muted-foreground">Project folders</h3>
                <span className="font-mono text-ui-2xs text-subtle-foreground">{folderChoices.length}</span>
              </div>
              <div className="divide-y divide-border/50">
                {folderChoices.slice(0, 4).map((path) => {
                  const active = cwd.trim() === path;
                  return (
                    <Button
                      key={path}
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => setCwd(path)}
                      title={path}
                      className={cn(
                        'h-auto w-full justify-between gap-2 rounded-none px-3 py-2 text-left font-normal',
                        active ? 'bg-accent/55 hover:bg-accent/70' : 'hover:bg-accent/40',
                      )}
                    >
                      <span className="flex min-w-0 flex-1 items-center gap-2">
                        <FolderSimple
                          size={14}
                          className={active ? 'shrink-0 text-foreground' : 'shrink-0 text-muted-foreground'}
                          aria-hidden="true"
                        />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-ui-xs font-medium text-foreground">
                            {folderName(path)}
                          </span>
                          <span className="block truncate font-mono text-ui-2xs text-muted-foreground">
                            {shortPath(path, 3)}
                          </span>
                        </span>
                      </span>
                      {active ? (
                        <Check size={13} weight="bold" className="shrink-0 text-primary" aria-hidden="true" />
                      ) : (
                        <CaretRight
                          size={12}
                          className="shrink-0 text-subtle-foreground"
                          aria-hidden="true"
                        />
                      )}
                    </Button>
                  );
                })}
              </div>
            </section>
          ) : null}

          {showRecentSessions ? (
            <section className="flex flex-col overflow-hidden rounded-xl border border-border/80 bg-card/70">
              <div className="flex items-center justify-between border-b border-border/60 bg-muted/20 px-3 py-2">
                <h3 className="text-ui-xs font-medium text-muted-foreground">Recent conversations</h3>
                <span className="font-mono text-ui-2xs text-subtle-foreground">{sessions.length}</span>
              </div>
              <div className="divide-y divide-border/50">
                {recentSessions.map((item) => {
                  const time = formatRelativeTime(item.updatedAt ?? item.createdAt);
                  return (
                    <Button
                      key={item.id}
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => onSelectSession(item.id)}
                      className="h-auto w-full justify-between gap-2 rounded-none px-3 py-2 text-left font-normal hover:bg-accent/40"
                    >
                      <span className="flex min-w-0 flex-1 items-center gap-2">
                        <StatusDot
                          tone={sessionTone(item.state)}
                          pulse={item.state === 'working' || item.state === 'starting'}
                          className="size-1.5"
                        />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-ui-xs font-medium text-foreground">
                            {sessionListTitle(item)}
                          </span>
                          <span className="flex items-center gap-1.5 truncate font-mono text-ui-2xs text-muted-foreground">
                            <span>{item.adapterId}</span>
                            <span aria-hidden="true">·</span>
                            <span className="truncate">{folderName(item.cwd)}</span>
                          </span>
                        </span>
                      </span>
                      {time !== '' ? (
                        <span className="shrink-0 font-mono text-ui-2xs text-subtle-foreground">{time}</span>
                      ) : null}
                    </Button>
                  );
                })}
              </div>
            </section>
          ) : (
            <section
              className={cn(
                'flex flex-col overflow-hidden rounded-xl border border-border/80 bg-card/70',
                showFoldersSection ? '' : '@[600px]/thread:col-span-2',
              )}
            >
              <div className="flex items-center justify-between border-b border-border/60 bg-muted/20 px-3 py-2">
                <h3 className="text-ui-xs font-medium text-muted-foreground">Quick starters</h3>
                <span className="font-mono text-ui-2xs text-subtle-foreground">1-click fill</span>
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
                      <span className="block truncate text-ui-xs font-medium text-foreground">
                        {item.title}
                      </span>
                      <span className="block truncate text-ui-2xs text-muted-foreground">{item.hint}</span>
                    </span>
                    <CaretRight size={12} className="shrink-0 text-subtle-foreground" aria-hidden="true" />
                  </Button>
                ))}
              </div>
            </section>
          )}
        </div>
      </div>

      <NewSessionDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        defaultTab={dialogTab}
        workspaces={workspaces}
        recentFolders={recentFolders}
        onWorkspaceCreated={onWorkspaceCreated}
        onCreated={onSessionCreated}
      />
    </>
  );
}
