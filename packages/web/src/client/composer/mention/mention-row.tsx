import { Badge, defineSurface, renderFileGlyph } from '@dirijen/web-sdk/ui';
import { folderName, formatRelativeTime } from '@dirijen/web-sdk/ui/format';
import { ChatCircle, FolderSimple } from '@phosphor-icons/react';
import { HarnessGlyph } from '../../lib/harness-meta.tsx';
import type { MentionPaletteEntry } from './types.ts';

const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'avif']);
const DOC_EXTENSIONS = new Set(['md', 'mdx', 'txt', 'rst', 'pdf', 'doc', 'docx']);

/** Right-hand kind label for a file row, derived from the file name only. */
function fileKindLabel(name: string, isDirectory: boolean): string {
  if (isDirectory) return 'Folder';
  const extension = name.includes('.') ? (name.split('.').pop() ?? '').toLowerCase() : '';
  if (IMAGE_EXTENSIONS.has(extension)) return 'Image';
  if (DOC_EXTENSIONS.has(extension)) return 'Doc';
  return 'File';
}

export const MentionRow = defineSurface('composer.mentionRow', MentionRowView);

function MentionRowView({ entry }: { readonly entry: MentionPaletteEntry }) {
  const item = entry.item;
  if (item.kind === 'agent-profile') {
    const profile = item.profile;
    return (
      <>
        <span className="flex min-w-0 items-center gap-2">
          <HarnessGlyph adapterId={profile.adapterId} size={14} />
          <span className="min-w-0 flex-1">
            <span className="flex min-w-0 items-baseline gap-1.5">
              <span className="truncate text-ui-xs font-medium text-foreground">{profile.id}</span>
              <span className="shrink-0 type-identifier text-muted-foreground">
                {profile.adapterId}:{profile.model ?? 'fixed'}
              </span>
            </span>
            <span className="block truncate text-ui-xs text-muted-foreground">
              {entry.disabled
                ? (entry.reason ?? profile.unavailableReason ?? 'Unavailable')
                : profile.goodFor}
            </span>
          </span>
        </span>
        <span className="flex shrink-0 items-center gap-1">
          {profile.capabilities.slice(0, 2).map((cap) => (
            <Badge key={cap} variant="outline" size="sm" className="hidden @[420px]/thread:inline-flex">
              {cap}
            </Badge>
          ))}
          {profile.costTier === 'frontier' ? (
            <Badge variant="outline" size="sm">
              frontier
            </Badge>
          ) : null}
          {entry.disabled ? (
            <Badge variant="outline" size="sm">
              Unavailable
            </Badge>
          ) : null}
        </span>
      </>
    );
  }
  if (item.kind === 'agent-session') {
    const title = item.title;
    const age = item.session.updatedAt ?? 0;
    const folder = item.session.cwd ? folderName(item.session.cwd) : undefined;
    return (
      <>
        <span className="flex min-w-0 items-center gap-2">
          <HarnessGlyph adapterId={item.session.adapterId} size={14} />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-ui-xs font-medium text-foreground">{title}</span>
            <span className="block truncate text-ui-xs text-muted-foreground">
              {[folder, age > 0 ? formatRelativeTime(age) : undefined].filter(Boolean).join(' · ')}
            </span>
            {entry.disabled && entry.reason !== undefined ? (
              <span className="block text-ui-xs text-warning">{entry.reason}</span>
            ) : null}
          </span>
        </span>
        <span className="flex shrink-0 items-center gap-1">
          {item.attached ? (
            <Badge variant="outline" size="sm">
              Attached
            </Badge>
          ) : null}
          {item.otherRun ? (
            <Badge variant="outline" size="sm" className="text-warning">
              Other run
            </Badge>
          ) : null}
          {item.current ? (
            <Badge variant="outline" size="sm" className="text-muted-foreground">
              Current chat
            </Badge>
          ) : null}
          <Badge variant="outline" size="sm">
            Attach
          </Badge>
        </span>
      </>
    );
  }
  if (item.kind === 'file') {
    const isDirectory = item.file.kind === 'directory';
    const relPath = item.file.relPath.replace(/[\\/]+$/, '');
    const parent = relPath.includes('/') ? relPath.slice(0, relPath.lastIndexOf('/')) : '';
    const name = isDirectory ? `${item.file.name.replace(/[\\/]+$/, '')}/` : item.file.name;
    return (
      <>
        <span className="flex min-w-0 items-center gap-2" title={relPath}>
          <span className="flex size-5 shrink-0 items-center justify-center text-muted-foreground">
            {isDirectory ? (
              <FolderSimple size={14} className="text-primary/80" aria-hidden="true" />
            ) : (
              renderFileGlyph({ name: item.file.name }, 14)
            )}
          </span>
          <span className="flex min-w-0 items-baseline gap-1.5">
            <span className="shrink-0 text-ui-xs text-foreground">{name}</span>
            {parent !== '' ? (
              <span className="min-w-0 truncate type-identifier text-muted-foreground">{parent}</span>
            ) : null}
          </span>
        </span>
        <span className="shrink-0 text-ui-xs text-muted-foreground">
          {fileKindLabel(item.file.name, isDirectory)}
        </span>
      </>
    );
  }
  if (item.kind === 'recall-session') {
    return (
      <span className="flex min-w-0 items-center gap-2">
        <ChatCircle size={14} className="shrink-0 text-info" aria-hidden="true" />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-ui-xs font-medium text-foreground">
            {item.hit.title ?? item.hit.sessionId}
          </span>
          <span className="block truncate type-identifier text-muted-foreground">{item.hit.sessionId}</span>
        </span>
        <Badge variant="outline" size="sm">
          Recall
        </Badge>
      </span>
    );
  }
  return <span className="min-w-0 truncate text-ui-xs">{String(entry.key)}</span>;
}
