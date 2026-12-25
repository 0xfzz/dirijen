import type * as React from 'react';

import { cn } from '../lib/utils.ts';

type ListFrameElement = 'div' | 'ul' | 'dl';

export type ListFrameProps = React.HTMLAttributes<HTMLElement> & {
  /** Semantic container element; use `ul` for list semantics. */
  as?: ListFrameElement;
  /** `framed` adds the hairline frame; `bare` keeps only row dividers. */
  variant?: 'framed' | 'bare';
  /** Optional bounded scroll height for list popovers and embedded panels. */
  maxHeight?: 'sm' | 'md' | 'lg';
};

const MAX_HEIGHT_CLASS: Readonly<Record<NonNullable<ListFrameProps['maxHeight']>, string>> = {
  sm: 'max-h-56 overflow-y-auto overscroll-y-contain',
  md: 'max-h-64 overflow-y-auto overscroll-y-contain',
  lg: 'max-h-72 overflow-y-auto overscroll-y-contain',
};

/** Flat hairline-framed list: one border, divider rows, never nested cards. */
function ListFrame({
  className,
  as = 'div',
  variant = 'framed',
  maxHeight,
  tabIndex,
  ...props
}: ListFrameProps): React.JSX.Element {
  const classes = cn(
    'divide-y divide-border-subtle',
    variant === 'framed' && 'rounded-lg border border-border bg-card/40',
    variant === 'framed' && maxHeight === undefined && 'overflow-hidden',
    maxHeight === undefined ? '' : MAX_HEIGHT_CLASS[maxHeight],
    className,
  );
  const resolvedTabIndex = tabIndex ?? (maxHeight !== undefined ? 0 : undefined);

  if (as === 'ul') {
    return <ul data-slot="list-frame" tabIndex={resolvedTabIndex} className={classes} {...props} />;
  }
  if (as === 'dl') {
    return <dl data-slot="list-frame" tabIndex={resolvedTabIndex} className={classes} {...props} />;
  }
  return <div data-slot="list-frame" tabIndex={resolvedTabIndex} className={classes} {...props} />;
}

export { ListFrame };
