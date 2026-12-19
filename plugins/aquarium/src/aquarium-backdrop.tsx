import { usePluginSettings } from '@dirijen/web-sdk/client/plugins/react';
import { type PointerEvent, useEffect, useMemo, useRef } from 'react';
import {
  acquireSharedAquariumWorld,
  dropSharedPellet,
  flushAquariumSnapshot,
  releaseAquariumViewport,
  sprinkleSharedPellets,
  stepSharedAquariumWorld,
  syncSharedAquariumSettings,
  updateViewportSize,
} from './aquarium-store.ts';
import { type AquariumPalette, renderAquariumWorld, resolveAquariumPalette } from './canvas-renderer.ts';
import { resolveAquariumSettings, subscribeAquariumFeed } from './shared.ts';
import type { AquariumWorld } from './simulation.ts';

function readReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function AquariumBackdrop({ context: _context }: { readonly context: unknown }) {
  const [rawSettings] = usePluginSettings();
  const settings = useMemo(() => resolveAquariumSettings(rawSettings), [rawSettings]);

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
    syncSharedAquariumSettings(settings);
    renderOnceRef.current?.();
  }, [settings]);

  // Allow feeding via command palette / composer menu (all sessions share the same tank).
  useEffect(() => {
    if (!settings.enabled) return;
    return subscribeAquariumFeed(() => {
      sprinkleSharedPellets(6);
      renderOnceRef.current?.();
    });
  }, [settings.enabled]);

  // Shared cross-session Canvas 2D loop with ResizeObserver, visibility pause, and DPR cap.
  useEffect(() => {
    if (!settings.enabled || typeof window === 'undefined') return;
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
      updateViewportSize(viewportId, safeW, safeH);
    };

    worldRef.current = acquireSharedAquariumWorld(viewportId, cssWidth, cssHeight, settingsRef.current);
    configureCanvasSize(cssWidth, cssHeight);
    paletteRef.current = resolveAquariumPalette(canvas);

    let reducedMotion = readReducedMotion();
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
      const stepped = stepSharedAquariumWorld(now, settingsRef.current);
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
            const entry = entries[0];
            inViewport = entry ? entry.isIntersecting : true;
            if (inViewport) startLoop();
            else stopLoop();
          })
        : null;
    intersectionObserver?.observe(container);

    const onVisibilityChange = (): void => {
      if (document.hidden) {
        flushAquariumSnapshot();
        stopLoop();
      } else {
        startLoop();
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);

    const onPageHide = (): void => {
      flushAquariumSnapshot();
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

    const motionQuery =
      typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
    const onMotionChange = (): void => {
      reducedMotion = motionQuery?.matches ?? false;
      if (reducedMotion) {
        stopLoop();
        drawFrame();
      } else {
        startLoop();
      }
    };
    motionQuery?.addEventListener('change', onMotionChange);

    startLoop();

    return () => {
      stopLoop();
      renderOnceRef.current = null;
      releaseAquariumViewport(viewportId);
      resizeObserver?.disconnect();
      intersectionObserver?.disconnect();
      themeObserver?.disconnect();
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('pagehide', onPageHide);
      motionQuery?.removeEventListener('change', onMotionChange);
    };
  }, [settings.enabled]);

  if (!settings.enabled) return null;

  const handlePointerDown = (event: PointerEvent<HTMLCanvasElement>): void => {
    const canvas = canvasRef.current;
    if (canvas === null || worldRef.current === null || readReducedMotion()) return;
    const rect = canvas.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    dropSharedPellet(x, y, viewSizeRef.current.width, viewSizeRef.current.height, 3);
    renderOnceRef.current?.();
  };

  return (
    <div ref={containerRef} className="aquarium-tank pointer-events-none" aria-hidden="true">
      <canvas
        ref={canvasRef}
        data-slot="aquarium-canvas"
        title="Click in the water to drop food pellets"
        onPointerDown={handlePointerDown}
        className="aquarium-canvas pointer-events-auto cursor-pointer"
      />
    </div>
  );
}
