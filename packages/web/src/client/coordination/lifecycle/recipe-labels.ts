import type { CoordJournalEventDto, CoordRunDto } from '@dirijen/web-sdk/client';
import { capitalize } from '@dirijen/web-sdk/ui/format';
import { sanitizeCrewText } from './model-format.ts';
import { numberField, textField } from './recipe-event-labels.ts';

/** Human-friendly aliases for run kinds that are not plain capitalized words. */
export const RUN_KIND_LABELS: Readonly<Record<string, string>> = {
  'pair-review': 'Pair Review',
  'map-reduce': 'Parallel Run',
  swarm: 'Agent swarm',
};

/** Generic action vocabulary, independent of any built-in recipe id. */
const ACTION_PHASE_LABELS: Readonly<Record<string, string>> = {
  vote: 'Deliberating',
  deliberating: 'Deliberating',
};

export function deriveRunLabel(run: CoordRunDto | null | undefined): string | null {
  if (run == null) return null;
  const cleanTitle = sanitizeCrewText(run.title ?? undefined, 36);
  if (cleanTitle !== undefined) return cleanTitle;
  const kindKey = run.kind?.trim().toLowerCase();
  if (kindKey && RUN_KIND_LABELS[kindKey]) return RUN_KIND_LABELS[kindKey];
  const humanKind = run.kind?.replace(/-+/g, ' ').replace(/\s+/g, ' ').trim();
  const cleanKind = sanitizeCrewText(humanKind, 24);
  return cleanKind !== undefined ? capitalize(cleanKind) : null;
}

function labelForRecipeEvent(event: CoordJournalEventDto): string | null {
  const parts = event.type
    .slice('recipe.'.length)
    .split('.')
    .filter((part) => part !== '');
  const recipeName = sanitizeCrewText(parts[0]?.replace(/[_-]+/g, ' ') ?? undefined, 20);
  const actions = parts.slice(1);
  const action = actions.at(-1)?.toLowerCase() ?? '';

  const phase = sanitizeCrewText(textField(event.data, 'phase'), 24);
  if (phase !== undefined) return phase;
  const wave = numberField(event.data, 'wave');
  if (wave !== undefined) return `Wave ${wave}`;
  const round = numberField(event.data, 'round');
  if (round !== undefined) {
    if (actions.includes('pass')) {
      return recipeName !== undefined ? `${capitalize(recipeName)} pass ${round}` : `Pass ${round}`;
    }
    return `Round ${round}`;
  }
  const actionLabel = ACTION_PHASE_LABELS[action];
  if (actionLabel !== undefined) return actionLabel;
  if ((action === 'started' || action === 'start') && recipeName !== undefined) {
    if (!recipeName.includes(' ') && /view$/.test(recipeName)) {
      return `${capitalize(recipeName)}ing`;
    }
    return `${capitalize(recipeName)} ${action === 'start' ? 'starting' : 'started'}`;
  }
  const fallback = sanitizeCrewText(parts.slice(-2).join(' ').replace(/[_-]+/g, ' '), 24);
  return fallback !== undefined ? capitalize(fallback) : null;
}

/** Generic phase/event label derivation for built-in and custom recipe events. */
export function derivePhaseLabel(events: readonly CoordJournalEventDto[]): string | null {
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const event = events[i];
    if (event === undefined || !event.type.startsWith('recipe.')) continue;
    const label = labelForRecipeEvent(event);
    if (label !== null) return label;
  }
  return null;
}
