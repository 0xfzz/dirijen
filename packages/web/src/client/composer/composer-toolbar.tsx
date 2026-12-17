import {
  type AdapterInfo,
  type Command,
  findReferenceTokenIndex,
  type Message,
  type PromptReference,
  relativeReferencePath,
  type Session,
} from '@dirijen/web-sdk';
import type { AdapterApi, SessionApi } from '@dirijen/web-sdk/client';
import {
  ActionBar,
  ActionMenuItems,
  Badge,
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Popover,
  PopoverContent,
  PopoverTrigger,
  renderFileGlyph,
  Slot,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import {
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  At,
  ChatCircle,
  ClockCounterClockwise,
  Code,
  DotsSixVertical,
  GitDiff,
  Paperclip,
  Plus,
  ShieldCheck,
  Stop,
  X,
} from '@phosphor-icons/react';
import { type DragEvent, type ReactNode, type RefObject, useState } from 'react';
import { declaredDefaultMode, liveModeLabel } from '../lib/live-values.ts';
import type { Availability } from '../thread/controls/capability.ts';
import { ContextMeter } from '../thread/controls/context-meter.tsx';
import { EffortChip } from '../thread/controls/effort-control.tsx';
import { useMcpIssueCount } from '../thread/controls/mcp-servers-list.tsx';
import { ModeDialog } from '../thread/controls/mode-control.tsx';
import { ModelChip } from '../thread/controls/model-control.tsx';
import { SessionDetailsPopover } from '../thread/controls/session-details-popover.tsx';
import { useThreadMessages } from '../thread/thread-snapshot-store.ts';
import {
  isSessionPromptReference,
  type SessionPromptReference,
  sessionReferenceOf,
} from './completion-logic.ts';
import { PastPromptsDialog } from './past-prompts-popover.tsx';
import { SessionMentionDialog, type SessionMentionDialogClient } from './session-mention-dialog.tsx';
import type { DraftSurfaceTarget } from './use-prompt-draft-sync.ts';

export type BusyBehaviour = 'queue' | 'steer';

export const REFERENCE_DRAG_MIME = 'application/x-dirijen-reference';

export function hasDraggedReferenceType(dataTransfer: DataTransfer | null | undefined): boolean {
  if (!dataTransfer) return false;
  return Array.from(dataTransfer.types).includes(REFERENCE_DRAG_MIME);
}

export function readDraggedReferenceId(dataTransfer: DataTransfer | null | undefined): string | null {
  if (!dataTransfer) return null;
  const raw = dataTransfer.getData(REFERENCE_DRAG_MIME);
  return raw.trim() !== '' ? raw.trim() : null;
}

function referenceKindLabel(kind: PromptReference['kind']): string {
  switch (kind) {
    case 'session':
      return 'Session';
    case 'selection':
      return 'Code';
    case 'git-diff':
      return 'Diff';
    case 'file':
      return 'File';
  }
}

function referenceFileLeaf(path: string): string {
  const parts = path.split(/[\\/]/).filter((part) => part !== '');
  return parts[parts.length - 1] ?? path;
}

function referenceLineCountLabel(ref: PromptReference): string | null {
  if (ref.range !== undefined) {
    const count = ref.range.end - ref.range.start + 1;
    return count > 1 ? `${count}L` : null;
  }
  if (ref.kind === 'selection' && ref.snippet) {
    const count = ref.snippet.split('\n').length;
    return count > 1 ? `${count}L` : 'snippet';
  }
  return null;
}

function ReferenceKindIcon({ refItem }: { readonly refItem: PromptReference }) {
  if (isSessionPromptReference(refItem)) {
    return <ChatCircle size={13} className="shrink-0 text-info" aria-hidden="true" />;
  }
  if (refItem.kind === 'git-diff') {
    return <GitDiff size={13} className="shrink-0 text-warning" aria-hidden="true" />;
  }
  if (refItem.kind === 'selection') {
    return <Code size={13} className="shrink-0 text-primary" aria-hidden="true" />;
  }
  return renderFileGlyph(
    { name: referenceFileLeaf(refItem.path || refItem.name) },
    13,
    'shrink-0 text-muted-foreground',
  );
}

export function ComposerReferencesBar({
  references,
  cwd,
  promptText = '',
  onRemove,
  onReorder,
  onMoveStep,
  onPlaceInText,
  onRemoveFromText,
}: {
  references: readonly PromptReference[];
  cwd?: string | undefined;
  promptText?: string | undefined;
  onRemove: (id: string) => void;
  onReorder?: ((draggedId: string, targetId: string, placement: 'before' | 'after') => void) | undefined;
  onMoveStep?: ((id: string, delta: -1 | 1) => void) | undefined;
  onPlaceInText?: ((id: string) => void) | undefined;
  onRemoveFromText?: ((id: string) => void) | undefined;
}) {
  const [draggedId, setDraggedId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<{ id: string; placement: 'before' | 'after' } | null>(null);

  if (references.length === 0) return null;

  const canDrag = onReorder !== undefined || onPlaceInText !== undefined;

  return (
    <ul
      aria-label="Mentioned references"
      className="m-0 flex list-none flex-wrap items-center gap-1.5 border-b border-border/40 bg-muted/15 px-3.5 pt-2.5 pb-2"
      data-ui="composer-references"
    >
      {references.map((ref, index) => {
        const isSession = isSessionPromptReference(ref);
        const relPath = isSession ? ref.detail : relativeReferencePath(ref.path, cwd);
        const displayPath = ref.range
          ? `${relPath}${ref.range.start === ref.range.end ? `:${ref.range.start}` : `:${ref.range.start}-${ref.range.end}`}`
          : relPath;
        const lineCountBadge = referenceLineCountLabel(ref);
        const inlineInText = findReferenceTokenIndex(promptText, ref.token) >= 0;
        const isDropBefore = dropTarget?.id === ref.id && dropTarget.placement === 'before';
        const isDropAfter = dropTarget?.id === ref.id && dropTarget.placement === 'after';

        const handleDragStart = (event: DragEvent<HTMLLIElement>): void => {
          setDraggedId(ref.id);
          event.dataTransfer.effectAllowed = 'copyMove';
          event.dataTransfer.setData(REFERENCE_DRAG_MIME, ref.id);
          // Plain-text fallback is intentionally omitted when dragging mentions
          // onto the textarea so browser native drop doesn't paste raw text blindly.
        };

        const handleDragOver = (event: DragEvent<HTMLLIElement>): void => {
          if (onReorder === undefined || !hasDraggedReferenceType(event.dataTransfer)) return;
          if (draggedId === ref.id) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = 'move';
          const rect = event.currentTarget.getBoundingClientRect();
          const placement = event.clientX < rect.left + rect.width / 2 ? 'before' : 'after';
          setDropTarget({ id: ref.id, placement });
        };

        const handleDrop = (event: DragEvent<HTMLLIElement>): void => {
          if (onReorder === undefined || !hasDraggedReferenceType(event.dataTransfer)) return;
          event.preventDefault();
          const incomingId = readDraggedReferenceId(event.dataTransfer) ?? draggedId;
          const rect = event.currentTarget.getBoundingClientRect();
          const placement = event.clientX < rect.left + rect.width / 2 ? 'before' : 'after';
          setDropTarget(null);
          setDraggedId(null);
          if (incomingId && incomingId !== ref.id) {
            onReorder(incomingId, ref.id, placement);
          }
        };

        return (
          <li
            key={ref.id}
            data-ui="composer-reference-chip"
            data-reference-kind={ref.kind}
            draggable={canDrag}
            onDragStart={handleDragStart}
            onDragOver={handleDragOver}
            onDragLeave={() => {
              if (dropTarget?.id === ref.id) setDropTarget(null);
            }}
            onDrop={handleDrop}
            onDragEnd={() => {
              setDraggedId(null);
              setDropTarget(null);
            }}
            className={cn(
              'group/chip relative inline-flex max-w-full items-center gap-1 rounded-lg border py-0.5 pr-1 pl-1.5 text-ui-xs transition-[border-color,background-color,opacity] duration-(--duration-fast)',
              isSession
                ? 'border-info/30 bg-info/8 hover:border-info/50 hover:bg-info/12'
                : ref.kind === 'git-diff'
                  ? 'border-warning/35 bg-warning/8 hover:border-warning/55 hover:bg-warning/12'
                  : ref.kind === 'selection'
                    ? 'border-primary/30 bg-primary/8 hover:border-primary/50 hover:bg-primary/12'
                    : 'border-border/80 bg-card hover:border-control-border-hover hover:bg-muted/60',
              canDrag ? 'cursor-grab active:cursor-grabbing' : '',
              draggedId === ref.id ? 'opacity-45' : '',
            )}
          >
            {isDropBefore ? (
              <span
                aria-hidden="true"
                className="pointer-events-none absolute top-0.5 bottom-0.5 -left-1 w-0.5 rounded-full bg-primary"
              />
            ) : null}
            {isDropAfter ? (
              <span
                aria-hidden="true"
                className="pointer-events-none absolute top-0.5 -right-1 bottom-0.5 w-0.5 rounded-full bg-primary"
              />
            ) : null}
            {canDrag ? (
              <DotsSixVertical
                size={11}
                className="shrink-0 text-muted-foreground/60 group-hover/chip:text-muted-foreground"
                aria-hidden="true"
              />
            ) : null}
            <Popover>
              <PopoverTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  className="h-auto min-h-0 gap-1.5 px-0.5 py-0.5 font-normal hover:bg-transparent"
                  title={
                    canDrag
                      ? `${displayPath} — click to inspect, or drag to reorder / drop into prompt`
                      : displayPath
                  }
                >
                  <ReferenceKindIcon refItem={ref} />
                  <span
                    className={cn(
                      'max-w-44 truncate font-medium text-foreground',
                      isSession ? 'font-sans' : 'font-mono',
                    )}
                  >
                    {ref.name}
                  </span>
                  {lineCountBadge ? (
                    <Badge variant="secondary" size="sm" className="shrink-0 font-mono text-ui-2xs">
                      {lineCountBadge}
                    </Badge>
                  ) : null}
                  {ref.context ? (
                    <Badge variant="outline" size="sm" className="shrink-0 font-mono">
                      {ref.context}
                    </Badge>
                  ) : null}
                  {inlineInText ? (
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
              <PopoverContent side="top" align="start" className="w-[min(25rem,calc(100vw-24px))] p-3">
                <div className="space-y-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex items-center gap-1.5">
                        <Badge variant="secondary" size="sm" className="shrink-0 text-ui-2xs">
                          {referenceKindLabel(ref.kind)}
                        </Badge>
                        {lineCountBadge ? (
                          <span className="font-mono text-ui-2xs text-muted-foreground">
                            {lineCountBadge}
                          </span>
                        ) : null}
                        {ref.context ? (
                          <span className="truncate font-mono text-ui-2xs text-muted-foreground">
                            {ref.context}
                          </span>
                        ) : null}
                      </div>
                      <div
                        className="truncate font-mono text-ui-xs font-medium text-foreground"
                        title={ref.detail}
                      >
                        {displayPath}
                      </div>
                    </div>
                  </div>
                  {ref.snippet ? (
                    <pre className="max-h-56 overflow-auto rounded-md border border-border bg-code p-2.5 font-mono text-ui-2xs leading-relaxed text-foreground">
                      {ref.snippet}
                    </pre>
                  ) : sessionReferenceOf(ref) !== null ? (
                    <div className="text-ui-xs text-muted-foreground">
                      Session context is attached cleanly on send without cluttering your message bubble.
                    </div>
                  ) : (
                    <div className="text-ui-xs text-muted-foreground">
                      File path is attached as structured context on send.
                    </div>
                  )}
                  <div className="flex flex-wrap items-center justify-between gap-1.5 border-t border-border/50 pt-2">
                    <div className="flex items-center gap-1">
                      {onMoveStep !== undefined && references.length > 1 ? (
                        <>
                          <Button
                            type="button"
                            variant="outline"
                            size="icon-sm"
                            aria-label={`Move ${ref.name} earlier`}
                            disabled={index === 0}
                            onClick={() => onMoveStep(ref.id, -1)}
                            className="size-6"
                            title="Move earlier"
                          >
                            <ArrowLeft size={12} aria-hidden="true" />
                          </Button>
                          <Button
                            type="button"
                            variant="outline"
                            size="icon-sm"
                            aria-label={`Move ${ref.name} later`}
                            disabled={index === references.length - 1}
                            onClick={() => onMoveStep(ref.id, 1)}
                            className="size-6"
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
                          onClick={() => onRemoveFromText(ref.id)}
                          className="h-6 gap-1 px-2 text-ui-2xs"
                        >
                          <span>Tray only</span>
                        </Button>
                      ) : onPlaceInText !== undefined ? (
                        <Button
                          type="button"
                          variant="outline"
                          size="xs"
                          onClick={() => onPlaceInText(ref.id)}
                          className="h-6 gap-1 px-2 text-ui-2xs"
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
                      onClick={() => onRemove(ref.id)}
                      className="h-6 px-2 text-ui-2xs text-destructive hover:bg-destructive/10 hover:text-destructive"
                    >
                      Remove
                    </Button>
                  </div>
                </div>
              </PopoverContent>
            </Popover>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={`Remove ${ref.name}`}
              onClick={() => onRemove(ref.id)}
              className="size-4 shrink-0 rounded-full p-0 text-muted-foreground touch-or-compact:size-5 coarse:min-h-6 coarse:min-w-6 coarse:size-6 coarse:before:hidden hover:text-foreground"
            >
              <X size={10} aria-hidden="true" />
            </Button>
          </li>
        );
      })}
    </ul>
  );
}

export interface ComposerToolbarSessionContext {
  readonly client: Pick<AdapterApi, 'adapter' | 'adapterModels' | 'adapterQuota'> &
    Pick<SessionApi, 'setModel' | 'setMode' | 'setEffort' | 'mcpServers' | 'promptHistory'> &
    SessionMentionDialogClient;
  readonly session: Session | undefined;
  readonly adapter: AdapterInfo | undefined;
  readonly messages?: readonly Message[] | undefined;
  readonly commands: readonly Command[];
}

export interface ComposerToolbarSubmission {
  readonly busy: boolean;
  readonly sending: BusyBehaviour | 'send' | null;
  readonly stopping: boolean;
  readonly canSubmit: boolean;
  readonly hasContent: boolean;
  readonly uploadingAny: boolean;
  readonly hasAttachmentErrors: boolean;
  readonly steer: Availability;
  readonly onSend: (onBusy?: BusyBehaviour) => void;
  readonly onStop: () => void;
}

export interface ComposerToolbarDraftControls {
  readonly draftCount: number;
  readonly mentionMenuOpen: boolean;
  readonly imagesAvail: Availability;
  readonly fileInputRef: RefObject<HTMLInputElement | null>;
  readonly textareaRef: RefObject<DraftSurfaceTarget | null>;
  readonly focusTextareaOnMenuCloseRef: RefObject<boolean>;
  readonly onTriggerMention: () => void;
  readonly onTriggerSlash: () => void;
  readonly onSelectPastPrompt: (text: string) => void;
  readonly onSelectSessionReference?: ((reference: SessionPromptReference) => void) | undefined;
}

interface ComposerToolbarProps {
  readonly sessionContext: ComposerToolbarSessionContext;
  readonly submission: ComposerToolbarSubmission;
  readonly draftControls: ComposerToolbarDraftControls;
}

function ComposerContextMeter({
  session,
  messages: explicitMessages,
  busy,
  compact,
  hasIssue,
  status,
}: {
  readonly session: Session | undefined;
  readonly messages?: readonly Message[] | undefined;
  readonly busy: boolean;
  readonly compact: boolean;
  readonly hasIssue: boolean;
  readonly status: ReactNode;
}) {
  const liveMessages = useThreadMessages(session?.id, explicitMessages === undefined);
  return (
    <ContextMeter
      {...(session?.usage !== undefined ? { usage: session.usage } : {})}
      messages={explicitMessages ?? liveMessages}
      busy={busy}
      compact={compact}
      hasIssue={hasIssue}
      status={status}
    />
  );
}

export function ComposerToolbar({ sessionContext, submission, draftControls }: ComposerToolbarProps) {
  const { client, session, adapter, messages, commands } = sessionContext;
  const {
    busy,
    sending,
    stopping,
    canSubmit,
    hasContent,
    uploadingAny,
    hasAttachmentErrors,
    steer,
    onSend,
    onStop,
  } = submission;
  const {
    draftCount,
    mentionMenuOpen,
    imagesAvail,
    fileInputRef,
    textareaRef,
    focusTextareaOnMenuCloseRef,
    onTriggerMention,
    onTriggerSlash,
    onSelectPastPrompt,
    onSelectSessionReference,
  } = draftControls;

  const [sessionMentionOpen, setSessionMentionOpen] = useState(false);
  const [pastPromptsOpen, setPastPromptsOpen] = useState(false);
  const [modeDialogOpen, setModeDialogOpen] = useState(false);
  const mcpIssueCount = useMcpIssueCount(client, session);
  const modeLabel = liveModeLabel(session, declaredDefaultMode(session?.availableModes));
  const showFollowUpActions = hasContent || sending === 'queue' || sending === 'steer';
  const statusScope = session
    ? { workspaceId: session.workspaceId, sessionId: session.id, surface: 'composer' }
    : { surface: 'composer' };
  const statusContext = { ...statusScope, sessionId: session?.id, session, busy };
  const secondaryStatus =
    session === undefined ? undefined : (
      <div className="space-y-2.5" data-ui="composer-secondary-status">
        {showFollowUpActions ? (
          <div className="flex flex-wrap items-center gap-1.5" data-ui="composer-follow-up-actions">
            <Button
              type="button"
              variant={canSubmit ? 'default' : 'secondary'}
              size="xs"
              shape="pill"
              onClick={() => onSend('queue')}
              disabled={!canSubmit}
              title="Queue this prompt to run right after the current reply (Enter)"
            >
              {sending === 'queue' ? 'Queueing…' : 'Queue'}
            </Button>
            {steer.available ? (
              <Button
                type="button"
                variant="outline"
                size="xs"
                shape="pill"
                onClick={() => onSend('steer')}
                disabled={!canSubmit}
                title="Send this guidance into the current reply"
              >
                {sending === 'steer' ? 'Steering…' : 'Steer'}
              </Button>
            ) : null}
          </div>
        ) : null}
        <ActionBar location="composer.toolbar.right" scope={statusScope} />
        <Slot
          id="composer.actions.right"
          context={{ ...statusContext, showStats: true }}
          className="flex flex-wrap items-center gap-1.5"
        />
        <Slot id="composer.status" context={statusContext} className="flex flex-wrap items-center gap-1.5" />
      </div>
    );

  return (
    <div
      data-ui="composer-toolbar"
      className="flex flex-nowrap items-center justify-between gap-1.5 px-2 pt-1 pb-2 touch-or-compact:gap-1.5 @[520px]/thread:gap-2 @[520px]/thread:px-2.5"
    >
      <div className="flex min-w-0 flex-1 flex-nowrap items-center gap-0.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden touch-or-compact:gap-1.5 @[440px]/thread:gap-1">
        {session !== undefined || commands.length > 0 ? (
          <DropdownMenu>
            <Tooltip>
              <TooltipTrigger asChild>
                <DropdownMenuTrigger asChild>
                  <Button
                    type="button"
                    variant={draftCount > 0 || mentionMenuOpen ? 'secondary' : 'ghost'}
                    size={draftCount > 0 ? 'xs' : 'icon-sm'}
                    shape="pill"
                    disabled={sending !== null}
                    aria-label="Add to prompt"
                    data-ui="composer-add-menu"
                    className={cn(
                      'text-muted-foreground hover:text-foreground',
                      draftCount > 0 ? 'gap-1 px-2' : 'size-7 touch-or-compact:size-9',
                    )}
                  >
                    <Plus size={14} aria-hidden="true" />
                    {draftCount > 0 ? (
                      <span className="text-ui-2xs font-medium text-foreground">{draftCount}</span>
                    ) : null}
                  </Button>
                </DropdownMenuTrigger>
              </TooltipTrigger>
              <TooltipContent>Attach, mention, history, or commands</TooltipContent>
            </Tooltip>
            <DropdownMenuContent
              side="top"
              align="start"
              className="w-60"
              onCloseAutoFocus={(event) => {
                if (focusTextareaOnMenuCloseRef.current) {
                  focusTextareaOnMenuCloseRef.current = false;
                  event.preventDefault();
                  textareaRef.current?.focus();
                }
              }}
            >
              {session === undefined ? null : (
                <>
                  <DropdownMenuItem
                    disabled={!imagesAvail.available || sending !== null}
                    onSelect={() => {
                      fileInputRef.current?.click();
                    }}
                  >
                    <Paperclip size={15} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                    <div className="min-w-0 flex-1">
                      <div className="text-ui-sm leading-tight">Attach files or images</div>
                      {!imagesAvail.available && imagesAvail.reason ? (
                        <div className="truncate text-ui-2xs text-muted-foreground">{imagesAvail.reason}</div>
                      ) : null}
                    </div>
                    {draftCount > 0 ? (
                      <span className="rounded-full bg-secondary px-1.5 py-0.5 text-ui-2xs font-medium text-secondary-foreground">
                        {draftCount}
                      </span>
                    ) : null}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    disabled={sending !== null}
                    onSelect={() => {
                      focusTextareaOnMenuCloseRef.current = true;
                      onTriggerMention();
                    }}
                  >
                    <At size={15} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                    <span className="flex-1 text-ui-sm">Mention file</span>
                    <span className="font-mono text-ui-2xs text-muted-foreground">@</span>
                  </DropdownMenuItem>
                  {onSelectSessionReference === undefined ? null : (
                    <DropdownMenuItem
                      data-ui="composer-mention-session-item"
                      disabled={sending !== null}
                      onSelect={() => setSessionMentionOpen(true)}
                    >
                      <ChatCircle size={15} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                      <span className="flex-1 text-ui-sm">Mention session</span>
                    </DropdownMenuItem>
                  )}
                </>
              )}
              {commands.length > 0 ? (
                <>
                  {session !== undefined ? <DropdownMenuSeparator /> : null}
                  <DropdownMenuItem
                    disabled={sending !== null}
                    onSelect={() => {
                      focusTextareaOnMenuCloseRef.current = true;
                      onTriggerSlash();
                    }}
                  >
                    <span
                      className="flex size-[15px] shrink-0 items-center justify-center font-mono text-ui-xs font-semibold text-muted-foreground"
                      aria-hidden="true"
                    >
                      /
                    </span>
                    <span className="flex-1 text-ui-sm">Slash commands</span>
                    <span className="font-mono text-ui-2xs text-muted-foreground">{commands.length}</span>
                  </DropdownMenuItem>
                </>
              ) : null}
              {session !== undefined ? (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    data-ui="composer-past-prompts-item"
                    disabled={sending !== null}
                    onSelect={() => setPastPromptsOpen(true)}
                  >
                    <ClockCounterClockwise
                      size={15}
                      className="shrink-0 text-muted-foreground"
                      aria-hidden="true"
                    />
                    <span className="flex-1 text-ui-sm">Past prompts</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    data-ui="composer-mode-item"
                    disabled={sending !== null}
                    onSelect={() => setModeDialogOpen(true)}
                  >
                    <ShieldCheck size={15} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                    <span className="flex-1 text-ui-sm">Approval mode</span>
                    <span className="max-w-24 truncate font-mono text-ui-2xs text-muted-foreground">
                      {modeLabel}
                    </span>
                  </DropdownMenuItem>
                </>
              ) : null}
              <ActionMenuItems
                location="composer.addMenu"
                scope={
                  session
                    ? { workspaceId: session.workspaceId, sessionId: session.id, surface: 'composer' }
                    : { surface: 'composer' }
                }
              />
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
        {session === undefined ? null : (
          <>
            <SessionMentionDialog
              open={sessionMentionOpen}
              onOpenChange={setSessionMentionOpen}
              client={client}
              activeSession={session}
              onSelectSession={(reference) => {
                onSelectSessionReference?.(reference);
              }}
            />
            <PastPromptsDialog
              open={pastPromptsOpen}
              onOpenChange={setPastPromptsOpen}
              client={client}
              session={session}
              onSelectPrompt={onSelectPastPrompt}
            />
            <ModeDialog
              open={modeDialogOpen}
              onOpenChange={setModeDialogOpen}
              client={client}
              session={session}
              adapter={adapter}
            />
            <ModelChip client={client} session={session} adapter={adapter} />
            <EffortChip client={client} session={session} adapter={adapter} />
            <SessionDetailsPopover
              client={client}
              session={session}
              adapter={adapter}
              hasIssue={mcpIssueCount > 0}
            />
          </>
        )}
        <ActionBar
          location="composer.toolbar.left"
          scope={
            session
              ? { workspaceId: session.workspaceId, sessionId: session.id, surface: 'composer' }
              : { surface: 'composer' }
          }
        />
        <Slot
          id="composer.actions.left"
          context={{ sessionId: session?.id, session, busy }}
          className="flex items-center gap-1"
        />
      </div>

      <div className="flex min-w-0 shrink-0 flex-nowrap items-center justify-end gap-1.5">
        <ComposerContextMeter
          session={session}
          messages={messages}
          busy={busy}
          compact={busy && showFollowUpActions}
          hasIssue={mcpIssueCount > 0}
          status={secondaryStatus}
        />
        {busy ? (
          <Button
            type="button"
            variant="destructive"
            size="icon-sm"
            shape="pill"
            onClick={onStop}
            disabled={stopping}
            aria-label="Stop the running turn"
            title={stopping ? 'Stopping…' : 'Stop the running turn'}
            className="size-8 shrink-0 touch-or-compact:size-9"
          >
            <Stop size={13} weight="fill" aria-hidden="true" />
          </Button>
        ) : (
          <Button
            type="button"
            size="icon-sm"
            shape="pill"
            variant={hasContent ? 'default' : 'secondary'}
            onClick={() => onSend()}
            disabled={!canSubmit}
            aria-label="Send prompt"
            className="size-8 shrink-0 touch-or-compact:size-9"
            title={
              uploadingAny
                ? 'Waiting for uploads to finish…'
                : hasAttachmentErrors
                  ? 'Remove failed attachments before sending'
                  : sending === 'send'
                    ? 'Sending…'
                    : 'Send message (Enter)'
            }
          >
            <ArrowUp size={15} aria-hidden="true" />
          </Button>
        )}
      </div>
    </div>
  );
}
