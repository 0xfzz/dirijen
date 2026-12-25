/**
 * Canonical coordination/agent vocabulary shared by web-sdk contracts, host
 * validators, plugin manifests, and wire decoders. Keep these arrays as the
 * single runtime source; every type below is derived from them.
 */

export const COST_TIERS = ['free', 'economy', 'standard', 'frontier'] as const;
export type CostTier = (typeof COST_TIERS)[number];

export const WORKSPACE_MODES = ['shared', 'isolated', 'readonly'] as const;
export type WorkspaceMode = (typeof WORKSPACE_MODES)[number];

/** Workspace records only exist for isolated/readonly workspaces, never `shared`. */
export const COORD_WORKSPACE_MODES = ['isolated', 'readonly'] as const;
export type CoordWorkspaceMode = (typeof COORD_WORKSPACE_MODES)[number];

export const AUTO_SETTLE_MODES = ['on_turn_end', 'explicit_only'] as const;
export type AutoSettleMode = (typeof AUTO_SETTLE_MODES)[number];
