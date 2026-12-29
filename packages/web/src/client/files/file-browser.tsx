import type { SessionDirEntry, SessionFilesListData } from '@dirijen/web-sdk';
import { buildPromptReference, classifyFile, referencePath } from '@dirijen/web-sdk';
import type { FilesApi } from '@dirijen/web-sdk/client';
import { describeError } from '@dirijen/web-sdk/client';
import {
  ActionBar,
  Alert,
  AlertDescription,
  Badge,
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  EmptyState,
  formatFileSize,
  IconButton,
  ScrollArea,
  SearchInput,
  useToast,
} from '@dirijen/web-sdk/ui';
import { copyToClipboard } from '@dirijen/web-sdk/ui/format';
import { cn } from '@dirijen/web-sdk/ui/utils';
import {
  ArrowCounterClockwise,
  At,
  CaretDown,
  CaretRight,
  Check,
  Copy,
  Eye,
  File,
  FolderSimple,
  FunnelSimple,
  SpinnerGap,
} from '@phosphor-icons/react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { mentionInComposer } from '@/lib/composer-mention.ts';
import { handleRovingItemFocus, handleRovingListKeyDown } from '@/lib/roving-focus.ts';
import { useFilesApi } from '../hooks/app-context.tsx';
import { type FileRef, fileKindIcon } from './file-preview.tsx';

interface FileBrowserProps {
  sessionId: string;
  root: string;
  selectedPath?: string | null | undefined;
  path: string;
  onPathChange: (path: string) => void;
  hidden: boolean;
  onHiddenChange: (hidden: boolean) => void;
  query: string;
  onQueryChange: (query: string) => void;
  dirtyStatusByPath?: ReadonlyMap<string, string> | undefined;
  onOpenFile: (file: FileRef) => void;
  /** Optional injected port; gallery and plugins can render against deterministic fixtures. */
  filesApi?: FilesApi | undefined;
}

function breadcrumbParts(path: string): Array<{ label: string; path: string }> {
  if (path === '') return [];
  return path.split('/').map((segment, index, parts) => ({
    label: segment,
    path: parts.slice(0, index + 1).join('/'),
  }));
}

export function FileBrowser({
  sessionId,
  root,
  selectedPath,
  path,
  onPathChange,
  hidden,
  onHiddenChange,
  query,
  onQueryChange,
  dirtyStatusByPath,
  onOpenFile,
  filesApi,
}: FileBrowserProps) {
  const liveFilesApi = useFilesApi();
  const client = filesApi ?? liveFilesApi;
  const toast = useToast();
  const breadcrumbNavRef = useRef<HTMLElement>(null);
  const [listing, setListing] = useState<SessionFilesListData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [matches, setMatches] = useState<Array<{ path: string; name: string }>>([]);
  const [searchPending, setSearchPending] = useState(false);
  const [searchTruncated, setSearchTruncated] = useState(false);

  const loadDirectory = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await client.sessionFilesList(sessionId, { path, hidden });
      setListing(res);
    } catch (err: unknown) {
      setError(describeError(err, 'Unable to list files'));
      setListing(null);
    } finally {
      setLoading(false);
    }
  }, [client, hidden, path, sessionId]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    void client
      .sessionFilesList(sessionId, { path, hidden })
      .then((res) => {
        if (!cancelled) setListing(res);
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(describeError(err, 'Unable to list files'));
          setListing(null);
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [client, hidden, path, sessionId]);

  useEffect(() => {
    const trimmed = query.trim();
    if (trimmed === '') {
      setMatches([]);
      setSearchPending(false);
      setSearchTruncated(false);
      return;
    }
    let cancelled = false;
    setSearchPending(true);
    const timer = setTimeout(() => {
      void client
        .sessionFilesSearch(sessionId, trimmed)
        .then((res) => {
          if (cancelled) return;
          setMatches(res.matches);
          setSearchTruncated(res.truncated);
        })
        .catch(() => {
          if (!cancelled) setMatches([]);
        })
        .finally(() => {
          if (!cancelled) setSearchPending(false);
        });
    }, 180);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [client, query, sessionId]);

  const searching = query.trim() !== '';
  const crumbs = breadcrumbParts(path);
  const searchHasActive = matches.some((match) => match.path === selectedPath);
  const listingHasActive = listing?.entries.some((entry) => entry.path === selectedPath) ?? false;

  const openEntryFile = (entry: SessionDirEntry): void => {
    onOpenFile({
      path: entry.path,
      name: entry.name,
      fileKind: entry.fileKind ?? classifyFile(entry.name),
      size: entry.size,
      mtimeMs: entry.mtimeMs,
    });
  };

  const quickMention = (relPath: string, name: string): void => {
    const ref = buildPromptReference({
      kind: 'file',
      label: referencePath(root, relPath),
      name,
      token: `@${relPath}`,
    });
    if (ref === null) return;
    mentionInComposer(ref);
    toast.push(`Added ${name} to prompt`, 'info');
  };

  useEffect(() => {
    void path;
    const nav = breadcrumbNavRef.current;
    if (!nav) return;
    nav.scrollLeft = nav.scrollWidth;
  }, [path]);

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col bg-sidebar/40" data-ui="files-browser">
      <div className="flex shrink-0 items-center gap-1 min-h-9 border-b border-border bg-background/95 px-3 py-1.5">
        <nav
          ref={breadcrumbNavRef}
          data-no-swipe="true"
          className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto overscroll-x-contain py-0.5"
          aria-label="Current directory"
        >
          <Button
            type="button"
            variant={path === '' ? 'secondary' : 'ghost'}
            size="xs"
            onClick={() => onPathChange('')}
            className="shrink-0 gap-1 touch-or-compact:h-9"
          >
            <FolderSimple size={13} aria-hidden="true" />
            <span>Root</span>
          </Button>
          {crumbs.map((crumb) => (
            <span key={crumb.path} className="inline-flex shrink-0 items-center gap-0.5">
              <CaretRight size={10} className="text-muted-foreground" aria-hidden="true" />
              <Button
                type="button"
                variant={crumb.path === path ? 'secondary' : 'ghost'}
                size="xs"
                onClick={() => onPathChange(crumb.path)}
                className="max-w-32 truncate type-identifier touch-or-compact:h-9"
                title={crumb.path}
              >
                {crumb.label}
              </Button>
            </span>
          ))}
        </nav>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant={hidden ? 'secondary' : 'ghost'}
              size="xs"
              aria-label="File browser options"
              data-ui="file-browser-options"
              className="shrink-0 gap-1 text-muted-foreground hover:text-foreground touch-or-compact:h-9"
            >
              <FunnelSimple size={13} aria-hidden="true" />
              <span className="hidden compact:inline">Options</span>
              <CaretDown size={10} aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-48">
            <DropdownMenuItem data-ui="file-browser-toggle-hidden" onSelect={() => onHiddenChange(!hidden)}>
              <Eye size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
              <span className="flex-1">Show hidden files</span>
              {hidden ? <Check size={13} className="text-primary" aria-hidden="true" /> : null}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onSelect={() => {
                void copyToClipboard(path || root).then((ok) => {
                  if (ok) toast.push('Copied directory path', 'info');
                });
              }}
            >
              <Copy size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
              <span>Copy current path</span>
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => void loadDirectory()}>
              <ArrowCounterClockwise
                size={14}
                className="shrink-0 text-muted-foreground"
                aria-hidden="true"
              />
              <span>Refresh files</span>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <div className="flex shrink-0 items-center border-b border-border px-2.5 py-2">
        <SearchInput
          value={query}
          onValueChange={onQueryChange}
          placeholder="Search filenames…"
          aria-label="Search filenames"
          clearLabel="Clear file search"
          wrapperClassName="min-w-0 flex-1"
          className="h-8 text-ui-xs touch-or-compact:h-9 touch-or-compact:text-ui-xl"
        />
      </div>

      {searching ? (
        <ScrollArea className="min-h-0 flex-1 px-1.5 py-1.5">
          {searchPending ? (
            <div className="flex items-center justify-center gap-2 px-3 py-6 text-ui-xs text-muted-foreground">
              <SpinnerGap size={14} className="animate-spin" aria-hidden="true" />
              <span>Searching workspace files…</span>
            </div>
          ) : matches.length === 0 ? (
            <EmptyState
              variant="list"
              title={`No matches for "${query.trim()}"`}
              action={
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => onQueryChange('')}
                  className="min-h-8 px-2 text-muted-foreground touch-or-compact:min-h-10"
                >
                  Clear search
                </Button>
              }
            />
          ) : (
            <section
              data-roving-list
              aria-label="Search results"
              onKeyDown={handleRovingListKeyDown}
              className="space-y-0.5"
            >
              {matches.map((match, idx) => {
                const active = selectedPath === match.path;
                const isInitialTabStop = active || (!searchHasActive && idx === 0);
                const kind = classifyFile(match.name);
                return (
                  <div
                    key={match.path}
                    className={cn(
                      'group/row flex items-center gap-1 rounded-lg pr-1 transition-colors',
                      active ? 'bg-accent text-accent-foreground' : 'hover:bg-accent/55',
                    )}
                  >
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      role="option"
                      aria-selected={active}
                      data-roving-item
                      tabIndex={isInitialTabStop ? 0 : -1}
                      onFocus={handleRovingItemFocus}
                      onClick={() => onOpenFile({ path: match.path, name: match.name, fileKind: kind })}
                      className="h-auto min-h-8 min-w-0 flex-1 justify-start gap-2 rounded-lg px-2 py-1.5 text-left font-normal hover:bg-transparent touch-or-compact:min-h-11"
                      title={match.path}
                    >
                      <span className="shrink-0 text-muted-foreground">{fileKindIcon(kind, 14)}</span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-ui-xs font-medium text-foreground">
                          {match.name}
                        </span>
                        <span className="block truncate type-identifier text-muted-foreground">
                          {match.path}
                        </span>
                      </span>
                    </Button>
                    <IconButton
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      label={`Mention ${match.name}`}
                      onClick={() => quickMention(match.path, match.name)}
                      className="size-6 shrink-0 text-muted-foreground opacity-0 transition-opacity touch-or-compact:size-10 touch-or-compact:opacity-100 group-hover/row:opacity-100 focus-visible:opacity-100 hover:text-foreground"
                    >
                      <At size={12} aria-hidden="true" />
                    </IconButton>
                  </div>
                );
              })}
              {searchTruncated ? (
                <div className="border-t border-border px-2.5 py-2 text-ui-xs text-muted-foreground">
                  Search limited to the first {matches.length} matches.
                </div>
              ) : null}
            </section>
          )}
        </ScrollArea>
      ) : (
        <ScrollArea className="min-h-0 flex-1 px-1.5 py-1.5">
          {loading ? (
            <div
              role="status"
              className="flex items-center justify-center gap-2 px-3 py-8 text-ui-xs text-muted-foreground"
            >
              <SpinnerGap size={14} className="animate-spin" aria-hidden="true" />
              <span>Loading files…</span>
            </div>
          ) : error !== null ? (
            <div className="p-2">
              <Alert variant="destructive">
                <AlertDescription className="text-ui-xs">{error}</AlertDescription>
              </Alert>
            </div>
          ) : listing !== null && listing.entries.length === 0 ? (
            <EmptyState
              variant="list"
              title="This folder is empty"
              action={
                hidden ? undefined : (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => onHiddenChange(true)}
                    className="min-h-9 gap-1.5 touch-or-compact:min-h-11"
                  >
                    <Eye size={13} aria-hidden="true" />
                    <span>Show hidden files</span>
                  </Button>
                )
              }
            />
          ) : listing !== null ? (
            <section
              data-roving-list
              aria-label="Files"
              onKeyDown={handleRovingListKeyDown}
              className="space-y-0.5"
            >
              {listing.entries.map((entry, idx) => {
                if (entry.kind === 'directory') {
                  return (
                    <Button
                      key={entry.path}
                      type="button"
                      variant="ghost"
                      size="sm"
                      role="option"
                      aria-selected={false}
                      data-roving-item
                      tabIndex={!listingHasActive && idx === 0 ? 0 : -1}
                      onFocus={handleRovingItemFocus}
                      onClick={() => onPathChange(entry.path)}
                      className="h-auto min-h-8 w-full justify-between gap-2 rounded-lg px-2 py-1.5 text-left font-normal hover:bg-accent/55 touch-or-compact:min-h-11"
                      title={entry.path}
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <FolderSimple size={15} className="shrink-0 text-info" aria-hidden="true" />
                        <span className="truncate text-ui-xs font-medium text-foreground">{entry.name}</span>
                      </span>
                      <CaretRight size={12} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                    </Button>
                  );
                }

                if (entry.kind === 'file') {
                  const active = selectedPath === entry.path;
                  const kind = entry.fileKind ?? classifyFile(entry.name);
                  const sizeLabel = formatFileSize(entry.size);
                  const dirtyMark = dirtyStatusByPath?.get(entry.path);
                  return (
                    <div
                      key={entry.path}
                      className={cn(
                        'group/row flex items-center gap-1 rounded-lg pr-1 transition-colors',
                        active ? 'bg-accent text-accent-foreground' : 'hover:bg-accent/55',
                      )}
                    >
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        role="option"
                        aria-selected={active}
                        data-roving-item
                        tabIndex={active || (!listingHasActive && idx === 0) ? 0 : -1}
                        onFocus={handleRovingItemFocus}
                        onClick={() => openEntryFile(entry)}
                        className="h-auto min-h-8 min-w-0 flex-1 justify-between gap-2 rounded-lg px-2 py-1.5 text-left font-normal hover:bg-transparent touch-or-compact:min-h-11"
                        title={entry.path}
                      >
                        <span className="flex min-w-0 items-center gap-2">
                          <span className="shrink-0 text-muted-foreground">{fileKindIcon(kind, 14)}</span>
                          <span className="truncate text-ui-xs font-medium text-foreground">
                            {entry.name}
                          </span>
                        </span>
                        <span className="flex shrink-0 items-center gap-1.5">
                          {dirtyMark !== undefined ? (
                            <Badge variant="warning-subtle" size="xs" mono className="shrink-0">
                              {dirtyMark}
                            </Badge>
                          ) : null}
                          {sizeLabel ? (
                            <span className="text-ui-xs tabular-nums text-muted-foreground">{sizeLabel}</span>
                          ) : null}
                        </span>
                      </Button>
                      <IconButton
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        label={`Mention ${entry.name}`}
                        onClick={() => quickMention(entry.path, entry.name)}
                        className="size-6 shrink-0 text-muted-foreground opacity-0 transition-opacity touch-or-compact:size-10 touch-or-compact:opacity-100 group-hover/row:opacity-100 focus-visible:opacity-100 hover:text-foreground"
                      >
                        <At size={12} aria-hidden="true" />
                      </IconButton>
                      <span className="flex shrink-0 items-center opacity-0 transition-opacity touch-or-compact:opacity-100 group-hover/row:opacity-100 focus-within:opacity-100">
                        <ActionBar
                          location="files.row.menu"
                          scope={{
                            surface: 'files.row',
                            targetId: entry.path,
                            meta: { path: entry.path, name: entry.name, fileKind: kind },
                          }}
                          size="icon-sm"
                        />
                      </span>
                    </div>
                  );
                }

                return (
                  <div
                    key={entry.path}
                    role="presentation"
                    className="flex min-h-8 items-center justify-between gap-2 px-2 py-1.5 text-ui-xs text-subtle-foreground"
                    title={entry.path}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <File size={14} className="shrink-0" aria-hidden="true" />
                      <span className="truncate">{entry.name}</span>
                    </span>
                    <span className="shrink-0 text-ui-xs">symlink</span>
                  </div>
                );
              })}
              {listing.truncated ? (
                <div className="border-t border-border px-2.5 py-2 text-ui-xs text-muted-foreground">
                  Showing first {listing.entries.length} of {listing.total} entries.
                </div>
              ) : null}
            </section>
          ) : null}
        </ScrollArea>
      )}
    </div>
  );
}
