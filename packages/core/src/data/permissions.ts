/**
 * The canonical permission-mode vocabulary (ch. 9 §9.6).
 *
 * Four ids defined once at the protocol level; human display names and UI prose
 * belong in clients.
 */
export const PERMISSION_MODE_IDS = ['ask', 'accept-edits', 'plan', 'bypass'] as const;

export type CanonicalPermissionModeId = (typeof PERMISSION_MODE_IDS)[number];
