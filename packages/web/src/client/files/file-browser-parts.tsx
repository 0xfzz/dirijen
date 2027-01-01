import type { SessionDirEntry } from '@dirijen/web-sdk';
import { classifyFile } from '@dirijen/web-sdk';
import {
  ActionBar,
  Badge,
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  defineSurface,
  formatFileSize,
  IconButton,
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
} from '@phosphor-icons/react';
import { handleRovingItemFocus } from '@/lib/roving-focus.ts';
import type { GitPanelFileTone, GitToneBadgeVariant } from '../git/git-panel-view.ts';
import { gitToneBadgeVariant } from '../git/git-panel-view.ts';
import { fileKindIcon } from './file-preview.tsx';

function dirtyMarkTone(mark: string): GitPanelFileTone {
  switch (mark) {
    case 'A':
      return 'added';
    case '?':
      return 'untracked';
    case 'D':
      return 'deleted';
    case 'U':
    case '!':
      return 'conflict';
    case 'R':
    case 'C':
      return 'renamed';
    case 'H':
      return 'hidden';
    case 'B':
      return 'binary';
    default:
      return 'modified';
  }
}

export function dirtyBadgeVariant(mark: string): GitToneBadgeVariant {
  return gitToneBadgeVariant(dirtyMarkTone(mark));
}

export const FileBrowserOptionsMenu = defineSurface('files.optionsMenu', FileBrowserOptionsMenuView);

/** Options popover: hidden-file toggle, copy current path, and refresh. */
function FileBrowserOptionsMenuView({
  root,
  path,
  hidden,
  onHiddenChange,
  onRefresh,
}: {
  readonly root: string;
  readonly path: string;
  readonly hidden: boolean;
  readonly onHiddenChange: (hidden: boolean) => void;
  readonly onRefresh: () => void;
}) {
  const toast = useToast();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant={hidden ? 'secondary' : 'ghost'}
          size="xs"
          aria-label="File browser options"
          data-ui="file-browser-options"
          className="shrink-0 gap-1 text-muted-foreground hover:text-foreground touch-or-compact:h-11"
        >
          <FunnelSimple size={13} aria-hidden="true" />
          <span className="hidden @[380px]/inspector:inline">Options</span>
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
        <DropdownMenuItem onSelect={onRefresh}>
          <ArrowCounterClockwise size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
          <span>Refresh files</span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Row chrome shared by file-like rows: hover/active surface plus a trailing mention button. */
const ROW_SURFACE = 'group/row flex items-center gap-1 rounded-lg pr-1 transition-colors';

export const SearchResultRow = defineSurface('files.searchRow', SearchResultRowView);

function SearchResultRowView({
  match,
  active,
  tabStop,
  onOpen,
  onMention,
}: {
  readonly match: { readonly path: string; readonly name: string };
  readonly active: boolean;
  readonly tabStop: boolean;
  readonly onOpen: () => void;
  readonly onMention: () => void;
}) {
  const kind = classifyFile(match.name);
  return (
    <div className={cn(ROW_SURFACE, active ? 'bg-accent text-accent-foreground' : 'hover:bg-accent/55')}>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        role="option"
        aria-selected={active}
        data-roving-item
        tabIndex={tabStop ? 0 : -1}
        onFocus={handleRovingItemFocus}
        onClick={onOpen}
        className="h-auto min-h-8 min-w-0 flex-1 justify-start gap-2 rounded-lg px-2 py-1.5 text-left font-normal hover:bg-transparent touch-or-compact:min-h-11"
        title={match.path}
      >
        <span className="shrink-0 text-muted-foreground">{fileKindIcon(kind, 14)}</span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-ui-xs font-medium text-foreground">{match.name}</span>
          <span className="block truncate type-identifier text-muted-foreground">{match.path}</span>
        </span>
      </Button>
      <MentionIconButton name={match.name} onMention={onMention} />
    </div>
  );
}

function MentionIconButton({ name, onMention }: { readonly name: string; readonly onMention: () => void }) {
  return (
    <IconButton
      type="button"
      variant="ghost"
      size="icon-sm"
      label={`Mention ${name}`}
      onClick={onMention}
      className="size-6 shrink-0 text-muted-foreground opacity-100 transition-opacity touch-or-compact:size-11 hover:text-foreground"
    >
      <At size={12} aria-hidden="true" />
    </IconButton>
  );
}

export const DirectoryRow = defineSurface('files.directoryRow', DirectoryRowView);

function DirectoryRowView({
  entry,
  tabStop,
  onOpen,
}: {
  readonly entry: SessionDirEntry;
  readonly tabStop: boolean;
  readonly onOpen: (path: string) => void;
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      role="option"
      aria-selected={false}
      data-roving-item
      tabIndex={tabStop ? 0 : -1}
      onFocus={handleRovingItemFocus}
      onClick={() => onOpen(entry.path)}
      className="h-auto min-h-8 w-full justify-between gap-2 rounded-lg px-2 py-1 text-left font-normal hover:bg-accent/55 touch-or-compact:min-h-12"
      title={entry.path}
    >
      <span className="flex min-w-0 items-center gap-2">
        <FolderSimple size={15} className="shrink-0 text-info" aria-hidden="true" />
        <span className="truncate type-identifier text-foreground">{entry.name}</span>
      </span>
      <CaretRight size={12} className="shrink-0 text-muted-foreground" aria-hidden="true" />
    </Button>
  );
}

export const FileRow = defineSurface('files.fileRow', FileRowView);

function FileRowView({
  entry,
  active,
  tabStop,
  dirtyMark,
  onOpen,
  onMention,
}: {
  readonly entry: SessionDirEntry;
  readonly active: boolean;
  readonly tabStop: boolean;
  readonly dirtyMark: string | undefined;
  readonly onOpen: () => void;
  readonly onMention: () => void;
}) {
  const kind = entry.fileKind ?? classifyFile(entry.name);
  const sizeLabel = formatFileSize(entry.size);
  return (
    <div className={cn(ROW_SURFACE, active ? 'bg-accent text-accent-foreground' : 'hover:bg-accent/55')}>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        role="option"
        aria-selected={active}
        data-roving-item
        tabIndex={tabStop ? 0 : -1}
        onFocus={handleRovingItemFocus}
        onClick={onOpen}
        className="h-auto min-h-8 min-w-0 flex-1 justify-between gap-2 rounded-lg px-2 py-1 text-left font-normal hover:bg-transparent touch-or-compact:min-h-12"
        title={entry.path}
      >
        <span className="flex min-w-0 items-center gap-2">
          <span className="shrink-0 text-muted-foreground">{fileKindIcon(kind, 14)}</span>
          <span className="truncate type-identifier text-foreground">{entry.name}</span>
        </span>
        <span className="flex shrink-0 items-center gap-1.5">
          {dirtyMark !== undefined ? (
            <Badge variant={dirtyBadgeVariant(dirtyMark)} size="xs" mono className="shrink-0">
              {dirtyMark}
            </Badge>
          ) : null}
          {sizeLabel ? (
            <span className="text-ui-xs tabular-nums text-muted-foreground">{sizeLabel}</span>
          ) : null}
        </span>
      </Button>
      <MentionIconButton name={entry.name} onMention={onMention} />
      <span className="flex shrink-0 items-center opacity-45 transition-opacity group-hover/row:opacity-100 focus-within:opacity-100">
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

export const OtherEntryRow = defineSurface('files.otherRow', OtherEntryRowView);

/** Symlinks and other entries the listing cannot open; shown read-only. */
function OtherEntryRowView({ entry }: { readonly entry: SessionDirEntry }) {
  return (
    <div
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
}
