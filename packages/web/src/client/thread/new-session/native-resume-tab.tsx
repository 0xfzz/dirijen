import type { AdapterInfo, AdapterNativeResponse } from '@dirijen/web-sdk';
import {
  Alert,
  Button,
  defineSurface,
  EmptyState,
  IconButton,
  ListFrame,
  SearchInput,
  SegmentedControl,
  Skeleton,
  Spinner,
} from '@dirijen/web-sdk/ui';
import { formatRelativeTime, shortPath } from '@dirijen/web-sdk/ui/format';
import { ClockCounterClockwise, MagnifyingGlass, WarningCircle } from '@phosphor-icons/react';
import { useState } from 'react';
import { HarnessGlyph } from '../../lib/harness-meta.tsx';

interface NativeResumeTabProps {
  readonly adapter: AdapterInfo | undefined;
  readonly canResume: boolean;
  readonly resumeQuery: string;
  readonly resumeScope: 'all' | 'folder';
  readonly cwd: string;
  readonly pastLoading: boolean;
  readonly pastError?: string | null | undefined;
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
}

const LOADING_ROW_IDS = ['first', 'second', 'third'] as const;

export const NativeResumeTab = defineSurface('onboarding.resume', NativeResumeTabView);

/**
 * Past-conversation list under the launch deck (FigCraft 03.2 Ready, 03.3 Loading,
 * 03.4 Error). Search and folder scope have no place in the design, so they sit
 * behind a search disclosure in the list header.
 */
function NativeResumeTabView({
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
}: NativeResumeTabProps) {
  const [searchOpen, setSearchOpen] = useState(false);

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

  if (pastLoading) {
    return (
      <div role="status" className="flex flex-col">
        <div className="flex items-center gap-2 border-b border-border-subtle px-4 py-2.5 text-ui-xs text-muted-foreground">
          <Spinner size={13} className="shrink-0" />
          <span>Loading native conversations…</span>
        </div>
        {LOADING_ROW_IDS.map((id) => (
          <div
            key={id}
            className="flex items-center gap-3 border-b border-border-subtle px-4 py-3 last:border-b-0"
          >
            <Skeleton className="size-6 shrink-0 rounded-full" />
            <div className="min-w-0 flex-1 space-y-2">
              <Skeleton className="h-3 w-40" />
              <Skeleton className="h-2.5 w-64 max-w-full" />
            </div>
          </div>
        ))}
      </div>
    );
  }

  if (pastError !== null) {
    return (
      <Alert
        variant="destructive"
        size="feedback"
        className="mx-4 my-3 flex-wrap"
        action={
          onRetryPast === undefined ? undefined : (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onRetryPast}
              className="min-h-9 shrink-0 touch-or-compact:min-h-11"
            >
              Retry
            </Button>
          )
        }
      >
        <WarningCircle size={15} className="shrink-0 text-destructive" aria-hidden="true" />
        <div className="min-w-0 flex-1 text-ui-xs text-foreground">
          <p>Couldn’t load native conversations. Check the assistant connection and try again.</p>
          <p className="truncate text-muted-foreground">{pastError}</p>
        </div>
      </Alert>
    );
  }

  const searchVisible = searchOpen || resumeQuery.trim() !== '';
  const trimmedQuery = resumeQuery.trim();

  return (
    <div className="flex flex-col">
      <div className="flex items-center justify-between gap-2 border-b border-border-subtle px-4 py-2">
        <span className="text-ui-xs text-muted-foreground">
          {`${filteredPast.length} past ${filteredPast.length === 1 ? 'conversation' : 'conversations'}`}
        </span>
        <IconButton
          label="Search past conversations"
          size="icon-sm"
          aria-expanded={searchVisible}
          onClick={() => setSearchOpen((open) => !open)}
          className="size-7 text-muted-foreground hover:text-foreground touch-or-compact:size-9"
        >
          <MagnifyingGlass size={13} aria-hidden="true" />
        </IconButton>
      </div>

      {searchVisible ? (
        <div className="flex flex-wrap items-center gap-2 border-b border-border-subtle px-3 py-2">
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
      ) : null}

      {filteredPast.length === 0 ? (
        <EmptyState
          variant="list"
          title={
            trimmedQuery !== ''
              ? `No matches for "${trimmedQuery}"`
              : resumeScope === 'folder'
                ? 'No past conversations in this folder'
                : 'No past conversations'
          }
          {...(trimmedQuery !== ''
            ? {}
            : {
                hint:
                  resumeScope === 'folder'
                    ? `No past conversations found in ${shortPath(cwd.trim() || '.', 2)}.`
                    : 'No past conversations found.',
              })}
          {...(trimmedQuery !== ''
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
        <ListFrame as="ul" variant="bare" maxHeight="md">
          {filteredPast.map((native) => {
            const targetCwd = (native.cwd && native.cwd.trim() !== '' ? native.cwd : cwd).trim();
            return (
              <li
                key={native.nativeId}
                className="flex items-center gap-3 border-b border-border-subtle px-4 py-3 last:border-b-0"
              >
                {adapter === undefined ? null : (
                  <HarnessGlyph adapterId={adapter.id} size={16} className="shrink-0" />
                )}
                <div className="min-w-0 flex-1">
                  <div className="truncate text-ui-sm font-medium text-foreground">
                    {native.title ?? native.nativeId}
                  </div>
                  <div className="flex min-w-0 items-center gap-1.5 text-ui-xs text-muted-foreground">
                    {adapter === undefined ? null : (
                      <>
                        <span className="shrink-0">{adapter.name}</span>
                        <span aria-hidden="true">·</span>
                      </>
                    )}
                    {native.updatedAt === undefined ? null : (
                      <>
                        <span className="shrink-0">{formatRelativeTime(native.updatedAt)}</span>
                        <span aria-hidden="true">·</span>
                      </>
                    )}
                    {targetCwd !== '' ? (
                      <span className="truncate" title={targetCwd}>
                        {shortPath(targetCwd, 3)}
                      </span>
                    ) : (
                      <span className="truncate">No folder recorded — choose one in the folder selector</span>
                    )}
                  </div>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="shrink-0"
                  disabled={resumingId !== null || targetCwd === ''}
                  onClick={() => onResume(native.nativeId, native.cwd, native.title)}
                >
                  {resumingId === native.nativeId ? 'Resuming…' : 'Resume'}
                </Button>
              </li>
            );
          })}
        </ListFrame>
      )}
    </div>
  );
}
