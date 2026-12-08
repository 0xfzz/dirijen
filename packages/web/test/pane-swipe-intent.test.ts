import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { KeyValueStorage } from '@dirijen/web-sdk/client';
import {
  DEFAULT_PANE_SWIPE_MODE,
  loadPaneSwipeMode,
  resolvePaneSwipeIntent,
  type SwipeIntentConfig,
  type SwipeSample,
  savePaneSwipeMode,
} from '../src/client/thread/pane-swipe-intent.ts';

function memoryStorage(): KeyValueStorage {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
}

function baseConfig(overrides?: Partial<SwipeIntentConfig>): SwipeIntentConfig {
  return {
    containerWidth: 390,
    viewportWidth: 390,
    canPrev: true,
    canNext: true,
    ...overrides,
  };
}

test('pane swipe mode storage defaults to bar and round-trips via KeyValueStorage', () => {
  const storage = memoryStorage();
  assert.equal(DEFAULT_PANE_SWIPE_MODE, 'bar');
  assert.equal(loadPaneSwipeMode(storage), 'bar');

  savePaneSwipeMode('anywhere', storage);
  assert.equal(loadPaneSwipeMode(storage), 'anywhere');

  savePaneSwipeMode('off', storage);
  assert.equal(loadPaneSwipeMode(storage), 'off');

  storage.setItem('dirijen.paneSwipeMode.v1', '{not valid json');
  assert.equal(loadPaneSwipeMode(storage), 'bar');
});

test('resolvePaneSwipeIntent rejects vertical and diagonal scrolls after axis lock', () => {
  const verticalSamples: SwipeSample[] = [
    { x: 180, y: 200, time: 0 },
    { x: 185, y: 240, time: 60 },
    { x: 280, y: 310, time: 180 },
  ];
  assert.equal(resolvePaneSwipeIntent(verticalSamples, baseConfig()), null);

  const diagonalSamples: SwipeSample[] = [
    { x: 100, y: 200, time: 0 },
    { x: 150, y: 225, time: 80 },
    { x: 220, y: 265, time: 160 },
  ];
  assert.equal(resolvePaneSwipeIntent(diagonalSamples, baseConfig()), null);
});

test('resolvePaneSwipeIntent rejects short flicks, slow drags, reversals, and cancellations', () => {
  // Too short & slow (< 72px and < 0.5 px/ms)
  const shortSlow: SwipeSample[] = [
    { x: 120, y: 200, time: 0 },
    { x: 165, y: 202, time: 200 },
  ];
  assert.equal(resolvePaneSwipeIntent(shortSlow, baseConfig()), null);

  // Too slow overall (> 800 ms)
  const tooSlowDuration: SwipeSample[] = [
    { x: 100, y: 200, time: 0 },
    { x: 240, y: 202, time: 900 },
  ];
  assert.equal(resolvePaneSwipeIntent(tooSlowDuration, baseConfig()), null);

  // Pulls forward then returns > 40% back toward origin
  const reversed: SwipeSample[] = [
    { x: 100, y: 200, time: 0 },
    { x: 240, y: 202, time: 80 },
    { x: 150, y: 204, time: 180 },
  ];
  assert.equal(resolvePaneSwipeIntent(reversed, baseConfig()), null);

  // Cancelled by browser
  const validSwipe: SwipeSample[] = [
    { x: 240, y: 200, time: 0 },
    { x: 120, y: 204, time: 180 },
  ];
  assert.equal(resolvePaneSwipeIntent(validSwipe, baseConfig({ cancelled: true })), null);
});

test('resolvePaneSwipeIntent guards left and right screen edges for system back gestures', () => {
  const fromLeftEdge: SwipeSample[] = [
    { x: 16, y: 300, time: 0 },
    { x: 180, y: 302, time: 160 },
  ];
  assert.equal(resolvePaneSwipeIntent(fromLeftEdge, baseConfig()), null);

  const fromRightEdge: SwipeSample[] = [
    { x: 374, y: 300, time: 0 },
    { x: 180, y: 302, time: 160 },
  ];
  assert.equal(resolvePaneSwipeIntent(fromRightEdge, baseConfig()), null);
});

test('resolvePaneSwipeIntent fires on intentional distance or fast flick and obeys boundaries', () => {
  const swipeLeftLong: SwipeSample[] = [
    { x: 260, y: 200, time: 0 },
    { x: 220, y: 201, time: 60 },
    { x: 140, y: 204, time: 200 },
  ];
  assert.equal(resolvePaneSwipeIntent(swipeLeftLong, baseConfig()), 'next');
  assert.equal(resolvePaneSwipeIntent(swipeLeftLong, baseConfig({ canNext: false })), null);

  const swipeRightFast: SwipeSample[] = [
    { x: 120, y: 200, time: 0 },
    { x: 175, y: 202, time: 60 },
  ];
  assert.equal(resolvePaneSwipeIntent(swipeRightFast, baseConfig()), 'prev');
  assert.equal(resolvePaneSwipeIntent(swipeRightFast, baseConfig({ canPrev: false })), null);
});
