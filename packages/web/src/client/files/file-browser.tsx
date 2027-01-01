import type { SessionDirEntry, SessionFilesListData } from '@dirijen/web-sdk';
import { buildPromptReference, classifyFile, referencePath } from '@dirijen/web-sdk';
import type { FilesApi } from '@dirijen/web-sdk/client';
import { describeError } from '@dirijen/web-sdk/client';
import { useCompactViewport } from '@dirijen/web-sdk/client/hooks/use-compact-viewport';
import {
  Alert,
  AlertDescription,
  Button,
  defineSurface,
  EmptyState,
  LoadingState,
  PanelHeaderBar,
  ScrollArea,
  SearchInput,
  useToast,
} from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { ArrowCounterClockwise, CaretRight, Eye, FolderOpen, FolderSimple } from '@phosphor-icons/react';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { mentionInComposer } from '@/lib/composer-mention.ts';
import { handleRovingListKeyDown } from '@/lib/roving-focus.ts';
import { useFilesApi } from '../hooks/app-context.tsx';
import { PanelStateCard } from '../panels/panel-state-card.tsx';
import {
  DirectoryRow,
  FileBrowserOptionsMenu,
  FileRow,
  OtherEntryRow,
  SearchResultRow,
} from './file-browser-parts.tsx';
import type { FileRef } from './file-preview.tsx';
import {
  MobileBreadcrumbBar,
  MobileFileRow,
  MobileFolderRow,
  MobileListingState,
} from './mobile-file-rows.tsx';

/** What the directory listing is doing; the panel reads this to decide which facts to show. */
export type FileListingStatus = 'loading' | 'error' | 'empty' | 'ready';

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
  /** Reports the listing state so the panel can show the facts each state calls for. */
  onListingStatusChange?: ((status: FileListingStatus) => void) | undefined;
  /** Rendered under the error card (the design puts the assistant fact there). */
  errorFooter?: ReactNode | undefined;
}

function breadcrumbParts(path: string): Array<{ label: string; path: string }> {
  if (path === '') return [];
  return path.split('/').map((segment, index, parts) => ({
    label: segment,
    path: parts.slice(0, index + 1).join('/'),
  }));
}

export const FileBrowser = defineSurface('files.browser', FileBrowserView);

function FileBrowserView({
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
  onListingStatusChange,
  errorFooter,
}: FileBrowserProps) {
  const liveFilesApi = useFilesApi();
  const client = filesApi ?? liveFilesApi;
  const compact = useCompactViewport();
  const toast = useToast();
  const breadcrumbNavRef = useRef<HTMLElement>(null);
  const [listing, setListing] = useState<SessionFilesListData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [matches, setMatches] = useState<Array<{ path: string; name: string }>>([]);
  const [searchPending, setSearchPending] = useState(false);
  const [searchTruncated, setSearchTruncated] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [searchRetryNonce, setSearchRetryNonce] = useState(0);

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
    void searchRetryNonce;
    const trimmed = query.trim();
    if (trimmed === '') {
      setMatches([]);
      setSearchPending(false);
      setSearchTruncated(false);
      setSearchError(null);
      return;
    }
    let cancelled = false;
    setSearchPending(true);
    setSearchError(null);
    const timer = setTimeout(() => {
      void client
        .sessionFilesSearch(sessionId, trimmed)
        .then((res) => {
          if (cancelled) return;
          setMatches(res.matches);
          setSearchTruncated(res.truncated);
          setSearchError(null);
        })
        .catch((err: unknown) => {
          if (!cancelled) {
            setMatches([]);
            setSearchTruncated(false);
            setSearchError(describeError(err, 'Unable to search files'));
          }
        })
        .finally(() => {
          if (!cancelled) setSearchPending(false);
        });
    }, 180);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [client, query, searchRetryNonce, sessionId]);

  const listingStatus: FileListingStatus = loading
    ? 'loading'
    : error !== null
      ? 'error'
      : listing !== null && listing.entries.length === 0
        ? 'empty'
        : 'ready';
  useEffect(() => {
    onListingStatusChange?.(listingStatus);
  }, [listingStatus, onListingStatusChange]);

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

  const rootLabel = root.split(/[\\/]/).filter(Boolean).pop() ?? root;
  const optionsMenu = (
    <FileBrowserOptionsMenu
      root={root}
      path={path}
      hidden={hidden}
      onHiddenChange={onHiddenChange}
      onRefresh={() => void loadDirectory()}
    />
  );

  const searchBlock = (
    <div
      className={cn('flex shrink-0 items-center', compact ? 'pb-2' : 'border-b border-border px-2.5 py-2')}
    >
      <SearchInput
        value={query}
        onValueChange={onQueryChange}
        placeholder={compact ? 'Search files…' : 'Search filenames…'}
        aria-label="Search filenames"
        clearLabel="Clear file search"
        wrapperClassName="min-w-0 flex-1"
        surface={compact ? 'subtle' : 'control'}
        size={compact ? 'default' : 'sm'}
      />
    </div>
  );
  const showSearch = listingStatus === 'ready' || query !== '';

  return (
    <div
      className={cn(
        'flex h-full min-h-0 min-w-0 flex-1 flex-col',
        compact ? 'bg-card px-4' : 'bg-sidebar/40',
      )}
      data-ui="files-browser"
    >
      {compact && showSearch ? searchBlock : null}
      {compact ? (
        <MobileBreadcrumbBar
          rootLabel={rootLabel}
          crumbs={crumbs}
          onPathChange={onPathChange}
          options={optionsMenu}
        />
      ) : (
        <PanelHeaderBar gap="tight">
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
          {optionsMenu}
        </PanelHeaderBar>
      )}
      {!compact && showSearch ? searchBlock : null}

      {searching ? (
        <ScrollArea className="min-h-0 flex-1 px-1.5 py-1.5 touch-or-compact:pb-4">
          {searchPending ? (
            <LoadingState label="Searching workspace files…" size="list" />
          ) : searchError !== null ? (
            <div className="space-y-3 p-2">
              <Alert variant="destructive">
                <AlertDescription className="text-ui-xs">{searchError}</AlertDescription>
              </Alert>
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={() => setSearchRetryNonce((n) => n + 1)}
                className="gap-1"
              >
                <ArrowCounterClockwise size={12} aria-hidden="true" />
                <span>Retry</span>
              </Button>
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
              {matches.map((match, idx) => (
                <SearchResultRow
                  key={match.path}
                  match={match}
                  active={selectedPath === match.path}
                  tabStop={selectedPath === match.path || (!searchHasActive && idx === 0)}
                  onOpen={() =>
                    onOpenFile({ path: match.path, name: match.name, fileKind: classifyFile(match.name) })
                  }
                  onMention={() => quickMention(match.path, match.name)}
                />
              ))}
              {searchTruncated ? (
                <div className="border-t border-border px-2.5 py-2 text-ui-xs text-muted-foreground">
                  Search limited to the first {matches.length} matches.
                </div>
              ) : null}
            </section>
          )}
        </ScrollArea>
      ) : (
        <ScrollArea className={cn('min-h-0 flex-1', compact ? '' : 'px-1.5 py-1.5 touch-or-compact:pb-4')}>
          {compact && listingStatus !== 'ready' ? (
            <MobileListingState
              kind={
                listingStatus === 'loading'
                  ? 'loading'
                  : listingStatus === 'error'
                    ? 'error'
                    : path === ''
                      ? 'empty-root'
                      : 'empty-folder'
              }
              onRetry={() => void loadDirectory()}
              onShowHidden={() => onHiddenChange(true)}
              hiddenShown={hidden}
            />
          ) : listingStatus === 'loading' ? (
            <div className="px-1.5 pt-1.5">
              <PanelStateCard
                kind="loading"
                title="Loading files"
                description="Reading the working tree for this session."
              />
            </div>
          ) : listingStatus === 'error' ? (
            <div className="px-1.5 pt-1.5" title={error ?? undefined}>
              <PanelStateCard
                kind="error"
                title="Could not list files"
                description="Retry to load the file list for this session."
                onRetry={() => void loadDirectory()}
              />
              {errorFooter}
            </div>
          ) : listingStatus === 'empty' && path === '' ? (
            <div className="px-1.5 pt-1.5">
              <PanelStateCard
                kind="empty"
                icon={<FolderOpen size={20} aria-hidden="true" />}
                title="No files in this session"
                description="Files you open or change in this session appear here."
              />
            </div>
          ) : listingStatus === 'empty' ? (
            <div className="px-1.5 pt-1.5">
              <EmptyState
                variant="sheet"
                icon={<FolderOpen aria-hidden="true" />}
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
            </div>
          ) : listing !== null ? (
            <section
              data-roving-list
              aria-label="Files"
              onKeyDown={handleRovingListKeyDown}
              className="space-y-0"
            >
              {listing.entries.map((entry, idx) => {
                if (compact && entry.kind === 'directory') {
                  return (
                    <MobileFolderRow
                      key={entry.path}
                      name={entry.name}
                      path={entry.path}
                      onOpen={onPathChange}
                    />
                  );
                }
                if (compact && entry.kind === 'file') {
                  return (
                    <MobileFileRow
                      key={entry.path}
                      name={entry.name}
                      path={entry.path}
                      size={entry.size}
                      active={selectedPath === entry.path}
                      onOpen={() => openEntryFile(entry)}
                      onMention={() => quickMention(entry.path, entry.name)}
                    />
                  );
                }
                if (entry.kind === 'directory') {
                  return (
                    <DirectoryRow
                      key={entry.path}
                      entry={entry}
                      tabStop={!listingHasActive && idx === 0}
                      onOpen={onPathChange}
                    />
                  );
                }
                if (entry.kind === 'file') {
                  return (
                    <FileRow
                      key={entry.path}
                      entry={entry}
                      active={selectedPath === entry.path}
                      tabStop={selectedPath === entry.path || (!listingHasActive && idx === 0)}
                      dirtyMark={dirtyStatusByPath?.get(entry.path)}
                      onOpen={() => openEntryFile(entry)}
                      onMention={() => quickMention(entry.path, entry.name)}
                    />
                  );
                }
                return <OtherEntryRow key={entry.path} entry={entry} />;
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
