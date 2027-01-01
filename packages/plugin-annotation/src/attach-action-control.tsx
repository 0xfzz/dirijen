/**
 * Header attach action for the annotation studio.
 *
 * Docked panels pass no `attachTargets`, keeping the zero-extra-click Attach
 * button. Full-page workbenches pass live destination targets so users see and
 * pick where the annotation will go (recent chat, New chat, or Save for later).
 */
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Spinner,
} from '@dirijen/web-sdk/ui';
import { CaretDown, ChatTeardropText, Check, Clock, Plus } from '@phosphor-icons/react';
import type { AnnotationAttachDestination, AnnotationAttachTargetsConfig } from './editor-helpers.ts';

function destinationKey(dest: AnnotationAttachDestination): string {
  return dest.kind === 'session' ? `session:${dest.sessionId}` : dest.kind;
}

function primaryAttachLabel(dest: AnnotationAttachDestination): string {
  if (dest.kind === 'later') return 'Save for later';
  if (dest.kind === 'new-chat') return 'Attach to New chat';
  return `Attach to ${dest.label}`;
}

export function AttachActionControl({
  busy,
  disabled,
  attachTargets,
  onAttach,
}: {
  readonly busy: boolean;
  readonly disabled: boolean;
  readonly attachTargets?: AnnotationAttachTargetsConfig | undefined;
  readonly onAttach: (destination?: AnnotationAttachDestination) => void;
}) {
  if (attachTargets === undefined) {
    return (
      <Button
        type="button"
        size="sm"
        disabled={disabled}
        title="Attach to chat (Ctrl+Enter)"
        onClick={() => onAttach()}
        className="h-8 gap-1.5"
      >
        {busy ? <Spinner size={14} /> : <Check size={14} aria-hidden="true" />}
        <span>Attach</span>
      </Button>
    );
  }

  const selected = attachTargets.selected;
  const selectedKey = destinationKey(selected);

  return (
    <div className="inline-flex shrink-0 items-center">
      <Button
        type="button"
        size="sm"
        disabled={disabled}
        title={`${primaryAttachLabel(selected)} (Ctrl+Enter)`}
        onClick={() => onAttach(selected)}
        className="h-8 max-w-48 gap-1.5 rounded-r-none"
      >
        {busy ? <Spinner size={14} /> : <Check size={14} className="shrink-0" aria-hidden="true" />}
        <span className="truncate">{primaryAttachLabel(selected)}</span>
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            size="sm"
            disabled={disabled}
            aria-label="Choose where to attach annotation"
            className="h-8 w-7 rounded-l-none border-l border-primary-foreground/20 px-0"
          >
            <CaretDown size={13} aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-60">
          <DropdownMenuLabel>Attach to…</DropdownMenuLabel>
          {attachTargets.sessions.length > 0 ? (
            attachTargets.sessions.map((session) => {
              const key = destinationKey(session);
              const active = key === selectedKey;
              return (
                <DropdownMenuItem
                  key={key}
                  onSelect={() => {
                    attachTargets.onSelect(session);
                    onAttach(session);
                  }}
                >
                  <ChatTeardropText size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                  <span className="min-w-0 flex-1 truncate">{session.label}</span>
                  {active ? <Check size={13} className="shrink-0 text-primary" aria-hidden="true" /> : null}
                </DropdownMenuItem>
              );
            })
          ) : (
            <DropdownMenuItem disabled>
              <span className="type-caption text-muted-foreground">No active chats yet</span>
            </DropdownMenuItem>
          )}
          <DropdownMenuItem
            onSelect={() => {
              const target: AnnotationAttachDestination = { kind: 'new-chat' };
              attachTargets.onSelect(target);
              onAttach(target);
            }}
          >
            <Plus size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate">New chat (/)</span>
            {selectedKey === 'new-chat' ? (
              <Check size={13} className="shrink-0 text-primary" aria-hidden="true" />
            ) : null}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            onSelect={() => {
              const target: AnnotationAttachDestination = { kind: 'later' };
              attachTargets.onSelect(target);
              onAttach(target);
            }}
          >
            <Clock size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate">Save for later</span>
            {selectedKey === 'later' ? (
              <Check size={13} className="shrink-0 text-primary" aria-hidden="true" />
            ) : null}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
