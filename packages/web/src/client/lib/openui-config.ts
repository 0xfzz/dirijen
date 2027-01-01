/**
 * Client-side reactive store for the host-persisted OpenUI feature toggle,
 * SSE sync (`openui.config.updated`), and decoupled composer prefill bus
 * (`DEC-02: A`, `DEC-03: A`).
 */

import { createObservableStore, type OpenUiConfig, type StreamItem } from '@dirijen/web-sdk';
import type { SystemApi } from '@dirijen/web-sdk/client';
import { useSyncExternalStore } from 'react';
import type { EventHub } from '../hooks/event-hub.ts';
import { isOpenUiFenceLanguage } from './openui-language.ts';

export const OPENUI_CONFIG_EVENT_TYPE = 'openui.config.updated';

const openUiStore = createObservableStore<OpenUiConfig>(
  { enabled: false },
  { equals: (a, b) => a.enabled === b.enabled },
);

export function getOpenUiConfig(): OpenUiConfig {
  return openUiStore.getSnapshot();
}

export function setOpenUiConfigLocal(config: OpenUiConfig): void {
  openUiStore.set({ enabled: config.enabled === true });
}

export function subscribeOpenUiConfig(listener: () => void): () => void {
  return openUiStore.subscribe(listener);
}

/** Reactive hook returning whether OpenUI transcript rendering is enabled. */
export function useOpenUiEnabled(): boolean {
  return useSyncExternalStore(
    subscribeOpenUiConfig,
    () => openUiStore.getSnapshot().enabled,
    () => false,
  );
}

/** Pure gate used by `CodeFence` and property tests. */
export function shouldRenderOpenUiFence(enabled: boolean, language: string): boolean {
  return enabled && isOpenUiFenceLanguage(language);
}

function decodeOpenUiConfigEvent(item: StreamItem): OpenUiConfig | null {
  if (item.stream !== 'plugin' || item.pluginId !== 'host') return null;
  if (item.event.type !== OPENUI_CONFIG_EVENT_TYPE) return null;
  const data = item.event.data;
  if (typeof data !== 'object' || data === null) return null;
  const enabled = (data as { enabled?: unknown }).enabled;
  return typeof enabled === 'boolean' ? { enabled } : null;
}

/**
 * Hydrate the OpenUI toggle from `GET /api/settings/openui` and stay in sync
 * across tabs via the shared SSE `EventHub`.
 */
export function hydrateOpenUiConfig(client: Pick<SystemApi, 'openUiConfig'>, events: EventHub): () => void {
  let active = true;
  void client
    .openUiConfig()
    .then((config) => {
      if (active) setOpenUiConfigLocal(config);
    })
    .catch(() => {
      // Fail closed (keep disabled) if the toggle cannot be fetched.
    });
  const unsubscribe = events.subscribe((item) => {
    const next = decodeOpenUiConfigEvent(item);
    if (next !== null) setOpenUiConfigLocal(next);
  });
  return () => {
    active = false;
    unsubscribe();
  };
}

// --- Composer prefill bus (DEC-03: A — never auto-send) ----------------------

type PrefillListener = (prompt: string) => void;
const prefillListeners = new Map<string, Set<PrefillListener>>();

/** Ask the mounted composer for `sessionId` to prefill and focus `prompt`. */
export function requestComposerPrefill(sessionId: string | undefined, prompt: string): boolean {
  const trimmed = prompt.trim();
  if (sessionId === undefined || sessionId === '' || trimmed === '') return false;
  const listeners = prefillListeners.get(sessionId);
  if (listeners === undefined || listeners.size === 0) return false;
  for (const listener of listeners) listener(trimmed);
  return true;
}

export function subscribeComposerPrefill(sessionId: string, listener: PrefillListener): () => void {
  let set = prefillListeners.get(sessionId);
  if (set === undefined) {
    set = new Set();
    prefillListeners.set(sessionId, set);
  }
  set.add(listener);
  return () => {
    const current = prefillListeners.get(sessionId);
    if (current === undefined) return;
    current.delete(listener);
    if (current.size === 0) prefillListeners.delete(sessionId);
  };
}
