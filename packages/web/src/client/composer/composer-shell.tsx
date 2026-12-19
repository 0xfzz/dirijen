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
      data-ui="composer-shell"
      aria-label={ariaLabel}
      onDragEnter={onDragEnter}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
      className={cn(
        'relative overflow-hidden rounded-2xl border shadow-elev-2 transition-[border-color,box-shadow] duration-(--duration-fast) ease-(--ease-standard) hover:border-control-border-hover focus-within:border-ring/70 focus-within:ring-3 focus-within:ring-ring/15',
        dragOver ? 'border-ring' : 'border-control-border',
        className,
      )}
    >
      {/* Surface + backdrop blur live on their own layer, never on the section:
          a non-none backdrop-filter would make the section the containing block
          for fixed descendants, clipping inline-rendered Radix menus to the
          composer box and making them unclickable. */}
      <div
        aria-hidden="true"
        className={cn(
          'pointer-events-none absolute inset-0 [backdrop-filter:var(--composer-backdrop-filter,none)] [-webkit-backdrop-filter:var(--composer-backdrop-filter,none)]',
          dragOver ? 'bg-accent/25' : 'bg-(--composer-surface,var(--card))',
        )}
      />
      <div className="relative">
        <div
          data-ui="composer-tray"
          className="flex flex-wrap items-center gap-1.5 rounded-t-2xl border-b border-border-subtle bg-(--composer-tray-surface,color-mix(in_oklab,var(--muted)_35%,transparent)) px-3 py-1.5 empty:hidden"
        >
          {tray}
          <Slot
            id="composer.tray"
            context={trayContext}
            className="flex min-w-0 flex-wrap items-center gap-1.5"
          />
        </div>
        {children}
      </div>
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
    const shortLandscape = typeof window !== 'undefined' && window.innerHeight <= 500;
    const effectiveMax = shortLandscape ? Math.min(maxHeight, 96) : maxHeight;
    el.style.height = 'auto';
    el.style.height = `${Math.min(effectiveMax, Math.max(24, el.scrollHeight))}px`;
  }, [maxHeight, ref, value]);
}

export interface ComposerTrayContext {
  readonly sessionId?: string | undefined;
  readonly session?: Session | undefined;
  readonly busy?: boolean | undefined;
  readonly workspaceId?: string | undefined;
  readonly surface?: string | undefined;
}
