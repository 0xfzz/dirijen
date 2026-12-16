import type { AdapterInfo, AdapterNativeResponse } from '@dirijen/web-sdk';
import { Button, EmptyState, SearchInput, SegmentedControl, Skeleton } from '@dirijen/web-sdk/ui';
import { formatRelativeTime, shortPath } from '@dirijen/web-sdk/ui/format';
import { ClockCounterClockwise } from '@phosphor-icons/react';

interface NativeResumeTabProps {
  readonly adapter: AdapterInfo | undefined;
  readonly canResume: boolean;
  readonly resumeQuery: string;
  readonly resumeScope: 'all' | 'folder';
  readonly cwd: string;
  readonly pastLoading: boolean;
  readonly filteredPast: AdapterNativeResponse;
  readonly resumingId: string | null;
  readonly onResumeQueryChange: (query: string) => void;
  readonly onResumeScopeChange: (scope: 'all' | 'folder') => void;
  readonly onResume: (
    nativeId: string,
    nativeCwd: string | undefined,
    nativeTitle: string | undefined,
  ) => void;
}

export function NativeResumeTab({
  adapter,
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
}: NativeResumeTabProps) {
  if (adapter !== undefined && !canResume) {
    return (
      <EmptyState
        variant="list"
        icon={<ClockCounterClockwise size={16} aria-hidden="true" />}
        title="Resume unavailable"
        hint={`${adapter.name} does not list past conversations to resume.`}
      />
    );
  }

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <SearchInput
          wrapperClassName="min-w-0 flex-1"
          value={resumeQuery}
          onValueChange={onResumeQueryChange}
          placeholder="Search by title, folder, or id…"
          aria-label="Search past conversations"
          clearLabel="Clear past conversation filter"
        />
        <SegmentedControl
          aria-label="Resume folder scope"
          size="sm"
          value={resumeScope}
          onValueChange={onResumeScopeChange}
          options={[
            { value: 'all', label: 'All folders' },
            { value: 'folder', label: 'Selected folder' },
          ]}
        />
      </div>

      {pastLoading ? (
        <div className="space-y-2 rounded-lg border border-border px-3 py-4">
          <Skeleton className="h-4 w-48" />
          <Skeleton className="h-9 w-full" />
          <Skeleton className="h-9 w-full" />
          <span className="sr-only">Loading past {adapter?.name ?? 'harness'} conversations…</span>
        </div>
      ) : filteredPast.length === 0 ? (
        <EmptyState
          variant="list"
          title={
            resumeQuery.trim() !== ''
              ? `No matches for "${resumeQuery.trim()}"`
              : resumeScope === 'folder'
                ? 'No past conversations in this folder'
                : 'No past conversations'
          }
          {...(resumeQuery.trim() !== ''
            ? {}
            : {
                hint:
                  resumeScope === 'folder'
                    ? `No past conversations found in ${shortPath(cwd.trim() || '.', 2)}.`
                    : 'No past conversations found.',
              })}
          {...(resumeQuery.trim() !== ''
            ? {
                action: (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => onResumeQueryChange('')}
                    className="min-h-8 px-2 text-muted-foreground touch-or-compact:min-h-10"
                  >
                    Clear search
                  </Button>
                ),
              }
            : resumeScope === 'folder'
              ? {
                  action: (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => onResumeScopeChange('all')}
                      className="min-h-9 touch-or-compact:min-h-11"
                    >
                      Search all folders
                    </Button>
                  ),
                }
              : {})}
        />
      ) : (
        <ul className="max-h-64 divide-y divide-border overflow-y-auto rounded-lg border border-border">
          {filteredPast.map((native) => {
            const targetCwd = (native.cwd && native.cwd.trim() !== '' ? native.cwd : cwd).trim();
            return (
              <li key={native.nativeId} className="flex items-center gap-2 px-3 py-2">
                <div className="min-w-0 flex-1">
                  <div className="truncate text-ui-sm font-medium text-foreground">
                    {native.title ?? native.nativeId}
                  </div>
                  <div className="flex items-center gap-1.5 truncate font-mono text-ui-2xs text-muted-foreground">
                    {targetCwd !== '' ? (
                      <span className="truncate" title={targetCwd}>
                        {shortPath(targetCwd, 3)}
                      </span>
                    ) : (
                      <span>No folder recorded — enter one in New conversation</span>
                    )}
                    {native.updatedAt !== undefined ? (
                      <>
                        {targetCwd !== '' ? <span aria-hidden="true">·</span> : null}
                        <span className="shrink-0">{formatRelativeTime(native.updatedAt)}</span>
                      </>
                    ) : null}
                  </div>
                </div>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={resumingId !== null || targetCwd === ''}
                  onClick={() => onResume(native.nativeId, native.cwd, native.title)}
                >
                  {resumingId === native.nativeId ? 'Resuming…' : 'Resume'}
                </Button>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}
