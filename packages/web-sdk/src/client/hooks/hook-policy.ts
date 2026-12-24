/**
 * Pure policy helpers for the browser client hooks.
 *
 * The hooks themselves only bind these decisions to React/DOM lifecycle; all
 * viewport, keyboard-collapse, split, visual-viewport, and async-resource state
 * rules live here so they are testable agents of the framework and modelable
 * without React.
 */
import { errorMessage } from '@dirijen/protocol';
import { isCompactViewport } from '../runtime/responsive.ts';

export const DEFAULT_CONTAINER_SPLIT_MIN_WIDTH = 560;
export const DEFAULT_KEYBOARD_MAX_HEIGHT = 500;
export const DEFAULT_KEYBOARD_MIN_COLLAPSE_DELTA = 160;
export const KEYBOARD_BASELINE_SLOP = 40;
export const VISUAL_VIEWPORT_MIN_HEIGHT = 240;

export const DEFAULT_VISUAL_VIEWPORT_HEIGHT = 900;

export interface CompactViewportEnv {
  readonly width: number;
  readonly height: number;
  readonly isLandscape: boolean;
}

export function compactViewportFromEnv(env: CompactViewportEnv): boolean {
  return isCompactViewport(env.width, env.height, env.isLandscape ? 'landscape' : 'portrait');
}

export function minWidthMediaQuery(minWidth: number): string {
  return `(min-width: ${minWidth}px)`;
}

export function containerIsWide(clientWidth: number, minWidth: number): boolean {
  return clientWidth >= minWidth;
}

export interface VisualViewportEnv {
  readonly visualViewportOffsetTop?: number | undefined;
  readonly visualViewportHeight?: number | undefined;
  readonly innerHeight: number;
}

export function readVisualViewportHeightFromEnv(env: {
  readonly visualViewportHeight?: number | undefined;
  readonly innerHeight: number;
}): number {
  return Math.round(env.visualViewportHeight ?? env.innerHeight);
}

export function visualViewportCssVars(env: VisualViewportEnv): {
  readonly top: number;
  readonly height: number;
} {
  return {
    top: Math.max(0, Math.round(env.visualViewportOffsetTop ?? 0)),
    height: Math.max(VISUAL_VIEWPORT_MIN_HEIGHT, Math.round(env.visualViewportHeight ?? env.innerHeight)),
  };
}

export function nextKeyboardBaseline(currentBaseline: number, nextHeight: number, focused: boolean): number {
  if (!focused && nextHeight > currentBaseline - KEYBOARD_BASELINE_SLOP) {
    return nextHeight;
  }
  return currentBaseline;
}

export interface KeyboardCollapseState {
  readonly enabled: boolean;
  readonly focused: boolean;
  readonly viewportHeight: number;
  readonly baselineHeight: number;
  readonly maxHeight: number;
  readonly minCollapseDelta: number;
}

export function shouldCollapseKeyboardViewport(state: KeyboardCollapseState): boolean {
  return (
    state.enabled &&
    state.viewportHeight < state.maxHeight &&
    (state.focused || state.baselineHeight - state.viewportHeight > state.minCollapseDelta)
  );
}

export interface AsyncResourceSnapshot<T> {
  readonly data: T | undefined;
  readonly loading: boolean;
  readonly error: string | null;
  readonly retryNonce: number;
}

export type AsyncResourceEvent<T> =
  | { readonly type: 'disabled' }
  | { readonly type: 'start'; readonly resetOnLoad: boolean; readonly initialData: T | undefined }
  | { readonly type: 'success'; readonly value: T }
  | {
      readonly type: 'error';
      readonly message: string;
      readonly resetOnError: boolean;
      readonly initialData: T | undefined;
    }
  | { readonly type: 'retry' };

export function initialAsyncResourceSnapshot<T>(initialData: T | undefined): AsyncResourceSnapshot<T> {
  return { data: initialData, loading: false, error: null, retryNonce: 0 };
}

export function asyncResourceReducer<T>(
  state: AsyncResourceSnapshot<T>,
  event: AsyncResourceEvent<T>,
): AsyncResourceSnapshot<T> {
  if (event.type === 'disabled') {
    return state.loading ? { ...state, loading: false } : state;
  }
  if (event.type === 'start') {
    return {
      ...state,
      data: event.resetOnLoad ? event.initialData : state.data,
      loading: true,
      error: null,
    };
  }
  if (event.type === 'success') {
    return { ...state, data: event.value, loading: false, error: null };
  }
  if (event.type === 'error') {
    return {
      ...state,
      data: event.resetOnError ? event.initialData : state.data,
      loading: false,
      error: event.message,
    };
  }
  return { ...state, retryNonce: state.retryNonce + 1 };
}

export function resolveAsyncResourceError(
  caught: unknown,
  formatError: ((caught: unknown) => string) | undefined,
): string {
  return formatError?.(caught) ?? errorMessage(caught, 'Unable to load data.');
}

export function shouldApplyAsyncResponse(live: boolean, aborted: boolean): boolean {
  return live && !aborted;
}
