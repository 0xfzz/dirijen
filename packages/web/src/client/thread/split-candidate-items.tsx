import { APP_NAME } from '@dirijen/web-sdk';
import {
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  defineSurface,
  SearchInput,
} from '@dirijen/web-sdk/ui';
import { useState } from 'react';
import { HarnessLabel } from '../lib/harness-meta.tsx';
import type { SplitCandidate } from './thread-header.tsx';

interface SplitCandidateMenuItemsProps {
  readonly candidates: readonly SplitCandidate[];
  readonly itemDataUi?: string | undefined;
  readonly onSelect: (sessionId: string) => void;
}

export const SplitCandidateMenuItems = defineSurface('pane.candidateItems', SplitCandidateMenuItemsView);

/**
 * Renders unassigned split-pane candidates inside a `DropdownMenuContent` /
 * `DropdownMenuSubContent`, grouping Dirijen-created sessions above imported
 * harness history whenever both origins exist.
 */
function SplitCandidateMenuItemsView({ candidates, itemDataUi, onSelect }: SplitCandidateMenuItemsProps) {
  const [query, setQuery] = useState('');
  const showSearch = candidates.length > 6;
  const trimmed = query.trim().toLowerCase();
  const filtered =
    !showSearch || trimmed === ''
      ? candidates
      : candidates.filter(
          (candidate) =>
            candidate.title.toLowerCase().includes(trimmed) ||
            candidate.adapterId.toLowerCase().includes(trimmed),
        );
  const hasNativeGroup =
    filtered.some((candidate) => candidate.origin === 'native') &&
    filtered.some((candidate) => candidate.origin !== 'native');

  return (
    <>
      {showSearch ? (
        <div className="sticky top-0 z-10 border-b border-border bg-popover px-1.5 py-1.5">
          <SearchInput
            aria-label="Filter conversations"
            value={query}
            onValueChange={setQuery}
            onKeyDown={(event) => {
              if (event.key !== 'Escape') event.stopPropagation();
            }}
            placeholder="Search conversations…"
            wrapperClassName="w-full"
            className="h-7 text-ui-xs touch-or-compact:h-9"
          />
        </div>
      ) : null}
      {filtered.length === 0 ? (
        <div className="px-2 py-3 text-center text-ui-xs text-muted-foreground">
          No matching conversations.
        </div>
      ) : (
        (['dirijen', 'native'] as const).map((origin) => {
          const group = filtered.filter((candidate) => (candidate.origin ?? 'dirijen') === origin);
          if (group.length === 0) return null;
          return (
            <DropdownMenuGroup key={origin} data-origin={origin}>
              {hasNativeGroup ? (
                <DropdownMenuLabel className="text-ui-xs text-muted-foreground">
                  {origin === 'dirijen' ? `Added in ${APP_NAME}` : 'Imported from harness history'}
                </DropdownMenuLabel>
              ) : null}
              {group.map((candidate) => (
                <DropdownMenuItem
                  key={candidate.id}
                  data-ui={itemDataUi}
                  data-session-id={candidate.id}
                  onSelect={() => onSelect(candidate.id)}
                >
                  <div className="flex min-w-0 flex-1 items-center gap-2">
                    <span className="min-w-0 flex-1 truncate text-ui-sm">{candidate.title}</span>
                    <span
                      title={`Harness id: ${candidate.adapterId}`}
                      className="inline-flex shrink-0 items-center gap-1 text-ui-xs text-muted-foreground"
                    >
                      <HarnessLabel
                        adapterId={candidate.adapterId}
                        size={12}
                        className="max-w-20 [&>span:last-child]:min-w-0 [&>span:last-child]:truncate"
                      />
                    </span>
                  </div>
                </DropdownMenuItem>
              ))}
            </DropdownMenuGroup>
          );
        })
      )}
    </>
  );
}
