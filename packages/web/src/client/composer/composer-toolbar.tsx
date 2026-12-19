import {
  type AdapterInfo,
  type Command,
  findReferenceTokenIndex,
  type Message,
  type PromptReference,
  relativeReferencePath,
  type Session,
} from '@dirijen/web-sdk';
import type { AdapterApi, CoordinationApi, SessionApi } from '@dirijen/web-sdk/client';
import { useTouchOrCompact } from '@dirijen/web-sdk/client/hooks/use-compact-viewport';
import {
  ActionBar,
  ActionMenuItems,
  Badge,
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuPortal,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Kbd,
  Slot,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import {
  ArrowUp,
  At,
  ChatCircle,
  ClockCounterClockwise,
  DotsSixVertical,
  Paperclip,
  Plus,
  Robot,
  ShieldCheck,
  Stop,
  UserSwitch,
} from '@phosphor-icons/react';
import { type DragEvent, type ReactNode, type RefObject, useRef, useState } from 'react';
import { declaredDefaultMode, liveModeLabel } from '../lib/live-values.ts';
import { modKeyLabel } from '../lib/platform.ts';
import type { Availability } from '../thread/controls/capability.ts';
import { ContextMeter } from '../thread/controls/context-meter.tsx';
import { EffortChip } from '../thread/controls/effort-control.tsx';
import { useMcpIssueCount } from '../thread/controls/mcp-servers-list.tsx';
import { ModeDialog } from '../thread/controls/mode-control.tsx';
import { ModelChip } from '../thread/controls/model-control.tsx';
import { SessionDetailsPopover } from '../thread/controls/session-details-popover.tsx';
import { useThreadMessages } from '../thread/thread-snapshot-store.ts';
import { useThreadCompact } from '../thread/use-thread-compact.ts';
import { isSessionPromptReference, type SessionPromptReference } from './completion-logic.ts';
import { DelegateSessionDialog } from './delegate-session-dialog.tsx';
import { PastPromptsDialog } from './past-prompts-popover.tsx';
import { referenceChipVariants } from './reference-chip.ts';
import { ReferenceChipView } from './reference-chip-view.tsx';
import { SessionMentionDialog, type SessionMentionDialogClient } from './session-mention-dialog.tsx';
import { SpawnAgentDialog } from './spawn-agent-dialog.tsx';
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

export function ComposerReferencesBar({
  references,
  cwd,
  promptText = '',
  onRemove,
  onUpdateReference,
  onReorder,
  onMoveStep,
  onPlaceInText,
  onRemoveFromText,
}: {
  references: readonly PromptReference[];
  cwd?: string | undefined;
  promptText?: string | undefined;
  onRemove: (id: string) => void;
  onUpdateReference?:
    | ((id: string, updater: (reference: PromptReference) => PromptReference) => void)
    | undefined;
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
        const isTarget = ref.kind === 'agent-session' || ref.kind === 'agent-profile';
        const isSession = isSessionPromptReference(ref);
        const relPath = isTarget ? ref.detail : isSession ? ref.detail : relativeReferencePath(ref.path, cwd);
        const displayPath = ref.range
          ? `${relPath}${ref.range.start === ref.range.end ? `:${ref.range.start}` : `:${ref.range.start}-${ref.range.end}`}`
          : relPath;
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
          event.stopPropagation();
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
              referenceChipVariants({
                tone: isTarget ? 'agent' : ref.kind === 'git-diff' ? 'warning' : 'neutral',
                layout: 'bar',
              }),
              'group/chip relative rounded-lg py-0.5 pr-1 pl-1.5',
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
            <ReferenceChipView
              refItem={ref}
              layout="bar"
              cwd={cwd}
              inlineInText={inlineInText}
              triggerTitle={
                canDrag
                  ? `${displayPath} — click to inspect, or drag to reorder / drop into prompt`
                  : displayPath
              }
              index={index}
              totalCount={references.length}
              onRemove={onRemove}
              onUpdateReference={onUpdateReference}
              onPlaceInText={onPlaceInText}
              onRemoveFromText={onRemoveFromText}
              onMoveStep={onMoveStep}
            />
          </li>
        );
      })}
    </ul>
  );
}

export interface ComposerToolbarSessionContext {
  readonly client: Pick<AdapterApi, 'adapter' | 'adapterModels' | 'adapterQuota'> &
    Pick<SessionApi, 'setModel' | 'setMode' | 'setEffort' | 'mcpServers' | 'promptHistory'> &
    SessionMentionDialogClient & {
      readonly coordinationCatalog?: CoordinationApi['coordinationCatalog'] | undefined;
      readonly coordinationParticipants?: CoordinationApi['coordinationParticipants'] | undefined;
    };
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
  readonly delegationCount?: number | undefined;
  readonly coordinationBlocked?: boolean | undefined;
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
  readonly onAddReference?: ((reference: PromptReference) => void) | undefined;
  readonly onOpenCatalog?: (() => void) | undefined;
}

interface ComposerToolbarProps {
  readonly sessionContext: ComposerToolbarSessionContext;
  readonly submission: ComposerToolbarSubmission;
  readonly draftControls: ComposerToolbarDraftControls;
}

function ComposerContextMeter({
  client,
  adapter,
  session,
  messages: explicitMessages,
  busy,
  compact,
  hasIssue,
  status,
  compactDetails,
}: {
  readonly client: ComposerToolbarSessionContext['client'];
  readonly adapter: AdapterInfo | undefined;
  readonly session: Session | undefined;
  readonly messages?: readonly Message[] | undefined;
  readonly busy: boolean;
  readonly compact: boolean;
  readonly hasIssue: boolean;
  readonly status: ReactNode;
  readonly compactDetails: boolean;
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
      {...(session !== undefined && compactDetails ? { details: { client, session, adapter } } : {})}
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
    delegationCount,
    coordinationBlocked,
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
    onAddReference,
    onOpenCatalog,
  } = draftControls;

  const [spawnAgentOpen, setSpawnAgentOpen] = useState(false);
  const [delegateSessionOpen, setDelegateSessionOpen] = useState(false);
  const [sessionMentionOpen, setSessionMentionOpen] = useState(false);
  const [pastPromptsOpen, setPastPromptsOpen] = useState(false);
  const [modeDialogOpen, setModeDialogOpen] = useState(false);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const compactThread = useThreadCompact(toolbarRef);
  const touchOrCompact = useTouchOrCompact();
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
      ref={toolbarRef}
      data-ui="composer-toolbar"
      className="flex flex-nowrap items-center justify-between gap-1.5 px-2 pt-1 pb-2 touch-or-compact:gap-1.5 @[520px]/thread:gap-2 @[520px]/thread:px-2.5"
    >
      <div
        data-no-swipe="true"
        className="flex min-w-0 flex-1 flex-nowrap items-center gap-0.5 overflow-x-auto overscroll-x-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden touch-or-compact:gap-1.5 @[440px]/thread:gap-1"
      >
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
                      draftCount > 0
                        ? 'gap-1 px-2 touch-or-compact:min-h-9'
                        : 'size-7 touch-or-compact:size-9',
                    )}
                  >
                    <Plus size={14} aria-hidden="true" />
                    {draftCount > 0 ? (
                      <Badge
                        variant="secondary"
                        size="count"
                        shape="pill"
                        className="h-4 min-w-4 px-1 text-ui-2xs"
                      >
                        {draftCount}
                      </Badge>
                    ) : null}
                  </Button>
                </DropdownMenuTrigger>
              </TooltipTrigger>
              <TooltipContent>Attach, mention, history, or commands</TooltipContent>
            </Tooltip>
            <DropdownMenuPortal>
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
                {session !== undefined ? (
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
                          <div className="truncate text-ui-2xs text-muted-foreground">
                            {imagesAvail.reason}
                          </div>
                        ) : null}
                      </div>
                      {draftCount > 0 ? (
                        <Badge
                          variant="secondary"
                          size="count"
                          shape="pill"
                          className="h-4 min-w-4 px-1 text-ui-2xs"
                        >
                          {draftCount}
                        </Badge>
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
                      <span className="flex-1 text-ui-sm">Mention file or folder</span>
                      <Kbd>@</Kbd>
                    </DropdownMenuItem>
                    {commands.length > 0 ? (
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
                        <Badge variant="secondary" size="xs" className="font-mono tabular-nums">
                          {commands.length}
                        </Badge>
                      </DropdownMenuItem>
                    ) : null}
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      data-ui="composer-spawn-mention-item"
                      disabled={sending !== null}
                      onSelect={() => setSpawnAgentOpen(true)}
                    >
                      <Robot size={15} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                      <span className="flex-1 text-ui-sm">Spawn agent…</span>
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      data-ui="composer-attach-mention-item"
                      disabled={sending !== null}
                      onSelect={() => setDelegateSessionOpen(true)}
                    >
                      <UserSwitch size={15} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                      <span className="flex-1 text-ui-sm">Delegate to session…</span>
                    </DropdownMenuItem>
                    {onSelectSessionReference === undefined ? null : (
                      <DropdownMenuItem
                        data-ui="composer-mention-session-item"
                        disabled={sending !== null}
                        onSelect={() => setSessionMentionOpen(true)}
                      >
                        <ChatCircle size={15} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                        <span className="flex-1 text-ui-sm">Recall session…</span>
                      </DropdownMenuItem>
                    )}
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
                ) : commands.length > 0 ? (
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
                    <Badge variant="secondary" size="xs" className="font-mono tabular-nums">
                      {commands.length}
                    </Badge>
                  </DropdownMenuItem>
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
            </DropdownMenuPortal>
          </DropdownMenu>
        ) : null}
        {session === undefined ? null : (
          <>
            <SpawnAgentDialog
              open={spawnAgentOpen}
              onOpenChange={setSpawnAgentOpen}
              client={client}
              cwd={session.cwd}
              onAddReference={(reference) => onAddReference?.(reference)}
              {...(onOpenCatalog !== undefined ? { onOpenCatalog } : {})}
            />
            <DelegateSessionDialog
              open={delegateSessionOpen}
              onOpenChange={setDelegateSessionOpen}
              client={client}
              activeSession={session}
              onAddReference={(reference) => onAddReference?.(reference)}
            />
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
            <ModelChip client={client} session={session} adapter={adapter} compactMerged={compactThread} />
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
          client={client}
          adapter={adapter}
          session={session}
          messages={messages}
          busy={busy}
          compact={busy && showFollowUpActions}
          hasIssue={mcpIssueCount > 0}
          status={secondaryStatus}
          compactDetails={compactThread}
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
            aria-label={
              coordinationBlocked
                ? 'Fix handoff issues before sending'
                : delegationCount !== undefined && delegationCount > 0
                  ? `Send & delegate ${delegationCount}`
                  : 'Send prompt'
            }
            className="size-8 shrink-0 touch-or-compact:size-9"
            title={
              coordinationBlocked
                ? 'Fix handoff issues before sending'
                : uploadingAny
                  ? 'Waiting for uploads to finish…'
                  : hasAttachmentErrors
                    ? 'Remove failed attachments before sending'
                    : sending === 'send'
                      ? 'Sending…'
                      : delegationCount !== undefined && delegationCount > 0
                        ? `Send & delegate ${delegationCount}${touchOrCompact ? '' : ` (${modKeyLabel()}Enter)`}`
                        : touchOrCompact
                          ? 'Send message'
                          : `Send message (${modKeyLabel()}Enter)`
            }
          >
            <ArrowUp size={15} aria-hidden="true" />
          </Button>
        )}
      </div>
    </div>
  );
}
