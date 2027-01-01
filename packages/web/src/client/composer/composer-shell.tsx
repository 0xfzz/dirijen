import type { Session } from '@dirijen/web-sdk';
import { Slot } from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import type { DragEvent, ReactNode } from 'react';
import { type RefObject, useLayoutEffect } from 'react';
import {
  COMPOSER_SHORT_LANDSCAPE_MAX_HEIGHT_PX,
  COMPOSER_SHORT_LANDSCAPE_VIEWPORT_MAX_HEIGHT_PX,
  COMPOSER_TEXTAREA_MAX_HEIGHT_PX,
  COMPOSER_TEXTAREA_MIN_HEIGHT_PX,
} from './composer-constants.ts';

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
  error = false,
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
  readonly error?: boolean | undefined;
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
        'relative overflow-hidden border shadow-elev-composer transition-[border-color,box-shadow] duration-(--duration-fast) ease-(--ease-standard)',
        tray === undefined || tray === null
          ? 'rounded-3xl has-[[data-layout=pill]]:rounded-full'
          : 'rounded-2xl',
        // A filled tray makes the card two rows tall; a full pill would look stretched.
        'has-[[data-ui=composer-tray]:not(:empty)]:rounded-2xl!',
        dragOver
          ? 'border-ring focus-within:border-ring/70 focus-within:ring-3 focus-within:ring-ring/15'
          : error
            ? 'border-destructive-border focus-within:border-destructive-border focus-within:ring-3 focus-within:ring-destructive/15'
            : 'border-control-border hover:border-control-border-hover focus-within:border-ring/70 focus-within:ring-3 focus-within:ring-ring/15',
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
          className="flex flex-wrap items-center gap-1.5 rounded-t-2xl border-b border-border-subtle bg-(--composer-tray-surface,color-mix(in_oklab,var(--muted)_35%,transparent)) px-3 py-1.5 empty:hidden [@media(max-height:500px)]:hidden"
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

/** Resize a bare composer textarea to fit its content within the shared height bands. */
export function resizeComposerTextarea(
  el: HTMLTextAreaElement,
  maxHeight = COMPOSER_TEXTAREA_MAX_HEIGHT_PX,
): void {
  const shortLandscape =
    typeof window !== 'undefined' && window.innerHeight <= COMPOSER_SHORT_LANDSCAPE_VIEWPORT_MAX_HEIGHT_PX;
  const effectiveMax = shortLandscape
    ? Math.min(maxHeight, COMPOSER_SHORT_LANDSCAPE_MAX_HEIGHT_PX)
    : maxHeight;
  el.style.height = 'auto';
  el.style.height = `${Math.min(effectiveMax, Math.max(COMPOSER_TEXTAREA_MIN_HEIGHT_PX, el.scrollHeight))}px`;
}

/** Grow a bare composer textarea without forcing layout work on unrelated renders. */
export function useComposerAutoGrow(
  ref: RefObject<HTMLTextAreaElement | null>,
  value: string,
  maxHeight = COMPOSER_TEXTAREA_MAX_HEIGHT_PX,
): void {
  // The textarea height must track draft text, including programmatic inserts.
  // biome-ignore lint/correctness/useExhaustiveDependencies: text is the resize trigger
  useLayoutEffect(() => {
    const el = ref.current;
    if (el === null) return;
    resizeComposerTextarea(el, maxHeight);
  }, [maxHeight, ref, value]);
}

export interface ComposerTrayContext {
  readonly sessionId?: string | undefined;
  readonly session?: Session | undefined;
  readonly busy?: boolean | undefined;
  readonly workspaceId?: string | undefined;
  readonly surface?: string | undefined;
}
