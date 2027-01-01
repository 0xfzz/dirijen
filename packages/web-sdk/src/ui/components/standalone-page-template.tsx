import { ArrowLeft, SidebarSimple, X } from '@phosphor-icons/react';
import { type ReactNode, useState } from 'react';
import { cn } from '../lib/utils.ts';
import { IconButton } from './icon-button.tsx';
import { Button } from './ui/button.tsx';

export type StandalonePageLayout = 'document' | 'workbench';
export type StandalonePageHeaderMode = 'stacked' | 'inline';

export interface StandalonePageTemplateProps {
  readonly icon?: ReactNode | undefined;
  readonly title: string;
  readonly description?: ReactNode | undefined;
  readonly meta?: ReactNode | undefined;
  readonly onBack?: (() => void) | undefined;
  readonly backLabel?: string | undefined;
  readonly backShortLabel?: string | undefined;
  readonly actions?: ReactNode | undefined;
  readonly stickyHeader?: boolean | undefined;
  readonly maxWidth?: '3xl' | '5xl' | undefined;
  readonly slot?: string | undefined;
  readonly mainId?: string | undefined;
  readonly skipLabel?: string | undefined;
  readonly layout?: StandalonePageLayout | undefined;
  /**
   * Header arrangement for `layout="workbench"`.
   * - `'stacked'` (default): title bar plus an optional `toolbar` row beneath it.
   * - `'inline'`: single 52 px studio header (`data-slot="workbench-toolbar"`) combining Back, `headerContent`, `actions`, and the optional `sidePanel` toggle.
   */
  readonly headerMode?: StandalonePageHeaderMode | undefined;
  /** Primary center/left slot rendered inside the single-row header when `headerMode="inline"`. */
  readonly headerContent?: ReactNode | undefined;
  /** Optional content pinned between the header and the main region (e.g. a workbench toolbar). */
  readonly toolbar?: ReactNode | undefined;
  /** Optional compact alert banner pinned between the header and `<main>`. */
  readonly alert?: ReactNode | undefined;
  /** Optional collapsible right-hand drawer content for `layout="workbench"`. */
  readonly sidePanel?: ReactNode | undefined;
  /** Heading displayed at the top of the collapsible side panel drawer. */
  readonly sidePanelTitle?: string | undefined;
  /** Accessible landmark and toggle button label for the side panel drawer. */
  readonly sidePanelLabel?: string | undefined;
  /** Controlled visibility state for the side panel drawer. */
  readonly sidePanelOpen?: boolean | undefined;
  /** Callback fired when the drawer toggle or close button changes visibility. */
  readonly onSidePanelOpenChange?: ((open: boolean) => void) | undefined;
  readonly className?: string | undefined;
  readonly contentClassName?: string | undefined;
  readonly children: ReactNode;
}

const MAX_WIDTH_CLASS: Readonly<Record<NonNullable<StandalonePageTemplateProps['maxWidth']>, string>> = {
  '3xl': 'max-w-3xl',
  '5xl': 'max-w-5xl',
};

interface SidePanelToggleProps {
  readonly open: boolean;
  readonly label: string;
  readonly onToggle: () => void;
}

function SidePanelToggle({ open, label, onToggle }: SidePanelToggleProps) {
  const lower = label.toLowerCase();
  return (
    <>
      <span
        className="mx-0.5 hidden h-5 w-px shrink-0 bg-border-subtle @min-[640px]/workbench:block"
        aria-hidden="true"
      />
      <IconButton
        label={open ? `Hide ${lower}` : `Show ${lower}`}
        variant={open ? 'selected' : 'ghost'}
        size="icon-sm"
        aria-pressed={open}
        aria-expanded={open}
        onClick={onToggle}
      >
        <SidebarSimple size={15} aria-hidden="true" />
      </IconButton>
    </>
  );
}

interface InlineWorkbenchHeaderProps {
  readonly title: string;
  readonly icon?: ReactNode | undefined;
  readonly meta?: ReactNode | undefined;
  readonly onBack?: (() => void) | undefined;
  readonly backLabel: string;
  readonly backShortLabel?: string | undefined;
  readonly headerContent?: ReactNode | undefined;
  readonly actions?: ReactNode | undefined;
  readonly hasSidePanel: boolean;
  readonly sidePanelOpen: boolean;
  readonly sidePanelLabel: string;
  readonly onToggleSidePanel: () => void;
}

function InlineWorkbenchHeader({
  title,
  icon,
  meta,
  onBack,
  backLabel,
  backShortLabel,
  headerContent,
  actions,
  hasSidePanel,
  sidePanelOpen,
  sidePanelLabel,
  onToggleSidePanel,
}: InlineWorkbenchHeaderProps) {
  const narrowLabel = backShortLabel ?? backLabel;
  return (
    <header
      data-slot="workbench-toolbar"
      className="flex min-h-13 shrink-0 flex-wrap items-center justify-between gap-1.5 border-b border-border bg-background px-2.5 py-1.5 @min-[640px]/workbench:h-13 @min-[640px]/workbench:flex-nowrap @min-[640px]/workbench:gap-2 @min-[640px]/workbench:px-4 @min-[640px]/workbench:py-0"
    >
      <h1 className="sr-only">{title}</h1>
      <div className="flex min-w-0 flex-1 items-center gap-1.5 @min-[640px]/workbench:gap-2">
        {onBack !== undefined ? (
          <>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              aria-label={backLabel}
              onClick={onBack}
              className="h-8 shrink-0 gap-1.5 px-1.5 text-muted-foreground hover:text-foreground touch-or-compact:min-h-10 @min-[640px]/workbench:px-2"
            >
              <ArrowLeft size={14} aria-hidden="true" />
              <span className="hidden @min-[640px]/workbench:inline">{narrowLabel}</span>
            </Button>
            <span
              className="hidden h-5 w-px shrink-0 bg-border-subtle @min-[640px]/workbench:block"
              aria-hidden="true"
            />
          </>
        ) : null}
        {headerContent !== undefined ? (
          <div className="flex min-w-0 flex-1 items-center gap-1.5 @min-[640px]/workbench:gap-2">
            {headerContent}
          </div>
        ) : (
          <div className="flex min-w-0 flex-1 items-center gap-2">
            {icon === undefined ? null : (
              <span className="hidden shrink-0 text-muted-foreground @min-[480px]/workbench:inline-flex">
                {icon}
              </span>
            )}
            <span className="min-w-0 truncate text-foreground type-page-title">{title}</span>
            {meta === undefined || meta === null ? null : (
              <div className="shrink-0 whitespace-nowrap">{meta}</div>
            )}
          </div>
        )}
      </div>
      {actions !== undefined || hasSidePanel ? (
        <div className="flex shrink-0 items-center gap-1 @min-[640px]/workbench:gap-1.5">
          {actions}
          {hasSidePanel ? (
            <SidePanelToggle open={sidePanelOpen} label={sidePanelLabel} onToggle={onToggleSidePanel} />
          ) : null}
        </div>
      ) : null}
    </header>
  );
}

interface WorkbenchSidePanelProps {
  readonly title: string;
  readonly label: string;
  readonly onClose: () => void;
  readonly children: ReactNode;
}

function WorkbenchSidePanel({ title, label, onClose, children }: WorkbenchSidePanelProps) {
  return (
    <aside
      aria-label={label}
      data-slot="workbench-side-panel"
      className={cn(
        'absolute inset-y-0 right-0 z-(--z-panel) flex w-72 max-w-full shrink-0 flex-col border-l border-border-subtle bg-card shadow-elev-2',
        '@min-[640px]/workbench:static @min-[640px]/workbench:z-auto @min-[640px]/workbench:shadow-none',
      )}
    >
      <div className="flex h-11 shrink-0 items-center justify-between border-b border-border-subtle px-4">
        <h2 className="truncate text-foreground type-label">{title}</h2>
        <IconButton label={`Close ${label.toLowerCase()}`} variant="ghost" size="icon-xs" onClick={onClose}>
          <X size={13} aria-hidden="true" />
        </IconButton>
      </div>
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">{children}</div>
    </aside>
  );
}

/**
 * Pure page chrome shared by standalone overlay routes (`/plugins`, `/gallery`)
 * and full-page plugin workbenches (`/browser`, `/android`, `/kanban`).
 *
 * `document` preserves the scrollable host page; `workbench` pins the shell to
 * the viewport (`h-dvh`, `min-h-0`, `@container/workbench`) so a tool surface
 * owns all remaining height instead of collapsing to its content.
 */
export function StandalonePageTemplate({
  icon,
  title,
  description,
  meta,
  onBack,
  backLabel = 'Back',
  backShortLabel,
  actions,
  stickyHeader = false,
  maxWidth = '3xl',
  slot = 'standalone-page',
  mainId = 'main-content',
  skipLabel,
  layout = 'document',
  headerMode = 'stacked',
  headerContent,
  toolbar,
  alert,
  sidePanel,
  sidePanelTitle = 'Details',
  sidePanelLabel,
  sidePanelOpen,
  onSidePanelOpenChange,
  className,
  contentClassName,
  children,
}: StandalonePageTemplateProps) {
  const [uncontrolledSideOpen, setUncontrolledSideOpen] = useState(false);
  const isWorkbench = layout === 'workbench';
  const isInlineHeader = isWorkbench && headerMode === 'inline';
  const hasSidePanel = isWorkbench && sidePanel !== undefined;
  const resolvedSidePanelLabel = sidePanelLabel ?? sidePanelTitle;
  const isSidePanelOpen = hasSidePanel ? (sidePanelOpen ?? uncontrolledSideOpen) : false;

  const setSidePanelOpen = (next: boolean): void => {
    if (sidePanelOpen === undefined) setUncontrolledSideOpen(next);
    onSidePanelOpenChange?.(next);
  };

  const compactHeader = stickyHeader || isWorkbench;
  const maxWidthClass = MAX_WIDTH_CLASS[maxWidth];
  const back = onBack ? (
    <Button
      type="button"
      variant={compactHeader ? 'ghost' : 'secondary'}
      size={compactHeader ? 'xs' : 'sm'}
      onClick={onBack}
      className="shrink-0 gap-1.5 touch-or-compact:min-h-11 touch-or-compact:min-w-11"
    >
      <ArrowLeft size={14} aria-hidden="true" />
      {backShortLabel === undefined ? (
        <span>{backLabel}</span>
      ) : (
        <>
          <span className="hidden wide:inline">{backLabel}</span>
          <span className="wide:hidden">{backShortLabel}</span>
        </>
      )}
    </Button>
  ) : null;

  const heading = (
    <div className="flex min-w-0 flex-1 items-center gap-2 compact:gap-2.5">
      {back}
      {icon === undefined ? null : (
        <span className="shrink-0 text-muted-foreground max-compact:hidden">{icon}</span>
      )}
      <div className="min-w-0">
        <h1 className="min-w-0 truncate text-foreground type-page-title">{title}</h1>
        {description === undefined ? null : (
          <p
            className={cn(
              'text-muted-foreground',
              'type-caption',
              isWorkbench && 'hidden truncate @min-[480px]/workbench:block',
            )}
          >
            {description}
          </p>
        )}
      </div>
      {meta === undefined || meta === null ? null : <div className="shrink-0 whitespace-nowrap">{meta}</div>}
    </div>
  );

  const actionsNode =
    actions === undefined && !hasSidePanel ? null : (
      <div
        className={cn(
          'flex shrink-0 items-center gap-2',
          compactHeader && 'w-full items-center gap-1.5 compact:w-auto compact:gap-2',
        )}
      >
        {actions}
        {hasSidePanel ? (
          <SidePanelToggle
            open={isSidePanelOpen}
            label={resolvedSidePanelLabel}
            onToggle={() => setSidePanelOpen(!isSidePanelOpen)}
          />
        ) : null}
      </div>
    );

  const headerRow = compactHeader ? (
    <div
      className={cn(
        'mx-auto flex min-h-12 w-full flex-wrap items-center justify-between gap-2 px-3 py-1.5 compact:flex-nowrap compact:gap-3 compact:px-4',
        isWorkbench ? 'max-w-none' : maxWidthClass,
      )}
    >
      {heading}
      {actionsNode}
    </div>
  ) : (
    <header className="flex flex-wrap items-center justify-between gap-3">
      {heading}
      {actionsNode}
    </header>
  );

  const resolvedSkipLabel = skipLabel ?? 'Skip to main content';
  const skip = (
    <a
      href={`#${mainId}`}
      className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-(--z-toast) focus:rounded-md focus:border focus:border-border focus:bg-background focus:px-3 focus:py-1.5 focus:text-foreground focus:shadow-elev-2 focus:outline-none focus-visible:ring-3 focus-visible:ring-ring/40 type-control"
    >
      {resolvedSkipLabel}
    </a>
  );

  if (isWorkbench) {
    return (
      <div
        data-slot={slot}
        data-layout="workbench"
        className={cn(
          '@container/workbench flex h-dvh min-h-0 flex-col overflow-hidden bg-background pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] text-foreground',
          className,
        )}
      >
        {skip}
        {isInlineHeader ? (
          <InlineWorkbenchHeader
            title={title}
            icon={icon}
            meta={meta}
            onBack={onBack}
            backLabel={backLabel}
            backShortLabel={backShortLabel}
            headerContent={headerContent}
            actions={actions}
            hasSidePanel={hasSidePanel}
            sidePanelOpen={isSidePanelOpen}
            sidePanelLabel={resolvedSidePanelLabel}
            onToggleSidePanel={() => setSidePanelOpen(!isSidePanelOpen)}
          />
        ) : (
          <header className="shrink-0 border-b border-border bg-background">{headerRow}</header>
        )}
        {toolbar}
        {alert}
        <div className="relative flex min-h-0 flex-1 overflow-hidden">
          <main
            id={mainId}
            tabIndex={-1}
            className={cn('flex min-h-0 flex-1 flex-col overflow-hidden outline-none', contentClassName)}
          >
            {children}
          </main>
          {isSidePanelOpen ? (
            <WorkbenchSidePanel
              title={sidePanelTitle}
              label={resolvedSidePanelLabel}
              onClose={() => setSidePanelOpen(false)}
            >
              {sidePanel}
            </WorkbenchSidePanel>
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <div
      data-slot={slot}
      data-layout="document"
      className={cn(
        'flex min-h-dvh flex-col bg-background pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] text-foreground',
        className,
      )}
    >
      {skip}
      {stickyHeader ? (
        <header className="sticky top-0 z-(--z-panel) border-b border-border bg-background">
          {headerRow}
        </header>
      ) : (
        <div className={cn('mx-auto w-full px-6 pt-6', maxWidthClass)}>{headerRow}</div>
      )}
      <main
        id={mainId}
        tabIndex={-1}
        className={
          stickyHeader
            ? cn(
                'mx-auto w-full flex-1 outline-none',
                maxWidthClass,
                contentClassName ?? 'space-y-6 px-3 py-4 sm:px-4 sm:py-6',
              )
            : cn('mx-auto w-full flex-1 space-y-4 p-6 outline-none', maxWidthClass, contentClassName)
        }
      >
        {toolbar}
        {children}
      </main>
    </div>
  );
}
