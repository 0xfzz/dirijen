/**
 * Phone form of "Resume past conversation": a tall sheet with the search held at
 * the top and one tap per conversation.
 */
import type { AdapterInfo, AdapterNativeResponse } from '@dirijen/web-sdk';
import {
  Button,
  defineSurface,
  EmptyState,
  LoadingState,
  SearchInput,
  SegmentedControl,
  Sheet,
} from '@dirijen/web-sdk/ui';
import { formatRelativeTime, shortPath } from '@dirijen/web-sdk/ui/format';
import { SheetTitleBar } from '../components/sheet-title-bar.tsx';
import { HarnessGlyph } from '../lib/harness-meta.tsx';

export interface ResumeSheetProps {
  readonly adapter: AdapterInfo | undefined;
  readonly resumeQuery: string;
  readonly resumeScope: 'all' | 'folder';
  readonly cwd: string;
  readonly pastLoading: boolean;
  readonly pastError: string | null;
  readonly filteredPast: AdapterNativeResponse;
  readonly resumingId: string | null;
  readonly onResumeQueryChange: (query: string) => void;
  readonly onResumeScopeChange: (scope: 'all' | 'folder') => void;
  readonly onRetryPast?: (() => void) | undefined;
  readonly onResume: (
    nativeId: string,
    nativeCwd: string | undefined,
    nativeTitle: string | undefined,
  ) => void;
  readonly onClose: () => void;
}

/** One past conversation: its title over when and where it ran. */
function PastRow({
  native,
  fallbackCwd,
  adapterId,
  resumingId,
  onResume,
}: {
  readonly native: AdapterNativeResponse[number];
  readonly fallbackCwd: string;
  readonly adapterId: string | undefined;
  readonly resumingId: string | null;
  readonly onResume: ResumeSheetProps['onResume'];
}) {
  const folder = (native.cwd?.trim() ? native.cwd : fallbackCwd).trim();
  const when = native.updatedAt === undefined ? null : formatRelativeTime(native.updatedAt);
  const where = folder === '' ? 'Choose a folder first' : shortPath(folder, 2);
  return (
    <li>
      <Button
        type="button"
        variant="ghost"
        size="touch"
        align="start"
        disabled={resumingId !== null || folder === ''}
        onClick={() => onResume(native.nativeId, native.cwd, native.title)}
        className="h-auto min-h-14 w-full gap-3 px-2.5 py-2 text-left font-normal"
      >
        {adapterId === undefined ? null : (
          <HarnessGlyph adapterId={adapterId} size={16} className="shrink-0" />
        )}
        <span className="min-w-0 flex-1">
          <span className="block truncate">{native.title ?? native.nativeId}</span>
          <span className="block truncate text-ui-xs text-muted-foreground">
            {resumingId === native.nativeId ? 'Resuming…' : [when, where].filter(Boolean).join(' · ')}
          </span>
        </span>
      </Button>
    </li>
  );
}

function ResumeList({
  adapter,
  resumeQuery,
  cwd,
  pastLoading,
  pastError,
  filteredPast,
  resumingId,
  onRetryPast,
  onResume,
}: ResumeSheetProps) {
  if (pastLoading) return <LoadingState size="list" role="status" label="Loading conversations…" />;
  if (pastError !== null) {
    return (
      <EmptyState
        variant="list"
        title="Couldn’t load conversations"
        hint={pastError}
        action={
          onRetryPast === undefined ? undefined : (
            <Button type="button" variant="outline" size="touch" onClick={onRetryPast}>
              Retry
            </Button>
          )
        }
      />
    );
  }
  if (filteredPast.length === 0) {
    const query = resumeQuery.trim();
    return (
      <EmptyState
        variant="list"
        title={query === '' ? 'No past conversations' : `No matches for "${query}"`}
      />
    );
  }
  return (
    <ul>
      {filteredPast.map((native) => (
        <PastRow
          key={native.nativeId}
          native={native}
          fallbackCwd={cwd}
          adapterId={adapter?.id}
          resumingId={resumingId}
          onResume={onResume}
        />
      ))}
    </ul>
  );
}

export const ResumeSheet = defineSurface('shell.resumeSheet', ResumeSheetView);

function ResumeSheetView(props: ResumeSheetProps) {
  const { adapter, resumeQuery, resumeScope, onResumeQueryChange, onResumeScopeChange, onClose } = props;
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      side="bottom"
      size="tall"
      aria-label={`Resume past ${adapter?.name ?? ''} conversation`}
    >
      <SheetTitleBar title="Resume" closeLabel="Close past conversations" onClose={onClose} />
      <div className="flex min-h-0 flex-1 flex-col gap-2 px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        <SearchInput
          value={resumeQuery}
          onValueChange={onResumeQueryChange}
          placeholder="Search conversations…"
          aria-label="Search past conversations"
          clearLabel="Clear past conversation filter"
          wrapperClassName="shrink-0"
        />
        <SegmentedControl
          aria-label="Resume folder scope"
          fullWidth
          size="sm"
          value={resumeScope}
          onValueChange={onResumeScopeChange}
          options={[
            { value: 'all', label: 'All folders' },
            { value: 'folder', label: 'This folder' },
          ]}
        />
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
          <ResumeList {...props} />
        </div>
      </div>
    </Sheet>
  );
}
