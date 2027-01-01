import type { Command, Session } from '@dirijen/web-sdk';
import {
  ActionMenuItems,
  Badge,
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuPortal,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  defineSurface,
  Kbd,
  StatusDot,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import {
  At,
  ChatCircle,
  ClockCounterClockwise,
  CookingPot,
  GearSix,
  Paperclip,
  Plus,
  PuzzlePiece,
  UserPlus,
  UserSwitch,
} from '@phosphor-icons/react';
import type { ToolbarDialogId } from './composer-toolbar-dialogs.tsx';
import { composerActionScope } from './scope.ts';
import type { ComposerToolbarDraftControls, ComposerToolbarSubmission } from './types.ts';

export const ComposerAddMenu = defineSurface('composer.addMenu', ComposerAddMenuView);

function ComposerAddMenuView({
  pill = false,
  session,
  commands,
  sending,
  draftCount,
  imagesAvail,
  fileInputRef,
  textareaRef,
  focusTextareaOnMenuCloseRef,
  onTriggerMention,
  onTriggerSlash,
  onOpenDialog,
  hasDetailsIssue = false,
  canMentionSession,
}: {
  readonly pill?: boolean | undefined;
  readonly session: Session | undefined;
  readonly commands: readonly Command[];
  readonly sending: ComposerToolbarSubmission['sending'];
  readonly draftCount: number;
  readonly imagesAvail: ComposerToolbarDraftControls['imagesAvail'];
  readonly fileInputRef: ComposerToolbarDraftControls['fileInputRef'];
  readonly textareaRef: ComposerToolbarDraftControls['textareaRef'];
  readonly focusTextareaOnMenuCloseRef: ComposerToolbarDraftControls['focusTextareaOnMenuCloseRef'];
  readonly onTriggerMention: () => void;
  readonly onTriggerSlash: () => void;
  readonly onOpenDialog: (id: ToolbarDialogId) => void;
  readonly hasDetailsIssue?: boolean | undefined;
  readonly canMentionSession: boolean;
}) {
  if (session === undefined && commands.length === 0) return null;

  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="secondary"
              size={draftCount > 0 ? 'xs' : 'icon-sm'}
              shape="pill"
              disabled={sending !== null}
              aria-label="Add to prompt"
              data-ui="composer-add-menu"
              className={cn(
                'bg-secondary text-muted-foreground hover:text-foreground',
                draftCount > 0
                  ? 'gap-1 px-2 touch-or-compact:min-h-11 touch-or-compact:min-w-11'
                  : pill
                    ? 'size-8 touch-or-compact:size-11'
                    : 'size-7.5 touch-or-compact:size-11 touch-hit-area',
              )}
            >
              <Plus size={14} aria-hidden="true" />
              {draftCount > 0 ? (
                <Badge variant="secondary" size="count" shape="pill" className="h-4 min-w-4 px-1 text-ui-xs">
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
          className="w-78"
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
              <DropdownMenuLabel>Attach &amp; Reference</DropdownMenuLabel>
              <DropdownMenuItem
                disabled={!imagesAvail.available || sending !== null}
                onSelect={() => {
                  fileInputRef.current?.click();
                }}
              >
                <Paperclip size={15} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                <div className="min-w-0 flex-1">
                  <div className="type-body-secondary">Attach files or images</div>
                  {!imagesAvail.available && imagesAvail.reason ? (
                    <div className="truncate text-ui-xs text-muted-foreground">{imagesAvail.reason}</div>
                  ) : null}
                </div>
                {draftCount > 0 ? (
                  <Badge
                    variant="secondary"
                    size="count"
                    shape="pill"
                    className="h-4 min-w-4 px-1 text-ui-xs"
                  >
                    {draftCount}
                  </Badge>
                ) : null}
              </DropdownMenuItem>
              <DropdownMenuItem
                data-ui="composer-mention-item"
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
                <SlashCommandMenuItem
                  count={commands.length}
                  disabled={sending !== null}
                  onSelect={() => {
                    focusTextareaOnMenuCloseRef.current = true;
                    onTriggerSlash();
                  }}
                />
              ) : null}
              <DropdownMenuItem
                data-ui="composer-past-prompts-item"
                disabled={sending !== null}
                onSelect={() => onOpenDialog('prompts')}
              >
                <ClockCounterClockwise
                  size={15}
                  className="shrink-0 text-muted-foreground"
                  aria-hidden="true"
                />
                <span className="flex-1 text-ui-sm">Past prompts</span>
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuLabel>Agent Actions</DropdownMenuLabel>
              <DropdownMenuItem
                data-ui="composer-spawn-mention-item"
                disabled={sending !== null}
                onSelect={() => onOpenDialog('spawn')}
              >
                <UserPlus size={15} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                <span className="flex-1 text-ui-sm">Spawn agent…</span>
              </DropdownMenuItem>
              <DropdownMenuItem
                data-ui="composer-attach-mention-item"
                disabled={sending !== null}
                onSelect={() => onOpenDialog('delegate')}
              >
                <UserSwitch size={15} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                <span className="flex-1 text-ui-sm">Delegate to session…</span>
              </DropdownMenuItem>
              {canMentionSession ? (
                <DropdownMenuItem
                  data-ui="composer-mention-session-item"
                  disabled={sending !== null}
                  onSelect={() => onOpenDialog('session')}
                >
                  <ChatCircle size={15} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                  <span className="flex-1 text-ui-sm">Recall session…</span>
                </DropdownMenuItem>
              ) : null}
              <DropdownMenuSeparator />
              <DropdownMenuItem
                data-ui="composer-recipe-mention-item"
                disabled={sending !== null}
                onSelect={() => onOpenDialog('recipe')}
              >
                <CookingPot size={15} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                <span className="flex-1 text-ui-sm">Select recipe…</span>
                <Kbd>@recipe:</Kbd>
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuLabel>Session</DropdownMenuLabel>
              <SessionDetailsMenuItem
                disabled={sending !== null}
                hasIssue={hasDetailsIssue}
                onSelect={() => onOpenDialog('details')}
              />
              <DropdownMenuSeparator />
              <DropdownMenuLabel>Plugins</DropdownMenuLabel>
              <DropdownMenuItem
                data-ui="composer-plugin-mention-item"
                disabled={sending !== null}
                onSelect={() => onOpenDialog('plugin')}
              >
                <PuzzlePiece size={15} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                <span className="flex-1 text-ui-sm">Mention plugin…</span>
                <Kbd>@plugin:</Kbd>
              </DropdownMenuItem>
            </>
          ) : commands.length > 0 ? (
            <SlashCommandMenuItem
              count={commands.length}
              disabled={sending !== null}
              onSelect={() => {
                focusTextareaOnMenuCloseRef.current = true;
                onTriggerSlash();
              }}
            />
          ) : null}
          <ActionMenuItems
            location="composer.addMenu"
            scope={composerActionScope(session)}
            fallbackIcon={<PuzzlePiece size={15} />}
          />
        </DropdownMenuContent>
      </DropdownMenuPortal>
    </DropdownMenu>
  );
}

function SlashCommandMenuItem({
  count,
  disabled,
  onSelect,
}: {
  readonly count: number;
  readonly disabled: boolean;
  readonly onSelect: () => void;
}) {
  return (
    <DropdownMenuItem disabled={disabled} onSelect={onSelect}>
      <span
        className="flex size-3.75 shrink-0 items-center justify-center type-identifier text-muted-foreground"
        aria-hidden="true"
      >
        /
      </span>
      <span className="flex-1 text-ui-sm">Slash commands</span>
      <Badge variant="secondary" size="xs" className="tabular-nums" mono>
        {count}
      </Badge>
    </DropdownMenuItem>
  );
}

function SessionDetailsMenuItem({
  disabled,
  hasIssue,
  onSelect,
}: {
  readonly disabled: boolean;
  readonly hasIssue: boolean;
  readonly onSelect: () => void;
}) {
  return (
    <DropdownMenuItem data-ui="composer-details-trigger" disabled={disabled} onSelect={onSelect}>
      <GearSix size={15} className="shrink-0 text-muted-foreground" aria-hidden="true" />
      <span className="flex-1 text-ui-sm">Session details…</span>
      {hasIssue ? <StatusDot data-ui="composer-details-issue" tone="warning" size="xs" /> : null}
    </DropdownMenuItem>
  );
}
