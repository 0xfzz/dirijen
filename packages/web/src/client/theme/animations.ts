/**
 * Persisted, reactive animation preference for the whole web UI (host and
 * plugins). The <html> attribute is the single visual hook; prepaint.js writes
 * the same key/attribute before CSS loads, so this module and the script must
 * stay in lockstep.
 */
import { createBrowserStorage, readStorageItem, writeStorageItem } from '@dirijen/web-sdk/client';
import { useSyncExternalStore } from 'react';
import {
  animationsEnabledFromStored,
  animationsStorageValue,
  DEFAULT_ANIMATIONS_ENABLED,
  effectiveAnimationsEnabled,
} from '../lib/motion-preference.ts';
import {
  ANIMATIONS_ATTRIBUTE,
  ANIMATIONS_STORAGE_KEY,
  animationsAttributeValue,
  REDUCED_MOTION_QUERY,
} from './theme-contract.ts';

export type { AnimationsPreference } from '../lib/motion-preference.ts';
export { ANIMATIONS_ATTRIBUTE, ANIMATIONS_STORAGE_KEY } from './theme-contract.ts';

let cached: boolean | null = null;
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of [...listeners]) listener();
}

function readStoredAnimationsEnabled(): boolean {
  return animationsEnabledFromStored(readStorageItem(createBrowserStorage(), ANIMATIONS_STORAGE_KEY));
}

export function animationsEnabled(): boolean {
  if (cached === null) cached = readStoredAnimationsEnabled();
  return cached;
}

export function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia(REDUCED_MOTION_QUERY).matches
  );
}

/** Effective motion gate for JS-driven timers/transitions: setting + OS query. */
export function motionAllowed(): boolean {
  return effectiveAnimationsEnabled(animationsEnabled(), prefersReducedMotion());
}

export function applyAnimationsAttribute(enabled: boolean): void {
  if (typeof document === 'undefined') return;
  document.documentElement.setAttribute(ANIMATIONS_ATTRIBUTE, animationsAttributeValue(enabled));
}

export function setAnimationsEnabled(enabled: boolean): void {
  cached = enabled;
  writeStorageItem(createBrowserStorage(), ANIMATIONS_STORAGE_KEY, animationsStorageValue(enabled));
  applyAnimationsAttribute(enabled);
  notify();
}

/** Call once at startup after the pre-paint script has already applied the attribute. */
export function initAnimations(): void {
  cached = readStoredAnimationsEnabled();
  applyAnimationsAttribute(cached);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useAnimationsEnabled(): boolean {
  return useSyncExternalStore(subscribe, animationsEnabled, () => DEFAULT_ANIMATIONS_ENABLED);
}
