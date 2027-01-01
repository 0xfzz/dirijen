import { useInspectorPresentation } from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import type { ReactNode } from 'react';

/** The view switcher strip at the top of an inspector panel, opaque so the body can scroll under it. */
export function InspectorSubNav({ children }: { readonly children: ReactNode }) {
  const { overlay } = useInspectorPresentation();
  return (
    <header
      data-ui="inspector-sub-nav"
      className={cn(
        'sticky top-0 z-20 flex shrink-0 items-center gap-1 border-b border-sidebar-border px-2.5 py-2 @[320px]/inspector:px-3',
        overlay ? 'bg-card' : 'bg-sidebar',
      )}
    >
      {children}
    </header>
  );
}
