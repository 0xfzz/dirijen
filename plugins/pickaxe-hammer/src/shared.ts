import {
  isRecord,
  parseSidebarSessionOverlayContext,
  parseTranscriptSlotContext,
  type SidebarSessionOverlayContext,
  type TranscriptSlotContext,
} from '@dirijen/web-sdk';

export const PLUGIN_ID = 'pickaxe-hammer';

/**
 * Maximum fracture stage out of 10 conceptual break levels.
 * Capped at 9 so the screen always creeps right up to breaking without shattering.
 */
export const MAX_CRACK_STAGE = 9;

export const PICKAXE_TARGETS = ['session', 'sidebar'] as const;
export type PickaxeHammerTarget = (typeof PICKAXE_TARGETS)[number];

export interface PickaxeHammerSettings {
  readonly enabled: boolean;
  readonly hammerTarget: PickaxeHammerTarget;
  readonly swingIntervalMs: number;
  readonly pickaxeSizePx: number;
  readonly sidebarPickaxeSizePx: number;
}

/**
 * Single typed settings spec. Defaults/ranges are parity-tested against
 * `dirijen.plugin.json` and consumed by `resolvePickaxeSettings`.
 */
export const PICKAXE_SETTINGS_SPEC = {
  enabled: { type: 'boolean', default: true },
  hammerTarget: { type: 'string', enum: PICKAXE_TARGETS, default: 'session' },
  swingIntervalMs: { type: 'number', default: 650, minimum: 350, maximum: 1500, integer: true },
  pickaxeSizePx: { type: 'number', default: 192, minimum: 96, maximum: 320, integer: true },
  sidebarPickaxeSizePx: { type: 'number', default: 48, minimum: 24, maximum: 96, integer: true },
} as const;

export const DEFAULT_SWING_INTERVAL_MS = PICKAXE_SETTINGS_SPEC.swingIntervalMs.default;
export const DEFAULT_PICKAXE_SIZE_PX = PICKAXE_SETTINGS_SPEC.pickaxeSizePx.default;
export const DEFAULT_SIDEBAR_PICKAXE_SIZE_PX = PICKAXE_SETTINGS_SPEC.sidebarPickaxeSizePx.default;
export const DEFAULT_HAMMER_TARGET: PickaxeHammerTarget = PICKAXE_SETTINGS_SPEC.hammerTarget.default;

export const DEFAULT_PICKAXE_SETTINGS: PickaxeHammerSettings = {
  enabled: PICKAXE_SETTINGS_SPEC.enabled.default,
  hammerTarget: DEFAULT_HAMMER_TARGET,
  swingIntervalMs: DEFAULT_SWING_INTERVAL_MS,
  pickaxeSizePx: DEFAULT_PICKAXE_SIZE_PX,
  sidebarPickaxeSizePx: DEFAULT_SIDEBAR_PICKAXE_SIZE_PX,
};

/** Named swing/mend timing policy (ms and cadence ratios). */
export const PICKAXE_TIMING = {
  mendMs: 520,
  minWindupMs: 120,
  minImpactMs: 85,
  windupRatio: 0.34,
  impactRatio: 0.16,
} as const;

export type { SidebarSessionOverlayContext, TranscriptSlotContext };

/** Decode the host's `transcript.above` payload through the shared typed decoder. */
export function readTranscriptSlotContext(raw: unknown): TranscriptSlotContext {
  return parseTranscriptSlotContext(raw);
}

/** Decode the host's `sidebar.session.overlay` payload through the shared typed decoder. */
export function readSidebarSessionContext(raw: unknown): SidebarSessionOverlayContext {
  return parseSidebarSessionOverlayContext(raw);
}

const RUNNING_STATES = new Set(['working', 'starting']);

export function isRunningSessionState(state: unknown): boolean {
  return typeof state === 'string' && RUNNING_STATES.has(state);
}

export function isSessionRunningContext(raw: unknown): boolean {
  const ctx = readTranscriptSlotContext(raw);
  if (!ctx.session?.id) return false;
  if (typeof ctx.busy === 'boolean') return ctx.busy;
  return isRunningSessionState(ctx.session.state);
}

/**
 * Advance fracture intensity on each pickaxe strike, clamping cleanly at
 * `MAX_CRACK_STAGE` so the screen reaches the brink of breaking without shattering.
 */
export function nextCrackStage(currentStage: number): number {
  if (!Number.isFinite(currentStage) || currentStage < 0) return 1;
  return Math.min(MAX_CRACK_STAGE, Math.trunc(currentStage) + 1);
}

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.round(value)));
}

function isPickaxeHammerTarget(value: unknown): value is PickaxeHammerTarget {
  return typeof value === 'string' && (PICKAXE_TARGETS as readonly string[]).includes(value);
}

export function resolvePickaxeSettings(raw: unknown): PickaxeHammerSettings {
  if (!isRecord(raw)) return DEFAULT_PICKAXE_SETTINGS;
  const spec = PICKAXE_SETTINGS_SPEC;
  return {
    enabled: typeof raw['enabled'] === 'boolean' ? raw['enabled'] : spec.enabled.default,
    hammerTarget: isPickaxeHammerTarget(raw['hammerTarget'])
      ? raw['hammerTarget']
      : spec.hammerTarget.default,
    swingIntervalMs: clampNumber(
      raw['swingIntervalMs'],
      spec.swingIntervalMs.minimum,
      spec.swingIntervalMs.maximum,
      spec.swingIntervalMs.default,
    ),
    pickaxeSizePx: clampNumber(
      raw['pickaxeSizePx'],
      spec.pickaxeSizePx.minimum,
      spec.pickaxeSizePx.maximum,
      spec.pickaxeSizePx.default,
    ),
    sidebarPickaxeSizePx: clampNumber(
      raw['sidebarPickaxeSizePx'],
      spec.sidebarPickaxeSizePx.minimum,
      spec.sidebarPickaxeSizePx.maximum,
      spec.sidebarPickaxeSizePx.default,
    ),
  };
}
