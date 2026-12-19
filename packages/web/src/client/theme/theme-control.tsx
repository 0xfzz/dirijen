import {
  getRegisteredThemes,
  getThemeRegistrySnapshot,
  subscribeThemeRegistry,
} from '@dirijen/web-sdk/client';
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { Check, Monitor, Moon, Sun } from '@phosphor-icons/react';
import { useEffect, useState, useSyncExternalStore } from 'react';
import {
  applyRegisteredThemeClasses,
  setRegisteredTheme,
  setThemePreference,
  storedRegisteredThemeId,
  storedThemePreference,
  type ThemePreference,
} from './index.ts';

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
 * choice that clears storage, and plugin-registered themes appear below when present.
 */
export function ThemeControl({
  labelClassName = 'hidden',
  triggerClassName,
}: {
  labelClassName?: string;
  triggerClassName?: string;
} = {}) {
  const [preference, setPreference] = useState<ThemePreference>(() => storedThemePreference() ?? 'system');
  const [registeredThemeId, setRegisteredThemeId] = useState<string | null>(() => storedRegisteredThemeId());
  const themeVersion = useSyncExternalStore(
    subscribeThemeRegistry,
    getThemeRegistrySnapshot,
    getThemeRegistrySnapshot,
  );

  useEffect(() => {
    void themeVersion;
    applyRegisteredThemeClasses(registeredThemeId);
  }, [registeredThemeId, themeVersion]);

  const registeredThemes = getRegisteredThemes();

  const choose = (next: ThemePreference): void => {
    setThemePreference(next);
    setPreference(next);
  };

  const chooseRegistered = (themeId: string | null): void => {
    setRegisteredTheme(themeId);
    setRegisteredThemeId(themeId);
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
                'app-theme-toggle h-7 min-w-7 gap-1.5 rounded-md px-1.5 text-muted-foreground coarse:before:-inset-x-2 hover:text-foreground',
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
                <div className="text-ui-sm font-medium">{option.label}</div>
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
