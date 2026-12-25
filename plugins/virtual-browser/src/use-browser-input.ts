import { type PluginApiCall, pluginApiBase } from '@dirijen/plugin-annotation';
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from 'react';
import { useCallback, useEffect, useRef } from 'react';
import { encodeBrowserInput } from './input-specs.ts';
import {
  BROWSER_CLIENT_TIMING,
  type BrowserInputEvent,
  type BrowserViewport,
  mapClientPoint,
  PLUGIN_ID,
} from './shared.ts';

const API_BASE = pluginApiBase(PLUGIN_ID);
const MOVE_THROTTLE_MS = BROWSER_CLIENT_TIMING.moveThrottleMs;

export interface UseBrowserInputOptions {
  readonly running: boolean;
  readonly annotationOpen: boolean;
  readonly viewport: BrowserViewport;
  readonly apiCall: PluginApiCall;
}

/** Pointer, wheel, and keyboard forwarding from the stage into the virtual page. */
export function useBrowserInput({ running, annotationOpen, viewport, apiCall }: UseBrowserInputOptions) {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const imageRef = useRef<HTMLImageElement | null>(null);
  const lastMoveSentRef = useRef(0);
  const lastEscapeAtRef = useRef(0);
  const inputChainRef = useRef<Promise<void>>(Promise.resolve());

  const sendInput = useCallback(
    (event: BrowserInputEvent): void => {
      // Serialize so down/move/up and key sequences keep their order.
      inputChainRef.current = inputChainRef.current
        .then(() => apiCall('POST', `${API_BASE}/input`, encodeBrowserInput(event)))
        .then(() => undefined)
        .catch(() => undefined);
    },
    [apiCall],
  );

  const pointFor = useCallback(
    (clientX: number, clientY: number): { x: number; y: number } => {
      const rect = (imageRef.current ?? viewportRef.current)?.getBoundingClientRect();
      if (rect === undefined) return { x: 0, y: 0 };
      return mapClientPoint({
        offsetX: clientX - rect.left,
        offsetY: clientY - rect.top,
        rectWidth: rect.width,
        rectHeight: rect.height,
        viewportWidth: viewport.width,
        viewportHeight: viewport.height,
      });
    },
    [viewport.height, viewport.width],
  );

  // Wheel needs a non-passive listener so page scroll does not chain to the host.
  useEffect(() => {
    const element = viewportRef.current;
    if (element === null || !running || annotationOpen) return;
    const onWheel = (event: WheelEvent): void => {
      event.preventDefault();
      const factor = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 400 : 1;
      const point = pointFor(event.clientX, event.clientY);
      sendInput({
        type: 'wheel',
        ...point,
        deltaX: event.deltaX * factor,
        deltaY: event.deltaY * factor,
      });
    };
    element.addEventListener('wheel', onWheel, { passive: false });
    return () => element.removeEventListener('wheel', onWheel);
  }, [annotationOpen, pointFor, running, sendInput]);

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (!running || annotationOpen) return;
    event.currentTarget.focus({ preventScroll: true });
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Capture is a nicety for drags that leave the frame.
    }
    const point = pointFor(event.clientX, event.clientY);
    sendInput({
      type: 'mouse',
      action: 'down',
      ...point,
      button: event.button === 1 ? 'middle' : event.button === 2 ? 'right' : 'left',
      clickCount: Math.max(1, event.detail),
    });
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (!running || annotationOpen) return;
    const now = Date.now();
    if (now - lastMoveSentRef.current < MOVE_THROTTLE_MS) return;
    lastMoveSentRef.current = now;
    const point = pointFor(event.clientX, event.clientY);
    sendInput({
      type: 'mouse',
      action: 'move',
      ...point,
      ...(event.buttons > 0
        ? {
            button: (event.buttons & 4) !== 0 ? 'middle' : (event.buttons & 2) !== 0 ? 'right' : 'left',
          }
        : {}),
    });
  };

  const onPointerUp = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (!running || annotationOpen) return;
    const point = pointFor(event.clientX, event.clientY);
    sendInput({
      type: 'mouse',
      action: 'up',
      ...point,
      button: event.button === 1 ? 'middle' : event.button === 2 ? 'right' : 'left',
      clickCount: Math.max(1, event.detail),
    });
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (!running || annotationOpen) return;
    const key = event.key === 'Spacebar' ? ' ' : event.key;
    if (key === 'Tab') return;
    if (key === 'Escape') {
      const now = Date.now();
      if (now - lastEscapeAtRef.current < BROWSER_CLIENT_TIMING.doubleEscapeMs) {
        lastEscapeAtRef.current = 0;
        event.currentTarget.blur();
        return;
      }
      lastEscapeAtRef.current = now;
    }
    const handled =
      key.length === 1 ||
      [
        'Enter',
        'Backspace',
        'Escape',
        'Delete',
        'ArrowLeft',
        'ArrowUp',
        'ArrowRight',
        'ArrowDown',
        'Home',
        'End',
        'PageUp',
        'PageDown',
        ' ',
      ].includes(key) ||
      /^F\d{1,2}$/.test(key);
    if (!handled) return;
    event.preventDefault();
    sendInput({
      type: 'key',
      key,
      ...(event.ctrlKey ? { control: true } : {}),
      ...(event.altKey ? { alt: true } : {}),
      ...(event.metaKey ? { meta: true } : {}),
      ...(event.shiftKey ? { shift: true } : {}),
    });
  };

  return {
    viewportRef,
    imageRef,
    onPointerDown,
    onPointerMove,
    onPointerUp,
    onPointerCancel: onPointerUp,
    onKeyDown,
  };
}
