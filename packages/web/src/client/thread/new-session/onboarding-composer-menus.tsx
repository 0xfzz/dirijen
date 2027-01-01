import type { Command, McpServerStatus } from '@dirijen/web-sdk';
import {
  ActionMenuItems,
  Badge,
  Button,
  Dialog,
  DialogBody,
  DialogClose,
  DialogHeader,
  DialogTitle,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuPortal,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  defineSurface,
  Input,
  Label,
  ListFrame,
  OptionListItem,
} from '@dirijen/web-sdk/ui';
import {
  Brain,
  ClockCounterClockwise,
  FolderOpen,
  ListBullets,
  PencilSimple,
  PlugsConnected,
  Plus,
  ShieldCheck,
} from '@phosphor-icons/react';
import type { RefObject } from 'react';
import { EffortPickerFields } from './effort-pill.tsx';
import type { useOnboardingTarget } from './use-onboarding-target.ts';

type OnboardingTarget = ReturnType<typeof useOnboardingTarget>;

export interface OnboardingConversationMenuProps {
  readonly target: OnboardingTarget;
  readonly showTitleInput: boolean;
  readonly submitting: boolean;
  readonly previewCommands: readonly Command[];
  readonly previewMcpCount: number;
  readonly currentModeLabel: string;
  readonly currentEffortLabel: string;
  readonly titleInputRef: RefObject<HTMLInputElement | null>;
  readonly promptRef: RefObject<HTMLTextAreaElement | null>;
  readonly focusTitleOnMenuCloseRef: RefObject<boolean>;
  readonly focusTextareaOnMenuCloseRef: RefObject<boolean>;
  readonly onShowTitleInputChange: (show: boolean) => void;
  readonly onOpenModeDialog: () => void;
  readonly onOpenEffortDialog: () => void;
  readonly onOpenMcpDialog: () => void;
  readonly onStartBlank: () => void;
  readonly onToggleSubpanel: (panel: 'resume' | 'starters') => void;
  readonly onSelectSlashCommands: () => void;
}

export const OnboardingConversationMenu = defineSurface(
  'onboarding.conversationMenu',
  OnboardingConversationMenuView,
);

function OnboardingConversationMenuView({
  target,
  showTitleInput,
  submitting,
  previewCommands,
  previewMcpCount,
  currentModeLabel,
  currentEffortLabel,
  titleInputRef,
  promptRef,
  focusTitleOnMenuCloseRef,
  focusTextareaOnMenuCloseRef,
  onShowTitleInputChange,
  onOpenModeDialog,
  onOpenEffortDialog,
  onOpenMcpDialog,
  onStartBlank,
  onToggleSubpanel,
  onSelectSlashCommands,
}: OnboardingConversationMenuProps) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant={showTitleInput ? 'secondary' : 'ghost'}
          size="icon-sm"
          shape="pill"
          aria-label="Conversation options"
          title="Conversation options"
          className="size-7 shrink-0 text-muted-foreground touch-or-compact:size-9 hover:text-foreground"
        >
          <Plus size={14} aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuPortal>
        <DropdownMenuContent
          side="top"
          align="start"
          className="w-72"
          onCloseAutoFocus={(event) => {
            if (focusTitleOnMenuCloseRef.current) {
              focusTitleOnMenuCloseRef.current = false;
              event.preventDefault();
              titleInputRef.current?.focus();
              return;
            }
            if (focusTextareaOnMenuCloseRef.current) {
              focusTextareaOnMenuCloseRef.current = false;
              event.preventDefault();
              promptRef.current?.focus();
            }
          }}
        >
          <DropdownMenuLabel>Conversation options</DropdownMenuLabel>
          <DropdownMenuLabel className="pt-1 type-overline text-subtle-foreground">Session</DropdownMenuLabel>
          <DropdownMenuItem
            data-ui="new-session-title-option"
            onSelect={() => {
              focusTitleOnMenuCloseRef.current = true;
              onShowTitleInputChange(true);
              requestAnimationFrame(() => titleInputRef.current?.focus());
            }}
          >
            <PencilSimple size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
            <span className="flex-1">Set custom title…</span>
          </DropdownMenuItem>
          <DropdownMenuItem
            onSelect={() => {
              target.folderController.onBrowserOpenChange(true);
              target.folderController.onPopoverOpenChange(true);
            }}
          >
            <FolderOpen size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
            <span className="flex-1">Browse working folder…</span>
          </DropdownMenuItem>
          <DropdownMenuItem
            data-ui="new-session-start-blank-option"
            disabled={submitting || target.adapterId === ''}
            onSelect={onStartBlank}
          >
            <Plus size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
            <span className="flex-1">Start blank</span>
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => onToggleSubpanel('resume')}>
            <ClockCounterClockwise size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
            <span className="flex-1">Resume past conversation…</span>
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => onToggleSubpanel('starters')}>
            <ListBullets size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
            <span className="flex-1">Starter prompts…</span>
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuLabel className="pt-1 type-overline text-subtle-foreground">
            Settings
          </DropdownMenuLabel>
          <DropdownMenuItem
            data-ui="new-session-mode-option"
            disabled={submitting}
            onSelect={onOpenModeDialog}
          >
            <ShieldCheck size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
            <span className="flex-1">Approval mode</span>
            <span className="max-w-36 truncate text-ui-xs text-muted-foreground">{currentModeLabel}</span>
          </DropdownMenuItem>
          {target.adapter === undefined ? null : (
            <DropdownMenuItem
              data-ui="new-session-effort-option"
              disabled={submitting}
              onSelect={onOpenEffortDialog}
            >
              <Brain size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
              <span className="flex-1">Thinking level</span>
              <span className="max-w-36 truncate text-ui-xs text-muted-foreground">
                {target.supportsEffort ? currentEffortLabel : 'Not adjustable'}
              </span>
            </DropdownMenuItem>
          )}
          <DropdownMenuItem data-ui="new-session-mcp-option" onSelect={onOpenMcpDialog}>
            <PlugsConnected size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
            <span className="flex-1">MCP servers</span>
            <span className="text-ui-xs text-muted-foreground">{previewMcpCount}</span>
          </DropdownMenuItem>
          {previewCommands.length > 0 ? (
            <DropdownMenuItem
              onSelect={() => {
                focusTextareaOnMenuCloseRef.current = true;
                onSelectSlashCommands();
              }}
            >
              <span
                className="flex size-3.5 shrink-0 items-center justify-center type-identifier text-muted-foreground"
                aria-hidden="true"
              >
                /
              </span>
              <span className="flex-1">Slash commands</span>
              <span className="text-ui-xs text-muted-foreground">{previewCommands.length}</span>
            </DropdownMenuItem>
          ) : null}
          <ActionMenuItems location="onboarding.addMenu" scope={{ surface: 'onboarding' }} />
        </DropdownMenuContent>
      </DropdownMenuPortal>
    </DropdownMenu>
  );
}

export interface OnboardingCompactDialogsProps {
  readonly target: OnboardingTarget;
  readonly previewMcp: readonly McpServerStatus[];
  readonly modeDialogOpen: boolean;
  readonly effortDialogOpen: boolean;
  readonly mcpDialogOpen: boolean;
  readonly onModeDialogOpenChange: (open: boolean) => void;
  readonly onEffortDialogOpenChange: (open: boolean) => void;
  readonly onMcpDialogOpenChange: (open: boolean) => void;
}

export const OnboardingCompactDialogs = defineSurface(
  'onboarding.compactDialogs',
  OnboardingCompactDialogsView,
);

function OnboardingCompactDialogsView({
  target,
  previewMcp,
  modeDialogOpen,
  effortDialogOpen,
  mcpDialogOpen,
  onModeDialogOpenChange,
  onEffortDialogOpenChange,
  onMcpDialogOpenChange,
}: OnboardingCompactDialogsProps) {
  return (
    <>
      <Dialog open={modeDialogOpen} onOpenChange={onModeDialogOpenChange} aria-label="Approval mode">
        <DialogHeader>
          <DialogTitle className="flex-1">Approval mode</DialogTitle>
          <DialogClose label="Close approval mode" onClick={() => onModeDialogOpenChange(false)} />
        </DialogHeader>
        <DialogBody className="space-y-2.5">
          {target.usesFreeMode ? (
            <div className="space-y-1.5">
              <Label
                htmlFor="new-session-compact-mode-input"
                className="text-ui-xs font-medium text-foreground"
              >
                Mode id
              </Label>
              <div className="flex items-center gap-1.5">
                <Input
                  id="new-session-compact-mode-input"
                  value={target.freeMode}
                  onChange={(event) => target.setFreeMode(event.target.value)}
                  placeholder="Harness default"
                  spellCheck={false}
                  autoComplete="off"
                  className="h-8 text-ui-xs touch-or-compact:text-ui-xl"
                />
                {target.freeMode.trim() !== '' ? (
                  <Button type="button" variant="ghost" size="xs" onClick={() => target.setFreeMode('')}>
                    Reset
                  </Button>
                ) : null}
              </div>
            </div>
          ) : (
            <div className="flex max-h-64 flex-col gap-0.5 overflow-y-auto">
              <OptionListItem
                label="Harness default"
                selected={target.mode === ''}
                onClick={() => {
                  target.setMode('');
                  onModeDialogOpenChange(false);
                }}
              />
              {target.modes.map((choice) => (
                <OptionListItem
                  key={choice.id}
                  label={choice.name ?? choice.id}
                  description={choice.detail ?? undefined}
                  selected={target.mode === choice.id}
                  onClick={() => {
                    target.setMode(choice.id);
                    onModeDialogOpenChange(false);
                  }}
                />
              ))}
            </div>
          )}
        </DialogBody>
      </Dialog>

      {target.adapter === undefined ? null : (
        <Dialog open={effortDialogOpen} onOpenChange={onEffortDialogOpenChange} aria-label="Thinking level">
          <DialogHeader>
            <DialogTitle className="flex-1">Thinking level</DialogTitle>
            <DialogClose label="Close thinking level" onClick={() => onEffortDialogOpenChange(false)} />
          </DialogHeader>
          <DialogBody className="space-y-2.5">
            {target.waitingForModels ? (
              <p role="status" className="type-caption text-muted-foreground">
                Reading model capabilities…
              </p>
            ) : target.supportsEffort ? (
              <EffortPickerFields
                idPrefix="new-session-compact-effort"
                effort={target.effort}
                freeEffort={target.freeEffort}
                levels={target.effortLevels}
                onEffortChange={target.setEffort}
                onFreeEffortChange={target.setFreeEffort}
                onApplied={() => onEffortDialogOpenChange(false)}
              />
            ) : (
              <p className="rounded-lg border border-border-subtle bg-muted/30 px-3 py-2.5 type-caption text-muted-foreground">
                {`${target.adapter.name} reports no thinking-level control. Thinking level is not adjustable here.`}
              </p>
            )}
          </DialogBody>
        </Dialog>
      )}

      <Dialog open={mcpDialogOpen} onOpenChange={onMcpDialogOpenChange} aria-label="MCP servers">
        <DialogHeader>
          <DialogTitle className="flex-1">{`MCP servers (${previewMcp.length})`}</DialogTitle>
          <DialogClose label="Close MCP servers" onClick={() => onMcpDialogOpenChange(false)} />
        </DialogHeader>
        <DialogBody className="space-y-2.5">
          {previewMcp.length === 0 ? (
            <p className="type-caption text-muted-foreground">No MCP servers configured for this harness.</p>
          ) : (
            <ListFrame as="ul" className="overflow-y-auto bg-background/50">
              {previewMcp.map((srv) => (
                <li key={srv.name} className="flex items-center justify-between gap-2 px-3 py-2">
                  <span className="truncate type-identifier text-foreground">{srv.name}</span>
                  <Badge variant="secondary" size="sm">
                    {srv.scope ?? srv.transport ?? 'configured'}
                  </Badge>
                </li>
              ))}
            </ListFrame>
          )}
        </DialogBody>
      </Dialog>
    </>
  );
}
