import {
  Badge,
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  defineSurface,
  IconButton,
  PanelHeaderBar,
  Slot,
} from '@dirijen/web-sdk/ui';
import { formatFileSize } from '@dirijen/web-sdk/ui/format';
import {
  ArrowLeft,
  ArrowSquareOut,
  At,
  CaretDown,
  Check,
  Clock,
  Copy,
  GitDiff,
  SidebarSimple,
} from '@phosphor-icons/react';
import { formatMiddlePath } from '@/lib/path-format.ts';
import { type FileRef, formatMtime, kindLabel } from './previewers/types.tsx';

interface FilePreviewHeaderProps {
  readonly sessionId: string;
  readonly file: FileRef;
  readonly inlineUrl: string;
  readonly downloadUrl: string;
  readonly mentionLabel: string;
  readonly showBack: boolean;
  readonly onBack: () => void;
  readonly showRailToggle: boolean;
  readonly railCollapsed: boolean;
  readonly onToggleRail?: (() => void) | undefined;
  readonly size: number | undefined;
  readonly mtime: number | undefined;
  readonly compact: boolean;
  readonly dirtyStatus?: string | undefined;
  readonly onViewGitDiff?: (() => void) | undefined;
  readonly copiedPath: boolean;
  readonly onCopyPath: () => void;
  readonly onMention: () => void;
}

function FilePreviewHeader({
  sessionId,
  file,
  inlineUrl,
  downloadUrl,
  mentionLabel,
  showBack,
  onBack,
  showRailToggle,
  railCollapsed,
  onToggleRail,
  size,
  mtime,
  compact,
  dirtyStatus,
  onViewGitDiff,
  copiedPath,
  onCopyPath,
  onMention,
}: FilePreviewHeaderProps) {
  return (
    <PanelHeaderBar>
      {showBack ? (
        <IconButton
          type="button"
          variant="ghost"
          size="icon-sm"
          label="Back to files"
          onClick={onBack}
          className="shrink-0 touch-or-compact:size-11"
        >
          <ArrowLeft size={15} aria-hidden="true" />
        </IconButton>
      ) : showRailToggle && onToggleRail ? (
        <IconButton
          type="button"
          variant="ghost"
          size="icon-sm"
          label={railCollapsed ? 'Show file browser' : 'Hide file browser'}
          onClick={onToggleRail}
          className="shrink-0 text-muted-foreground hover:text-foreground"
        >
          <SidebarSimple size={15} weight={railCollapsed ? 'regular' : 'fill'} aria-hidden="true" />
        </IconButton>
      ) : null}
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <span className="truncate text-ui-sm font-semibold text-foreground" title={file.path}>
            {file.name}
          </span>
          <Badge variant="secondary" size="sm" className="hidden shrink-0 @[400px]/inspector:inline-flex">
            {kindLabel(file.fileKind)}
          </Badge>
        </div>
        <div className="flex items-center gap-2 type-identifier text-muted-foreground touch-or-compact:hidden">
          {file.path !== file.name ? (
            <span className="truncate" title={file.path}>
              {formatMiddlePath(file.path)}
            </span>
          ) : null}
          <span className="shrink-0 tabular-nums">
            {formatFileSize(size, { empty: '—', preciseKb: true }) ?? '—'}
          </span>
          {mtime ? (
            <span className="hidden @[440px]/inspector:inline-flex shrink-0 items-center gap-1">
              <Clock size={10} aria-hidden="true" />
              {formatMtime(mtime)}
            </span>
          ) : null}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {compact ? (
          <Button
            type="button"
            variant="default"
            size="xs"
            data-ui="file-preview-mention-pill"
            onClick={onMention}
            className="h-8 gap-1 px-2.5 touch-or-compact:h-11"
          >
            <span>Mention</span>
          </Button>
        ) : null}
        <Slot
          id="file.preview.actions"
          context={{ sessionId, file, inlineUrl, downloadUrl, mentionLabel }}
          className="flex shrink-0 items-center gap-1"
        />
        {onViewGitDiff !== undefined ? (
          <Button
            type="button"
            variant="outline"
            size="xs"
            data-ui="file-preview-view-diff"
            onClick={onViewGitDiff}
            className="shrink-0 gap-1 touch-or-compact:h-11"
            title="View uncommitted git diff"
          >
            <GitDiff size={13} aria-hidden="true" />
            <span className="hidden @[420px]/inspector:inline">Diff</span>
            {dirtyStatus !== undefined ? (
              <Badge variant="warning-subtle" size="xs" mono>
                {dirtyStatus}
              </Badge>
            ) : null}
          </Button>
        ) : null}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="outline"
              size="xs"
              aria-label="File actions"
              data-ui="file-preview-actions"
              className="shrink-0 gap-1 touch-or-compact:h-11"
            >
              <span>Actions</span>
              <CaretDown size={11} aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-48">
            <DropdownMenuItem data-ui="file-preview-mention" onSelect={onMention}>
              <At size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
              <span>Mention in prompt</span>
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={onCopyPath}>
              {copiedPath ? (
                <Check size={14} className="shrink-0 text-positive" aria-hidden="true" />
              ) : (
                <Copy size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
              )}
              <span>{copiedPath ? 'Path copied' : 'Copy path'}</span>
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem asChild>
              <a href={downloadUrl} download={file.name} aria-label={`Download ${file.name}`}>
                <ArrowSquareOut size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                <span>Download file</span>
              </a>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </PanelHeaderBar>
  );
}

export const FilePreviewHeaderSurface = defineSurface('file.preview.header', FilePreviewHeader);
