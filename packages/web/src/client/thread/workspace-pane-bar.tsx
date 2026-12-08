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
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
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
  HandSwipeRight,
  Plus,
  SidebarSimple,
  SlidersHorizontal,
  X,
} from '@phosphor-icons/react';
import { useSyncExternalStore } from 'react';
import { PanelLauncher } from '../panels/panel-launcher.tsx';
import { ThemeControl } from '../theme/theme-control.tsx';
import { usePaneActions } from './pane-actions-context.tsx';
import { PANE_SWIPE_MODE_OPTIONS, type PaneSwipeMode } from './pane-swipe-intent.ts';
import { PaneTemplatePreview } from './pane-template-preview.tsx';
import {
  findPaneTemplate,
  MAX_OPEN_PANES,
  MOBILE_MAX_VISIBLE_PANES,
  resolveEffectiveTemplate,
  templateOptionsForCount,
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
  swipeMode = 'bar',
  barSwipeHandlers,
  onResetSizes,
  onMobilePageChange,
  onChangeSwipeMode,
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
    onClosePane,
    onOpenInPane: onAddPane,
    onCollapsePanes,
    onTogglePanel,
  } = usePaneActions();

  useSyncExternalStore(subscribePaneTemplates, getPaneTemplatesSnapshot, getPaneTemplatesSnapshot);
  const effectiveSlotCount = Math.max(panes.length, slotCount);
  const canAddMore = panes.length < MAX_OPEN_PANES && addableSessions.length > 0;
  const effectiveTemplate = resolveEffectiveTemplate(effectiveSlotCount, template);
  const templateChoices = templateOptionsForCount(effectiveSlotCount);
  const effectiveTemplateMeta = findPaneTemplate(effectiveTemplate);
  const showTemplateMenu = !compact && maximizedSessionId === null;

  const activePane = panes.find((pane) => pane.session.id === activeId) ?? panes[0];

  const pageStart = mobilePage * MOBILE_MAX_VISIBLE_PANES + 1;
  const pageEnd = Math.min(effectiveSlotCount, pageStart + MOBILE_MAX_VISIBLE_PANES - 1);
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
        <div
          data-ui="workspace-pane-bar"
          {...(compact ? barSwipeHandlers : undefined)}
          className="flex h-10 shrink-0 touch-pan-y items-center gap-1 overflow-x-clip overscroll-x-contain border-b border-border bg-sidebar/75 px-2 select-none touch-or-compact:h-11 @[520px]/workspace:px-2.5"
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
              {sessionsOpen ? 'Hide conversations (⌘B)' : 'Show conversations (⌘B)'}
            </TooltipContent>
          </Tooltip>
          <Slot
            id="pane.bar.left"
            context={{ panes, activeId, compact, savedPaneName }}
            className="flex shrink-0 items-center gap-1"
          />

          {compact ? (
            <div className="flex min-w-0 flex-1 items-center">
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    aria-label="Switch or manage split panes"
                    data-ui="mobile-pane-switcher"
                    className="h-7 max-w-full min-w-0 gap-1.5 rounded-md px-2 text-ui-xs font-medium text-foreground hover:bg-muted/60"
                  >
                    <Columns size={13} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                    <span className="min-w-0 truncate">
                      {savedPaneName ?? activePane?.title ?? 'Split view'}
                    </span>
                    <span className="shrink-0 font-mono text-ui-2xs text-muted-foreground tabular-nums">
                      {panes.length}/{effectiveSlotCount}
                    </span>
                    <CaretDown size={11} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent
                  align="start"
                  className="max-h-80 w-[min(18rem,calc(100vw-24px))] overflow-y-auto"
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
                        <span className="min-w-0 flex-1 truncate text-ui-sm">{pane.title}</span>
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
                      <DropdownMenuSub>
                        <DropdownMenuSubTrigger>
                          <Plus size={13} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                          <span>{`Add session (${panes.length}/${MAX_OPEN_PANES})`}</span>
                        </DropdownMenuSubTrigger>
                        <DropdownMenuSubContent className="max-h-64 w-[min(16rem,calc(100vw-32px))] overflow-y-auto">
                          <SplitCandidateMenuItems candidates={addableSessions} onSelect={onAddPane} />
                        </DropdownMenuSubContent>
                      </DropdownMenuSub>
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
                  {onChangeSwipeMode !== undefined ? (
                    <DropdownMenuSub>
                      <DropdownMenuSubTrigger data-ui="pane-swipe-mode-trigger">
                        <HandSwipeRight
                          size={13}
                          className="shrink-0 text-muted-foreground"
                          aria-hidden="true"
                        />
                        <span>Swipe pages</span>
                      </DropdownMenuSubTrigger>
                      <DropdownMenuSubContent className="w-60">
                        <DropdownMenuLabel className="text-ui-2xs text-muted-foreground">
                          Touch page swipe behavior
                        </DropdownMenuLabel>
                        {PANE_SWIPE_MODE_OPTIONS.map((opt) => (
                          <DropdownMenuItem
                            key={opt.value}
                            data-ui="pane-swipe-mode-option"
                            data-swipe-mode={opt.value}
                            onSelect={() => onChangeSwipeMode(opt.value)}
                          >
                            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                              <span className="text-ui-sm font-medium text-foreground">{opt.label}</span>
                              <span className="text-ui-2xs font-normal whitespace-normal text-muted-foreground">
                                {opt.description}
                              </span>
                            </div>
                            {swipeMode === opt.value ? (
                              <Check size={13} className="shrink-0 text-primary" aria-hidden="true" />
                            ) : null}
                          </DropdownMenuItem>
                        ))}
                      </DropdownMenuSubContent>
                    </DropdownMenuSub>
                  ) : null}
                  <DropdownMenuItem data-ui="collapse-panes" onSelect={onCollapsePanes}>
                    <X size={13} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                    <span>Single pane view</span>
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          ) : (
            <div
              role="tablist"
              aria-label="Open session panes"
              className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto py-0.5 [scrollbar-width:none]"
            >
              {savedPaneName ? (
                <span
                  data-ui="active-pane-group-badge"
                  className="mr-1 hidden shrink-0 items-center gap-1.5 pl-1 text-ui-xs font-medium text-muted-foreground @[720px]/workspace:inline-flex"
                >
                  <span className="max-w-32 truncate">{savedPaneName}</span>
                  <span aria-hidden="true" className="h-3.5 w-px bg-border" />
                </span>
              ) : null}
              {panes.map((pane, idx) => {
                const isFocused = pane.session.id === activeId;
                return (
                  <div
                    key={pane.session.id}
                    data-ui="workspace-pane-tab"
                    data-pane-tab-id={pane.session.id}
                    data-active={isFocused ? 'true' : 'false'}
                    className={cn(
                      'group/tab inline-flex h-7 max-w-44 shrink-0 items-center gap-0.5 rounded-md pr-1 pl-2 text-ui-xs transition-colors',
                      isFocused
                        ? 'bg-background text-foreground shadow-2xs ring-1 ring-border/80'
                        : 'text-muted-foreground hover:bg-foreground/[0.045] hover:text-foreground',
                    )}
                  >
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          role="tab"
                          aria-selected={isFocused}
                          onClick={() => onFocusPane(pane.session.id)}
                          className="h-auto min-h-0 min-w-0 flex-1 justify-start gap-1.5 px-0 py-0 font-normal text-inherit hover:bg-transparent"
                        >
                          <span
                            className={cn(
                              'shrink-0 font-mono text-ui-2xs tabular-nums',
                              isFocused ? 'font-medium text-brand' : 'text-muted-foreground/70',
                            )}
                          >
                            {idx + 1}
                          </span>
                          <span className={cn('truncate', isFocused ? 'font-medium text-foreground' : '')}>
                            {pane.title}
                          </span>
                          {pane.waitingCount > 0 ? (
                            <Badge variant="outline" size="sm" className="shrink-0 font-mono tabular-nums">
                              {pane.waitingCount}
                            </Badge>
                          ) : null}
                        </Button>
                      </TooltipTrigger>
                      <TooltipContent>{`${pane.title} (Alt+${idx + 1})`}</TooltipContent>
                    </Tooltip>
                    <IconButton
                      label={`Close pane ${pane.title}`}
                      size="icon-sm"
                      onClick={() => onClosePane(pane.session.id)}
                      className={cn(
                        'size-4.5 min-h-0 min-w-0 shrink-0 rounded-sm text-muted-foreground transition-opacity hover:text-foreground touch-or-compact:opacity-100',
                        isFocused
                          ? 'opacity-70 hover:opacity-100'
                          : 'opacity-0 group-hover/tab:opacity-80 focus-visible:opacity-100 hover:opacity-100',
                      )}
                    >
                      <X size={11} aria-hidden="true" />
                    </IconButton>
                  </div>
                );
              })}

              {panes.length < MAX_OPEN_PANES ? (
                <DropdownMenu>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <DropdownMenuTrigger asChild>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          disabled={!canAddMore}
                          aria-label="Add session pane"
                          data-ui="add-pane-button"
                          className="size-7 shrink-0 rounded-md text-muted-foreground hover:text-foreground"
                        >
                          <Plus size={13} aria-hidden="true" />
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
                    className="max-h-72 w-[min(16rem,calc(100vw-24px))] overflow-y-auto"
                  >
                    <SplitCandidateMenuItems candidates={addableSessions} onSelect={onAddPane} />
                  </DropdownMenuContent>
                </DropdownMenu>
              ) : (
                <span
                  data-ui="pane-limit-badge"
                  className="shrink-0 px-1.5 font-mono text-ui-2xs text-muted-foreground/75 tabular-nums"
                >
                  {`${panes.length}/${MAX_OPEN_PANES}`}
                </span>
              )}
            </div>
          )}

          <div className="flex shrink-0 items-center gap-1">
            {compact &&
            !keyboardFocusMode &&
            mobilePages > 1 &&
            maximizedSessionId === null &&
            onMobilePageChange !== undefined ? (
              <div
                data-ui="mobile-pane-pager"
                className="flex h-7 items-center gap-0.5 rounded-md bg-muted/45 px-1"
              >
                <IconButton
                  label="Previous panes"
                  size="icon-sm"
                  data-ui="mobile-pane-prev"
                  disabled={mobilePage <= 0}
                  onClick={() => onMobilePageChange(Math.max(0, mobilePage - 1))}
                  className="size-7 min-h-0 min-w-0 rounded-md coarse:before:hidden"
                >
                  <CaretLeft size={12} weight="bold" aria-hidden="true" />
                </IconButton>
                <nav className="flex items-center gap-0.5 px-0.5" aria-label="Mobile pane pages">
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
                          className="h-7 w-4 min-h-0 min-w-0 shrink-0 rounded-md p-0 coarse:before:absolute coarse:before:inset-x-0 coarse:before:-inset-y-2 coarse:before:content-[''] hover:bg-transparent"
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
                  className="px-0.5 font-mono text-ui-2xs text-muted-foreground tabular-nums"
                >
                  {pageLabel}
                </span>
                <IconButton
                  label="Next panes"
                  size="icon-sm"
                  data-ui="mobile-pane-next"
                  disabled={mobilePage >= mobilePages - 1}
                  onClick={() => onMobilePageChange(Math.min(mobilePages - 1, mobilePage + 1))}
                  className="size-7 min-h-0 min-w-0 rounded-md coarse:before:hidden"
                >
                  <CaretRight size={12} weight="bold" aria-hidden="true" />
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
                        className="size-7 rounded-md text-muted-foreground hover:text-foreground"
                      >
                        <PaneTemplatePreview template={effectiveTemplate} size="sm" />
                      </Button>
                    </DropdownMenuTrigger>
                  </TooltipTrigger>
                  <TooltipContent>
                    {`Layout: ${effectiveTemplateMeta?.label ?? effectiveTemplate}`}
                  </TooltipContent>
                </Tooltip>
                <DropdownMenuContent align="end" className="w-56">
                  {templateChoices.length > 0 ? (
                    <>
                      <DropdownMenuLabel className="text-ui-2xs text-muted-foreground">
                        Grid template
                      </DropdownMenuLabel>
                      {templateChoices.map((choice) => {
                        const active = choice.id === effectiveTemplate;
                        return (
                          <DropdownMenuItem
                            key={choice.id}
                            data-template-id={choice.id}
                            onSelect={() => onChangeTemplate?.(choice.id)}
                          >
                            <PaneTemplatePreview template={choice.id} size="sm" className="shrink-0" />
                            <span className="flex-1 truncate text-ui-sm">{choice.label}</span>
                            {active ? (
                              <Check size={13} className="shrink-0 text-primary" aria-hidden="true" />
                            ) : null}
                          </DropdownMenuItem>
                        );
                      })}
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

            <PanelLauncher
              hasSession={activeId !== null}
              activePanel={activePanel}
              waitingCount={activeWaitingCount}
              compact={compact}
              onToggle={(panel) => onTogglePanel?.(panel)}
            />

            <ThemeControl labelClassName="hidden" triggerClassName="size-7 rounded-md" />
          </div>
        </div>
      )}
    />
  );
}

/**
 * Displays which open pane will receive messages from the single bottom composer,
 * and allows 1-click target switching without leaving the keyboard area.
 */
export function ComposerTargetStrip({
  panes,
  activeId,
  onSelectTarget,
}: {
  readonly panes: readonly WorkspacePaneSummary[];
  readonly activeId: string | null;
  readonly onSelectTarget: (sessionId: string) => void;
}) {
  if (panes.length <= 1) return null;

  return (
    <div
      data-ui="composer-target-strip"
      className="mx-auto flex w-full max-w-[var(--chat-content-max-width)] items-center gap-1.5 overflow-x-auto px-4 pt-2 select-none max-compact:px-3 max-compact:pt-1.5 max-compact:pb-0.5 [scrollbar-width:none]"
    >
      <span className="shrink-0 text-ui-2xs text-muted-foreground/80">To</span>
      <div className="inline-flex min-w-0 items-center gap-0.5 rounded-lg bg-muted/45 p-0.5">
        {panes.map((pane, idx) => {
          const isTarget = pane.session.id === activeId;
          return (
            <Button
              key={pane.session.id}
              type="button"
              size="xs"
              variant="ghost"
              aria-pressed={isTarget}
              title={`Send messages to ${pane.title} (Alt+${idx + 1})`}
              data-ui="composer-target-pill"
              data-target-session-id={pane.session.id}
              onPointerDown={(event) => {
                // Keep focus on the composer textarea when switching target panes on mobile touch.
                event.preventDefault();
              }}
              onClick={() => onSelectTarget(pane.session.id)}
              className={cn(
                'h-6 max-w-40 shrink-0 gap-1.5 rounded-md px-2 text-ui-2xs font-normal max-compact:max-w-36 max-compact:px-1.5',
                isTarget
                  ? 'bg-background font-medium text-foreground shadow-2xs ring-1 ring-border/70 hover:bg-background'
                  : 'text-muted-foreground hover:bg-transparent hover:text-foreground',
              )}
            >
              <span
                className={cn('font-mono tabular-nums', isTarget ? 'text-brand' : 'text-muted-foreground/75')}
              >
                {idx + 1}
              </span>
              <span className="truncate">{pane.title}</span>
            </Button>
          );
        })}
      </div>
    </div>
  );
}
