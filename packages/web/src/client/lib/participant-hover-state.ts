/**
 * Pure state transitions for the participant hover/selection bridge.
 *
 * Extracted from `lib/participant-hover-store.ts`: setting identical hover,
 * clearing a different id, and selecting the already-selected participant are
 * no-ops that must not notify listeners.
 */
export type ParticipantHoverSource = 'sidebar' | 'stage' | 'story';

export interface ParticipantHoverState {
  readonly id: string;
  readonly source: ParticipantHoverSource;
}

export interface HoverTransition {
  readonly next: ParticipantHoverState | null;
  readonly changed: boolean;
}

export function hoverAfterSet(
  current: ParticipantHoverState | null,
  id: string,
  source: ParticipantHoverSource,
): HoverTransition {
  if (current?.id === id && current.source === source) return { next: current, changed: false };
  return { next: { id, source }, changed: true };
}

export function hoverAfterClear(current: ParticipantHoverState | null, id?: string): HoverTransition {
  if (current === null) return { next: null, changed: false };
  if (id !== undefined && current.id !== id) return { next: current, changed: false };
  return { next: null, changed: true };
}

export interface SelectionTransition {
  readonly next: string | null;
  readonly changed: boolean;
}

export function selectionAfterSet(current: string | null, id: string | null): SelectionTransition {
  const next = id === null || id === '' ? null : id;
  if (current === next) return { next: current, changed: false };
  return { next, changed: true };
}
