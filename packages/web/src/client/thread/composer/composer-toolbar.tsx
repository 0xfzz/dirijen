import { ArrowUp, At, FileCode, GitDiff, Paperclip, Plus, Stop, X } from '@phosphor-icons/react';
import type { RefObject } from 'react';
import { Badge } from '@/components/ui/badge.tsx';
import { Button } from '@/components/ui/button.tsx';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu.tsx';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover.tsx';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip.tsx';
import { cn } from '@/lib/utils.ts';
import type { AdapterInfo, Command, Message, Session } from '../../../shared/api.ts';
import type { PromptReference } from '../../../shared/prompt-reference.ts';
import type { AdapterApi, SessionApi } from '../../lib/api.ts';
import type { Availability } from '../controls/capability.ts';
import { ContextMeter } from '../controls/context-meter.tsx';
import { McpChip } from '../controls/mcp-servers-list.tsx';
import { ModeChip } from '../controls/mode-control.tsx';
import { ModelChip } from '../controls/model-control.tsx';
import { PastPromptsPopover } from './past-prompts-popover.tsx';

export type BusyBehaviour = 'queue' | 'steer';

export function ComposerReferencesBar({
  references,
  onRemove,
}: {
  references: readonly PromptReference[];
  onRemove: (id: string) => void;
}) {
  if (references.length === 0) return null;

  return (
    <div
      className="flex flex-wrap items-center gap-1.5 border-b border-border/40 px-3.5 pt-2.5 pb-2"
      data-ui="composer-references"
    >
      {references.map((ref) => (
        <div
          key={ref.id}
          className="inline-flex max-w-full items-center gap-1 rounded-lg border border-border/80 bg-muted/50 py-0.5 pr-1 pl-2 text-ui-xs"
        >
          <Popover>
            <PopoverTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                className="h-auto min-h-0 gap-1.5 px-0.5 py-0.5 font-normal hover:bg-transparent"
                title={ref.detail}
              >
                {ref.kind === 'git-diff' ? (
                  <GitDiff size={13} className="shrink-0 text-info" aria-hidden="true" />
                ) : (
                  <FileCode size={13} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                )}
                <span className="max-w-44 truncate font-mono font-medium text-foreground">{ref.name}</span>
                {ref.context ? (
                  <Badge variant="outline" size="sm" className="shrink-0 font-mono">
                    {ref.context}
                  </Badge>
                ) : null}
              </Button>
            </PopoverTrigger>
            <PopoverContent side="top" align="start" className="w-[min(24rem,calc(100vw-24px))] p-3">
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate font-mono text-ui-xs font-semibold text-foreground">
                    {ref.detail}
                  </span>
                </div>
                {ref.snippet ? (
                  <pre className="max-h-56 overflow-auto rounded-md border border-border bg-code p-2.5 font-mono text-ui-2xs leading-relaxed text-foreground">
                    {ref.snippet}
                  </pre>
                ) : (
                  <div className="text-ui-xs text-muted-foreground">
                    Whole-file reference attached to prompt.
                  </div>
                )}
              </div>
            </PopoverContent>
          </Popover>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={`Remove ${ref.name}`}
            onClick={() => onRemove(ref.id)}
            className="size-4 shrink-0 rounded-full p-0 text-muted-foreground touch-or-compact:size-5 hover:text-foreground"
          >
            <X size={10} weight="bold" aria-hidden="true" />
          </Button>
        </div>
      ))}
    </div>
  );
}

interface ComposerToolbarProps {
  client: Pick<AdapterApi, 'adapter' | 'adapterModels'> &
    Pick<SessionApi, 'setModel' | 'setMode' | 'mcpServers' | 'promptHistory'>;
  session: Session | undefined;
  adapter: AdapterInfo | undefined;
  messages: readonly Message[];
  commands: readonly Command[];
  busy: boolean;
  sending: BusyBehaviour | 'send' | null;
  stopping: boolean;
  canSubmit: boolean;
  hasContent: boolean;
  uploadingAny: boolean;
  hasAttachmentErrors: boolean;
  draftCount: number;
  mentionMenuOpen: boolean;
  imagesAvail: Availability;
  steer: Availability;
  fileInputRef: RefObject<HTMLInputElement | null>;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  focusTextareaOnMenuCloseRef: RefObject<boolean>;
  onTriggerMention: () => void;
  onTriggerSlash: () => void;
  onSelectPastPrompt: (text: string) => void;
  onSend: (onBusy?: BusyBehaviour) => void;
  onStop: () => void;
}

export function ComposerToolbar({
  client,
  session,
  adapter,
  messages,
  commands,
  busy,
  sending,
  stopping,
  canSubmit,
  hasContent,
  uploadingAny,
  hasAttachmentErrors,
  draftCount,
  mentionMenuOpen,
  imagesAvail,
  steer,
  fileInputRef,
  textareaRef,
  focusTextareaOnMenuCloseRef,
  onTriggerMention,
  onTriggerSlash,
  onSelectPastPrompt,
  onSend,
  onStop,
}: ComposerToolbarProps) {
  return (
    <div
      data-ui="composer-toolbar"
      className="flex flex-wrap items-end justify-between gap-1.5 px-2 pt-0.5 pb-1.5 @[520px]/thread:items-center @[520px]/thread:gap-2 @[520px]/thread:px-2.5 @[520px]/thread:pt-1 @[520px]/thread:pb-2"
    >
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-0.5 @[440px]/thread:gap-1">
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
                    className={cn(
                      'border border-border/60 text-muted-foreground hover:border-border hover:text-foreground',
                      draftCount > 0 ? 'gap-1 px-2' : '',
                    )}
                  >
                    <Plus size={14} weight="bold" aria-hidden="true" />
                    {draftCount > 0 ? (
                      <span className="text-ui-2xs font-medium text-foreground">{draftCount}</span>
                    ) : null}
                  </Button>
                </DropdownMenuTrigger>
              </TooltipTrigger>
              <TooltipContent>Attach, mention files, or commands</TooltipContent>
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
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
        {session === undefined ? null : (
          <>
            <PastPromptsPopover
              client={client}
              session={session}
              disabled={sending !== null}
              onSelectPrompt={onSelectPastPrompt}
            />
            <ModelChip client={client} session={session} adapter={adapter} />
            <ModeChip client={client} session={session} adapter={adapter} />
            <McpChip client={client} session={session} adapter={adapter} />
          </>
        )}
      </div>

      <div className="flex min-w-0 shrink-0 flex-wrap items-center justify-end gap-1.5">
        <ContextMeter messages={messages} busy={busy} />
        {busy ? (
          <>
            <Button
              type="button"
              variant="secondary"
              size="xs"
              onClick={() => onSend('queue')}
              disabled={!canSubmit}
              title="Queue this prompt to run right after the current reply (Enter)"
            >
              {sending === 'queue' ? 'Queueing…' : 'Queue'}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={() => onSend('steer')}
              disabled={!canSubmit || !steer.available}
              title={
                steer.available ? 'Send this guidance into the current reply' : (steer.reason ?? undefined)
              }
            >
              {sending === 'steer' ? 'Steering…' : 'Steer'}
            </Button>
            <Button
              type="button"
              variant="destructive"
              size="xs"
              shape="pill"
              onClick={onStop}
              disabled={stopping}
              aria-label="Stop the running turn"
              className="gap-1.5 px-2.5"
            >
              <Stop size={11} weight="fill" aria-hidden="true" />
              <span>{stopping ? 'Stopping…' : 'Stop'}</span>
            </Button>
          </>
        ) : (
          <Button
            type="button"
            size="icon-sm"
            shape="pill"
            variant={hasContent ? 'default' : 'secondary'}
            onClick={() => onSend()}
            disabled={!canSubmit}
            aria-label="Send prompt"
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
            <ArrowUp size={15} weight="bold" aria-hidden="true" />
          </Button>
        )}
      </div>
    </div>
  );
}
