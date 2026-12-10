import type { AdapterInfo, AdapterNativeResponse } from '@dirijen/web-sdk';
import { Button, EmptyState, IconButton, Overridable, Slot } from '@dirijen/web-sdk/ui';
import { ArrowsClockwise, CaretRight, Terminal, X } from '@phosphor-icons/react';
import { NativeResumeTab } from './native-resume-tab.tsx';

export const STARTER_PROMPTS = [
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

export function NoAssistantsEmptyState({
  refreshing,
  onRefresh,
  onManageHarnesses,
}: {
  refreshing: boolean;
  onRefresh: () => void;
  /** Open Settings → Harnesses, where a harness is installed and configured. */
  onManageHarnesses?: (() => void) | undefined;
}) {
  return (
    <Overridable
      id="onboarding.empty"
      props={{ refreshing, onRefresh, onManageHarnesses }}
      fallback={() => (
        <div className="mx-auto w-full max-w-lg px-4 py-8">
          <EmptyState
            surface="card"
            icon={<Terminal size={18} aria-hidden="true" />}
            title="No harnesses installed"
            hint="This host has no harness to run yet. Install one — a wrapper package, a directory, or a single module — and it appears here immediately."
            action={
              <div className="flex flex-wrap items-center justify-center gap-2">
                {onManageHarnesses === undefined ? null : (
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={onManageHarnesses}
                    className="gap-1.5"
                  >
                    <span>Manage Harnesses</span>
                  </Button>
                )}
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={onRefresh}
                  disabled={refreshing}
                  className="gap-1.5"
                >
                  <ArrowsClockwise
                    size={14}
                    className={refreshing ? 'animate-spin' : ''}
                    aria-hidden="true"
                  />
                  <span>{refreshing ? 'Refreshing…' : 'Refresh'}</span>
                </Button>
              </div>
            }
          />
        </div>
      )}
    />
  );
}

export function OnboardingSubpanel({
  activeSubpanel,
  adapter,
  adapterId,
  canResume,
  resumeQuery,
  resumeScope,
  cwd,
  pastLoading,
  filteredPast,
  resumingId,
  onResumeQueryChange,
  onResumeScopeChange,
  onResume,
  onSelectStarter,
  onClose,
}: {
  activeSubpanel: 'resume' | 'starters' | null;
  adapter: AdapterInfo | undefined;
  adapterId: string;
  canResume: boolean;
  resumeQuery: string;
  resumeScope: 'all' | 'folder';
  cwd: string;
  pastLoading: boolean;
  filteredPast: AdapterNativeResponse;
  resumingId: string | null;
  onResumeQueryChange: (q: string) => void;
  onResumeScopeChange: (scope: 'all' | 'folder') => void;
  onResume: (nativeId: string, nativeCwd: string | undefined, nativeTitle: string | undefined) => void;
  onSelectStarter: (prompt: string) => void;
  onClose: () => void;
}) {
  if (activeSubpanel === 'resume') {
    return (
      <Overridable
        id="onboarding.subpanel"
        props={{ activeSubpanel, adapter, adapterId, canResume, cwd, onClose }}
        fallback={() => (
          <section className="mt-3 overflow-hidden rounded-xl border border-border/80 bg-card/80">
            <div className="flex items-center justify-between border-b border-border/60 bg-muted/20 px-3 py-2">
              <h3 className="text-ui-xs font-medium text-foreground">
                Resume past {adapter?.name ?? adapterId} conversation
              </h3>
              <IconButton
                label="Close resume list"
                size="icon-sm"
                onClick={onClose}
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
                onResumeQueryChange={onResumeQueryChange}
                onResumeScopeChange={onResumeScopeChange}
                onResume={onResume}
              />
            </div>
          </section>
        )}
      />
    );
  }

  if (activeSubpanel === 'starters') {
    return (
      <Overridable
        id="onboarding.subpanel"
        props={{ activeSubpanel, adapter, adapterId, canResume, cwd, onSelectStarter, onClose }}
        fallback={() => (
          <section className="mt-3 overflow-hidden rounded-xl border border-border/80 bg-card/80">
            <div className="flex items-center justify-between border-b border-border/60 bg-muted/20 px-3 py-2">
              <h3 className="text-ui-xs font-medium text-foreground">Starter prompts</h3>
              <IconButton
                label="Close starter prompts"
                size="icon-sm"
                onClick={onClose}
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
                  onClick={() => onSelectStarter(item.prompt)}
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
              <Slot id="onboarding.starters.below" context={{ onSelectStarter, adapterId, cwd }} />
            </div>
          </section>
        )}
      />
    );
  }

  return null;
}
