import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  defineSurface,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { Check, Monitor, Moon, Sun } from '@phosphor-icons/react';
import type { ThemePreference } from '../lib/theme-preference.ts';
import { THEME_OPTIONS, themeOptionLabel } from './theme-contract.ts';
import { useThemeController } from './theme-controller.ts';

function themeLabel(preference: ThemePreference): string {
  return themeOptionLabel(preference, 'menu');
}

function ThemeIcon({ preference, size = 14 }: { preference: ThemePreference; size?: number }) {
  if (preference === 'light') return <Sun size={size} aria-hidden="true" />;
  if (preference === 'dark') return <Moon size={size} aria-hidden="true" />;
  return <Monitor size={size} aria-hidden="true" />;
}

export const ThemeControl = defineSurface('theme.control', ThemeControlView);

/**
 * One host-owned theme control for the shell header. System is a first-class
 * choice that clears storage, and plugin-registered themes appear below when present.
 */
function ThemeControlView({
  labelClassName = 'hidden',
  triggerClassName,
}: {
  labelClassName?: string;
  triggerClassName?: string;
} = {}) {
  const controller = useThemeController();
  const {
    preference,
    registeredThemeId,
    registeredThemes,
    setPreference: choose,
    setRegisteredTheme: chooseRegistered,
  } = controller;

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
                'h-7 min-w-7 gap-1.5 rounded-md px-1.5 text-muted-foreground coarse:before:-inset-x-2 hover:text-foreground',
                triggerClassName,
              )}
              aria-label={`Theme: ${themeLabel(preference)}`}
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
          <DropdownMenuItem
            key={option.value}
            role="menuitemradio"
            aria-checked={preference === option.value}
            onSelect={() => choose(option.value)}
          >
            <div className="flex flex-1 items-center gap-2.5">
              <span className="shrink-0 text-muted-foreground">
                <ThemeIcon preference={option.value} size={15} />
              </span>
              <div className="min-w-0 flex-1">
                <div className="text-ui-sm font-medium">{option.menuLabel}</div>
                <div className="text-ui-xs text-muted-foreground">{option.hint}</div>
              </div>
              {preference === option.value ? (
                <Check size={14} className="shrink-0 text-primary" aria-hidden="true" />
              ) : null}
            </div>
          </DropdownMenuItem>
        ))}
        {registeredThemes.length > 0 ? (
          <>
            <DropdownMenuSeparator />
            {registeredThemes.map((theme) => (
              <DropdownMenuItem
                key={theme.id}
                role="menuitemradio"
                aria-checked={registeredThemeId === theme.id}
                onSelect={() => chooseRegistered(registeredThemeId === theme.id ? null : theme.id)}
              >
                <div className="flex min-w-0 flex-1 items-center gap-2.5">
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-ui-sm font-medium">{theme.name}</div>
                    <div className="text-ui-xs text-muted-foreground">Plugin theme</div>
                  </div>
                  {registeredThemeId === theme.id ? (
                    <Check size={14} className="shrink-0 text-primary" aria-hidden="true" />
                  ) : null}
                </div>
              </DropdownMenuItem>
            ))}
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
