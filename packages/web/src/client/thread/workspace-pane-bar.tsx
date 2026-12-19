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
  IconButton,
  Overridable,
  Slot,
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
  CaretLeft,
  CaretRight,
  Check,
  Columns,
  Plus,
  SidebarSimple,
  SlidersHorizontal,
  X,
} from '@phosphor-icons/react';
import { useState, useSyncExternalStore } from 'react';
import { modKeyLabel } from '../lib/platform.ts';
import { PanelLauncher } from '../panels/panel-launcher.tsx';
import type { Refusal } from './controls/refusal.tsx';
import { RefusalNotice } from './controls/refusal.tsx';
import { ConversationActionsMenu } from './conversation-actions-menu.tsx';
import { usePaneActions } from './pane-actions-context.tsx';
import type { PaneSwipeMode } from './pane-swipe-intent.ts';
import { PaneTemplatePreview } from './pane-template-preview.tsx';
import {
  defaultTemplateForCount,
  findPaneTemplate,
  MAX_OPEN_PANES,
  mobileVisiblePaneLimit,
  resolveEffectiveTemplate,
  setupTemplateOptions,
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

/**
 * Shared top workspace strip displayed when 2–4 session panes are open.
 * Owns global shell controls (`Chats`, `PanelLauncher`, `ThemeControl`), grid template
 * selector, fullscreen restore, and mobile 2-pane pagination controls.
 */
export function WorkspacePaneBar({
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
}: WorkspacePaneBarProps) {
  const {
    compact,
    sessionsOpen,
    activePanel,
    onEditPaneSetup,
    onChangeTemplate,
    onToggleMaximizePane,
    onToggleSessions,
    onFocusPane,
    onOpenInPane: onAddPane,
    onCollapsePanes,
    onTogglePanel,
  } = usePaneActions();

  useSyncExternalStore(subscribePaneTemplates, getPaneTemplatesSnapshot, getPaneTemplatesSnapshot);
  const effectiveSlotCount = Math.max(panes.length, slotCount);
  const canAddMore = panes.length < MAX_OPEN_PANES && addableSessions.length > 0;
  const effectiveTemplate = resolveEffectiveTemplate(effectiveSlotCount, template, compact);
  const mobilePerPage = mobileVisiblePaneLimit(effectiveTemplate);
  const rowsTemplate = findPaneTemplate('rows-2');
  const singleSwipeTarget = defaultTemplateForCount(Math.max(2, effectiveSlotCount));
  const templateChoices = compact
    ? [
        {
          id: singleSwipeTarget,
          previewId: 'single' as PaneTemplateId,
          label: 'Single (swipe)',
          active: effectiveTemplate !== 'rows-2',
        },
        ...(rowsTemplate
          ? [
              {
                id: rowsTemplate.id,
                previewId: rowsTemplate.id,
                label: rowsTemplate.label,
                active: effectiveTemplate === 'rows-2',
              },
            ]
          : []),
      ]
    : setupTemplateOptions().map((choice) => ({
        id: choice.id,
        previewId: choice.id,
        label: choice.label,
        active: choice.id === effectiveTemplate,
      }));
  const effectiveTemplateMeta = findPaneTemplate(effectiveTemplate);
  const showTemplateMenu = maximizedSessionId === null;

  const activePane = panes.find((pane) => pane.session.id === activeId) ?? panes[0];
  const activeIndex = Math.max(
    0,
    panes.findIndex((pane) => pane.session.id === activeId),
  );
  const [renameOpen, setRenameOpen] = useState(false);
  const [mobileAddOpen, setMobileAddOpen] = useState(false);
  const [paneRefusal, setPaneRefusal] = useState<Refusal | null>(null);

  const pageStart = mobilePage * mobilePerPage + 1;
  const pageEnd = Math.min(effectiveSlotCount, pageStart + mobilePerPage - 1);
  const pageLabel =
    pageStart === pageEnd
      ? `${pageStart}/${effectiveSlotCount}`
      : `${pageStart}–${pageEnd}/${effectiveSlotCount}`;

  return (
    <Overridable
      id="pane.bar"
      props={{
        panes,
        activeId,
        slotCount: effectiveSlotCount,
        template: effectiveTemplate,
        compact,
        savedPaneName,
        maximizedSessionId,
      }}
      fallback={() => (
        <>
          <div
            data-ui="workspace-pane-bar"
            {...(compact ? barSwipeHandlers : undefined)}
            className="flex h-9 shrink-0 touch-pan-y items-center gap-1 overflow-x-clip overscroll-x-contain border-b border-border/60 bg-background px-2 select-none touch-or-compact:h-11 @[420px]/workspace:gap-1.5 @[520px]/workspace:px-2.5"
          >
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={sessionsOpen ? 'Hide conversations' : 'Show conversations'}
                  aria-pressed={sessionsOpen}
                  onClick={() => onToggleSessions?.()}
                  className={cn(
                    'size-7 shrink-0 rounded-md',
                    sessionsOpen ? 'text-foreground' : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  <SidebarSimple size={15} aria-hidden="true" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>
                {sessionsOpen
                  ? `Hide conversations (${modKeyLabel()}B)`
                  : `Show conversations (${modKeyLabel()}B)`}
              </TooltipContent>
            </Tooltip>
            <Slot
              id="pane.bar.left"
              context={{ panes, activeId, compact, savedPaneName }}
              className="flex shrink-0 items-center gap-1"
            />

            {compact ? (
              <div className="flex min-w-0 flex-1 items-center">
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
                      className="h-8 w-full min-w-0 max-w-full flex-1 gap-1 rounded-md px-1.5 text-ui-xs font-medium text-foreground touch-or-compact:h-11 hover:bg-muted/60 @[360px]/workspace:px-2 @[420px]/workspace:gap-1.5"
                    >
                      <Columns
                        size={13}
                        className="hidden shrink-0 text-muted-foreground @[420px]/workspace:inline"
                        aria-hidden="true"
                      />
                      {activePane !== undefined ? (
                        <span
                          data-ui="pane-number-badge"
                          title={`Pane ${activeIndex + 1}`}
                          className="shrink-0 font-mono text-ui-2xs font-semibold text-brand tabular-nums"
                        >
                          {activeIndex + 1}
                        </span>
                      ) : null}
                      <span className="min-w-0 flex-1 truncate">
                        {activePane?.title ?? savedPaneName ?? 'Split view'}
                      </span>
                      <span className="hidden shrink-0 font-mono text-ui-2xs text-muted-foreground tabular-nums @[420px]/workspace:inline">
                        {panes.length}/{effectiveSlotCount}
                      </span>
                      <CaretDown
                        size={11}
                        className="hidden shrink-0 text-muted-foreground @[360px]/workspace:inline"
                        aria-hidden="true"
                      />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent
                    align="start"
                    className="w-[min(18rem,calc(100vw-24px))] overflow-y-auto"
                  >
                    <DropdownMenuLabel className="text-ui-2xs text-muted-foreground">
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
                          <span className="w-3 shrink-0 font-mono text-ui-2xs text-muted-foreground tabular-nums">
                            {idx + 1}
                          </span>
                          <span className="min-w-0 flex-1 truncate">{pane.title}</span>
                          {pane.waitingCount > 0 ? (
                            <Badge variant="outline" size="sm" className="shrink-0 font-mono tabular-nums">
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
                          <div className="max-h-48 overflow-y-auto border-t border-border/60 pl-2">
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
                    {onToggleMaximizePane !== undefined &&
                    (maximizedSessionId !== null || activeId !== null) ? (
                      <DropdownMenuItem
                        data-ui="pane-bar-fullscreen-item"
                        onSelect={() => {
                          const target = maximizedSessionId ?? activeId;
                          if (target) onToggleMaximizePane(target);
                        }}
                      >
                        {maximizedSessionId !== null ? (
                          <ArrowsInSimple
                            size={13}
                            className="shrink-0 text-muted-foreground"
                            aria-hidden="true"
                          />
                        ) : (
                          <ArrowsOutSimple
                            size={13}
                            className="shrink-0 text-muted-foreground"
                            aria-hidden="true"
                          />
                        )}
                        <span>
                          {maximizedSessionId !== null ? 'Restore split layout' : 'Fullscreen active pane'}
                        </span>
                      </DropdownMenuItem>
                    ) : null}
                    {onEditPaneSetup !== undefined ? (
                      <DropdownMenuItem data-ui="edit-pane-setup" onSelect={onEditPaneSetup}>
                        <SlidersHorizontal
                          size={13}
                          className="shrink-0 text-muted-foreground"
                          aria-hidden="true"
                        />
                        <span>Setup pane…</span>
                      </DropdownMenuItem>
                    ) : null}
                    <DropdownMenuItem data-ui="collapse-panes" onSelect={onCollapsePanes}>
                      <X size={13} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                      <span>Single pane view</span>
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            ) : (
              <div className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden">
                <div className="flex min-w-0 items-center gap-1.5 text-ui-xs text-muted-foreground">
                  <Columns size={13} className="shrink-0 opacity-75" aria-hidden="true" />
                  <span className="truncate font-medium text-foreground">
                    {savedPaneName ?? 'Split view'}
                  </span>
                  <span
                    data-ui={panes.length >= MAX_OPEN_PANES ? 'pane-limit-badge' : 'pane-count-badge'}
                    className="shrink-0 font-mono text-ui-2xs text-muted-foreground/80 tabular-nums"
                  >
                    {`${panes.length}/${MAX_OPEN_PANES}`}
                  </span>
                </div>

                {panes.length < MAX_OPEN_PANES ? (
                  <DropdownMenu>
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <DropdownMenuTrigger asChild>
                          <Button
                            type="button"
                            variant="ghost"
                            size="xs"
                            disabled={!canAddMore}
                            aria-label="Add session pane"
                            data-ui="add-pane-button"
                            className="h-6 gap-1 rounded-md px-1.5 text-ui-xs text-muted-foreground hover:text-foreground"
                          >
                            <Plus size={12} aria-hidden="true" />
                            <span className="hidden @[640px]/workspace:inline">Add pane</span>
                          </Button>
                        </DropdownMenuTrigger>
                      </TooltipTrigger>
                      <TooltipContent>
                        {canAddMore
                          ? `Open another session pane (${panes.length}/${MAX_OPEN_PANES})`
                          : 'No more sessions available'}
                      </TooltipContent>
                    </Tooltip>
                    <DropdownMenuContent
                      align="start"
                      className="w-[min(16rem,calc(100vw-24px))] overflow-y-auto"
                    >
                      <SplitCandidateMenuItems candidates={addableSessions} onSelect={onAddPane} />
                    </DropdownMenuContent>
                  </DropdownMenu>
                ) : null}
              </div>
            )}

            <div className="flex shrink-0 items-center gap-0.5 @[360px]/workspace:gap-1">
              {compact &&
              !keyboardFocusMode &&
              mobilePages > 1 &&
              maximizedSessionId === null &&
              onMobilePageChange !== undefined ? (
                <div
                  data-ui="mobile-pane-pager"
                  className="flex h-8 items-center gap-0 rounded-md px-0 @[420px]/workspace:gap-0.5 @[420px]/workspace:px-0.5"
                >
                  <IconButton
                    label="Previous panes"
                    size="icon-sm"
                    data-ui="mobile-pane-prev"
                    disabled={mobilePage <= 0}
                    onClick={() => onMobilePageChange(Math.max(0, mobilePage - 1))}
                    className="size-6 rounded-md touch-or-compact:size-9 @[360px]/workspace:size-7"
                  >
                    <CaretLeft size={12} aria-hidden="true" />
                  </IconButton>
                  <nav
                    className="hidden items-center gap-0 px-0 @[380px]/workspace:flex @[420px]/workspace:gap-0.5 @[420px]/workspace:px-0.5"
                    aria-label="Mobile pane pages"
                  >
                    {Array.from({ length: mobilePages }, (_, idx) => `page-${idx + 1}`).map(
                      (pageKey, pageIdx) => {
                        const isCurrent = pageIdx === mobilePage;
                        return (
                          <Button
                            key={pageKey}
                            type="button"
                            variant="ghost"
                            size="lg"
                            data-ui="mobile-pane-dot"
                            data-page-index={pageIdx}
                            aria-label={`Page ${pageIdx + 1} of ${mobilePages}`}
                            aria-current={isCurrent ? 'page' : undefined}
                            onClick={() => onMobilePageChange(pageIdx)}
                            className="h-8 w-3 min-h-0 min-w-0 shrink-0 rounded-md p-0 touch-or-compact:h-9 coarse:before:absolute coarse:before:inset-x-0 coarse:before:-inset-y-1 coarse:before:content-[''] hover:bg-transparent @[420px]/workspace:w-4"
                          >
                            <span
                              aria-hidden="true"
                              className={cn(
                                'rounded-full transition-all duration-(--duration-fast)',
                                isCurrent ? 'h-1.5 w-3 bg-brand' : 'size-1.5 bg-muted-foreground/45',
                              )}
                            />
                          </Button>
                        );
                      },
                    )}
                  </nav>
                  <span
                    data-ui="mobile-pane-page-label"
                    className="inline px-1 font-mono text-ui-2xs text-muted-foreground tabular-nums @[380px]/workspace:hidden @[420px]/workspace:inline"
                  >
                    {pageLabel}
                  </span>
                  <IconButton
                    label="Next panes"
                    size="icon-sm"
                    data-ui="mobile-pane-next"
                    disabled={mobilePage >= mobilePages - 1}
                    onClick={() => onMobilePageChange(Math.min(mobilePages - 1, mobilePage + 1))}
                    className="size-6 rounded-md touch-or-compact:size-9 @[360px]/workspace:size-7"
                  >
                    <CaretRight size={12} aria-hidden="true" />
                  </IconButton>
                  <output className="sr-only" aria-live="polite">
                    {`Page ${mobilePage + 1} of ${mobilePages}`}
                  </output>
                </div>
              ) : null}

              {showTemplateMenu ? (
                <DropdownMenu>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <DropdownMenuTrigger asChild>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          aria-label="Pane grid template"
                          data-ui="pane-template-trigger"
                          className="hidden size-6 rounded-md text-muted-foreground hover:text-foreground touch-or-compact:size-9 @[380px]/workspace:inline-flex @[380px]/workspace:size-7"
                        >
                          <PaneTemplatePreview template={effectiveTemplate} size="sm" />
                        </Button>
                      </DropdownMenuTrigger>
                    </TooltipTrigger>
                    <TooltipContent>
                      {`Layout: ${effectiveTemplateMeta?.label ?? effectiveTemplate}`}
                    </TooltipContent>
                  </Tooltip>
                  <DropdownMenuContent align="end" className="w-56 overflow-y-auto">
                    {templateChoices.length > 0 ? (
                      <>
                        <DropdownMenuLabel className="text-ui-2xs text-muted-foreground">
                          Grid template
                        </DropdownMenuLabel>
                        {templateChoices.map((choice) => (
                          <DropdownMenuItem
                            key={choice.id}
                            data-template-id={choice.id}
                            onSelect={() => onChangeTemplate?.(choice.id)}
                          >
                            <PaneTemplatePreview template={choice.previewId} size="sm" className="shrink-0" />
                            <span className="flex-1 truncate text-ui-sm">{choice.label}</span>
                            {choice.active ? (
                              <Check size={13} className="shrink-0 text-primary" aria-hidden="true" />
                            ) : null}
                          </DropdownMenuItem>
                        ))}
                      </>
                    ) : null}
                    {hasCustomSizes && onResetSizes !== undefined ? (
                      <>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem data-ui="reset-pane-sizes" onSelect={onResetSizes}>
                          <ArrowsCounterClockwise
                            size={13}
                            className="shrink-0 text-muted-foreground"
                            aria-hidden="true"
                          />
                          <span>Reset split sizes</span>
                        </DropdownMenuItem>
                      </>
                    ) : null}
                    {onToggleMaximizePane !== undefined && activeId !== null ? (
                      <>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem
                          data-ui="pane-bar-fullscreen-item"
                          onSelect={() => onToggleMaximizePane(activeId)}
                        >
                          <ArrowsOutSimple
                            size={13}
                            className="shrink-0 text-muted-foreground"
                            aria-hidden="true"
                          />
                          <span>Fullscreen active pane</span>
                        </DropdownMenuItem>
                      </>
                    ) : null}
                    {onEditPaneSetup !== undefined ? <DropdownMenuSeparator /> : null}
                    {onEditPaneSetup !== undefined ? (
                      <DropdownMenuItem data-ui="edit-pane-setup" onSelect={onEditPaneSetup}>
                        <SlidersHorizontal
                          size={13}
                          className="shrink-0 text-muted-foreground"
                          aria-hidden="true"
                        />
                        <span>Setup pane…</span>
                      </DropdownMenuItem>
                    ) : null}
                    <DropdownMenuSeparator />
                    <DropdownMenuItem data-ui="collapse-panes" onSelect={onCollapsePanes}>
                      <X size={13} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                      <span>Single pane view</span>
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              ) : null}

              {onToggleMaximizePane !== undefined && maximizedSessionId !== null ? (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      type="button"
                      variant="secondary"
                      size="xs"
                      aria-label="Restore split layout"
                      data-ui="pane-bar-fullscreen"
                      onClick={() => onToggleMaximizePane(maximizedSessionId)}
                      className="h-7 gap-1 border border-control-border px-1.5 text-foreground @[640px]/workspace:px-2"
                    >
                      <ArrowsInSimple size={13} aria-hidden="true" />
                      <span className="hidden @[700px]/workspace:inline">Exit full</span>
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent>Restore split layout</TooltipContent>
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
                  className="size-7 touch-or-compact:size-9"
                />
              ) : null}

              <PanelLauncher
                hasSession={activeId !== null}
                activePanel={activePanel}
                waitingCount={activeWaitingCount}
                compact={compact}
                onToggle={(panel) => onTogglePanel?.(panel)}
              />
            </div>
          </div>
          {paneRefusal === null ? null : (
            <div className="border-b border-border px-2.5 py-1.5">
              <RefusalNotice refusal={paneRefusal} />
            </div>
          )}
        </>
      )}
    />
  );
}

export { ComposerTargetStrip } from '../composer/composer-target-strip.tsx';
