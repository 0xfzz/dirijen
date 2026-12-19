import { Button } from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { ArrowLeft } from '@phosphor-icons/react';
import type { ReactNode } from 'react';

export interface StandalonePageTemplateProps {
  readonly icon?: ReactNode;
  readonly title: string;
  readonly description?: ReactNode;
  readonly meta?: ReactNode;
  readonly onBack?: (() => void) | undefined;
  readonly backLabel?: string;
  readonly backShortLabel?: string;
  readonly actions?: ReactNode;
  readonly stickyHeader?: boolean;
  readonly maxWidth?: '3xl' | '5xl';
  readonly slot?: string;
  readonly mainId?: string;
  readonly skipLabel?: string;
  readonly className?: string;
  readonly contentClassName?: string;
  readonly children: ReactNode;
}

const MAX_WIDTH_CLASS: Readonly<Record<NonNullable<StandalonePageTemplateProps['maxWidth']>, string>> = {
  '3xl': 'max-w-3xl',
  '5xl': 'max-w-5xl',
};

/**
 * Pure page chrome shared by standalone overlay routes (`/plugins`, `/gallery`).
 * Every region is a slot; no app state or data hooks live here.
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
  className,
  contentClassName,
  children,
}: StandalonePageTemplateProps) {
  const maxWidthClass = MAX_WIDTH_CLASS[maxWidth];
  const back = onBack ? (
    <Button
      type="button"
      variant={stickyHeader ? 'ghost' : 'secondary'}
      size={stickyHeader ? 'xs' : 'sm'}
      onClick={onBack}
      className="shrink-0 gap-1.5"
    >
      <ArrowLeft size={stickyHeader ? 14 : 14} aria-hidden="true" />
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
      {icon === undefined ? null : <span className="shrink-0 text-muted-foreground">{icon}</span>}
      <div className="min-w-0">
        <h1 className="min-w-0 truncate text-ui-xl font-semibold text-foreground">{title}</h1>
        {description === undefined ? null : <p className="text-ui-xs text-muted-foreground">{description}</p>}
      </div>
      {meta}
    </div>
  );

  const actionsNode =
    actions === undefined ? null : (
      <div
        className={cn(
          'flex shrink-0 items-center gap-2',
          stickyHeader && 'w-full items-center gap-1.5 compact:w-auto compact:gap-2',
        )}
      >
        {actions}
      </div>
    );

  const headerRow = stickyHeader ? (
    <div
      className={cn(
        'mx-auto flex min-h-12 w-full flex-wrap items-center justify-between gap-2 px-3 py-1.5 compact:flex-nowrap compact:gap-3 compact:px-4',
        maxWidthClass,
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

  const skip =
    skipLabel === undefined ? null : (
      <a
        href={`#${mainId}`}
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-(--z-toast) focus:rounded-md focus:border focus:border-border focus:bg-background focus:px-3 focus:py-1.5 focus:text-ui-sm focus:font-medium focus:text-foreground focus:shadow-elev-2 focus:outline-none"
      >
        {skipLabel}
      </a>
    );

  return (
    <div
      data-slot={slot}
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
      ) : null}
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
        {stickyHeader ? null : headerRow}
        {children}
      </main>
    </div>
  );
}
