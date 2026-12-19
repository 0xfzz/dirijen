import { DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel } from '@dirijen/web-sdk/ui';
import { HarnessLabel } from '../lib/harness-meta.tsx';
import type { SplitCandidate } from './thread-header.tsx';

interface SplitCandidateMenuItemsProps {
  readonly candidates: readonly SplitCandidate[];
  readonly itemDataUi?: string | undefined;
  readonly onSelect: (sessionId: string) => void;
}

/**
 * Renders unassigned split-pane candidates inside a `DropdownMenuContent` /
 * `DropdownMenuSubContent`, grouping Dirijen-created sessions above imported
 * harness history whenever both origins exist.
 */
export function SplitCandidateMenuItems({ candidates, itemDataUi, onSelect }: SplitCandidateMenuItemsProps) {
  const hasNativeGroup =
    candidates.some((candidate) => candidate.origin === 'native') &&
    candidates.some((candidate) => candidate.origin !== 'native');

  return (
    <>
      {(['dirijen', 'native'] as const).map((origin) => {
        const group = candidates.filter((candidate) => (candidate.origin ?? 'dirijen') === origin);
        if (group.length === 0) return null;
        return (
          <DropdownMenuGroup key={origin} data-origin={origin}>
            {hasNativeGroup ? (
              <DropdownMenuLabel className="text-ui-2xs text-muted-foreground">
                {origin === 'dirijen' ? 'Added in Dirijen' : 'Imported from harness history'}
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
                    className="inline-flex shrink-0 items-center gap-1 text-ui-2xs text-muted-foreground"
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
      })}
    </>
  );
}
