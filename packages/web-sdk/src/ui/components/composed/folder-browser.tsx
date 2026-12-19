import { ArrowUp, Check, FolderPlus, FolderSimple, GitBranch, House, Plus, X } from '@phosphor-icons/react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { FsDirsResponse } from '../../../contracts/index.ts';
import { cn } from '../../lib/utils.ts';
import { IconButton } from '../icon-button.tsx';
import { ListFrame } from '../list-frame.tsx';
import { SearchInput } from '../search-input.tsx';
import { Alert, AlertDescription } from '../ui/alert.tsx';
import { Badge } from '../ui/badge.tsx';
import { Button } from '../ui/button.tsx';
import { Input } from '../ui/input.tsx';
import { ScrollArea } from '../ui/scroll-area.tsx';
import { Skeleton } from '../ui/skeleton.tsx';

export interface FolderBrowserProps {
  loadDirs: (path?: string) => Promise<FsDirsResponse>;
  /** Create a folder and return its listing. When omitted, the "New folder" action is hidden. */
  createDir?: ((parent: string, name: string) => Promise<FsDirsResponse>) | undefined;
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
  createDir,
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
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState('');
  const [creatingBusy, setCreatingBusy] = useState(false);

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

  const submitCreate = (): void => {
    if (createDir === undefined || data === null || creatingBusy) return;
    const name = newName.trim();
    if (name === '') return;

    setCreatingBusy(true);
    setError(null);
    void createDir(data.path, name)
      .then((next) => {
        setData(next);
        setFilter('');
        setNewName('');
        setCreating(false);
        onSelect(next.path);
      })
      .catch((caught: unknown) => {
        setError(caught instanceof Error ? caught.message : String(caught));
      })
      .finally(() => {
        setCreatingBusy(false);
      });
  };

  return (
    <div data-slot="folder-browser" className={cn('space-y-2.5', className)}>
      <div className="flex flex-wrap items-center gap-1.5">
        <IconButton
          label="Parent folder"
          size="icon-sm"
          disabled={loading || data?.parent === null || data === null}
          onClick={() => {
            if (data?.parent) visit(data.parent);
          }}
        >
          <ArrowUp size={14} aria-hidden="true" />
        </IconButton>
        <IconButton
          label="Home folder"
          size="icon-sm"
          disabled={loading || data === null}
          onClick={() => {
            if (data) visit(data.home);
          }}
        >
          <House size={14} aria-hidden="true" />
        </IconButton>
        <div
          className="min-w-32 flex-1 select-none rounded-lg bg-muted/65 px-2.5 py-1.5 font-mono text-ui-xs text-muted-foreground"
          title={data?.path ?? initialPath ?? ''}
        >
          <span className="line-clamp-2 break-all">{data ? data.path : 'Loading…'}</span>
        </div>
        {data === null ? null : (
          <Button
            type="button"
            variant={currentSelected ? 'secondary' : 'outline'}
            size="xs"
            onClick={() => onSelect(data.path)}
            className="shrink-0 gap-1"
          >
            {currentSelected ? <Check size={12} aria-hidden="true" /> : <Plus size={12} aria-hidden="true" />}
            <span>{currentSelected ? 'Added' : selectCurrentLabel}</span>
          </Button>
        )}
      </div>

      <div className="flex items-center gap-1.5">
        <SearchInput
          value={filter}
          onValueChange={setFilter}
          placeholder="Filter folders here…"
          aria-label="Filter subfolders"
          clearLabel="Clear folder filter"
          wrapperClassName="min-w-0 flex-1"
        />
        {createDir === undefined ? null : (
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-expanded={creating}
            aria-label={creating ? 'Cancel new folder' : 'New folder'}
            disabled={loading || data === null || creatingBusy}
            onClick={() => {
              setCreating((prev) => !prev);
              setNewName('');
              setError(null);
            }}
            className="shrink-0 gap-1.5 coarse:h-11"
          >
            {creating ? <X size={13} aria-hidden="true" /> : <FolderPlus size={13} aria-hidden="true" />}
            <span>{creating ? 'Cancel' : 'New folder'}</span>
          </Button>
        )}
      </div>

      {creating && createDir !== undefined ? (
        <form
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            // Radix portals keep React event bubbling through the composer form.
            event.stopPropagation();
            submitCreate();
          }}
          className="flex items-center gap-1.5"
        >
          <Input
            autoFocus
            value={newName}
            onChange={(event) => setNewName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                setCreating(false);
                setNewName('');
              }
            }}
            placeholder="New folder name…"
            aria-label="New folder name"
            spellCheck={false}
            autoComplete="off"
            disabled={creatingBusy}
            className="h-8 min-w-0 flex-1 text-ui-xs touch-or-compact:text-ui-xl coarse:h-11"
          />
          <Button
            type="submit"
            size="sm"
            disabled={newName.trim() === '' || creatingBusy}
            className="coarse:h-11"
          >
            {creatingBusy ? 'Creating…' : 'Create'}
          </Button>
        </form>
      ) : null}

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
        <ScrollArea className="max-h-64 rounded-xl bg-card">
          <ListFrame as="ul" variant="bare">
            {visibleEntries.map((entry) => {
              const isPicked = selectedSet.has(entry.path);
              return (
                <li key={entry.path} className="flex items-center gap-1.5 px-2 py-1">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => visit(entry.path)}
                    title={`Open ${entry.path}`}
                    className="min-h-9 min-w-0 flex-1 justify-start gap-2 px-2 text-left font-normal coarse:min-h-11"
                  >
                    {entry.isWorktree ? (
                      <GitBranch size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                    ) : (
                      <FolderSimple size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                    )}
                    <span className="min-w-0 flex-1 truncate text-ui-sm font-medium text-foreground">
                      {entry.name}
                    </span>
                    {entry.isWorktree ? (
                      <Badge variant="outline" size="sm" className="shrink-0 text-ui-xs">
                        worktree
                      </Badge>
                    ) : entry.isGitRepo ? (
                      <Badge variant="secondary" size="sm" className="shrink-0 text-ui-xs">
                        git
                      </Badge>
                    ) : null}
                  </Button>
                  <IconButton
                    label={isPicked ? `${entry.name} already added` : `Add ${entry.name}`}
                    size="icon-sm"
                    onClick={() => onSelect(entry.path)}
                    className={cn(
                      'shrink-0',
                      isPicked ? 'text-foreground' : 'text-muted-foreground hover:text-foreground',
                    )}
                  >
                    {isPicked ? (
                      <Check size={13} aria-hidden="true" />
                    ) : (
                      <Plus size={13} aria-hidden="true" />
                    )}
                  </IconButton>
                </li>
              );
            })}
          </ListFrame>
        </ScrollArea>
      )}
    </div>
  );
}
