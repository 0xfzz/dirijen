import {
  createBrowserStorage,
  type KeyValueStorage,
  readJsonStorage,
  writeJsonStorage,
} from '@dirijen/web-sdk/client';
import { paneSwipeModeSignal } from '../lib/shell-signals.ts';
import { PANE_SWIPE_STORAGE_KEY } from '../lib/storage-keys.ts';

export { PANE_SWIPE_STORAGE_KEY };

export type PaneSwipeMode = 'off' | 'bar' | 'anywhere';

export interface PaneSwipeModeOption {
  readonly value: PaneSwipeMode;
  readonly label: string;
  readonly description: string;
}

export const PANE_SWIPE_MODE_OPTIONS: readonly PaneSwipeModeOption[] = [
  {
    value: 'bar',
    label: 'Pane bar only',
    description: 'Swipe across the top pane bar or page dots to switch pages safely',
  },
  {
    value: 'anywhere',
    label: 'Anywhere (guarded)',
    description: 'Allow horizontal swipes in the pane body except over code, tables, and edges',
  },
  {
    value: 'off',
    label: 'Off',
    description: 'Switch mobile pane pages only with buttons or page dots',
  },
];

export const DEFAULT_PANE_SWIPE_MODE: PaneSwipeMode = 'bar';

export function isPaneSwipeMode(value: unknown): value is PaneSwipeMode {
  return value === 'off' || value === 'bar' || value === 'anywhere';
}

export function loadPaneSwipeMode(storage: KeyValueStorage = createBrowserStorage()): PaneSwipeMode {
  const parsed = readJsonStorage(storage, PANE_SWIPE_STORAGE_KEY);
  if (isPaneSwipeMode(parsed)) return parsed;
  if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
    const candidate = (parsed as { mode?: unknown }).mode;
    if (isPaneSwipeMode(candidate)) return candidate;
  }
  return DEFAULT_PANE_SWIPE_MODE;
}

export function savePaneSwipeMode(
  mode: PaneSwipeMode,
  storage: KeyValueStorage = createBrowserStorage(),
): void {
  writeJsonStorage(storage, PANE_SWIPE_STORAGE_KEY, { version: 1, mode });
  // Typed signal instead of an untyped window CustomEvent: a listener cannot
  // subscribe to a name nobody emits and fail silently.
  paneSwipeModeSignal.emit();
}

export interface SwipeSample {
  readonly x: number;
  readonly y: number;
  readonly time: number;
}

export interface SwipeIntentConfig {
  readonly containerWidth: number;
  readonly viewportWidth?: number | undefined;
  readonly edgeGuardPx?: number | undefined;
  readonly axisLockPx?: number | undefined;
  readonly maxVerticalSlope?: number | undefined;
  readonly minDistanceRatio?: number | undefined;
  readonly minDistancePx?: number | undefined;
  readonly velocityThresholdPxPerMs?: number | undefined;
  readonly minVelocityDistancePx?: number | undefined;
  readonly maxDurationMs?: number | undefined;
  readonly canPrev: boolean;
  readonly canNext: boolean;
  readonly cancelled?: boolean | undefined;
}

export type SwipeDirection = 'prev' | 'next';

const DEFAULT_EDGE_GUARD_PX = 24;
const DEFAULT_AXIS_LOCK_PX = 10;
const DEFAULT_MAX_VERTICAL_SLOPE = 2.5;
const DEFAULT_MIN_DISTANCE_RATIO = 0.22;
const DEFAULT_MIN_DISTANCE_PX = 72;
const DEFAULT_VELOCITY_PX_PER_MS = 0.5;
const DEFAULT_MIN_VELOCITY_DISTANCE_PX = 40;
const DEFAULT_MAX_DURATION_MS = 800;

/**
 * Pure decision function for touch swipe navigation between mobile pane pages.
 * Enforces edge guards, axis lock, slope limit (< ~22 deg), reversal cancellation,
 * distance/velocity thresholds, and page boundary checks.
 */
export function resolvePaneSwipeIntent(
  samples: readonly SwipeSample[],
  config: SwipeIntentConfig,
): SwipeDirection | null {
  if (config.cancelled === true || samples.length < 2) return null;

  const first = samples[0];
  const last = samples[samples.length - 1];
  if (first === undefined || last === undefined) return null;

  const edgeGuardPx = config.edgeGuardPx ?? DEFAULT_EDGE_GUARD_PX;
  const viewportWidth = config.viewportWidth ?? config.containerWidth;
  if (first.x <= edgeGuardPx) return null;
  if (viewportWidth > 0 && viewportWidth - first.x <= edgeGuardPx) return null;

  const dt = last.time - first.time;
  const maxDurationMs = config.maxDurationMs ?? DEFAULT_MAX_DURATION_MS;
  if (!Number.isFinite(dt) || dt <= 0 || dt > maxDurationMs) return null;

  const axisLockPx = config.axisLockPx ?? DEFAULT_AXIS_LOCK_PX;
  let axis: 'none' | 'horizontal' | 'vertical' = 'none';
  let peakSignedDx = 0;

  for (let i = 1; i < samples.length; i += 1) {
    const sample = samples[i];
    if (sample === undefined) continue;
    const dx = sample.x - first.x;
    const dy = sample.y - first.y;
    const absDx = Math.abs(dx);
    const absDy = Math.abs(dy);

    if (axis === 'none' && Math.hypot(dx, dy) >= axisLockPx) {
      if (absDx < absDy * 1.2) {
        return null;
      }
      axis = 'horizontal';
    }

    if (absDx > Math.abs(peakSignedDx)) {
      peakSignedDx = dx;
    }
  }

  const totalDx = last.x - first.x;
  const totalDy = last.y - first.y;
  const absTotalDx = Math.abs(totalDx);
  const absTotalDy = Math.abs(totalDy);

  const maxVerticalSlope = config.maxVerticalSlope ?? DEFAULT_MAX_VERTICAL_SLOPE;
  if (absTotalDx < absTotalDy * maxVerticalSlope) return null;

  // Reject gestures where the user pulled noticeably back toward the origin.
  if (peakSignedDx !== 0) {
    if (totalDx * peakSignedDx <= 0) return null;
    if (absTotalDx < Math.abs(peakSignedDx) * 0.6) return null;
  }

  const minDistancePx = config.minDistancePx ?? DEFAULT_MIN_DISTANCE_PX;
  const minDistanceRatio = config.minDistanceRatio ?? DEFAULT_MIN_DISTANCE_RATIO;
  const minRequiredDistance = Math.max(minDistancePx, Math.max(0, config.containerWidth) * minDistanceRatio);

  const velocityThreshold = config.velocityThresholdPxPerMs ?? DEFAULT_VELOCITY_PX_PER_MS;
  const minVelocityDist = config.minVelocityDistancePx ?? DEFAULT_MIN_VELOCITY_DISTANCE_PX;
  const velocity = absTotalDx / dt;

  const meetsDistance = absTotalDx >= minRequiredDistance;
  const meetsVelocity = velocity >= velocityThreshold && absTotalDx >= minVelocityDist;
  if (!meetsDistance && !meetsVelocity) return null;

  if (totalDx < 0) return config.canNext ? 'next' : null;
  if (totalDx > 0) return config.canPrev ? 'prev' : null;
  return null;
}
