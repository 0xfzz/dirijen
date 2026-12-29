import { usePluginSettings } from '@dirijen/web-sdk/client/plugins/react';
import { useMotionEnabled, useToast } from '@dirijen/web-sdk/ui';
import {
  type PointerEvent,
  type RefObject,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from 'react';
import { useAquariumStore } from './aquarium-context.ts';
import type { AquariumStore } from './aquarium-store.ts';
import { type AquariumPalette, renderAquariumWorld, resolveAquariumPalette } from './canvas-renderer.ts';
import { type AquariumSettings, resolveAquariumSettings } from './shared.ts';
import type { AquariumWorld } from './simulation.ts';

interface AquariumCanvasRefs {
  readonly containerRef: RefObject<HTMLDivElement | null>;
  readonly canvasRef: RefObject<HTMLCanvasElement | null>;
  readonly worldRef: RefObject<AquariumWorld | null>;
  readonly viewSizeRef: RefObject<{ width: number; height: number }>;
  readonly settingsRef: RefObject<AquariumSettings>;
  readonly paletteRef: RefObject<AquariumPalette | null>;
  readonly renderOnceRef: RefObject<(() => void) | null>;
}

interface AquariumCanvasLoopOptions extends AquariumCanvasRefs {
  readonly motionEnabled: boolean;
  readonly store: AquariumStore;
}

interface AquariumCanvasObserverOptions extends Pick<AquariumCanvasLoopOptions, 'store' | 'paletteRef'> {
  readonly container: HTMLDivElement;
  readonly canvas: HTMLCanvasElement;
  readonly configureCanvasSize: (width: number, height: number) => void;
  readonly drawFrame: () => void;
  readonly startLoop: () => void;
  readonly stopLoop: () => void;
  readonly setViewportVisible: (visible: boolean) => void;
}

function attachCanvasObservers({
  container,
  canvas,
  configureCanvasSize,
  store,
  paletteRef,
  drawFrame,
  startLoop,
  stopLoop,
  setViewportVisible,
}: AquariumCanvasObserverOptions): () => void {
  const resizeObserver =
    typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver((entries) => {
          const entry = entries[0];
          if (!entry) return;
          configureCanvasSize(entry.contentRect.width, entry.contentRect.height);
          drawFrame();
        })
      : null;
  resizeObserver?.observe(container);

  const intersectionObserver =
    typeof IntersectionObserver !== 'undefined'
      ? new IntersectionObserver((entries) => {
          setViewportVisible(entries[0]?.isIntersecting ?? true);
        })
      : null;
  intersectionObserver?.observe(container);

  const onVisibilityChange = (): void => {
    if (document.hidden) {
      store.flush();
      stopLoop();
    } else {
      startLoop();
    }
  };
  document.addEventListener('visibilitychange', onVisibilityChange);

  const onPageHide = (): void => {
    store.flush();
  };
  window.addEventListener('pagehide', onPageHide);

  const themeObserver =
    typeof MutationObserver !== 'undefined'
      ? new MutationObserver(() => {
          paletteRef.current = resolveAquariumPalette(canvas);
          drawFrame();
        })
      : null;
  themeObserver?.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['class', 'data-theme'],
  });

  return () => {
    resizeObserver?.disconnect();
    intersectionObserver?.disconnect();
    themeObserver?.disconnect();
    document.removeEventListener('visibilitychange', onVisibilityChange);
    window.removeEventListener('pagehide', onPageHide);
  };
}

function startAquariumCanvasLoop({
  motionEnabled,
  store,
  containerRef,
  canvasRef,
  worldRef,
  viewSizeRef,
  settingsRef,
  paletteRef,
  renderOnceRef,
}: AquariumCanvasLoopOptions): (() => void) | undefined {
  const container = containerRef.current;
  const canvas = canvasRef.current;
  if (container === null || canvas === null) return;

  const ctx = canvas.getContext('2d');
  if (ctx === null) return;

  const viewportId = Symbol('aquarium-viewport');
  let cssWidth = Math.max(80, Math.round(container.clientWidth));
  let cssHeight = Math.max(60, Math.round(container.clientHeight));
  let dpr = Math.min(window.devicePixelRatio || 1, 2);

  const configureCanvasSize = (nextW: number, nextH: number): void => {
    const safeW = Math.max(80, Math.round(nextW));
    const safeH = Math.max(60, Math.round(nextH));
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    const pixelW = Math.round(safeW * dpr);
    const pixelH = Math.round(safeH * dpr);
    if (canvas.width !== pixelW || canvas.height !== pixelH) {
      canvas.width = pixelW;
      canvas.height = pixelH;
    }
    cssWidth = safeW;
    cssHeight = safeH;
    viewSizeRef.current = { width: safeW, height: safeH };
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    store.updateViewportSize(viewportId, safeW, safeH);
  };

  worldRef.current = store.acquireWorld(viewportId, cssWidth, cssHeight, settingsRef.current);
  configureCanvasSize(cssWidth, cssHeight);
  paletteRef.current = resolveAquariumPalette(canvas);

  const reducedMotion = !motionEnabled;
  let inViewport = true;
  let rafId = 0;
  let lastDrawTime = 0;

  const drawFrame = (): void => {
    const world = worldRef.current;
    const palette = paletteRef.current;
    if (world === null || palette === null) return;
    renderAquariumWorld(ctx, world, cssWidth, cssHeight, palette, settingsRef.current, reducedMotion);
  };
  renderOnceRef.current = drawFrame;

  const stopLoop = (): void => {
    if (rafId !== 0) {
      window.cancelAnimationFrame(rafId);
      rafId = 0;
    }
  };

  const tick = (now: number): void => {
    rafId = 0;
    if (document.hidden || !inViewport || reducedMotion) return;

    const minIntervalMs = 1000 / settingsRef.current.targetFps;
    const stepped = store.step(now, settingsRef.current);
    if (stepped || now - lastDrawTime >= minIntervalMs) {
      lastDrawTime = now;
      drawFrame();
    }

    rafId = window.requestAnimationFrame(tick);
  };

  const startLoop = (): void => {
    drawFrame();
    if (document.hidden || !inViewport || reducedMotion || rafId !== 0) return;
    lastDrawTime = performance.now();
    rafId = window.requestAnimationFrame(tick);
  };

  const disposeObservers = attachCanvasObservers({
    container,
    canvas,
    configureCanvasSize,
    store,
    paletteRef,
    drawFrame,
    startLoop,
    stopLoop,
    setViewportVisible: (visible) => {
      inViewport = visible;
      if (inViewport) startLoop();
      else stopLoop();
    },
  });

  startLoop();

  return () => {
    stopLoop();
    renderOnceRef.current = null;
    store.releaseViewport(viewportId);
    disposeObservers();
  };
}

interface AquariumCanvasViewProps
  extends Pick<AquariumCanvasRefs, 'canvasRef' | 'worldRef' | 'viewSizeRef' | 'renderOnceRef'> {
  readonly store: AquariumStore;
  readonly motionEnabled: boolean;
}

function AquariumCanvasView({
  store,
  motionEnabled,
  canvasRef,
  worldRef,
  viewSizeRef,
  renderOnceRef,
}: AquariumCanvasViewProps) {
  const handlePointerDown = (event: PointerEvent<HTMLCanvasElement>): void => {
    const canvas = canvasRef.current;
    if (canvas === null || worldRef.current === null || !motionEnabled) return;
    const rect = canvas.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    store.dropPellet(x, y, viewSizeRef.current.width, viewSizeRef.current.height, 3);
    renderOnceRef.current?.();
  };

  return (
    <canvas
      ref={canvasRef}
      data-slot="aquarium-canvas"
      title="Click in the water to drop food pellets"
      onPointerDown={handlePointerDown}
      className="aquarium-canvas pointer-events-auto cursor-pointer"
    />
  );
}

export function AquariumBackdrop({ context: _context }: { readonly context: unknown }) {
  const store = useAquariumStore();
  const motionEnabled = useMotionEnabled();
  const [rawSettings] = usePluginSettings();
  const settings = useMemo(() => resolveAquariumSettings(rawSettings), [rawSettings]);
  const toast = useToast();
  const subscribeSaveStatus = useCallback(
    (listener: () => void) => store.subscribeSaveStatus(listener),
    [store],
  );
  const getSaveStatus = useCallback(() => store.getSaveStatus(), [store]);
  const saveStatus = useSyncExternalStore(subscribeSaveStatus, getSaveStatus, getSaveStatus);

  useEffect(() => {
    if (saveStatus.state !== 'error') return;
    toast.push(saveStatus.message, 'destructive', undefined, {
      key: 'aquarium-persistence-error',
    });
  }, [saveStatus, toast]);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const worldRef = useRef<AquariumWorld | null>(null);
  const viewSizeRef = useRef({ width: 320, height: 100 });
  const settingsRef = useRef(settings);
  const paletteRef = useRef<AquariumPalette | null>(null);
  const renderOnceRef = useRef<(() => void) | null>(null);

  settingsRef.current = settings;

  // Keep shared creature counts synced immediately when plugin settings change.
  useEffect(() => {
    if (!settings.enabled) return;
    store.syncSettings(settings);
    renderOnceRef.current?.();
  }, [settings, store]);

  // Allow feeding via command palette / composer menu (all sessions share the same tank).
  useEffect(() => {
    if (!settings.enabled) return;
    return store.subscribeFeed(() => {
      store.sprinklePellets(6);
      renderOnceRef.current?.();
    });
  }, [settings.enabled, store]);

  // Shared cross-session Canvas 2D loop with ResizeObserver, visibility pause, and DPR cap.
  useEffect(() => {
    if (!settings.enabled || typeof window === 'undefined') return;
    return startAquariumCanvasLoop({
      store,
      motionEnabled,
      containerRef,
      canvasRef,
      worldRef,
      viewSizeRef,
      settingsRef,
      paletteRef,
      renderOnceRef,
    });
  }, [motionEnabled, settings.enabled, store]);

  if (!settings.enabled) return null;

  return (
    <div ref={containerRef} className="aquarium-tank pointer-events-none" aria-hidden="true">
      <AquariumCanvasView
        store={store}
        motionEnabled={motionEnabled}
        canvasRef={canvasRef}
        worldRef={worldRef}
        viewSizeRef={viewSizeRef}
        renderOnceRef={renderOnceRef}
      />
    </div>
  );
}
