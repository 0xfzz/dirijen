import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  defineSurface,
} from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import {
  ArrowsCounterClockwise,
  CaretDown,
  Check,
  MagnifyingGlassMinus,
  MagnifyingGlassPlus,
} from '@phosphor-icons/react';
import { type CSSProperties, type RefObject, useCallback, useEffect, useMemo, useRef, useState } from 'react';

export interface UseZoomScaleOptions {
  readonly initialScale?: number;
  readonly minScale?: number;
  readonly maxScale?: number;
  readonly step?: number;
  readonly enabled?: boolean;
  readonly containerRef?: RefObject<HTMLElement | null>;
}

export interface ZoomScaleController {
  readonly scale: number;
  readonly label: string;
  readonly canZoomIn: boolean;
  readonly canZoomOut: boolean;
  readonly canReset: boolean;
  readonly zoomIn: () => void;
  readonly zoomOut: () => void;
  readonly resetZoom: () => void;
  readonly setScale: (next: number) => void;
  /** Callback ref that reliably binds wheel/pinch listeners whenever the element mounts. */
  readonly attachContainer: (node: HTMLElement | null) => void;
}

const INTERACTIVE_TARGET_SELECTOR =
  'button,a[href],input,textarea,select,[contenteditable]:not([contenteditable="false"])';

function clampScale(value: number, minScale: number, maxScale: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.round(Math.min(maxScale, Math.max(minScale, value)) * 100) / 100;
}

function touchDistance(touches: TouchList): number {
  const first = touches[0];
  const second = touches[1];
  if (!first || !second) return 0;
  return Math.hypot(first.clientX - second.clientX, first.clientY - second.clientY);
}

function isInteractiveEventTarget(event: Event): boolean {
  for (const node of event.composedPath()) {
    if (node instanceof Element && node.matches(INTERACTIVE_TARGET_SELECTOR)) {
      return true;
    }
  }
  return false;
}

/**
 * Shared zoom state & gesture controller (zoom buttons, Ctrl/Meta+wheel, and
 * two-finger mobile pinch) used by custom code/markdown/csv previews and as a
 * fallback for universal viewer formats without native zoom providers.
 */
export function useZoomScale(options: UseZoomScaleOptions = {}): ZoomScaleController {
  const initialScale = options.initialScale ?? 1;
  const minScale = options.minScale ?? 0.5;
  const maxScale = options.maxScale ?? 3;
  const step = options.step ?? 0.25;
  const enabled = options.enabled ?? true;
  const containerRef = options.containerRef;

  const [container, setContainer] = useState<HTMLElement | null>(null);
  const attachContainer = useCallback(
    (node: HTMLElement | null) => {
      if (containerRef !== undefined) containerRef.current = node;
      setContainer(node);
    },
    [containerRef],
  );

  const [scale, setScaleState] = useState<number>(() => clampScale(initialScale, minScale, maxScale));
  const scaleRef = useRef(scale);
  scaleRef.current = scale;

  const setScale = useCallback(
    (next: number) => {
      setScaleState(clampScale(next, minScale, maxScale));
    },
    [maxScale, minScale],
  );

  const zoomIn = useCallback(() => {
    setScaleState((prev) => clampScale(prev + step, minScale, maxScale));
  }, [maxScale, minScale, step]);

  const zoomOut = useCallback(() => {
    setScaleState((prev) => clampScale(prev - step, minScale, maxScale));
  }, [maxScale, minScale, step]);

  const resetZoom = useCallback(() => {
    setScaleState(clampScale(initialScale, minScale, maxScale));
  }, [initialScale, maxScale, minScale]);

  useEffect(() => {
    const el = container;
    if (!el || !enabled) return;

    let pinch: { distance: number; scale: number } | null = null;

    const onWheel = (event: WheelEvent): void => {
      if (event.defaultPrevented || !(event.ctrlKey || event.metaKey)) return;
      if (isInteractiveEventTarget(event) || !Number.isFinite(event.deltaY) || event.deltaY === 0) return;
      event.preventDefault();
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? Math.max(1, el.clientHeight) : 1;
      const factor = Math.exp(-Math.max(-1000, Math.min(1000, event.deltaY * unit)) * 0.002);
      setScaleState((prev) => clampScale(prev * factor, minScale, maxScale));
    };

    const onTouchStart = (event: TouchEvent): void => {
      if (event.defaultPrevented || event.touches.length !== 2 || isInteractiveEventTarget(event)) return;
      const distance = touchDistance(event.touches);
      if (!Number.isFinite(distance) || distance <= 0) return;
      pinch = { distance, scale: scaleRef.current };
      event.preventDefault();
    };

    const onTouchMove = (event: TouchEvent): void => {
      if (!pinch || event.touches.length !== 2) {
        pinch = null;
        return;
      }
      const distance = touchDistance(event.touches);
      if (!Number.isFinite(distance) || distance <= 0) return;
      event.preventDefault();
      setScaleState(clampScale((pinch.scale * distance) / pinch.distance, minScale, maxScale));
    };

    const onTouchEnd = (event: TouchEvent): void => {
      if (event.touches.length !== 2) pinch = null;
    };

    el.addEventListener('wheel', onWheel, { passive: false });
    el.addEventListener('touchstart', onTouchStart, { passive: false });
    el.addEventListener('touchmove', onTouchMove, { passive: false });
    el.addEventListener('touchend', onTouchEnd);
    el.addEventListener('touchcancel', onTouchEnd);

    return () => {
      el.removeEventListener('wheel', onWheel);
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchmove', onTouchMove);
      el.removeEventListener('touchend', onTouchEnd);
      el.removeEventListener('touchcancel', onTouchEnd);
    };
  }, [container, enabled, maxScale, minScale]);

  return useMemo(
    () => ({
      scale,
      label: `${Math.round(scale * 100)}%`,
      canZoomIn: scale < maxScale - 0.001,
      canZoomOut: scale > minScale + 0.001,
      canReset: Math.abs(scale - initialScale) > 0.01,
      zoomIn,
      zoomOut,
      resetZoom,
      setScale,
      attachContainer,
    }),
    [attachContainer, initialScale, maxScale, minScale, resetZoom, scale, setScale, zoomIn, zoomOut],
  );
}

const ZOOM_PRESETS: readonly number[] = [0.75, 1, 1.25, 1.5, 2];

interface ZoomToolbarControlsProps {
  readonly zoom: Pick<
    ZoomScaleController,
    | 'scale'
    | 'label'
    | 'canZoomIn'
    | 'canZoomOut'
    | 'canReset'
    | 'zoomIn'
    | 'zoomOut'
    | 'resetZoom'
    | 'setScale'
  >;
  readonly className?: string;
}

export const ZoomToolbarControls = defineSurface('files.zoomControls', ZoomToolbarControlsView);

/** Compact zoom dropdown shared across previewers, combining out/reset/in and presets. */
function ZoomToolbarControlsView({ zoom, className }: ZoomToolbarControlsProps) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant={zoom.canReset ? 'secondary' : 'outline'}
          size="xs"
          responsiveTouch
          aria-label={`Zoom (${zoom.label})`}
          title="Zoom level"
          data-ui="file-preview-zoom"
          className={cn(
            `shrink-0 gap-1 text-ui-xs tabular-nums text-muted-foreground hover:text-foreground`,
            zoom.canReset ? 'text-foreground' : '',
            className,
          )}
        >
          <MagnifyingGlassPlus size={12} aria-hidden="true" />
          <span data-ui="file-preview-zoom-reset">{zoom.label}</span>
          <CaretDown size={10} aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-40">
        <DropdownMenuItem disabled={!zoom.canZoomIn} data-ui="file-preview-zoom-in" onSelect={zoom.zoomIn}>
          <MagnifyingGlassPlus size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
          <span>Zoom in</span>
        </DropdownMenuItem>
        <DropdownMenuItem disabled={!zoom.canZoomOut} data-ui="file-preview-zoom-out" onSelect={zoom.zoomOut}>
          <MagnifyingGlassMinus size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
          <span>Zoom out</span>
        </DropdownMenuItem>
        <DropdownMenuItem disabled={!zoom.canReset} onSelect={zoom.resetZoom}>
          <ArrowsCounterClockwise size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
          <span>Reset zoom</span>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        {ZOOM_PRESETS.map((preset) => {
          const active = Math.abs(zoom.scale - preset) <= 0.01;
          return (
            <DropdownMenuItem key={preset} onSelect={() => zoom.setScale(preset)}>
              <span className="flex-1 text-ui-xs tabular-nums">{`${Math.round(preset * 100)}%`}</span>
              {active ? <Check size={13} className="text-primary" aria-hidden="true" /> : null}
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Style helper for CSS zoom scaling on standard scrollable preview containers. */
export function zoomStyleForScale(scale: number): CSSProperties | undefined {
  if (Math.abs(scale - 1) <= 0.01) return undefined;
  return { zoom: scale };
}
