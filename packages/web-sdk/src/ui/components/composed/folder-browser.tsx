import { ArrowUp, Check, FolderPlus, FolderSimple, GitBranch, House, Plus, X } from '@phosphor-icons/react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAsyncResource } from '../../../client/hooks/use-async-resource.ts';
import { describeError } from '../../../client/runtime/errors.ts';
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

function handleFolderListKeyDown(
  event: React.KeyboardEvent<HTMLElement>,
  parent: string | null | undefined,
  visit: (target?: string) => void,
): void {
  if (event.key === 'Backspace' && parent) {
    event.preventDefault();
    visit(parent);
    return;
  }
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
  const items = Array.from(
    event.currentTarget.querySelectorAll<HTMLButtonElement>('[data-folder-open="true"]'),
  );
  if (items.length === 0) return;
  const currentIndex =
    document.activeElement instanceof HTMLButtonElement ? items.indexOf(document.activeElement) : -1;
  event.preventDefault();
  if (event.key === 'Home') {
    items[0]?.focus();
    return;
  }
  if (event.key === 'End') {
    items[items.length - 1]?.focus();
    return;
  }
  const delta = event.key === 'ArrowDown' ? 1 : -1;
  const nextIndex =
    currentIndex === -1
      ? delta > 0
        ? 0
        : items.length - 1
      : (currentIndex + delta + items.length) % items.length;
  items[nextIndex]?.focus();
}

interface FolderEntryRowProps {
  readonly entry: FsDirsResponse['entries'][number];
  readonly isPicked: boolean;
  readonly onOpen: (path: string) => void;
  readonly onSelect: (path: string) => void;
}

function FolderEntryRow({ entry, isPicked, onOpen, onSelect }: FolderEntryRowProps) {
  return (
    <li key={entry.path} className="flex items-center gap-1.5 px-2 py-1">
      <Button
        type="button"
        variant="ghost"
        size="sm"
        data-folder-open="true"
        onClick={() => onOpen(entry.path)}
        title={`Open ${entry.path}`}
        className="min-h-9 min-w-0 flex-1 justify-start gap-2 px-2 text-left font-normal touch-or-compact:min-h-11"
      >
        {entry.isWorktree ? (
          <GitBranch size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
        ) : (
          <FolderSimple size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
        )}
        <span className="min-w-0 flex-1 truncate text-foreground type-identifier">{entry.name}</span>
        {entry.isWorktree ? (
          <Badge variant="outline" size="sm" className="shrink-0">
            worktree
          </Badge>
        ) : entry.isGitRepo ? (
          <Badge variant="secondary" size="sm" className="shrink-0">
            git
          </Badge>
        ) : null}
      </Button>
      <IconButton
        label={isPicked ? `${entry.name} already added` : `Add ${entry.name}`}
        size="icon-sm"
        aria-pressed={isPicked}
        onClick={() => onSelect(entry.path)}
        className={cn(
          'shrink-0 touch-or-compact:size-9',
          isPicked ? 'text-foreground' : 'text-muted-foreground hover:text-foreground',
        )}
      >
        {isPicked ? <Check size={13} aria-hidden="true" /> : <Plus size={13} aria-hidden="true" />}
      </IconButton>
    </li>
  );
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
  const [request, setRequest] = useState<{ readonly path: string | undefined; readonly nonce: number }>({
    path: initialPath,
    nonce: 0,
  });
  const [previousInitialPath, setPreviousInitialPath] = useState<string | undefined>(initialPath);
  if (initialPath !== previousInitialPath) {
    setPreviousInitialPath(initialPath);
    setRequest((previous) => ({ path: initialPath, nonce: previous.nonce + 1 }));
  }
  const requestRef = useRef(request);
  requestRef.current = request;
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const [filter, setFilter] = useState('');
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState('');
  const [creatingBusy, setCreatingBusy] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  const resource = useAsyncResource<FsDirsResponse>({
    load: () => loadDirs(request.path),
    deps: [loadDirs, request],
    formatError: (caught) => describeError(caught, 'Unable to load folders.'),
    onStart: () => {
      setCreateError(null);
    },
    onSuccess: () => {
      setFilter('');
    },
  });
  const data = resource.data ?? null;
  const loading = resource.loading || (data === null && resource.error === null);
  const error = resource.error ?? createError;

  const visit = useCallback((target?: string) => {
    setRequest((previous) => ({ path: target, nonce: previous.nonce + 1 }));
  }, []);

  const selectedSet = useMemo(() => new Set(selectedPaths), [selectedPaths]);

  const visibleEntries = useMemo(() => {
    const entries = data?.entries ?? [];
    const q = filter.trim().toLowerCase();
    if (q === '') return entries;
    return entries.filter((entry) => entry.name.toLowerCase().includes(q));
  }, [data?.entries, filter]);

  const currentSelected = data !== null && selectedSet.has(data.path);
  const refreshing = loading && data !== null;
  const trimmedNewName = newName.trim();
  const createPreviewPath =
    data !== null && trimmedNewName !== ''
      ? `${data.path.endsWith('/') ? data.path : `${data.path}/`}${trimmedNewName}`
      : null;

  const submitCreate = (): void => {
    if (createDir === undefined || data === null || creatingBusy) return;
    const name = newName.trim();
    if (name === '') return;

    const originPath = data.path;
    const activeRequest = requestRef.current;
    setCreatingBusy(true);
    setCreateError(null);
    void createDir(originPath, name)
      .then((next) => {
        if (!mountedRef.current || requestRef.current !== activeRequest) return;
        resource.setData(next);
        setFilter('');
        setNewName('');
        setCreating(false);
        onSelect(next.path);
      })
      .catch((caught: unknown) => {
        if (!mountedRef.current || requestRef.current !== activeRequest) return;
        setCreateError(describeError(caught, 'Unable to create folder.'));
      })
      .finally(() => {
        if (mountedRef.current) setCreatingBusy(false);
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
          className="touch-or-compact:size-9"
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
          className="touch-or-compact:size-9"
        >
          <House size={14} aria-hidden="true" />
        </IconButton>
        <div
          className="flex min-w-32 flex-1 items-center gap-2 select-none rounded-lg bg-muted/65 px-2.5 py-1.5 text-muted-foreground type-identifier"
          title={data?.path ?? initialPath ?? ''}
          aria-busy={refreshing ? true : undefined}
        >
          <span className="min-w-0 flex-1 line-clamp-2 break-all">{data ? data.path : 'Loading…'}</span>
          {refreshing ? (
            <span role="status" className="shrink-0 text-muted-foreground type-caption">
              Reading…
            </span>
          ) : null}
        </div>
        {data === null ? null : (
          <Button
            type="button"
            variant={currentSelected ? 'secondary' : 'outline'}
            size="xs"
            onClick={() => onSelect(data.path)}
            className="shrink-0 gap-1 touch-or-compact:h-9"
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
              setCreateError(null);
            }}
            className="shrink-0 gap-1.5 touch-or-compact:h-11"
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
          className="space-y-1"
        >
          <div className="flex items-center gap-1.5">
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
              className="h-8 min-w-0 flex-1 text-ui-sm touch-or-compact:h-11 touch-or-compact:text-ui-xl"
              aria-invalid={createError !== null ? true : undefined}
            />
            <Button
              type="submit"
              size="sm"
              loading={creatingBusy}
              disabled={trimmedNewName === '' || creatingBusy}
              className="touch-or-compact:h-11"
            >
              {creatingBusy ? 'Creating…' : 'Create'}
            </Button>
          </div>
          {createPreviewPath !== null ? (
            <p className="truncate px-1 text-muted-foreground type-caption">
              Creates <span className="text-foreground type-identifier">{createPreviewPath}</span>
            </p>
          ) : null}
        </form>
      ) : null}

      {error === null ? null : (
        <Alert variant="destructive" className="flex items-center justify-between gap-2 px-2.5 py-1.5">
          <AlertDescription>{error}</AlertDescription>
          {resource.error !== null ? (
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={() => visit(request.path)}
              className="shrink-0 touch-or-compact:h-9"
            >
              Retry
            </Button>
          ) : null}
        </Alert>
      )}

      {loading && data === null ? (
        <div className="space-y-1.5 py-1">
          <Skeleton className="h-7 w-full" />
          <Skeleton className="h-7 w-full" />
          <Skeleton className="h-7 w-full" />
        </div>
      ) : visibleEntries.length === 0 ? (
        <div
          aria-busy={refreshing ? true : undefined}
          className={cn(
            'space-y-2 py-4 text-center text-muted-foreground type-caption',
            refreshing && 'opacity-65 transition-opacity',
          )}
        >
          <p>{filter.trim() !== '' ? 'No matching subfolders.' : 'No subfolders inside this directory.'}</p>
          {filter.trim() === '' && (data?.parent || (createDir !== undefined && !creating)) ? (
            <div className="flex flex-wrap items-center justify-center gap-1.5">
              {data?.parent ? (
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  onClick={() => {
                    if (data.parent) visit(data.parent);
                  }}
                  className="gap-1 touch-or-compact:h-9"
                >
                  <ArrowUp size={12} aria-hidden="true" />
                  <span>Go up</span>
                </Button>
              ) : null}
              {createDir !== undefined && !creating ? (
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={loading || data === null || creatingBusy}
                  onClick={() => {
                    setCreating(true);
                    setNewName('');
                    setCreateError(null);
                  }}
                  className="gap-1 touch-or-compact:h-9"
                >
                  <FolderPlus size={12} aria-hidden="true" />
                  <span>New folder</span>
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : (
        // The frame sits outside the scroll viewport so its border stays put while the rows scroll.
        <ListFrame variant="framed">
          <ScrollArea aria-busy={refreshing ? true : undefined} className="max-h-64">
            <div className={cn(refreshing && 'opacity-65 transition-opacity')}>
              <ListFrame
                as="ul"
                variant="bare"
                onKeyDown={(event) => handleFolderListKeyDown(event, data?.parent, visit)}
              >
                {visibleEntries.map((entry) => (
                  <FolderEntryRow
                    key={entry.path}
                    entry={entry}
                    isPicked={selectedSet.has(entry.path)}
                    onOpen={visit}
                    onSelect={onSelect}
                  />
                ))}
              </ListFrame>
            </div>
          </ScrollArea>
        </ListFrame>
      )}
    </div>
  );
}
