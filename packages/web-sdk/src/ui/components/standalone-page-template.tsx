import { ArrowLeft } from '@phosphor-icons/react';
import type { ReactNode } from 'react';
import { cn } from '../lib/utils.ts';
import { Button } from './ui/button.tsx';

export type StandalonePageLayout = 'document' | 'workbench';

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
  /** Optional content pinned between the header and the main region (e.g. a workbench toolbar). */
  readonly toolbar?: ReactNode | undefined;
  readonly className?: string | undefined;
  readonly contentClassName?: string | undefined;
  readonly children: ReactNode;
}

const MAX_WIDTH_CLASS: Readonly<Record<NonNullable<StandalonePageTemplateProps['maxWidth']>, string>> = {
  '3xl': 'max-w-3xl',
  '5xl': 'max-w-5xl',
};

/**
 * Pure page chrome shared by standalone overlay routes (`/plugins`, `/gallery`)
 * and full-page plugin workbenches (`/browser`, `/android`).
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
  toolbar,
  className,
  contentClassName,
  children,
}: StandalonePageTemplateProps) {
  const isWorkbench = layout === 'workbench';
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
    actions === undefined ? null : (
      <div
        className={cn(
          'flex shrink-0 items-center gap-2',
          compactHeader && 'w-full items-center gap-1.5 compact:w-auto compact:gap-2',
        )}
      >
        {actions}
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
        <header className="shrink-0 border-b border-border bg-background">{headerRow}</header>
        {toolbar}
        <main
          id={mainId}
          tabIndex={-1}
          className={cn('flex min-h-0 flex-1 flex-col overflow-hidden outline-none', contentClassName)}
        >
          {children}
        </main>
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
