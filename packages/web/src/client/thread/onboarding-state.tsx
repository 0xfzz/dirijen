import {
  ArrowClockwise,
  ArrowsClockwise,
  ChatCircleDots,
  FolderSimple,
  PaperPlaneTilt,
  Plus,
  SlidersHorizontal,
} from '@phosphor-icons/react';
import { useEffect, useMemo, useState } from 'react';
import { EmptyState } from '@/components/empty-state.tsx';
import { Badge } from '@/components/ui/badge.tsx';
import { Button } from '@/components/ui/button.tsx';
import { Input } from '@/components/ui/input.tsx';
import { Textarea } from '@/components/ui/textarea.tsx';
import { cn } from '@/lib/utils.ts';
import type { AdapterSummary, Session } from '../../shared/api.ts';
import { useApp } from '../hooks/app-context.tsx';
import { deriveTitleFromText, folderName } from '../lib/format.ts';
import { type Refusal, RefusalNotice, refusalOf } from './controls/refusal.tsx';
import { NewSessionDialog } from './new-session-dialog.tsx';
import { rememberSessionTitle } from './session-title.ts';

export interface OnboardingProps {
  adapters: readonly AdapterSummary[];
  sessions: readonly Session[];
  serverCwd?: string;
  recentFolders?: readonly string[];
  refreshing: boolean;
  onRefresh: () => void;
  /** Optional override: let the caller drive the new-conversation form. */
  onCreate?: (() => void) | undefined;
  /** Optional override: let the caller open the resume tab. */
  onResume?: (() => void) | undefined;
  /** Called with the session the form just created or imported. */
  onSessionCreated?: ((session: Session) => void) | undefined;
}

/**
 * First-run and no-selection state: inline quick-start launchpad (pick harness,
 * pick folder, type a first prompt or jump straight into Resume).
 */
export function OnboardingState({
  adapters,
  sessions,
  serverCwd = '',
  recentFolders = [],
  refreshing,
  onRefresh,
  onCreate,
  onResume,
  onSessionCreated,
}: OnboardingProps) {
  const { client } = useApp();
  const [dialogOpen, setDialogOpen] = useState(false);
  const [dialogTab, setDialogTab] = useState<'new' | 'resume'>('new');

  const [adapterId, setAdapterId] = useState(() => adapters[0]?.id ?? '');
  const [cwd, setCwd] = useState(serverCwd);
  const [prompt, setPrompt] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [refusal, setRefusal] = useState<Refusal | null>(null);

  useEffect(() => {
    if (adapterId === '' && adapters[0] !== undefined) setAdapterId(adapters[0].id);
  }, [adapterId, adapters]);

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
    return out.slice(0, 5);
  }, [recentFolders, serverCwd]);

  if (adapters.length === 0) {
    return (
      <EmptyState
        icon={<ArrowsClockwise size={22} aria-hidden="true" />}
        title="No harnesses detected"
        hint="Install and sign in to a coding agent (Claude, Codex, Gemini, or OpenCode), then refresh to list it here."
        action={
          <Button type="button" variant="outline" onClick={onRefresh} disabled={refreshing}>
            <ArrowsClockwise size={15} aria-hidden="true" />
            {refreshing ? 'Refreshing…' : 'Refresh'}
          </Button>
        }
      />
    );
  }

  const startQuick = async (): Promise<void> => {
    const targetCwd = cwd.trim();
    const trimmedPrompt = prompt.trim();
    if (adapterId === '' || targetCwd === '' || submitting) return;

    setSubmitting(true);
    setRefusal(null);
    try {
      const derived = trimmedPrompt === '' ? null : deriveTitleFromText(trimmedPrompt, 72);
      const created = await client.createSession({
        adapterId,
        cwd: targetCwd,
        ...(derived !== null ? { title: derived } : {}),
      });
      if (derived !== null) rememberSessionTitle(created.id, derived);
      if (trimmedPrompt !== '') {
        await client.prompt(created.id, { text: trimmedPrompt });
      }
      setPrompt('');
      onSessionCreated?.(created);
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

  return (
    <>
      <div className="mx-auto w-full max-w-xl px-4 py-8">
        <div className="mb-5 text-center">
          <div className="mx-auto mb-3 flex size-10 items-center justify-center rounded-xl border border-border bg-muted/40 text-muted-foreground">
            <ChatCircleDots size={20} aria-hidden="true" />
          </div>
          <h2 className="text-base font-semibold tracking-tight text-foreground">
            {sessions.length === 0 ? 'Start your first conversation' : 'Start or resume a conversation'}
          </h2>
          <p className="mt-1 text-ui-sm text-muted-foreground">
            Pick a harness and working folder below, or select a conversation from the sidebar.
          </p>
        </div>

        <div className="space-y-3 rounded-xl border border-border bg-card p-4 shadow-composer">
          <RefusalNotice refusal={refusal} />

          <fieldset className="flex flex-wrap items-center gap-1.5 border-0 p-0" aria-label="Select harness">
            {adapters.map((adapter) => {
              const active = adapter.id === adapterId;
              return (
                <button
                  key={adapter.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setAdapterId(adapter.id)}
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-ui-sm font-medium transition-colors',
                    active
                      ? 'border-ring bg-accent text-accent-foreground'
                      : 'border-border/80 bg-background text-muted-foreground hover:bg-accent/50 hover:text-foreground',
                  )}
                >
                  <span>{adapter.name}</span>
                  {adapter.tier === 'T0' ? null : (
                    <Badge variant="secondary" size="sm" className="text-[10px]">
                      {adapter.tier}
                    </Badge>
                  )}
                </button>
              );
            })}
          </fieldset>

          <div className="space-y-1.5">
            <Input
              value={cwd}
              onChange={(event) => setCwd(event.target.value)}
              placeholder="/path/to/project"
              aria-label="Working folder"
              spellCheck={false}
              autoComplete="off"
              className="h-8 font-mono text-ui-xs"
            />
            {folderChoices.length > 0 ? (
              <div className="flex flex-wrap gap-1">
                {folderChoices.map((path) => {
                  const active = cwd.trim() === path;
                  return (
                    <button
                      key={path}
                      type="button"
                      title={path}
                      onClick={() => setCwd(path)}
                      className={cn(
                        'inline-flex max-w-full items-center gap-1 rounded-md border px-2 py-0.5 text-ui-2xs transition-colors',
                        active
                          ? 'border-ring bg-accent text-accent-foreground'
                          : 'border-border/80 bg-muted/40 text-muted-foreground hover:bg-accent/50 hover:text-foreground',
                      )}
                    >
                      <FolderSimple size={11} aria-hidden="true" className="shrink-0" />
                      <span className="truncate">{folderName(path)}</span>
                    </button>
                  );
                })}
              </div>
            ) : null}
          </div>

          <div className="rounded-lg border border-border/80 bg-background/60 px-3 pt-2.5 pb-2 focus-within:border-ring/60">
            <Textarea
              variant="bare"
              value={prompt}
              onChange={(event) => setPrompt(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey && prompt.trim() !== '') {
                  event.preventDefault();
                  void startQuick();
                }
              }}
              placeholder="Ask anything to start right away (Enter to send)…"
              aria-label="First prompt"
              rows={2}
              className="min-h-12 max-h-36 text-ui-md"
            />
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-border/50 pt-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <Button type="button" variant="outline" size="xs" onClick={() => openModal('resume')}>
                  <ArrowClockwise size={13} aria-hidden="true" />
                  Resume existing…
                </Button>
                <Button type="button" variant="ghost" size="xs" onClick={() => openModal('new')}>
                  <SlidersHorizontal size={13} aria-hidden="true" />
                  Options…
                </Button>
              </div>
              <Button
                type="button"
                size="xs"
                disabled={submitting || adapterId === '' || cwd.trim() === ''}
                onClick={() => void startQuick()}
              >
                {prompt.trim() === '' ? (
                  <>
                    <Plus size={13} aria-hidden="true" />
                    {submitting ? 'Starting…' : 'New blank thread'}
                  </>
                ) : (
                  <>
                    <PaperPlaneTilt size={13} aria-hidden="true" />
                    {submitting ? 'Starting…' : 'Send & start'}
                  </>
                )}
              </Button>
            </div>
          </div>
        </div>
      </div>

      <NewSessionDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        defaultTab={dialogTab}
        recentFolders={recentFolders}
        onCreated={onSessionCreated}
      />
    </>
  );
}
