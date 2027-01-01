import { classifyFile } from '@dirijen/web-sdk';
import { Button, defineSurface, formatFileSize, IconButton } from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import {
  ArrowsClockwise,
  At,
  CaretRight,
  FolderOpen,
  FolderSimple,
  WarningCircle,
} from '@phosphor-icons/react';
import type { ReactNode } from 'react';
import { fileKindIcon } from './file-preview.tsx';

/** Compact-only rows and states for the Session files sheet (design frames 19.1 to 19.5). */

export const MobileBreadcrumbBar = defineSurface('files.mobileBreadcrumb', MobileBreadcrumbBarView);

function MobileBreadcrumbBarView({
  rootLabel,
  crumbs,
  onPathChange,
  options,
}: {
  readonly rootLabel: string;
  readonly crumbs: ReadonlyArray<{ label: string; path: string }>;
  readonly onPathChange: (path: string) => void;
  readonly options: ReactNode;
}) {
  return (
    <div className="flex shrink-0 items-center gap-1 py-1 pl-1 pr-0" data-ui="files-breadcrumb">
      <nav
        data-no-swipe="true"
        className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto overscroll-x-contain scrollbar-none [&::-webkit-scrollbar]:hidden"
        aria-label="Current directory"
      >
        <Button
          type="button"
          variant="ghost"
          size="xs"
          onClick={() => onPathChange('')}
          className="h-11 shrink-0 px-2 text-ui-xs font-medium text-muted-foreground hover:text-foreground"
        >
          {rootLabel}
        </Button>
        {crumbs.map((crumb) => (
          <span key={crumb.path} className="inline-flex shrink-0 items-center gap-0.5">
            <CaretRight size={10} className="text-muted-foreground" aria-hidden="true" />
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={() => onPathChange(crumb.path)}
              className="h-11 max-w-32 truncate px-1.5 text-ui-xs font-medium text-muted-foreground hover:text-foreground"
              title={crumb.path}
            >
              {crumb.label}
            </Button>
          </span>
        ))}
      </nav>
      <div className="shrink-0">{options}</div>
    </div>
  );
}

export const MobileFolderRow = defineSurface('files.mobileFolderRow', MobileFolderRowView);

function MobileFolderRowView({
  name,
  path,
  onOpen,
}: {
  readonly name: string;
  readonly path: string;
  readonly onOpen: (path: string) => void;
}) {
  return (
    <div className="flex h-14 items-center border-b border-border-subtle bg-card hover:bg-accent/55">
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={() => onOpen(path)}
        title={path}
        className="h-14 min-w-0 flex-1 justify-between gap-2 rounded-none px-4 text-left font-normal hover:bg-transparent"
      >
        <span className="flex min-w-0 items-center gap-2">
          <FolderSimple size={15} className="shrink-0 text-info" aria-hidden="true" />
          <span className="min-w-0 truncate text-ui-lg font-medium text-foreground">{name}/</span>
        </span>
        <CaretRight size={12} className="shrink-0 text-muted-foreground" aria-hidden="true" />
      </Button>
      {/* Reserve the trailing @-mention column width so folder and file chevrons align vertically. */}
      <span aria-hidden="true" className="w-11 shrink-0" />
    </div>
  );
}

export const MobileFileRow = defineSurface('files.mobileFileRow', MobileFileRowView);

/** Touch row: open the file on the main hit area, and a 44px mention target on the trailing edge. */
function MobileFileRowView({
  name,
  path,
  size,
  active,
  onOpen,
  onMention,
}: {
  readonly name: string;
  readonly path: string;
  readonly size: number | undefined;
  readonly active: boolean;
  readonly onOpen: () => void;
  readonly onMention: () => void;
}) {
  const sizeLabel = formatFileSize(size);
  return (
    <div
      className={cn(
        'flex h-14 items-center border-b border-border-subtle',
        active ? 'bg-accent text-accent-foreground' : 'bg-card hover:bg-accent/55',
      )}
    >
      <Button
        type="button"
        variant="ghost"
        size="sm"
        aria-current={active ? 'true' : undefined}
        onClick={onOpen}
        title={path}
        className="h-14 min-w-0 flex-1 justify-between gap-2 rounded-none px-4 text-left font-normal hover:bg-transparent"
      >
        <span className="flex min-w-0 items-center gap-2">
          <span className="shrink-0 text-muted-foreground">{fileKindIcon(classifyFile(name), 15)}</span>
          <span className="min-w-0 truncate text-ui-md text-foreground">{name}</span>
        </span>
        <span className="flex shrink-0 items-center gap-1 text-ui-xs tabular-nums text-muted-foreground">
          {sizeLabel ? <span>{sizeLabel}</span> : null}
          <CaretRight size={12} aria-hidden="true" />
        </span>
      </Button>
      <IconButton
        type="button"
        variant="ghost"
        size="icon-sm"
        label={`Mention ${name}`}
        onClick={onMention}
        className="size-11 shrink-0 text-muted-foreground hover:text-foreground"
      >
        <At size={14} aria-hidden="true" />
      </IconButton>
    </div>
  );
}

export type MobileListingKind = 'loading' | 'error' | 'empty-root' | 'empty-folder';

export const MobileListingState = defineSurface('files.mobileListingState', MobileListingStateView);

/** Sheet-body copy for the non-ready listing states; the design gives each its own line. */
function MobileListingStateView({
  kind,
  onRetry,
  onShowHidden,
  hiddenShown,
}: {
  readonly kind: MobileListingKind;
  readonly onRetry: () => void;
  readonly onShowHidden: (() => void) | undefined;
  readonly hiddenShown: boolean;
}) {
  if (kind === 'loading') {
    return (
      <div className="flex flex-col gap-2 pt-2" role="status" data-ui="panel-state" data-state="loading">
        <p className="text-ui-xs text-muted-foreground">Loading files…</p>
        {[0, 1, 2, 3].map((row) => (
          <div key={row} className="h-11 rounded-lg bg-muted/70" aria-hidden="true" />
        ))}
      </div>
    );
  }
  if (kind === 'error') {
    return (
      <div
        className="flex flex-col items-center gap-2 px-4 py-6 text-center"
        data-ui="panel-state"
        data-state="error"
      >
        <WarningCircle size={18} className="text-destructive" aria-hidden="true" />
        <p className="text-ui-md font-semibold text-foreground">Couldn't load session files</p>
        <p className="text-ui-xs text-muted-foreground">
          Check that the folder still exists, then try again.
        </p>
        <Button type="button" variant="outline" size="xs" onClick={onRetry} className="mt-1 h-9 gap-1.5 px-3">
          <ArrowsClockwise size={12} aria-hidden="true" />
          <span>Retry</span>
        </Button>
      </div>
    );
  }
  if (kind === 'empty-root') {
    return (
      <div
        className="flex flex-col items-center gap-1.5 px-4 py-8 text-center"
        data-ui="panel-state"
        data-state="empty"
      >
        <FolderOpen size={22} className="text-muted-foreground" aria-hidden="true" />
        <p className="text-ui-md font-semibold text-foreground">No files in this session yet</p>
        <p className="text-ui-xs text-muted-foreground">Files you open in this session appear here.</p>
      </div>
    );
  }
  return (
    <div
      className="flex flex-col items-center gap-2 px-4 py-8 text-center"
      data-ui="panel-state"
      data-state="empty"
    >
      <FolderOpen size={22} className="text-muted-foreground" aria-hidden="true" />
      <p className="text-ui-md font-semibold text-foreground">This folder is empty</p>
      {hiddenShown || onShowHidden === undefined ? null : (
        <Button type="button" variant="outline" size="sm" onClick={onShowHidden} className="mt-1 h-9 px-3">
          Show hidden files
        </Button>
      )}
    </div>
  );
}
