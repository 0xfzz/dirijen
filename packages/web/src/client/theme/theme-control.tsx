import { Check, Monitor, Moon, Sun } from '@phosphor-icons/react';
import { type ReactNode, useState } from 'react';
import { Button } from '@/components/ui/button.tsx';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu.tsx';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip.tsx';
import { setThemePreference, storedThemePreference, type ThemePreference } from './index.ts';

const THEME_OPTIONS: ReadonlyArray<{ value: ThemePreference; label: string; icon: ReactNode }> = [
  { value: 'light', label: 'Light', icon: <Sun size={14} aria-hidden="true" /> },
  { value: 'dark', label: 'Dark', icon: <Moon size={14} aria-hidden="true" /> },
  { value: 'system', label: 'System', icon: <Monitor size={14} aria-hidden="true" /> },
];

function themeIcon(preference: ThemePreference): ReactNode {
  if (preference === 'light') return <Sun size={16} aria-hidden="true" />;
  if (preference === 'dark') return <Moon size={16} aria-hidden="true" />;
  return <Monitor size={16} aria-hidden="true" />;
}

/**
 * One host-owned theme control for the shell header. System is a first-class
 * choice that clears storage.
 */
export function ThemeControl() {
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
              size="icon-sm"
              className="app-theme-toggle text-muted-foreground"
              aria-label={`Theme: ${preference}`}
            >
              {themeIcon(preference)}
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent>{`Theme: ${preference}`}</TooltipContent>
      </Tooltip>
      <DropdownMenuContent align="end" className="w-36">
        {THEME_OPTIONS.map((option) => (
          <DropdownMenuItem key={option.value} onSelect={() => choose(option.value)}>
            <span className="flex flex-1 items-center gap-2">
              {option.icon}
              <span>{option.label}</span>
            </span>
            {preference === option.value ? <Check size={13} aria-hidden="true" /> : null}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
