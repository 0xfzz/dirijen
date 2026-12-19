import { type PromptReference, relativeReferencePath } from '@dirijen/web-sdk';
import { Badge, Button, Popover, PopoverContent, PopoverTrigger, renderFileGlyph } from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import {
  ArrowLeft,
  ArrowRight,
  At,
  ChatCircle,
  Code,
  FolderSimple,
  GitDiff,
  UserSwitch,
  X,
} from '@phosphor-icons/react';
import { lazy, Suspense } from 'react';
import { ConnectedAgentAvatar } from '../coordination/connected-agent-avatar.tsx';
import { isSessionPromptReference, sessionReferenceOf } from './completion-logic.ts';

const LazyTargetConfigFields = lazy(() =>
  import('../coordination/target-config-popover.tsx').then((m) => ({ default: m.TargetConfigFields })),
);

function referenceKindLabel(kind: PromptReference['kind']): string {
  switch (kind) {
    case 'session':
      return 'Session';
    case 'agent-session':
      return 'Attach agent';
    case 'agent-profile':
      return 'Spawn agent';
    case 'selection':
      return 'Code';
    case 'git-diff':
      return 'Diff';
    case 'file':
      return 'File';
    case 'directory':
      return 'Folder';
  }
}

function referenceFileLeaf(path: string): string {
  const parts = path.split(/[\\/]/).filter((part) => part !== '');
  return parts[parts.length - 1] ?? path;
}

function referenceLineCountLabel(ref: PromptReference, fallbackSnippetLabel?: string): string | null {
  if (ref.range !== undefined) {
    const count = ref.range.end - ref.range.start + 1;
    return count > 1 ? `${count}L` : null;
  }
  if (ref.kind === 'selection' && ref.snippet) {
    const count = ref.snippet.split('\n').length;
    return count > 1 ? `${count}L` : (fallbackSnippetLabel ?? null);
  }
  return null;
}

function ReferenceKindIcon({
  refItem,
  layout,
}: {
  readonly refItem: PromptReference;
  readonly layout: 'inline' | 'bar';
}) {
  const iconSize = layout === 'inline' ? 12 : 13;
  if (refItem.kind === 'agent-profile') {
    return (
      <ConnectedAgentAvatar
        id={refItem.profileId ?? refItem.name}
        size={layout === 'inline' ? 18 : 24}
        animation="none"
      />
    );
  }
  if (refItem.kind === 'agent-session') {
    return <UserSwitch size={iconSize} className="shrink-0 text-info" aria-hidden="true" />;
  }
  if (isSessionPromptReference(refItem)) {
    return <ChatCircle size={iconSize} className="shrink-0 text-info" aria-hidden="true" />;
  }
  if (refItem.kind === 'git-diff') {
    return <GitDiff size={iconSize} className="shrink-0 text-warning" aria-hidden="true" />;
  }
  if (refItem.kind === 'selection') {
    return <Code size={iconSize} className="shrink-0 text-primary" aria-hidden="true" />;
  }
  if (refItem.kind === 'directory') {
    return <FolderSimple size={iconSize} className="shrink-0 text-primary/80" aria-hidden="true" />;
  }
  return renderFileGlyph(
    { name: referenceFileLeaf(refItem.path || refItem.name) },
    iconSize,
    'shrink-0 text-muted-foreground',
  );
}

export interface ReferenceChipViewProps {
  readonly refItem: PromptReference;
  readonly layout: 'inline' | 'bar';
  readonly cwd?: string | undefined;
  readonly inlineInText?: boolean | undefined;
  readonly triggerTitle?: string | undefined;
  readonly index?: number | undefined;
  readonly totalCount?: number | undefined;
  readonly onRemove: (id: string) => void;
  readonly onUpdateReference?:
    | ((id: string, updater: (reference: PromptReference) => PromptReference) => void)
    | undefined;
  readonly onPlaceInText?: ((id: string) => void) | undefined;
  readonly onRemoveFromText?: ((id: string) => void) | undefined;
  readonly onMoveStep?: ((id: string, delta: -1 | 1) => void) | undefined;
}

export function ReferenceChipView({
  refItem,
  layout,
  cwd,
  inlineInText = layout === 'inline',
  triggerTitle,
  index = 0,
  totalCount = 1,
  onRemove,
  onUpdateReference,
  onPlaceInText,
  onRemoveFromText,
  onMoveStep,
}: ReferenceChipViewProps) {
  const isTarget = refItem.kind === 'agent-session' || refItem.kind === 'agent-profile';
  const isSession = isSessionPromptReference(refItem);
  const rawPath = isTarget || isSession ? refItem.detail : relativeReferencePath(refItem.path, cwd);
  const displayPath = refItem.range
    ? `${rawPath}${refItem.range.start === refItem.range.end ? `:${refItem.range.start}` : `:${refItem.range.start}-${refItem.range.end}`}`
    : refItem.kind === 'directory' && !rawPath.endsWith('/')
      ? `${rawPath}/`
      : rawPath;
  const lineCountBadge = referenceLineCountLabel(refItem, layout === 'bar' ? 'snippet' : undefined);
  const stopInInline = layout === 'inline';
  const displayName =
    refItem.kind === 'directory' && !refItem.name.endsWith('/') ? `${refItem.name}/` : refItem.name;

  return (
    <>
      <Popover>
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onMouseDown={stopInInline ? (event) => event.stopPropagation() : undefined}
            onClick={stopInInline ? (event) => event.stopPropagation() : undefined}
            className={cn(
              'h-auto min-h-0 min-w-0 font-normal hover:bg-transparent',
              layout === 'inline' ? 'gap-1 px-0 py-0' : 'gap-1.5 px-0.5 py-0.5',
            )}
            title={triggerTitle ?? `${displayPath} — click to inspect, or drag to move`}
          >
            <ReferenceKindIcon refItem={refItem} layout={layout} />
            <span
              className={cn(
                'min-w-0 truncate font-medium text-foreground',
                layout === 'inline' ? 'max-w-36' : 'max-w-44',
                isSession ? 'font-sans' : 'font-mono',
              )}
            >
              {displayName}
            </span>
            {lineCountBadge ? (
              layout === 'bar' ? (
                <Badge variant="secondary" size="sm" className="shrink-0 font-mono text-ui-2xs">
                  {lineCountBadge}
                </Badge>
              ) : (
                <span className="shrink-0 font-mono text-ui-2xs text-muted-foreground">{lineCountBadge}</span>
              )
            ) : null}
            {refItem.context ? (
              <Badge
                variant="outline"
                size="sm"
                className={cn('shrink-0 font-mono text-ui-2xs', layout === 'inline' && 'px-1 py-0')}
              >
                {refItem.context}
              </Badge>
            ) : null}
            {layout === 'inline' && isTarget ? (
              <Badge variant="outline" size="sm" className="shrink-0 text-ui-2xs">
                {refItem.kind === 'agent-profile' ? 'Spawn' : 'Attach'}
              </Badge>
            ) : null}
            {layout === 'bar' && inlineInText ? (
              <Badge
                variant="outline"
                size="sm"
                className="shrink-0 border-primary/35 px-1 font-mono text-ui-2xs text-primary"
                title="Placed inline inside the prompt"
              >
                @
              </Badge>
            ) : null}
          </Button>
        </PopoverTrigger>
        <PopoverContent side="top" align="start" className="w-100 popover-max-w p-3">
          {isTarget ? (
            <Suspense fallback={null}>
              <LazyTargetConfigFields
                reference={refItem}
                onChange={(next) => onUpdateReference?.(refItem.id, () => next)}
                onRemove={() => onRemove(refItem.id)}
              />
            </Suspense>
          ) : (
            <div className="space-y-2.5">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge variant="secondary" size="sm" className="shrink-0 text-ui-2xs">
                      {referenceKindLabel(refItem.kind)}
                    </Badge>
                    {lineCountBadge ? (
                      <span className="font-mono text-ui-2xs text-muted-foreground">{lineCountBadge}</span>
                    ) : null}
                    {refItem.context ? (
                      <span className="truncate font-mono text-ui-2xs text-muted-foreground">
                        {refItem.context}
                      </span>
                    ) : null}
                  </div>
                  <div
                    className="truncate font-mono text-ui-xs font-medium text-foreground"
                    title={refItem.detail}
                  >
                    {displayPath}
                  </div>
                </div>
              </div>
              {refItem.snippet ? (
                <pre className="max-h-56 overflow-auto rounded-md border border-border bg-code p-2.5 font-mono text-ui-2xs leading-relaxed text-foreground">
                  {refItem.snippet}
                </pre>
              ) : sessionReferenceOf(refItem) !== null ? (
                <div className="text-ui-xs text-muted-foreground">
                  Session context is attached cleanly on send without cluttering your message bubble.
                </div>
              ) : (
                <div className="text-ui-xs text-muted-foreground">
                  {refItem.kind === 'directory'
                    ? 'Referenced folder path is attached as structured context on send.'
                    : 'Referenced file path is attached as structured context on send.'}
                </div>
              )}
              <div className="flex flex-wrap items-center justify-between gap-1.5 border-t border-border-subtle pt-2">
                <div className="flex items-center gap-1">
                  {onMoveStep !== undefined && totalCount > 1 ? (
                    <>
                      <Button
                        type="button"
                        variant="outline"
                        size="icon-sm"
                        aria-label={`Move ${refItem.name} earlier`}
                        disabled={index === 0}
                        onClick={() => onMoveStep(refItem.id, -1)}
                        className="size-6 touch-or-compact:size-9"
                        title="Move earlier"
                      >
                        <ArrowLeft size={12} aria-hidden="true" />
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="icon-sm"
                        aria-label={`Move ${refItem.name} later`}
                        disabled={index === totalCount - 1}
                        onClick={() => onMoveStep(refItem.id, 1)}
                        className="size-6 touch-or-compact:size-9"
                        title="Move later"
                      >
                        <ArrowRight size={12} aria-hidden="true" />
                      </Button>
                    </>
                  ) : null}
                  {inlineInText && onRemoveFromText !== undefined ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      onClick={() => onRemoveFromText(refItem.id)}
                      className="h-6 gap-1 px-2 text-ui-2xs touch-or-compact:min-h-11"
                    >
                      <span>Tray only</span>
                    </Button>
                  ) : !inlineInText && onPlaceInText !== undefined ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      onClick={() => onPlaceInText(refItem.id)}
                      className="h-6 gap-1 px-2 text-ui-2xs touch-or-compact:min-h-11"
                      title="Insert @mention at current cursor (or drag chip into prompt)"
                    >
                      <At size={11} aria-hidden="true" />
                      <span>Place in prompt</span>
                    </Button>
                  ) : null}
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  onClick={() => onRemove(refItem.id)}
                  className="h-6 px-2 text-ui-2xs text-destructive touch-or-compact:min-h-11 hover:bg-destructive-soft hover:text-destructive"
                >
                  Remove
                </Button>
              </div>
            </div>
          )}
        </PopoverContent>
      </Popover>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label={`Remove ${refItem.name}`}
        onMouseDown={stopInInline ? (event) => event.stopPropagation() : undefined}
        onClick={(event) => {
          if (stopInInline) event.stopPropagation();
          onRemove(refItem.id);
        }}
        className={cn(
          'shrink-0 rounded-full p-0 text-muted-foreground coarse:size-6 coarse:before:-inset-2.5 hover:text-foreground',
          layout === 'inline' ? 'size-4' : 'ml-0.5 size-5',
        )}
      >
        <X size={10} aria-hidden="true" />
      </Button>
    </>
  );
}
