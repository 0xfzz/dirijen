import { defineSurface } from '@dirijen/web-sdk/ui';
import { type ComponentProps, lazy, Suspense } from 'react';
import { ThreadHeader } from './thread-header.tsx';

/** Phone-only home bar: lazy so the eager app bundle stays under its budget. */
const LazyHomeTopBar = lazy(() =>
  import('./new-session/home-top-bar.tsx').then((module) => ({ default: module.HomeTopBar })),
);

type ThreadHeaderRegionProps = ComponentProps<typeof ThreadHeader> & {
  readonly compact?: boolean | undefined;
};

/** A phone's empty workspace swaps the thread header for the home bar. */
function ThreadHeaderRegion({ compact, ...header }: ThreadHeaderRegionProps) {
  if (compact === true && header.session === undefined) {
    return (
      <Suspense fallback={<div aria-hidden="true" className="h-11 shrink-0 border-b border-border" />}>
        <LazyHomeTopBar />
      </Suspense>
    );
  }
  return <ThreadHeader {...header} />;
}

export const ThreadHeaderSurface = defineSurface('thread.header', ThreadHeaderRegion);
