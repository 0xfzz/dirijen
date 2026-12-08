export const PLUGIN_ID = 'pickaxe-hammer';

export const PICKAXE_ASSET_URL = `/api/plugins/${PLUGIN_ID}/assets/enchanted-diamond-pickaxe.gif`;

/**
 * Maximum fracture stage out of 10 conceptual break levels.
 * Capped at 9 so the screen always creeps right up to breaking without shattering.
 */
export const MAX_CRACK_STAGE = 9;

export const DEFAULT_SWING_INTERVAL_MS = 650;
export const DEFAULT_PICKAXE_SIZE_PX = 192;

export interface TranscriptSlotContext {
  readonly session?: {
    readonly id: string;
    readonly state?: string;
    readonly title?: string;
  };
  readonly busy?: boolean;
}

export interface PickaxeHammerSettings {
  readonly enabled: boolean;
  readonly swingIntervalMs: number;
  readonly pickaxeSizePx: number;
}

export const DEFAULT_PICKAXE_SETTINGS: PickaxeHammerSettings = {
  enabled: true,
  swingIntervalMs: DEFAULT_SWING_INTERVAL_MS,
  pickaxeSizePx: DEFAULT_PICKAXE_SIZE_PX,
};

const RUNNING_STATES = new Set(['working', 'starting']);

export function readTranscriptSlotContext(raw: unknown): TranscriptSlotContext {
  return typeof raw === 'object' && raw !== null ? (raw as TranscriptSlotContext) : {};
}

export function isSessionRunningContext(raw: unknown): boolean {
  const ctx = readTranscriptSlotContext(raw);
  if (!ctx.session?.id) return false;
  if (typeof ctx.busy === 'boolean') return ctx.busy;
  return typeof ctx.session.state === 'string' && RUNNING_STATES.has(ctx.session.state);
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

export function resolvePickaxeSettings(raw: unknown): PickaxeHammerSettings {
  if (typeof raw !== 'object' || raw === null) return DEFAULT_PICKAXE_SETTINGS;
  const record = raw as Record<string, unknown>;
  return {
    enabled: typeof record.enabled === 'boolean' ? record.enabled : DEFAULT_PICKAXE_SETTINGS.enabled,
    swingIntervalMs: clampNumber(record.swingIntervalMs, 350, 1500, DEFAULT_PICKAXE_SETTINGS.swingIntervalMs),
    pickaxeSizePx: clampNumber(record.pickaxeSizePx, 96, 320, DEFAULT_PICKAXE_SETTINGS.pickaxeSizePx),
  };
}
