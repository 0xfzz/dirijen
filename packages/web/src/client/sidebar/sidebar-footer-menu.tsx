import {
  ActionMenuItems,
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Kbd,
  Slot,
} from '@dirijen/web-sdk/ui';
import { DotsThree, GearSix, PuzzlePiece, ShieldCheck, SignOut, Swatches } from '@phosphor-icons/react';
import { modKeyLabel } from '../lib/platform.ts';
import { DEFAULT_SETTINGS_SECTION_ID } from '../lib/settings-sections.ts';
import type { SidebarActions } from './sidebar-context.tsx';

export type SidebarFooterMenuProps = Pick<
  SidebarActions,
  'onOpenSettings' | 'onOpenPolicy' | 'onOpenPlugins' | 'onOpenGallery' | 'onLogout' | 'onNavigated'
>;

/** Sidebar footer chrome: settings entry plus workspace tools/account menu. */
export function SidebarFooterMenu({
  onOpenSettings,
  onOpenPolicy,
  onOpenPlugins,
  onOpenGallery,
  onLogout,
  onNavigated,
}: SidebarFooterMenuProps) {
  if (
    onOpenSettings === undefined &&
    onOpenPolicy === undefined &&
    onOpenPlugins === undefined &&
    onOpenGallery === undefined &&
    onLogout === undefined
  ) {
    return null;
  }

  return (
    <div className="flex shrink-0 flex-col border-t border-sidebar-border">
      <Slot id="sidebar.footer" className="flex flex-wrap items-center gap-1 px-2 pt-2" />
      <div className="flex shrink-0 items-center gap-1 p-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-label="Settings"
          data-ui="sidebar-settings-button"
          onClick={() => {
            onNavigated?.();
            onOpenSettings?.(DEFAULT_SETTINGS_SECTION_ID);
          }}
          className="min-w-0 flex-1 justify-between gap-2 text-muted-foreground touch-or-compact:h-9 hover:text-foreground"
        >
          <span className="flex min-w-0 items-center gap-2">
            <GearSix size={15} className="shrink-0" aria-hidden="true" />
            <span className="truncate">Settings</span>
          </span>
          <Kbd className="hidden wide:inline-flex">{`${modKeyLabel()},`}</Kbd>
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label="Workspace tools and account"
              data-ui="sidebar-footer-menu"
              className="size-8 shrink-0 text-muted-foreground touch-or-compact:size-9 hover:text-foreground"
            >
              <DotsThree size={15} aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent side="top" align="end" className="w-52">
            {onOpenSettings !== undefined ? (
              <DropdownMenuItem
                data-ui="sidebar-menu-settings"
                onSelect={() => {
                  onNavigated?.();
                  onOpenSettings(DEFAULT_SETTINGS_SECTION_ID);
                }}
              >
                <GearSix size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                <span>Settings…</span>
              </DropdownMenuItem>
            ) : null}
            {onOpenPolicy === undefined ? null : (
              <DropdownMenuItem
                data-ui="sidebar-menu-policy"
                onSelect={() => {
                  onNavigated?.();
                  onOpenPolicy();
                }}
              >
                <ShieldCheck size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                <span>Policy rules…</span>
              </DropdownMenuItem>
            )}
            {onOpenPlugins === undefined ? null : (
              <DropdownMenuItem
                data-ui="sidebar-menu-plugins"
                onSelect={() => {
                  onNavigated?.();
                  onOpenPlugins();
                }}
              >
                <PuzzlePiece size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                <span>Plugins…</span>
              </DropdownMenuItem>
            )}
            {onOpenGallery === undefined ? null : (
              <DropdownMenuItem
                data-ui="sidebar-menu-gallery"
                onSelect={() => {
                  onNavigated?.();
                  onOpenGallery();
                }}
              >
                <Swatches size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                <span>UI Component Gallery</span>
              </DropdownMenuItem>
            )}
            {onLogout !== undefined &&
            (onOpenSettings !== undefined ||
              onOpenPolicy !== undefined ||
              onOpenPlugins !== undefined ||
              onOpenGallery !== undefined) ? (
              <DropdownMenuSeparator />
            ) : null}
            {onLogout === undefined ? null : (
              <DropdownMenuItem variant="destructive" data-ui="sidebar-menu-logout" onSelect={onLogout}>
                <SignOut size={14} className="shrink-0" aria-hidden="true" />
                <span>Sign out</span>
              </DropdownMenuItem>
            )}
            <ActionMenuItems location="sidebar.footer.menu" scope={{ surface: 'sidebar' }} />
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  );
}
