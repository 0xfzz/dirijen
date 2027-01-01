import { APP_NAME } from '@dirijen/web-sdk';
import {
  Button,
  defineSurface,
  EmptyState,
  SearchInput,
  Sheet,
  SheetBody,
  SheetClose,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@dirijen/web-sdk/ui';
import { useEffect, useState } from 'react';
import { HarnessLabel } from '../lib/harness-meta.tsx';
import type { SplitCandidate } from './split-candidates.ts';

interface SplitCandidateSheetProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly candidates: readonly SplitCandidate[];
  readonly onSelect: (sessionId: string) => void;
}

export const SplitCandidateSheet = defineSurface('thread.addToPane', SplitCandidateSheetView);

/** Searchable compact picker kept out of the conversation lifecycle dropdown. */
function SplitCandidateSheetView({ open, onOpenChange, candidates, onSelect }: SplitCandidateSheetProps) {
  const [query, setQuery] = useState('');
  useEffect(() => {
    if (!open) setQuery('');
  }, [open]);

  const needle = query.trim().toLowerCase();
  const filtered =
    needle === ''
      ? candidates
      : candidates.filter(
          (candidate) =>
            candidate.title.toLowerCase().includes(needle) ||
            candidate.adapterId.toLowerCase().includes(needle),
        );
  const hasNativeGroup =
    filtered.some((candidate) => candidate.origin === 'native') &&
    filtered.some((candidate) => candidate.origin !== 'native');

  return (
    <Sheet open={open} onOpenChange={onOpenChange} side="bottom" size="content" data-ui="add-to-pane-sheet">
      <SheetHeader>
        <div className="min-w-0 flex-1">
          <SheetTitle>Add to pane</SheetTitle>
          <SheetDescription>Choose a conversation to open beside this one.</SheetDescription>
        </div>
        <SheetClose label="Close add to pane" />
      </SheetHeader>
      <div className="shrink-0 border-b border-border px-3 py-2">
        <SearchInput
          autoFocus
          aria-label="Filter conversations to add"
          value={query}
          onValueChange={setQuery}
          placeholder="Search conversations…"
          clearLabel="Clear conversation filter"
          className="h-11"
        />
      </div>
      <SheetBody className="p-2">
        {filtered.length === 0 ? (
          <EmptyState variant="list" title="No matching conversations" hint="Try another title or harness." />
        ) : (
          (['dirijen', 'native'] as const).map((origin) => {
            const group = filtered.filter((candidate) => (candidate.origin ?? 'dirijen') === origin);
            if (group.length === 0) return null;
            return (
              <section
                key={origin}
                aria-label={origin === 'dirijen' ? `Added in ${APP_NAME}` : 'Harness history'}
              >
                {hasNativeGroup ? (
                  <h3 className="m-0 px-2 py-1.5 type-caption text-muted-foreground">
                    {origin === 'dirijen' ? `Added in ${APP_NAME}` : 'Imported from harness history'}
                  </h3>
                ) : null}
                <div className="flex flex-col gap-1">
                  {group.map((candidate) => (
                    <Button
                      key={candidate.id}
                      type="button"
                      variant="ghost"
                      size="sm"
                      data-ui="add-to-pane-candidate"
                      data-session-id={candidate.id}
                      onClick={() => {
                        onOpenChange(false);
                        onSelect(candidate.id);
                      }}
                      className="min-h-11 w-full justify-between gap-2 px-2 text-left font-normal"
                    >
                      <span className="min-w-0 flex-1 truncate">{candidate.title}</span>
                      <HarnessLabel
                        adapterId={candidate.adapterId}
                        size={12}
                        className="shrink-0 text-muted-foreground [&>span:last-child]:max-w-24 [&>span:last-child]:truncate"
                      />
                    </Button>
                  ))}
                </div>
              </section>
            );
          })
        )}
      </SheetBody>
    </Sheet>
  );
}
