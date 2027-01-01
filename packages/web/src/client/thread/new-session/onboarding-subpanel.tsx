import type { AdapterInfo, AdapterNativeResponse } from '@dirijen/web-sdk';
import { Button, defineSurface, IconButton, ListFrame, Slot } from '@dirijen/web-sdk/ui';
import { CaretRight, X } from '@phosphor-icons/react';
import { lazy, Suspense } from 'react';
import { STARTER_PROMPTS } from '../thread-starters.ts';

export { STARTER_PROMPTS };

// The resume list only renders when its subpanel opens; keep it out of the boot chunk.
const LazyNativeResumeTab = lazy(() =>
  import('./native-resume-tab.tsx').then((mod) => ({ default: mod.NativeResumeTab })),
);

// Phone only, and only once opened.
const LazyResumeSheet = lazy(() =>
  import('../../shell/resume-sheet.tsx').then((mod) => ({ default: mod.ResumeSheet })),
);

interface OnboardingSubpanelProps {
  /** Phones open the past-conversation list as its own sheet. */
  phone?: boolean;
  activeSubpanel: 'resume' | 'starters' | null;
  adapter: AdapterInfo | undefined;
  adapterId: string;
  canResume: boolean;
  resumeQuery: string;
  resumeScope: 'all' | 'folder';
  cwd: string;
  pastLoading: boolean;
  pastError?: string | null | undefined;
  filteredPast: AdapterNativeResponse;
  resumingId: string | null;
  onResumeQueryChange: (q: string) => void;
  onResumeScopeChange: (scope: 'all' | 'folder') => void;
  onRetryPast?: (() => void) | undefined;
  onResume: (nativeId: string, nativeCwd: string | undefined, nativeTitle: string | undefined) => void;
  onSelectStarter: (prompt: string) => void;
  onClose: () => void;
}

const ResumeSubpanelSurface = defineSurface('onboarding.subpanel', ResumeSubpanel);
const StarterSubpanelSurface = defineSurface('onboarding.subpanel', StarterSubpanel);

export function OnboardingSubpanel(props: OnboardingSubpanelProps) {
  const {
    activeSubpanel,
    adapter,
    canResume,
    resumeQuery,
    resumeScope,
    cwd,
    pastLoading,
    pastError = null,
    filteredPast,
    resumingId,
    onResumeQueryChange,
    onResumeScopeChange,
    onRetryPast,
    onResume,
    onClose,
    phone = false,
  } = props;
  if (activeSubpanel === 'resume' && phone && canResume) {
    return (
      <Suspense fallback={null}>
        <LazyResumeSheet
          adapter={adapter}
          resumeQuery={resumeQuery}
          resumeScope={resumeScope}
          cwd={cwd}
          pastLoading={pastLoading}
          pastError={pastError}
          filteredPast={filteredPast}
          resumingId={resumingId}
          onResumeQueryChange={onResumeQueryChange}
          onResumeScopeChange={onResumeScopeChange}
          onRetryPast={onRetryPast}
          onResume={onResume}
          onClose={onClose}
        />
      </Suspense>
    );
  }

  if (activeSubpanel === 'resume') {
    return <ResumeSubpanelSurface {...props} />;
  }

  if (activeSubpanel === 'starters') {
    return <StarterSubpanelSurface {...props} />;
  }

  return null;
}

function ResumeSubpanel({
  adapter,
  adapterId,
  canResume,
  resumeQuery,
  resumeScope,
  cwd,
  pastLoading,
  pastError = null,
  filteredPast,
  resumingId,
  onResumeQueryChange,
  onResumeScopeChange,
  onRetryPast,
  onResume,
}: OnboardingSubpanelProps) {
  return (
    <section
      aria-label={`Resume past ${adapter?.name ?? adapterId} conversation`}
      className="mx-auto mt-2 w-full max-w-190 overflow-hidden rounded-xl border border-border bg-card"
    >
      <Suspense fallback={null}>
        <LazyNativeResumeTab
          adapter={adapter}
          canResume={canResume}
          resumeQuery={resumeQuery}
          resumeScope={resumeScope}
          cwd={cwd}
          pastLoading={pastLoading}
          pastError={pastError}
          filteredPast={filteredPast}
          resumingId={resumingId}
          onResumeQueryChange={onResumeQueryChange}
          onResumeScopeChange={onResumeScopeChange}
          onRetryPast={onRetryPast}
          onResume={onResume}
        />
      </Suspense>
    </section>
  );
}

function StarterSubpanel({ adapterId, cwd, onSelectStarter, onClose }: OnboardingSubpanelProps) {
  return (
    <section className="mt-3 overflow-hidden rounded-xl border border-border bg-card/80">
      <div className="flex items-center justify-between border-b border-border bg-muted/20 px-3 py-2">
        <h3 className="text-ui-xs font-medium text-foreground">Starter prompts</h3>
        <IconButton
          label="Close starter prompts"
          size="icon-sm"
          onClick={onClose}
          className="size-6 text-muted-foreground hover:text-foreground touch-or-compact:size-9"
        >
          <X size={12} aria-hidden="true" />
        </IconButton>
      </div>
      <ListFrame variant="bare">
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
              <span className="block truncate text-ui-xs font-medium text-foreground">{item.title}</span>
              <span className="block truncate text-ui-xs text-muted-foreground">{item.hint}</span>
            </span>
            <CaretRight size={12} className="shrink-0 text-subtle-foreground" aria-hidden="true" />
          </Button>
        ))}
        <Slot id="onboarding.starters.below" context={{ onSelectStarter, adapterId, cwd }} />
      </ListFrame>
    </section>
  );
}
