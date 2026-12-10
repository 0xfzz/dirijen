import type { Session } from '@dirijen/web-sdk';
import { Slot } from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import type { DragEvent, ReactNode } from 'react';
import { type RefObject, useLayoutEffect } from 'react';

/**
 * Shared visual shell for the live composer and the new-conversation composer.
 * It owns the rounded card, clipped corners, status tray, and `composer.tray`
 * extension point so both entry points expose the same plugin surface.
 */
export function ComposerShell({
  ariaLabel = 'Message composer',
  children,
  tray,
  trayContext,
  dragOver = false,
  onDragEnter,
  onDragOver,
  onDragLeave,
  onDrop,
  className,
}: {
  readonly ariaLabel?: string | undefined;
  readonly children: ReactNode;
  readonly tray?: ReactNode | undefined;
  readonly trayContext?: unknown;
  readonly dragOver?: boolean | undefined;
  readonly onDragEnter?: ((event: DragEvent<HTMLElement>) => void) | undefined;
  readonly onDragOver?: ((event: DragEvent<HTMLElement>) => void) | undefined;
  readonly onDragLeave?: ((event: DragEvent<HTMLElement>) => void) | undefined;
  readonly onDrop?: ((event: DragEvent<HTMLElement>) => void) | undefined;
  readonly className?: string | undefined;
}) {
  return (
    <section
      aria-label={ariaLabel}
      onDragEnter={onDragEnter}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
      className={cn(
        'relative overflow-hidden rounded-2xl border bg-card shadow-elev-2 transition-[border-color,box-shadow] duration-(--duration-fast) ease-(--ease-standard) hover:border-control-border-hover focus-within:border-ring/70 focus-within:ring-[3px] focus-within:ring-ring/15',
        dragOver ? 'border-ring bg-accent/25' : 'border-control-border',
        className,
      )}
    >
      <div
        data-ui="composer-tray"
        className="flex flex-wrap items-center gap-1.5 rounded-t-2xl border-b border-border/50 bg-muted/35 px-3 py-1.5 empty:hidden"
      >
        {tray}
        <Slot
          id="composer.tray"
          context={trayContext}
          className="flex min-w-0 flex-wrap items-center gap-1.5"
        />
      </div>
      {children}
    </section>
  );
}

/** Grow a bare composer textarea without forcing layout work on unrelated renders. */
export function useComposerAutoGrow(
  ref: RefObject<HTMLTextAreaElement | null>,
  value: string,
  maxHeight = 192,
): void {
  // The textarea height must track draft text, including programmatic inserts.
  // biome-ignore lint/correctness/useExhaustiveDependencies: text is the resize trigger
  useLayoutEffect(() => {
    const el = ref.current;
    if (el === null) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(maxHeight, Math.max(24, el.scrollHeight))}px`;
  }, [maxHeight, ref, value]);
}

export interface ComposerTrayContext {
  readonly sessionId?: string | undefined;
  readonly session?: Session | undefined;
  readonly busy?: boolean | undefined;
  readonly workspaceId?: string | undefined;
  readonly surface?: string | undefined;
}
