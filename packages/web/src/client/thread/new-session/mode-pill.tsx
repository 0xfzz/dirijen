import type { AdapterInfo } from '@dirijen/web-sdk';
import {
  Button,
  Input,
  Kbd,
  Label,
  OptionListItem,
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { CaretDown, ShieldCheck } from '@phosphor-icons/react';
import { declaredDefaultMode } from '../../lib/live-values.ts';

type PermissionMode = AdapterInfo['permissions']['modes'][number];

export interface ModePillProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly usesFreeMode: boolean;
  readonly mode: string;
  readonly freeMode: string;
  readonly modes: readonly PermissionMode[];
  readonly onModeChange: (next: string) => void;
  readonly onFreeModeChange: (next: string) => void;
  /** Optional DOM id prefix when multiple pills coexist (e.g. gallery previews). */
  readonly idPrefix?: string | undefined;
}

/**
 * Rounded pill below the onboarding composer for selecting permission/autonomy mode,
 * paired with the Shift+Tab keyboard shortcut when modes are listed.
 */
export function ModePill({
  open,
  onOpenChange,
  usesFreeMode,
  mode,
  freeMode,
  modes,
  onModeChange,
  onFreeModeChange,
  idPrefix = 'new-session',
}: ModePillProps) {
  const activeMode = usesFreeMode ? freeMode.trim() : mode;
  const activeOption = modes.find((choice) => choice.id === activeMode);
  const label =
    activeMode === ''
      ? (declaredDefaultMode(modes) ?? 'Harness default')
      : (activeOption?.name ?? activeMode);

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger
        id={`${idPrefix}-mode-pill`}
        variant="ghost"
        size="xs"
        shape="pill"
        aria-label={`Approval mode: ${label}`}
        title={modes.length > 0 ? `Approval mode: ${label} (Shift+Tab to cycle)` : `Approval mode: ${label}`}
        className={cn(
          'hidden h-7 max-w-36 gap-1 px-2 text-ui-xs font-medium text-muted-foreground touch-or-compact:h-9 hover:text-foreground @[480px]/thread:inline-flex',
          activeMode !== '' ? 'text-foreground' : '',
        )}
      >
        <ShieldCheck size={13} className="shrink-0" aria-hidden="true" />
        <span className="max-w-28 truncate text-foreground">{label}</span>
        <CaretDown size={11} className="shrink-0 opacity-70" aria-hidden="true" />
      </PopoverTrigger>

      <PopoverContent side="top" align="start" className="w-76 popover-max-w space-y-2 p-3">
        <div className="flex items-center justify-between gap-2">
          <Label htmlFor="new-session-mode-input" className="text-ui-xs font-medium text-foreground">
            Approval mode
          </Label>
          {modes.length > 0 ? <Kbd className="touch-or-compact:hidden">⇧Tab</Kbd> : null}
        </div>
        {usesFreeMode ? (
          <div className="flex items-center gap-1.5">
            <Input
              id="new-session-mode-input"
              value={freeMode}
              onChange={(event) => onFreeModeChange(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  onOpenChange(false);
                }
              }}
              placeholder="Harness default"
              spellCheck={false}
              autoComplete="off"
              className="h-8 text-ui-xs touch-or-compact:text-ui-xl"
            />
            {freeMode.trim() !== '' ? (
              <Button type="button" variant="ghost" size="xs" onClick={() => onFreeModeChange('')}>
                Reset
              </Button>
            ) : null}
          </div>
        ) : (
          <div className="flex max-h-56 flex-col gap-0.5 overflow-y-auto">
            <OptionListItem
              label="Harness default"
              selected={mode === ''}
              onClick={() => {
                onModeChange('');
                onOpenChange(false);
              }}
            />
            {modes.map((choice) => (
              <OptionListItem
                key={choice.id}
                label={choice.name ?? choice.id}
                description={choice.detail ?? undefined}
                selected={mode === choice.id}
                onClick={() => {
                  onModeChange(choice.id);
                  onOpenChange(false);
                }}
              />
            ))}
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}
