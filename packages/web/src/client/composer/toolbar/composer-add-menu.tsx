import type { Command, Session } from '@dirijen/web-sdk';
import {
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
  Paperclip,
  Plus,
  PuzzlePiece,
  Robot,
  UserSwitch,
} from '@phosphor-icons/react';
import { composerActionScope } from './scope.ts';
import type { ComposerToolbarDraftControls, ComposerToolbarSubmission } from './types.ts';

export function ComposerAddMenu({
  session,
  commands,
  sending,
  draftCount,
  mentionMenuOpen,
  imagesAvail,
  fileInputRef,
  textareaRef,
  focusTextareaOnMenuCloseRef,
  onTriggerMention,
  onTriggerSlash,
  onOpenSpawnAgent,
  onOpenDelegateSession,
  onOpenSessionMention,
  onOpenPluginMention,
  onOpenRecipeMention,
  onOpenPastPrompts,
  canMentionSession,
}: {
  readonly session: Session | undefined;
  readonly commands: readonly Command[];
  readonly sending: ComposerToolbarSubmission['sending'];
  readonly draftCount: number;
  readonly mentionMenuOpen: boolean;
  readonly imagesAvail: ComposerToolbarDraftControls['imagesAvail'];
  readonly fileInputRef: ComposerToolbarDraftControls['fileInputRef'];
  readonly textareaRef: ComposerToolbarDraftControls['textareaRef'];
  readonly focusTextareaOnMenuCloseRef: ComposerToolbarDraftControls['focusTextareaOnMenuCloseRef'];
  readonly modeLabel?: string;
  readonly onTriggerMention: () => void;
  readonly onTriggerSlash: () => void;
  readonly onOpenSpawnAgent: () => void;
  readonly onOpenDelegateSession: () => void;
  readonly onOpenSessionMention: () => void;
  readonly onOpenPluginMention: () => void;
  readonly onOpenRecipeMention: () => void;
  readonly onOpenPastPrompts: () => void;
  readonly onOpenModeDialog?: () => void;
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
              variant={draftCount > 0 || mentionMenuOpen ? 'secondary' : 'ghost'}
              size={draftCount > 0 ? 'xs' : 'icon-sm'}
              shape="pill"
              disabled={sending !== null}
              aria-label="Add to prompt"
              data-ui="composer-add-menu"
              className={cn(
                'text-muted-foreground hover:text-foreground',
                draftCount > 0 ? 'gap-1 px-2 touch-or-compact:min-h-9' : 'size-7 touch-or-compact:size-9',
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
                    className="flex size-3.75 shrink-0 items-center justify-center type-identifier text-muted-foreground"
                    aria-hidden="true"
                  >
                    /
                  </span>
                  <span className="flex-1 text-ui-sm">Slash commands</span>
                  <Badge variant="secondary" size="xs" className="tabular-nums" mono>
                    {commands.length}
                  </Badge>
                </DropdownMenuItem>
              ) : null}
              <DropdownMenuSeparator />
              <DropdownMenuItem
                data-ui="composer-spawn-mention-item"
                disabled={sending !== null}
                onSelect={onOpenSpawnAgent}
              >
                <Robot size={15} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                <span className="flex-1 text-ui-sm">Spawn agent…</span>
              </DropdownMenuItem>
              <DropdownMenuItem
                data-ui="composer-attach-mention-item"
                disabled={sending !== null}
                onSelect={onOpenDelegateSession}
              >
                <UserSwitch size={15} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                <span className="flex-1 text-ui-sm">Delegate to session…</span>
              </DropdownMenuItem>
              {canMentionSession ? (
                <DropdownMenuItem
                  data-ui="composer-mention-session-item"
                  disabled={sending !== null}
                  onSelect={onOpenSessionMention}
                >
                  <ChatCircle size={15} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                  <span className="flex-1 text-ui-sm">Recall session…</span>
                </DropdownMenuItem>
              ) : null}
              <DropdownMenuSeparator />
              <DropdownMenuItem
                data-ui="composer-plugin-mention-item"
                disabled={sending !== null}
                onSelect={onOpenPluginMention}
              >
                <PuzzlePiece size={15} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                <span className="flex-1 text-ui-sm">Mention plugin…</span>
                <Kbd>@plugin:</Kbd>
              </DropdownMenuItem>
              <DropdownMenuItem
                data-ui="composer-recipe-mention-item"
                disabled={sending !== null}
                onSelect={onOpenRecipeMention}
              >
                <CookingPot size={15} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                <span className="flex-1 text-ui-sm">Select recipe…</span>
                <Kbd>@recipe:</Kbd>
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                data-ui="composer-past-prompts-item"
                disabled={sending !== null}
                onSelect={onOpenPastPrompts}
              >
                <ClockCounterClockwise
                  size={15}
                  className="shrink-0 text-muted-foreground"
                  aria-hidden="true"
                />
                <span className="flex-1 text-ui-sm">Past prompts</span>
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
                className="flex size-3.75 shrink-0 items-center justify-center type-identifier text-muted-foreground"
                aria-hidden="true"
              >
                /
              </span>
              <span className="flex-1 text-ui-sm">Slash commands</span>
              <Badge variant="secondary" size="xs" className="tabular-nums" mono>
                {commands.length}
              </Badge>
            </DropdownMenuItem>
          ) : null}
          <ActionMenuItems location="composer.addMenu" scope={composerActionScope(session)} />
        </DropdownMenuContent>
      </DropdownMenuPortal>
    </DropdownMenu>
  );
}
