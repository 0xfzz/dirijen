import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@dirijen/web-sdk/ui';
import { ArrowsCounterClockwise } from '@phosphor-icons/react';
import { type KeyboardEvent, useRef, useState } from 'react';
import { Separator } from 'react-resizable-panels';

const H_SEP_CLASS =
  'group/sep relative flex w-px shrink-0 cursor-col-resize items-center justify-center bg-border transition-colors hover:bg-brand/70 active:bg-brand focus-visible:z-20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/80 data-[separator=active]:bg-brand before:absolute before:inset-y-0 before:-inset-x-1.5 coarse:before:-inset-x-5.5 before:z-10 before:content-[""]';
const V_SEP_CLASS =
  'group/sep relative flex h-px shrink-0 cursor-row-resize items-center justify-center bg-border transition-colors hover:bg-brand/70 active:bg-brand focus-visible:z-20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/80 data-[separator=active]:bg-brand before:absolute before:inset-x-0 before:-inset-y-1.5 coarse:before:-inset-y-5.5 before:z-10 before:content-[""]';
const V_SEP_TOUCH_CLASS =
  'group/sep relative flex h-5 shrink-0 cursor-row-resize items-center justify-center border-y border-border-subtle bg-muted/30 transition-colors active:bg-brand/15 focus-visible:z-20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/80 data-[separator=active]:bg-brand/20 coarse:before:absolute coarse:before:inset-x-0 coarse:before:-inset-y-3 coarse:before:z-10 coarse:before:content-[""]';

export interface ResizeHandleProps {
  /** Split direction: `'vertical'` stacks panes top/bottom; `'horizontal'` places them left/right. */
  readonly vertical?: boolean | undefined;
  /** Enables larger touch-friendly hit zones and resting pill indicator. */
  readonly compact?: boolean | undefined;
  /** Whether the user has customized sizes from defaults (controls context-menu label). */
  readonly hasCustomSizes?: boolean | undefined;
  /** Resets split sizes back to defaults on double-click, double-tap, Home key, or context menu. */
  readonly onResetSizes?: (() => void) | undefined;
  /** Adjusts sibling panels by `deltaPct` on arrow key presses. */
  readonly onKeyboardStep?: ((deltaPct: number) => boolean) | undefined;
  /** Accessible label for the separator. */
  readonly ariaLabel?: string | undefined;
}

/**
 * Shared accessible resize separator for `react-resizable-panels` groups.
 * Provides a 12px pointer hit area, touch-friendly targets, centered grip pill,
 * keyboard arrow stepping (2% / Shift 10% / Home reset), and double-click/double-tap reset.
 */
export function ResizeHandle({
  vertical = false,
  compact = false,
  hasCustomSizes = false,
  onResetSizes,
  onKeyboardStep,
  ariaLabel,
}: ResizeHandleProps) {
  const lastTapRef = useRef<{ time: number; x: number; y: number } | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);

  const sepClass = vertical ? (compact ? V_SEP_TOUCH_CLASS : V_SEP_CLASS) : H_SEP_CLASS;

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Home' && onResetSizes !== undefined) {
      event.preventDefault();
      event.stopPropagation();
      onResetSizes();
      return;
    }
    if (onKeyboardStep === undefined) return;
    const step = event.shiftKey ? 10 : 2;
    const decKey = vertical ? 'ArrowUp' : 'ArrowLeft';
    const incKey = vertical ? 'ArrowDown' : 'ArrowRight';
    const delta = event.key === decKey ? -step : event.key === incKey ? step : 0;
    if (delta !== 0 && onKeyboardStep(delta)) {
      event.preventDefault();
      event.stopPropagation();
    }
  };

  return (
    <Separator
      disableDoubleClick
      aria-label={ariaLabel ?? (vertical ? 'Resize panes vertically' : 'Resize panes horizontally')}
      data-slot="resize-handle"
      data-ui="pane-separator"
      title={
        onResetSizes !== undefined
          ? 'Drag or use arrow keys (Shift for 10%) to resize · Double-click to reset'
          : 'Drag or use arrow keys to resize'
      }
      onKeyDownCapture={handleKeyDown}
      onDoubleClick={
        onResetSizes !== undefined
          ? (event) => {
              event.preventDefault();
              onResetSizes();
            }
          : undefined
      }
      onPointerUp={(event) => {
        if (event.pointerType === 'mouse' || onResetSizes === undefined) return;
        const now = Date.now();
        const prev = lastTapRef.current;
        if (
          prev !== null &&
          now - prev.time < 320 &&
          Math.hypot(event.clientX - prev.x, event.clientY - prev.y) < 24
        ) {
          lastTapRef.current = null;
          onResetSizes();
        } else {
          lastTapRef.current = { time: now, x: event.clientX, y: event.clientY };
        }
      }}
      onContextMenu={
        onResetSizes !== undefined
          ? (event) => {
              event.preventDefault();
              setMenuOpen(true);
            }
          : undefined
      }
      className={sepClass}
    >
      <span
        aria-hidden="true"
        className={
          vertical
            ? compact
              ? 'pointer-events-none z-20 h-1 w-9 rounded-full bg-muted-foreground/40 transition-all group-data-[separator=active]/sep:w-12 group-data-[separator=active]/sep:bg-brand'
              : 'pointer-events-none z-20 h-0.5 w-8 rounded-full bg-brand opacity-0 transition-opacity group-hover/sep:opacity-100 group-focus-visible/sep:opacity-100 group-data-[separator=active]/sep:opacity-100'
            : compact
              ? 'pointer-events-none z-20 h-8 w-1 rounded-full bg-muted-foreground/40 transition-colors group-data-[separator=active]/sep:bg-brand'
              : 'pointer-events-none z-20 h-8 w-0.5 rounded-full bg-brand opacity-0 transition-opacity group-hover/sep:opacity-100 group-focus-visible/sep:opacity-100 group-data-[separator=active]/sep:opacity-100'
        }
      />
      {onResetSizes !== undefined ? (
        <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
          <DropdownMenuTrigger asChild>
            <span
              aria-hidden="true"
              tabIndex={-1}
              className="pointer-events-none absolute inset-0 outline-none"
            />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="center">
            <DropdownMenuItem disabled={!hasCustomSizes} onSelect={onResetSizes}>
              <ArrowsCounterClockwise
                size={13}
                className="shrink-0 text-muted-foreground"
                aria-hidden="true"
              />
              <span>{hasCustomSizes ? 'Reset split sizes' : 'Default split sizes'}</span>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
    </Separator>
  );
}
