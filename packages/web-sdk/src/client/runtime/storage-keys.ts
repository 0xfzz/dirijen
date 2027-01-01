/**
 * Canonical browser storage/identifier namespace for client runtime state.
 *
 * Keys use the `<app>:<domain>:vN` convention and keep the existing
 * `dirijen-web:` prefix values so persisted user preferences survive upgrades.
 */

export const CLIENT_STORAGE_PREFIX = 'dirijen-web:';

/** Build a namespaced client storage key while keeping one prefix source. */
export function clientStorageKey(suffix: string): string {
  return `${CLIENT_STORAGE_PREFIX}${suffix}`;
}

export const SHELL_LAYOUT_STORAGE_KEY = clientStorageKey('shell-layout:v2');

/** Legacy-compatible namespace for plugin KV cached in browser localStorage. */
export const PLUGIN_STORAGE_PREFIX = 'dirijen:plugin:';

/** Build the persisted localStorage key for one plugin KV entry. */
export function pluginStorageKey(pluginId: string, key: string): string {
  return `${PLUGIN_STORAGE_PREFIX}${pluginId}:kv:${key}`;
}

/** Cross-tab BroadcastChannel name for auth token rotation. */
export const DEFAULT_AUTH_CHANNEL_NAME = clientStorageKey('auth');

/** Web Locks name used to serialize refresh-token rotation across tabs. */
export const DEFAULT_AUTH_LOCK_NAME = clientStorageKey('auth-refresh');
