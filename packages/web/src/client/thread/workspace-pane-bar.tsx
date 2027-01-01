import type { PaneTemplateId, Session } from '@dirijen/web-sdk';
import { getPaneTemplatesSnapshot, subscribePaneTemplates } from '@dirijen/web-sdk/client';
import {
  Badge,
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  defineSurface,
  Slot,
  StatusBadge,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import {
  ArrowsCounterClockwise,
  ArrowsInSimple,
  ArrowsOutSimple,
  CaretDown,
  Check,
  Plus,
  SlidersHorizontal,
  SquaresFour,
  X,
} from '@phosphor-icons/react';
import { useState, useSyncExternalStore } from 'react';
import { PaneLayoutMenuItems } from '../components/pane-layout-menu-items.tsx';
import { useOptionalApp } from '../hooks/app-context.tsx';
import { type EventHub, useEventStatus } from '../hooks/event-hub.ts';
import { PanelLauncher } from '../panels/panel-launcher.tsx';
import { MobilePanePager } from '../shell/mobile-pane-pager.tsx';
import { usePhoneViewport } from '../shell/use-phone-viewport.ts';
import type { Refusal } from './controls/refusal.tsx';
import { RefusalNotice } from './controls/refusal.tsx';
import { ConversationActionsMenu } from './conversation-actions-menu.tsx';
import { ThreadNavigationToggle } from './header/thread-header-parts.tsx';
import { usePaneActions } from './pane-actions-context.tsx';
import type { PaneSwipeMode } from './pane-swipe-intent.ts';
import { PaneTemplatePreview } from './pane-template-preview.tsx';
import {
  findPaneTemplate,
  MAX_OPEN_PANES,
  MOBILE_MAX_VISIBLE_PANES,
  resolveEffectiveTemplate,
} from './panes.ts';
import { SplitCandidateMenuItems } from './split-candidate-items.tsx';
import type { SplitCandidate } from './thread-header.tsx';
import type { PaneSwipeTouchHandlers } from './use-pane-swipe.ts';

export interface WorkspacePaneSummary {
  readonly session: Session;
  readonly title: string;
  readonly waitingCount: number;
}

interface WorkspacePaneBarProps {
  readonly panes: readonly WorkspacePaneSummary[];
  readonly activeId: string | null;
  readonly slotCount?: number | undefined;
  readonly template?: PaneTemplateId | undefined;
  readonly hasCustomSizes?: boolean | undefined;
  readonly maximizedSessionId?: string | null | undefined;
  readonly keyboardFocusMode?: boolean | undefined;
  readonly mobilePage: number;
  readonly mobilePages: number;
  readonly activeWaitingCount: number;
  readonly addableSessions: readonly SplitCandidate[];
  readonly savedPaneName?: string | undefined;
  readonly swipeMode?: PaneSwipeMode | undefined;
  readonly barSwipeHandlers?: PaneSwipeTouchHandlers | undefined;
  readonly onResetSizes?: (() => void) | undefined;
  readonly onMobilePageChange?: ((page: number) => void) | undefined;
  readonly onChangeSwipeMode?: ((mode: PaneSwipeMode) => void) | undefined;
}

function WorkspacePaneConnectionBadge({ hub }: { readonly hub: EventHub }) {
  const status = useEventStatus(hub);
  if (status.connected) return null;
  return (
    <StatusBadge tone="warning" pulse title={status.error ?? 'Reconnecting'} className="shrink-0">
      Reconnecting
    </StatusBadge>
  );
}

function PaneManagementMenuItems({
  maximizedSessionId,
  activeId,
  separateEdit = false,
}: {
  readonly maximizedSessionId: string | null;
  readonly activeId: string | null;
  readonly separateEdit?: boolean;
}) {
  const { onToggleMaximizePane, onEditPaneSetup, onCollapsePanes } = usePaneActions();
  const isMax = maximizedSessionId !== null;
  return (
    <>
      {onToggleMaximizePane !== undefined && (isMax || activeId !== null) ? (
        <DropdownMenuItem
          data-ui="pane-bar-fullscreen-item"
          onSelect={() => {
            const target = maximizedSessionId ?? activeId;
            if (target) onToggleMaximizePane(target);
          }}
        >
          {isMax ? (
            <ArrowsInSimple size={13} className="shrink-0 text-muted-foreground" aria-hidden="true" />
          ) : (
            <ArrowsOutSimple size={13} className="shrink-0 text-muted-foreground" aria-hidden="true" />
          )}
          <span>{isMax ? 'Restore split' : 'Fullscreen active pane'}</span>
        </DropdownMenuItem>
      ) : null}
      {onEditPaneSetup !== undefined ? (
        <>
          {separateEdit ? <DropdownMenuSeparator /> : null}
          <DropdownMenuItem data-ui="edit-pane-setup" onSelect={onEditPaneSetup}>
            <SlidersHorizontal size={13} className="shrink-0 text-muted-foreground" aria-hidden="true" />
            <span>Setup pane…</span>
          </DropdownMenuItem>
        </>
      ) : null}
      {separateEdit ? <DropdownMenuSeparator /> : null}
      <DropdownMenuItem data-ui="collapse-panes" onSelect={onCollapsePanes}>
        <X size={13} className="shrink-0 text-muted-foreground" aria-hidden="true" />
        <span>Single pane view</span>
      </DropdownMenuItem>
    </>
  );
}

function PaneTemplateMenu({
  effectiveTemplate,
  effectiveSlotCount,
  hasCustomSizes,
  maximizedSessionId,
  activeId,
  onResetSizes,
}: {
  readonly effectiveTemplate: PaneTemplateId;
  readonly effectiveSlotCount: number;
  readonly hasCustomSizes: boolean;
  readonly maximizedSessionId: string | null;
  readonly activeId: string | null;
  readonly onResetSizes: (() => void) | undefined;
}) {
  const { compact } = usePaneActions();
  const effectiveLabel = findPaneTemplate(effectiveTemplate)?.label ?? effectiveTemplate;
  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant={compact ? 'ghost' : 'outline'}
              size="xs"
              aria-label="Pane grid template"
              data-ui="pane-template-trigger"
              className={cn(
                'hidden h-7 gap-1.5 rounded-lg px-2.5 text-ui-xs touch-or-compact:h-9 @[380px]/workspace:inline-flex',
                compact
                  ? 'border-0 px-1.5 font-medium text-muted-foreground hover:text-foreground'
                  : 'bg-card font-normal text-foreground',
              )}
            >
              {compact ? <PaneTemplatePreview template={effectiveTemplate} size="sm" /> : null}
              <span
                className={compact ? 'hidden truncate @[560px]/workspace:inline' : 'truncate'}
              >{`Layout: ${effectiveLabel}`}</span>
              <CaretDown size={11} className="shrink-0 opacity-70" aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent>{`Layout: ${effectiveLabel}`}</TooltipContent>
      </Tooltip>
      <DropdownMenuContent align={compact ? 'end' : 'start'} className="w-56 overflow-y-auto">
        <PaneLayoutMenuItems
          effectiveTemplate={effectiveTemplate}
          effectiveSlotCount={effectiveSlotCount}
          hasCustomSizes={hasCustomSizes}
          onResetSizes={onResetSizes}
        />
        <DropdownMenuSeparator />
        <PaneManagementMenuItems maximizedSessionId={maximizedSessionId} activeId={activeId} separateEdit />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * Shared top workspace strip displayed when 2–4 session panes are open.
 * Owns global shell controls (`Chats`, `PanelLauncher`, `ThemeControl`), grid template
 * selector, fullscreen restore, and mobile 2-pane pagination controls.
 */
export function WorkspacePaneBar(props: WorkspacePaneBarProps) {
  const { compact } = usePaneActions();
  const slotCount = Math.max(props.panes.length, props.slotCount ?? props.panes.length);
  return (
    <PaneBarSurface
      {...props}
      compact={compact}
      slotCount={slotCount}
      template={resolveEffectiveTemplate(slotCount, props.template, compact)}
    />
  );
}

const PaneBarSurface = defineSurface('pane.bar', PaneBar);

function PaneBar({
  compact,
  panes,
  activeId,
  slotCount = panes.length,
  template,
  hasCustomSizes = false,
  maximizedSessionId = null,
  keyboardFocusMode = false,
  mobilePage,
  mobilePages,
  activeWaitingCount,
  addableSessions,
  savedPaneName,
  swipeMode: _swipeMode = 'bar',
  barSwipeHandlers,
  onResetSizes,
  onMobilePageChange,
  onChangeSwipeMode: _onChangeSwipeMode,
}: WorkspacePaneBarProps & { readonly compact: boolean }) {
  const {
    sessionsOpen,
    activePanel,
    onToggleMaximizePane,
    onToggleSessions,
    onFocusPane,
    onOpenInPane: onAddPane,
    onTogglePanel,
  } = usePaneActions();

  // Phone: the title takes the bar, dots sit under it, ⋯ holds the side panel.
  const phone = usePhoneViewport();
  useSyncExternalStore(subscribePaneTemplates, getPaneTemplatesSnapshot, getPaneTemplatesSnapshot);
  const app = useOptionalApp();
  const effectiveSlotCount = Math.max(panes.length, slotCount);
  const canAddMore = panes.length < MAX_OPEN_PANES && addableSessions.length > 0;
  const effectiveTemplate = resolveEffectiveTemplate(effectiveSlotCount, template, compact);
  const showTemplateMenu = maximizedSessionId === null;

  const activePane = panes.find((pane) => pane.session.id === activeId) ?? panes[0];
  const [renameOpen, setRenameOpen] = useState(false);
  const [mobileAddOpen, setMobileAddOpen] = useState(false);
  const [paneRefusal, setPaneRefusal] = useState<Refusal | null>(null);

  const templateMenu =
    showTemplateMenu && !compact ? (
      <PaneTemplateMenu
        effectiveTemplate={effectiveTemplate}
        effectiveSlotCount={effectiveSlotCount}
        hasCustomSizes={hasCustomSizes}
        maximizedSessionId={maximizedSessionId}
        activeId={activeId}
        onResetSizes={onResetSizes}
      />
    ) : null;

  const pager =
    compact &&
    !keyboardFocusMode &&
    mobilePages > 1 &&
    maximizedSessionId === null &&
    onMobilePageChange !== undefined ? (
      <MobilePanePager
        mobilePage={mobilePage}
        mobilePages={mobilePages}
        effectiveSlotCount={effectiveSlotCount}
        onMobilePageChange={onMobilePageChange}
        dotsOnly={phone}
      />
    ) : null;
  const paneName = savedPaneName ?? 'Split view';
  // Two panes on screen name themselves, so the bar names the split view instead of repeating one.
  const paired =
    maximizedSessionId === null &&
    !keyboardFocusMode &&
    effectiveSlotCount - mobilePage * MOBILE_MAX_VISIBLE_PANES >= MOBILE_MAX_VISIBLE_PANES;
  const menuHoldsPanel = phone && activePane !== undefined && onTogglePanel !== undefined;

  return (
    <>
      <div
        data-ui="workspace-pane-bar"
        {...(compact ? barSwipeHandlers : undefined)}
        className={cn(
          'flex h-11.5 shrink-0 touch-pan-y items-center gap-1 overflow-x-clip overscroll-x-contain border-b border-border px-2 select-none touch-or-compact:h-auto touch-or-compact:min-h-13 touch-or-compact:gap-0 touch-or-compact:py-1.5 @[420px]/workspace:gap-1.5 @[520px]/workspace:px-3',
          compact ? 'bg-background' : 'bg-surface-panel',
        )}
      >
        <ThreadNavigationToggle sessionsOpen={sessionsOpen} onToggleSessions={onToggleSessions} />
        <Slot
          id="pane.bar.left"
          context={{ panes, activeId, compact, savedPaneName }}
          className="flex shrink-0 items-center gap-1"
        />

        {compact ? (
          <div className={cn('flex min-w-0 flex-1', phone ? 'flex-col' : 'items-center')}>
            <DropdownMenu
              onOpenChange={(open) => {
                if (!open) setMobileAddOpen(false);
              }}
            >
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  aria-label="Switch or manage split panes"
                  data-ui="mobile-pane-switcher"
                  className={cn(
                    'h-auto w-full min-w-0 max-w-full flex-1 gap-1 rounded-md px-1.5 text-ui-xs font-medium text-foreground touch-or-compact:px-1 hover:bg-muted/60 @[360px]/workspace:px-2 @[420px]/workspace:gap-1.5',
                    phone ? 'min-h-7 py-0' : 'min-h-8 py-1 touch-or-compact:min-h-11',
                  )}
                >
                  {/* Which saved view, over which chat it is showing. */}
                  <span className="flex min-w-0 flex-1 flex-col items-start text-left">
                    {phone || paired ? null : (
                      <span className="max-w-full truncate text-ui-xs font-normal text-muted-foreground">
                        {paneName}
                      </span>
                    )}
                    <span
                      data-ui="mobile-pane-active-title"
                      className={cn('max-w-full truncate font-semibold', phone ? 'text-ui-md' : 'text-ui-sm')}
                    >
                      {paired ? paneName : (activePane?.title ?? 'Split view')}
                    </span>
                  </span>
                  <CaretDown
                    size={11}
                    className="hidden shrink-0 text-muted-foreground @[360px]/workspace:inline"
                    aria-hidden="true"
                  />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="w-72 popover-max-w overflow-y-auto">
                <DropdownMenuLabel className="text-ui-xs text-muted-foreground">
                  {savedPaneName ? `${savedPaneName} · Open panes` : 'Open panes'}
                </DropdownMenuLabel>
                {panes.map((pane, idx) => {
                  const isFocused = pane.session.id === activeId;
                  return (
                    <DropdownMenuItem
                      key={pane.session.id}
                      data-ui="mobile-pane-item"
                      data-pane-session-id={pane.session.id}
                      onSelect={() => onFocusPane(pane.session.id)}
                    >
                      <span className="w-3 shrink-0 text-ui-xs text-muted-foreground tabular-nums">
                        {idx + 1}
                      </span>
                      <span className="min-w-0 flex-1 truncate">{pane.title}</span>
                      {pane.waitingCount > 0 ? (
                        <Badge variant="outline" size="sm" className="shrink-0 tabular-nums" mono>
                          {pane.waitingCount}
                        </Badge>
                      ) : null}
                      {isFocused ? (
                        <Check size={13} className="shrink-0 text-primary" aria-hidden="true" />
                      ) : null}
                    </DropdownMenuItem>
                  );
                })}

                {canAddMore ? (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      data-ui="mobile-add-pane-toggle"
                      aria-expanded={mobileAddOpen}
                      onSelect={(event) => {
                        event.preventDefault();
                        setMobileAddOpen((prev) => !prev);
                      }}
                    >
                      <Plus size={13} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                      <span className="flex-1">{`Add session (${panes.length}/${MAX_OPEN_PANES})`}</span>
                      <CaretDown
                        size={11}
                        className={cn(
                          'shrink-0 text-muted-foreground transition-transform',
                          mobileAddOpen ? 'rotate-180' : '',
                        )}
                        aria-hidden="true"
                      />
                    </DropdownMenuItem>
                    {mobileAddOpen ? (
                      <div className="max-h-48 overflow-y-auto border-t border-border pl-2">
                        <SplitCandidateMenuItems
                          candidates={addableSessions}
                          onSelect={(sid) => {
                            setMobileAddOpen(false);
                            onAddPane(sid);
                          }}
                        />
                      </div>
                    ) : null}
                  </>
                ) : null}

                <DropdownMenuSeparator />
                <PaneLayoutMenuItems
                  effectiveTemplate={effectiveTemplate}
                  effectiveSlotCount={effectiveSlotCount}
                  hasCustomSizes={hasCustomSizes}
                  onResetSizes={onResetSizes}
                />
                <DropdownMenuSeparator />
                <PaneManagementMenuItems maximizedSessionId={maximizedSessionId} activeId={activeId} />
              </DropdownMenuContent>
            </DropdownMenu>
            {phone && !(paired && pager === null) ? (
              <div className="flex h-5 min-w-0 items-center gap-2 px-1">
                {paired ? null : (
                  <span className="truncate text-ui-xs text-muted-foreground">{paneName}</span>
                )}
                {pager}
              </div>
            ) : null}
          </div>
        ) : (
          <div className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden">
            <div className="flex min-w-0 items-center gap-2 text-ui-xs text-muted-foreground">
              <SquaresFour size={15} className="shrink-0 text-foreground" aria-hidden="true" />
              <span className="truncate text-ui-sm font-semibold text-foreground">
                {savedPaneName ?? 'Split view'}
              </span>
              {/* The count only matters at the limit; below it the design shows just the title. */}
              {panes.length >= MAX_OPEN_PANES ? (
                <span
                  data-ui="pane-limit-badge"
                  className="shrink-0 text-ui-xs text-muted-foreground tabular-nums"
                >
                  {`${panes.length}/${MAX_OPEN_PANES}`}
                </span>
              ) : null}
            </div>

            {templateMenu}
          </div>
        )}

        <div className="flex shrink-0 items-center gap-0.5 touch-or-compact:gap-0 @[360px]/workspace:gap-1">
          {app !== null ? <WorkspacePaneConnectionBadge hub={app.events} /> : null}
          {phone ? null : pager}

          {!compact && panes.length < MAX_OPEN_PANES ? (
            <DropdownMenu>
              <Tooltip>
                <TooltipTrigger asChild>
                  <DropdownMenuTrigger asChild>
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      disabled={!canAddMore}
                      aria-label="Add chat"
                      data-ui="add-pane-button"
                      className="h-7 gap-1 rounded-md bg-card px-2.5 text-ui-xs font-medium text-foreground"
                    >
                      <Plus size={12} aria-hidden="true" />
                      <span className="hidden @[640px]/workspace:inline">Add chat</span>
                    </Button>
                  </DropdownMenuTrigger>
                </TooltipTrigger>
                <TooltipContent>
                  {canAddMore
                    ? `Open another session pane (${panes.length}/${MAX_OPEN_PANES})`
                    : 'No more sessions available'}
                </TooltipContent>
              </Tooltip>
              <DropdownMenuContent align="end" className="w-64 popover-max-w overflow-y-auto">
                <SplitCandidateMenuItems candidates={addableSessions} onSelect={onAddPane} />
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}

          {showTemplateMenu && hasCustomSizes && onResetSizes !== undefined ? (
            <Button
              type="button"
              variant="outline"
              size="xs"
              data-ui="pane-bar-reset-sizes"
              onClick={() => onResetSizes()}
              className="hidden h-7 gap-1 rounded-md bg-card px-2.5 text-ui-xs font-medium text-foreground @[560px]/workspace:inline-flex"
            >
              <ArrowsCounterClockwise size={12} aria-hidden="true" />
              <span>Reset sizes</span>
            </Button>
          ) : null}

          {onToggleMaximizePane !== undefined && maximizedSessionId !== null ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="secondary"
                  size="xs"
                  aria-label="Restore split"
                  data-ui="pane-bar-fullscreen"
                  onClick={() => onToggleMaximizePane(maximizedSessionId)}
                  className="h-7 gap-1 border border-control-border px-1.5 text-foreground touch-or-compact:h-11 @[640px]/workspace:px-2"
                >
                  <ArrowsInSimple size={13} aria-hidden="true" />
                  <span className="hidden @[700px]/workspace:inline">Restore split</span>
                </Button>
              </TooltipTrigger>
              <TooltipContent>Restore split</TooltipContent>
            </Tooltip>
          ) : null}

          <Slot
            id="pane.bar.actions"
            context={{ panes, activeId, compact, savedPaneName, template: effectiveTemplate }}
            className="flex shrink-0 items-center gap-1"
          />

          {compact && activePane !== undefined ? (
            <ConversationActionsMenu
              key={activePane.session.id}
              session={activePane.session}
              showShellControls={false}
              includePaneActions={false}
              renameOpen={renameOpen}
              onRenameOpenChange={setRenameOpen}
              onRefusal={setPaneRefusal}
              onOpenSidePanel={menuHoldsPanel ? () => onTogglePanel(activePanel ?? 'overview') : undefined}
              className="size-7 touch-or-compact:size-11"
            />
          ) : null}

          {/* A waiting request keeps the button, whose dot is the only mark of it here. */}
          {menuHoldsPanel && activeWaitingCount === 0 ? null : (
            <PanelLauncher
              hasSession={activeId !== null}
              activePanel={activePanel}
              waitingCount={activeWaitingCount}
              compact={compact}
              onToggle={(panel) => onTogglePanel?.(panel)}
            />
          )}
        </div>
      </div>
      {paneRefusal === null ? null : (
        <div className="border-b border-border px-2.5 py-1.5">
          <RefusalNotice refusal={paneRefusal} />
        </div>
      )}
    </>
  );
}

export { ComposerTargetStrip } from '../composer/crown/composer-target-strip.tsx';
