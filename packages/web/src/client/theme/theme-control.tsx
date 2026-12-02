import { Check, Monitor, Moon, Sun } from '@phosphor-icons/react';
import { useState } from 'react';
import { Button } from '@/components/ui/button.tsx';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu.tsx';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip.tsx';
import { cn } from '@/lib/utils.ts';
import { setThemePreference, storedThemePreference, type ThemePreference } from './index.ts';

const THEME_OPTIONS: ReadonlyArray<{ value: ThemePreference; label: string; hint: string }> = [
  { value: 'light', label: 'Light', hint: 'Bright background' },
  { value: 'dark', label: 'Dark', hint: 'Dark background' },
  { value: 'system', label: 'Auto', hint: 'Match your device' },
];

function themeLabel(preference: ThemePreference): string {
  if (preference === 'light') return 'Light';
  if (preference === 'dark') return 'Dark';
  return 'Auto';
}

function ThemeIcon({ preference, size = 14 }: { preference: ThemePreference; size?: number }) {
  if (preference === 'light') return <Sun size={size} aria-hidden="true" />;
  if (preference === 'dark') return <Moon size={size} aria-hidden="true" />;
  return <Monitor size={size} aria-hidden="true" />;
}

/**
 * One host-owned theme control for the shell header. System is a first-class
 * choice that clears storage.
 */
export function ThemeControl({
  labelClassName = 'hidden wide:inline',
  triggerClassName,
}: {
  labelClassName?: string;
  triggerClassName?: string;
} = {}) {
  const [preference, setPreference] = useState<ThemePreference>(() => storedThemePreference() ?? 'system');

  const choose = (next: ThemePreference): void => {
    setThemePreference(next);
    setPreference(next);
  };

  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className={cn(
                'app-theme-toggle size-8 gap-1.5 px-0 text-muted-foreground touch-or-compact:min-h-8 touch-or-compact:min-w-8 hover:text-foreground',
                triggerClassName ?? 'wide:h-7 wide:w-auto wide:px-2',
              )}
              aria-label={`Theme: ${preference}`}
            >
              <ThemeIcon preference={preference} />
              <span className={labelClassName}>{themeLabel(preference)}</span>
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent>{`Appearance theme: ${themeLabel(preference)}`}</TooltipContent>
      </Tooltip>
      <DropdownMenuContent align="end" className="w-48">
        {THEME_OPTIONS.map((option) => (
          <DropdownMenuItem key={option.value} onSelect={() => choose(option.value)}>
            <div className="flex flex-1 items-center gap-2.5">
              <span className="shrink-0 text-muted-foreground">
                <ThemeIcon preference={option.value} size={15} />
              </span>
              <div className="min-w-0 flex-1">
                <div className="text-ui-sm font-medium">{option.label}</div>
                <div className="text-ui-2xs text-muted-foreground">{option.hint}</div>
              </div>
              {preference === option.value ? (
                <Check size={14} weight="bold" className="shrink-0 text-primary" aria-hidden="true" />
              ) : null}
            </div>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
