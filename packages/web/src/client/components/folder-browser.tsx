import { ArrowUp, Check, FolderSimple, GitBranch, House, Plus } from '@phosphor-icons/react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { IconButton } from '@/components/icon-button.tsx';
import { SearchInput } from '@/components/search-input.tsx';
import { Alert, AlertDescription } from '@/components/ui/alert.tsx';
import { Badge } from '@/components/ui/badge.tsx';
import { Button } from '@/components/ui/button.tsx';
import { Skeleton } from '@/components/ui/skeleton.tsx';
import { cn } from '@/lib/utils.ts';
import type { FsDirsResponse } from '../../shared/api.ts';
import { shortPath } from '../lib/format.ts';

export interface FolderBrowserProps {
  loadDirs: (path?: string) => Promise<FsDirsResponse>;
  initialPath?: string | undefined;
  /** Paths already selected / attached (shown with a Check mark). */
  selectedPaths?: readonly string[] | undefined;
  /** Label on the current-directory confirm button. */
  selectCurrentLabel?: string | undefined;
  onSelect: (path: string) => void;
  className?: string | undefined;
}

/**
 * Interactive server-side directory browser built from shadcn primitives so users
 * can visually pick single or multiple folders (and spot git repos/worktrees)
 * instead of typing raw paths from memory.
 */
export function FolderBrowser({
  loadDirs,
  initialPath,
  selectedPaths = [],
  selectCurrentLabel = 'Add current',
  onSelect,
  className,
}: FolderBrowserProps) {
  const [data, setData] = useState<FsDirsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState('');

  const visit = useCallback(
    (target?: string) => {
      setLoading(true);
      setError(null);
      void loadDirs(target)
        .then((next) => {
          setData(next);
          setFilter('');
        })
        .catch((caught: unknown) => {
          setError(caught instanceof Error ? caught.message : String(caught));
        })
        .finally(() => {
          setLoading(false);
        });
    },
    [loadDirs],
  );

  useEffect(() => {
    visit(initialPath);
  }, [initialPath, visit]);

  const selectedSet = useMemo(() => new Set(selectedPaths), [selectedPaths]);

  const visibleEntries = useMemo(() => {
    const entries = data?.entries ?? [];
    const q = filter.trim().toLowerCase();
    if (q === '') return entries;
    return entries.filter((entry) => entry.name.toLowerCase().includes(q));
  }, [data?.entries, filter]);

  const currentSelected = data !== null && selectedSet.has(data.path);

  return (
    <div
      data-slot="folder-browser"
      className={cn('rounded-lg border border-border bg-background/80 p-2.5 space-y-2', className)}
    >
      <div className="flex flex-wrap items-center gap-1.5">
        <IconButton
          label="Parent folder"
          size="icon-sm"
          disabled={loading || data?.parent === null || data === null}
          className="touch-or-compact:min-h-8 touch-or-compact:min-w-8"
          onClick={() => {
            if (data?.parent) visit(data.parent);
          }}
        >
          <ArrowUp size={13} aria-hidden="true" />
        </IconButton>
        <IconButton
          label="Home folder"
          size="icon-sm"
          disabled={loading || data === null}
          className="touch-or-compact:min-h-8 touch-or-compact:min-w-8"
          onClick={() => {
            if (data) visit(data.home);
          }}
        >
          <House size={13} aria-hidden="true" />
        </IconButton>
        <div
          className="min-w-[8rem] flex-1 truncate rounded-md bg-muted/50 px-2 py-1 font-mono text-ui-xs text-muted-foreground"
          title={data?.path ?? initialPath ?? ''}
        >
          {data ? shortPath(data.path, 4) : 'Loading…'}
        </div>
        {data === null ? null : (
          <Button
            type="button"
            variant={currentSelected ? 'secondary' : 'outline'}
            size="xs"
            onClick={() => onSelect(data.path)}
            className="shrink-0 gap-1 touch-or-compact:min-h-8"
          >
            {currentSelected ? <Check size={11} aria-hidden="true" /> : <Plus size={11} aria-hidden="true" />}
            <span>{currentSelected ? 'Added' : selectCurrentLabel}</span>
          </Button>
        )}
      </div>

      <SearchInput
        value={filter}
        onValueChange={setFilter}
        placeholder="Filter folders here…"
        aria-label="Filter subfolders"
        clearLabel="Clear folder filter"
      />

      {error === null ? null : (
        <Alert variant="destructive" className="px-2.5 py-1.5">
          <AlertDescription className="text-ui-xs">{error}</AlertDescription>
        </Alert>
      )}

      {loading && data === null ? (
        <div className="space-y-1.5 py-1">
          <Skeleton className="h-7 w-full" />
          <Skeleton className="h-7 w-full" />
          <Skeleton className="h-7 w-full" />
        </div>
      ) : visibleEntries.length === 0 ? (
        <div className="py-4 text-center text-ui-xs text-muted-foreground">
          {filter.trim() !== '' ? 'No matching subfolders.' : 'No subfolders inside this directory.'}
        </div>
      ) : (
        <ul className="max-h-44 divide-y divide-border/60 overflow-y-auto rounded-md border border-border/80">
          {visibleEntries.map((entry) => {
            const isPicked = selectedSet.has(entry.path);
            return (
              <li key={entry.path} className="flex items-center gap-1.5 px-1.5 py-1">
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  onClick={() => visit(entry.path)}
                  title={`Open ${entry.path}`}
                  className="h-7 min-h-0 touch-or-compact:min-h-9 min-w-0 flex-1 justify-start gap-1.5 px-1.5 text-left font-normal"
                >
                  {entry.isWorktree ? (
                    <GitBranch size={13} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                  ) : (
                    <FolderSimple size={13} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                  )}
                  <span className="min-w-0 flex-1 truncate text-ui-xs font-medium text-foreground">
                    {entry.name}
                  </span>
                  {entry.isWorktree ? (
                    <Badge variant="outline" size="sm" className="shrink-0 text-[10px]">
                      worktree
                    </Badge>
                  ) : entry.isGitRepo ? (
                    <Badge variant="secondary" size="sm" className="shrink-0 text-[10px]">
                      git
                    </Badge>
                  ) : null}
                </Button>
                <IconButton
                  label={isPicked ? `${entry.name} already added` : `Add ${entry.name}`}
                  size="icon-sm"
                  onClick={() => onSelect(entry.path)}
                  className={cn(
                    'size-6 shrink-0 touch-or-compact:min-h-8 touch-or-compact:min-w-8',
                    isPicked ? 'text-foreground' : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  {isPicked ? (
                    <Check size={12} weight="bold" aria-hidden="true" />
                  ) : (
                    <Plus size={12} aria-hidden="true" />
                  )}
                </IconButton>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
