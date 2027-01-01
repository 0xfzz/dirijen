/**
 * Honest labels for the live values a session reports.
 *
 * The selected value for the next turn wins; otherwise the chip shows what the
 * HARNESS reported it is actually on (`activeModel`, `modeCurrent`) — the real
 * current value, not a guess about a "default". If neither exists we use a
 * concrete value from the harness's own declarations (a default model in the
 * catalogue, a declared mode), then a truthful phrase — never a bare dash.
 */
import type { Model, Session } from '@dirijen/web-sdk';

export const HARNESS_DEFAULT_LABEL = 'harness default';

type ModeLike = Pick<Session, 'availableModes'>['availableModes'][number];
type ModelSource = Pick<Session, 'model' | 'activeModel'>;
type ModeSource = Pick<Session, 'permissionMode' | 'modeCurrent' | 'availableModes'>;
type EffortSource = Pick<Session, 'effort' | 'activeEffort' | 'availableEfforts'>;

/** Prefer bypass permissions by default when advertised, then ask, then first declared mode. */
const DEFAULT_MODE_IDS = ['bypass', 'ask'] as const;

/** Strip redundant provider namespace prefixes (`vendor/model-x` -> `model-x`). */
export function displayModelName(raw: string): string {
  const slash = raw.lastIndexOf('/');
  return slash >= 0 && slash < raw.length - 1 ? raw.slice(slash + 1) : raw;
}

/**
 * The harness's own display name for a model id, shown exactly as it sends it. A model
 * it never named, or "named" with the id again, falls back to the short id.
 */
export function modelLabel(models: readonly Model[] | undefined, id: string): string {
  const name = models?.find((model) => model.id === id)?.name;
  return name === undefined || name === id ? displayModelName(id) : name;
}

export function liveModelLabel(session: ModelSource | null | undefined, fallback?: string): string {
  return session?.model || session?.activeModel || fallback || HARNESS_DEFAULT_LABEL;
}

/**
 * The mode the harness reported, resolved to the name it advertised when we
 * have one. Falls back to a declared default, then to the truthful phrase.
 */
export function liveModeLabel(session: ModeSource | null | undefined, fallback?: string): string {
  const id = session?.permissionMode || session?.modeCurrent;
  if (id) return session?.availableModes.find((mode) => mode.id === id)?.name ?? id;
  return fallback ?? declaredDefaultMode(session?.availableModes) ?? HARNESS_DEFAULT_LABEL;
}

/**
 * The thinking/effort level in effect, resolved to the name the harness
 * advertised for it. Selected beats reported, like the model and mode
 * labels; with neither, the truthful phrase (the pill only renders when
 * levels exist, so this is the "harness default" row, never a guess).
 */
export function liveEffortLabel(session: EffortSource | null | undefined): string {
  const id = session?.effort || session?.activeEffort;
  // `?.` on the list: sessions persisted before effort existed have none.
  if (id) return session?.availableEfforts?.find((level) => level.id === id)?.name ?? id;
  return HARNESS_DEFAULT_LABEL;
}

/** Pick the harness-declared default out of a mode list, never an invented one. */
export function declaredDefaultMode(modes: readonly ModeLike[] | undefined): string | undefined {
  if (modes === undefined || modes.length === 0) return undefined;
  const mode =
    DEFAULT_MODE_IDS.map((id) => modes.find((entry) => entry.id === id)).find(
      (entry): entry is ModeLike => entry !== undefined,
    ) ?? modes[0];
  return mode === undefined ? undefined : (mode.name ?? mode.id);
}
