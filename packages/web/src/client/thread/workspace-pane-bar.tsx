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
  BookmarkSimple,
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
import { useSyncExternalStore } from 'react';
import { PanelLauncher } from '../panels/panel-launcher.tsx';
import type { RightPanelId } from '../panels/panel-pins.ts';
import { ThemeControl } from '../theme/theme-control.tsx';
import { PaneTemplatePreview } from './pane-template-preview.tsx';
import {
  findPaneTemplate,
  MAX_OPEN_PANES,
  MOBILE_MAX_VISIBLE_PANES,
  resolveEffectiveTemplate,
  templateOptionsForCount,
} from './panes.ts';
import type { SplitCandidate } from './thread-header.tsx';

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
  readonly compact: boolean;
  readonly keyboardFocusMode?: boolean | undefined;
  readonly mobilePage: number;
  readonly mobilePages: number;
  readonly sessionsOpen: boolean;
  readonly activePanel: RightPanelId | null;
  readonly activeWaitingCount: number;
  readonly addableSessions: readonly SplitCandidate[];
  readonly savedPaneName?: string | undefined;
  readonly onSaveAsPane?: (() => void) | undefined;
  readonly onEditPaneSetup?: (() => void) | undefined;
  readonly onChangeTemplate?: ((template: PaneTemplateId) => void) | undefined;
  readonly onResetSizes?: (() => void) | undefined;
  readonly onToggleMaximizePane?: ((sessionId: string) => void) | undefined;
  readonly onMobilePageChange?: ((page: number) => void) | undefined;
  readonly onToggleSessions: () => void;
  readonly onFocusPane: (sessionId: string) => void;
  readonly onClosePane: (sessionId: string) => void;
  readonly onAddPane: (sessionId: string) => void;
  readonly onCollapsePanes: () => void;
  readonly onTogglePanel: (panel: RightPanelId) => void;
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
  compact,
  keyboardFocusMode = false,
  mobilePage,
  mobilePages,
  sessionsOpen,
  activePanel,
  activeWaitingCount,
  addableSessions,
  savedPaneName,
  onSaveAsPane,
  onEditPaneSetup,
  onChangeTemplate,
  onResetSizes,
  onToggleMaximizePane,
  onMobilePageChange,
  onToggleSessions,
  onFocusPane,
  onClosePane,
  onAddPane,
  onCollapsePanes,
  onTogglePanel,
}: WorkspacePaneBarProps) {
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
          className={cn(
            'flex shrink-0 items-center gap-1 border-b border-border bg-card/50 px-2 @[520px]/workspace:gap-1.5 @[520px]/workspace:px-3',
            compact ? 'h-10' : 'h-11',
          )}
        >
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant={sessionsOpen ? 'secondary' : 'ghost'}
                size="xs"
                aria-label={sessionsOpen ? 'Hide conversations' : 'Show conversations'}
                onClick={onToggleSessions}
                className={cn(
                  'size-7 shrink-0 gap-1.5 px-0 @[640px]/workspace:w-auto @[640px]/workspace:px-2',
                  sessionsOpen ? 'text-foreground' : 'text-muted-foreground hover:text-foreground',
                )}
              >
                <SidebarSimple size={14} aria-hidden="true" />
                <span className="hidden @[640px]/workspace:inline">Chats</span>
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
                    variant="outline"
                    size="xs"
                    aria-label="Switch or manage split panes"
                    data-ui="mobile-pane-switcher"
                    className="h-7 max-w-full min-w-0 gap-1.5 border-border/80 bg-background/80 px-2 text-ui-xs font-medium text-foreground"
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
                          <span>{`Add pane (${panes.length}/${MAX_OPEN_PANES})`}</span>
                        </DropdownMenuSubTrigger>
                        <DropdownMenuSubContent className="max-h-64 w-[min(16rem,calc(100vw-32px))] overflow-y-auto">
                          {addableSessions.map((candidate) => (
                            <DropdownMenuItem key={candidate.id} onSelect={() => onAddPane(candidate.id)}>
                              <span className="min-w-0 flex-1 truncate text-ui-sm">{candidate.title}</span>
                              <span className="shrink-0 font-mono text-ui-2xs text-muted-foreground">
                                {candidate.adapterId}
                              </span>
                            </DropdownMenuItem>
                          ))}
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
                  {!savedPaneName && onSaveAsPane !== undefined ? (
                    <DropdownMenuItem data-ui="save-pane-group" onSelect={onSaveAsPane}>
                      <BookmarkSimple
                        size={13}
                        className="shrink-0 text-muted-foreground"
                        aria-hidden="true"
                      />
                      <span>Save pane</span>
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
            <div
              role="tablist"
              aria-label="Open session panes"
              className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto py-0.5 [scrollbar-width:none]"
            >
              {savedPaneName ? (
                <Badge
                  variant="secondary"
                  size="sm"
                  data-ui="active-pane-group-badge"
                  className="hidden shrink-0 @[720px]/workspace:inline-flex"
                >
                  {savedPaneName}
                </Badge>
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
                      'inline-flex h-7 max-w-44 shrink-0 items-center gap-1 rounded-md border pr-1 pl-2 text-ui-xs transition-colors',
                      isFocused
                        ? 'border-brand/45 bg-brand-soft text-foreground shadow-elev-1'
                        : 'border-transparent bg-transparent text-muted-foreground hover:border-border/70 hover:bg-muted/40 hover:text-foreground',
                    )}
                  >
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      role="tab"
                      aria-selected={isFocused}
                      onClick={() => onFocusPane(pane.session.id)}
                      className="h-auto min-h-0 min-w-0 flex-1 justify-start gap-1.5 px-0 py-0 font-medium text-inherit hover:bg-transparent"
                    >
                      <span className="shrink-0 font-mono text-ui-2xs text-muted-foreground tabular-nums">
                        {idx + 1}
                      </span>
                      <span className={cn('truncate', isFocused ? 'font-semibold text-foreground' : '')}>
                        {pane.title}
                      </span>
                      {pane.waitingCount > 0 ? (
                        <Badge variant="outline" size="sm" className="shrink-0 font-mono tabular-nums">
                          {pane.waitingCount}
                        </Badge>
                      ) : null}
                    </Button>
                    <IconButton
                      label={`Close pane ${pane.title}`}
                      size="icon-sm"
                      onClick={() => onClosePane(pane.session.id)}
                      className="size-4.5 min-h-0 min-w-0 shrink-0 rounded-sm text-muted-foreground hover:text-foreground"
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
                          size="xs"
                          disabled={!canAddMore}
                          aria-label="Add session pane"
                          data-ui="add-pane-button"
                          className="h-7 shrink-0 gap-1 px-2 text-muted-foreground hover:text-foreground"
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
                    className="max-h-72 w-[min(16rem,calc(100vw-24px))] overflow-y-auto"
                  >
                    {addableSessions.map((candidate) => (
                      <DropdownMenuItem key={candidate.id} onSelect={() => onAddPane(candidate.id)}>
                        <div className="flex min-w-0 flex-1 items-center gap-2">
                          <span className="min-w-0 flex-1 truncate text-ui-sm">{candidate.title}</span>
                          <span className="shrink-0 font-mono text-ui-2xs text-muted-foreground">
                            {candidate.adapterId}
                          </span>
                        </div>
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>
              ) : (
                <Badge
                  variant="secondary"
                  size="sm"
                  data-ui="pane-limit-badge"
                  className="shrink-0 font-mono tabular-nums"
                >
                  {`${panes.length}/${MAX_OPEN_PANES}`}
                </Badge>
              )}
            </div>
          )}

          <div className="flex shrink-0 items-center gap-0.5 @[520px]/workspace:gap-1">
            {compact &&
            !keyboardFocusMode &&
            mobilePages > 1 &&
            maximizedSessionId === null &&
            onMobilePageChange !== undefined ? (
              <div
                data-ui="mobile-pane-pager"
                className="flex items-center gap-0.5 rounded-md border border-border/80 bg-background/80 px-0.5 py-0.5"
              >
                <IconButton
                  label="Previous panes"
                  size="icon-sm"
                  data-ui="mobile-pane-prev"
                  disabled={mobilePage <= 0}
                  onClick={() => onMobilePageChange(Math.max(0, mobilePage - 1))}
                  className="size-6 min-h-0 min-w-0"
                >
                  <CaretLeft size={12} weight="bold" aria-hidden="true" />
                </IconButton>
                <span
                  data-ui="mobile-pane-page-label"
                  className="px-1 font-mono text-ui-2xs text-muted-foreground tabular-nums"
                >
                  {pageLabel}
                </span>
                <IconButton
                  label="Next panes"
                  size="icon-sm"
                  data-ui="mobile-pane-next"
                  disabled={mobilePage >= mobilePages - 1}
                  onClick={() => onMobilePageChange(Math.min(mobilePages - 1, mobilePage + 1))}
                  className="size-6 min-h-0 min-w-0"
                >
                  <CaretRight size={12} weight="bold" aria-hidden="true" />
                </IconButton>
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
                        size="xs"
                        aria-label="Pane grid template"
                        data-ui="pane-template-trigger"
                        className="h-7 gap-1.5 px-2 text-muted-foreground hover:text-foreground"
                      >
                        <PaneTemplatePreview template={effectiveTemplate} size="sm" />
                        <span className="hidden @[820px]/workspace:inline">
                          {effectiveTemplateMeta?.shortLabel ?? effectiveTemplate}
                        </span>
                      </Button>
                    </DropdownMenuTrigger>
                  </TooltipTrigger>
                  <TooltipContent>Change grid template or setup pane</TooltipContent>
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
                  {onEditPaneSetup !== undefined || (!savedPaneName && onSaveAsPane !== undefined) ? (
                    <DropdownMenuSeparator />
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
                  {!savedPaneName && onSaveAsPane !== undefined ? (
                    <DropdownMenuItem data-ui="save-pane-group" onSelect={onSaveAsPane}>
                      <BookmarkSimple
                        size={13}
                        className="shrink-0 text-muted-foreground"
                        aria-hidden="true"
                      />
                      <span>Save pane</span>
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
              onToggle={onTogglePanel}
            />

            <ThemeControl
              labelClassName="hidden @[960px]/workspace:inline"
              triggerClassName="@[960px]/workspace:h-7 @[960px]/workspace:w-auto @[960px]/workspace:px-2"
            />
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
      className="mx-auto flex w-full max-w-[var(--chat-content-max-width)] items-center gap-1.5 overflow-x-auto px-4 pt-2 max-compact:px-3 max-compact:pt-1 max-compact:pb-0.5 [scrollbar-width:none]"
    >
      <span className="shrink-0 text-ui-2xs font-medium text-muted-foreground">
        <span className="max-compact:hidden">Sending to</span>
        <span className="hidden max-compact:inline">To</span>
      </span>
      <div className="flex min-w-0 items-center gap-1">
        {panes.map((pane, idx) => {
          const isTarget = pane.session.id === activeId;
          return (
            <Button
              key={pane.session.id}
              type="button"
              size="xs"
              variant={isTarget ? 'secondary' : 'ghost'}
              aria-pressed={isTarget}
              data-ui="composer-target-pill"
              data-target-session-id={pane.session.id}
              onPointerDown={(event) => {
                // Keep focus on the composer textarea when switching target panes on mobile touch.
                event.preventDefault();
              }}
              onClick={() => onSelectTarget(pane.session.id)}
              className={cn(
                'h-6 max-w-40 shrink-0 gap-1.5 px-2 text-ui-2xs max-compact:max-w-36 max-compact:px-1.5',
                isTarget ? 'border border-brand/45 bg-brand-soft text-foreground' : 'text-muted-foreground',
              )}
            >
              <span className="font-mono text-muted-foreground tabular-nums">{idx + 1}</span>
              <span className="truncate">{pane.title}</span>
            </Button>
          );
        })}
      </div>
    </div>
  );
}
