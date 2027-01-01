import { useMediaQuery } from '@dirijen/web-sdk/client/hooks/use-compact-viewport';
import {
  ActionMenuItems,
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  defineSurface,
  Slot,
} from '@dirijen/web-sdk/ui';
import { DotsThree, GearSix, PuzzlePiece, ShieldCheck, SignOut, Swatches } from '@phosphor-icons/react';
import { DEFAULT_SETTINGS_SECTION_ID } from '../lib/settings-sections.ts';
import type { SidebarActions } from './sidebar-context.tsx';

export type SidebarFooterMenuProps = Pick<
  SidebarActions,
  'onOpenSettings' | 'onOpenPolicy' | 'onOpenPlugins' | 'onOpenGallery' | 'onLogout' | 'onNavigated'
>;

/** On very short screens the footer row moves into the header menu so the list keeps its rows. */
export const SHORT_SIDEBAR_QUERY = '(max-height: 500px)';

export const SidebarFooterMenu = defineSurface('sidebar.footerMenu', SidebarFooterMenuView);

/** FigCraft 01.2 `Footer`: h-11, px-3, border-t, clean single Settings entry. */
function SidebarFooterMenuView({
  onOpenSettings,
  onOpenPolicy,
  onOpenPlugins,
  onOpenGallery,
  onLogout,
  onNavigated,
}: SidebarFooterMenuProps) {
  const short = useMediaQuery(SHORT_SIDEBAR_QUERY);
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
      {/* Phone and desktop share the pinned footer; compact targets stay at least 44px. */}
      <div
        className={
          short
            ? 'hidden'
            : 'flex min-h-11 shrink-0 items-center justify-between gap-1 px-3 pb-[env(safe-area-inset-bottom)] touch-or-compact:min-h-13 max-compact:px-4'
        }
      >
        <Button
          type="button"
          variant="ghost"
          size="xs"
          aria-label="Settings"
          data-ui="sidebar-settings-button"
          onClick={() => {
            onNavigated?.();
            onOpenSettings?.(DEFAULT_SETTINGS_SECTION_ID);
          }}
          className="h-6 gap-2 px-2 text-ui-xs font-medium text-foreground touch-or-compact:h-11"
        >
          <GearSix size={15} className="shrink-0 text-muted-foreground" aria-hidden="true" />
          <span className="truncate">Settings</span>
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label="Workspace tools and account"
              data-ui="sidebar-footer-menu"
              className="size-7 shrink-0 text-muted-foreground transition-colors touch-or-compact:size-11 hover:text-foreground"
            >
              <DotsThree size={15} aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent side="top" align="end" className="w-52">
            <SidebarFooterMenuItems
              onOpenPolicy={onOpenPolicy}
              onOpenPlugins={onOpenPlugins}
              onOpenGallery={onOpenGallery}
              onLogout={onLogout}
              onNavigated={onNavigated}
              location="sidebar.footer.menu"
            />
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  );
}

export interface SidebarFooterMenuItemsProps
  extends Pick<
    SidebarActions,
    'onOpenPolicy' | 'onOpenPlugins' | 'onOpenGallery' | 'onLogout' | 'onNavigated'
  > {
  readonly location: 'sidebar.footer.menu' | 'sidebar.actions.menu';
}

export const SidebarFooterMenuItems = defineSurface('sidebar.footerMenuItems', SidebarFooterMenuItemsView);

/** Policy, plugins, gallery and sign-out items, shared by the footer menu and the phone drawer menu. */
function SidebarFooterMenuItemsView({
  onOpenPolicy,
  onOpenPlugins,
  onOpenGallery,
  onLogout,
  onNavigated,
  location,
}: SidebarFooterMenuItemsProps) {
  return (
    <>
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
      (onOpenPolicy !== undefined || onOpenPlugins !== undefined || onOpenGallery !== undefined) ? (
        <DropdownMenuSeparator />
      ) : null}
      {onLogout === undefined ? null : (
        <DropdownMenuItem variant="destructive" data-ui="sidebar-menu-logout" onSelect={onLogout}>
          <SignOut size={14} className="shrink-0" aria-hidden="true" />
          <span>Sign out</span>
        </DropdownMenuItem>
      )}
      <ActionMenuItems location={location} scope={{ surface: 'sidebar' }} />
    </>
  );
}
