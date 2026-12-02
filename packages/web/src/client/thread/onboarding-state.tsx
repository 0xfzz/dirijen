import {
  ArrowsClockwise,
  ArrowUp,
  ClockCounterClockwise,
  FolderSimple,
  Plus,
  SlidersHorizontal,
  Sparkle,
} from '@phosphor-icons/react';
import { useEffect, useMemo, useState } from 'react';
import { ChoiceChipGroup } from '@/components/choice-chips.tsx';
import { EmptyState } from '@/components/empty-state.tsx';
import { useToast } from '@/components/toast-provider.tsx';
import { Button } from '@/components/ui/button.tsx';
import { Input } from '@/components/ui/input.tsx';
import { Label } from '@/components/ui/label.tsx';
import { Select, SelectItem } from '@/components/ui/select.tsx';
import { Textarea } from '@/components/ui/textarea.tsx';
import type { AdapterSummary, Session } from '../../shared/api.ts';
import { useSessionApi } from '../hooks/app-context.tsx';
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
  const client = useSessionApi();
  const toast = useToast();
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
        icon={<Sparkle size={20} aria-hidden="true" />}
        title="No AI assistants detected"
        hint="Install and sign in to a coding assistant (Claude, Codex, Gemini, OpenCode, or Pi), then click Refresh."
        action={
          <Button
            type="button"
            variant="outline"
            onClick={onRefresh}
            disabled={refreshing}
            className="gap-1.5"
          >
            <ArrowsClockwise size={14} className={refreshing ? 'animate-spin' : ''} aria-hidden="true" />
            <span>{refreshing ? 'Refreshing…' : 'Refresh'}</span>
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

  return (
    <>
      <div className="mx-auto w-full max-w-xl px-3 py-4 @[440px]/thread:px-4 @[440px]/thread:py-8">
        <div className="mb-4 flex flex-col items-center text-center @[440px]/thread:mb-6">
          <div className="mb-3 flex size-10 items-center justify-center rounded-xl border border-border bg-card text-foreground shadow-xs">
            <Sparkle size={20} aria-hidden="true" />
          </div>
          <h2 className="text-xl font-semibold tracking-tight text-foreground">
            {sessions.length === 0 ? 'Welcome — start your first chat' : 'What should we work on?'}
          </h2>
          <p className="mt-1 text-ui-sm text-muted-foreground">
            Pick an AI assistant, choose your folder, and write your message below.
          </p>
        </div>

        <div className="space-y-4 rounded-2xl border border-border bg-card p-3.5 shadow-composer @[440px]/thread:p-5">
          <RefusalNotice refusal={refusal} />

          <div className="space-y-1.5">
            <Label className="block text-ui-xs font-medium text-foreground">1. AI assistant</Label>
            <ChoiceChipGroup
              aria-label="Select harness"
              selectedId={adapterId}
              onSelect={setAdapterId}
              showCheckWhenSelected
              items={adapters.map((adapter) => ({
                id: adapter.id,
                label: adapter.name,
                badge: adapter.tier === 'T0' ? undefined : adapter.tier,
              }))}
            />
          </div>

          <div className="space-y-1.5">
            <Label className="block text-ui-xs font-medium text-foreground">2. Project folder</Label>
            <div className="flex flex-col gap-2 @[420px]/thread:flex-row @[420px]/thread:items-center">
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
                  className="h-8 pl-8 font-mono text-ui-xs max-compact:text-base"
                />
              </div>
              {folderChoices.length > 1 ? (
                <div className="w-full shrink-0 @[420px]/thread:w-36">
                  <Select
                    aria-label="Recent folders"
                    placeholder="Recent…"
                    value={folderChoices.includes(cwd.trim()) ? cwd.trim() : ''}
                    onValueChange={(next) => {
                      if (next !== '') setCwd(next);
                    }}
                    className="h-8 min-h-8 py-0.5 text-ui-xs"
                  >
                    <SelectItem value="">Recent…</SelectItem>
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

          <div className="space-y-1.5">
            <Label className="block text-ui-xs font-medium text-foreground">3. Your first message</Label>
            <div className="rounded-xl border border-border/80 bg-background/60 px-3 pt-2.5 pb-2 focus-within:border-ring/60">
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
                placeholder="Ask a question or describe a task… (press Enter to send)"
                aria-label="First prompt"
                rows={2}
                className="min-h-12 max-h-36 text-ui-md"
              />
              <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-border/50 pt-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    onClick={() => openModal('resume')}
                    className="gap-1.5"
                  >
                    <ClockCounterClockwise size={13} aria-hidden="true" />
                    <span>Resume past chat…</span>
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    onClick={() => openModal('new')}
                    className="gap-1.5 text-muted-foreground hover:text-foreground"
                  >
                    <SlidersHorizontal size={13} aria-hidden="true" />
                    <span>Model &amp; options…</span>
                  </Button>
                </div>
                <Button
                  type="button"
                  size="xs"
                  shape="pill"
                  disabled={submitting || adapterId === '' || cwd.trim() === ''}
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
