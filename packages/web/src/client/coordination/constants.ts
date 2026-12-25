/**
 * Shared coordination client constants. Keeping the plugin id and debounce
 * window in one place prevents SSE filters, bridges, and stores from drifting.
 */

export const COORDINATION_PLUGIN_ID = 'coordination';
export const COORD_REFRESH_DEBOUNCE_MS = 200;
/** Channel used when an inbox post names no explicit room. */
export const DEFAULT_COORD_CHANNEL_SLUG = 'general';
