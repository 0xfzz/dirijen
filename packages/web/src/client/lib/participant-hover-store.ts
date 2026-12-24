/**
 * Shared hover bridge between the Agents sidebar roster and the living crew
 * stage. Whichever surface is hovered publishes its participant id; the other
 * surface reacts (highlight/wave) without prop drilling across the shell.
 */

import { useSyncExternalStore } from 'react';
import {
  hoverAfterClear,
  hoverAfterSet,
  type ParticipantHoverSource,
  type ParticipantHoverState,
  selectionAfterSet,
} from './participant-hover-state.ts';

export type { ParticipantHoverSource, ParticipantHoverState } from './participant-hover-state.ts';

let current: ParticipantHoverState | null = null;
let selectedParticipantId: string | null = null;
const listeners = new Set<() => void>();
const selectionListeners = new Set<() => void>();

function notify(): void {
  for (const listener of [...listeners]) listener();
}

export function getParticipantHover(): ParticipantHoverState | null {
  return current;
}

export function setParticipantHover(id: string, source: ParticipantHoverSource): void {
  const next = hoverAfterSet(current, id, source);
  if (!next.changed) return;
  current = next.next;
  notify();
}

export function clearParticipantHover(id?: string): void {
  const next = hoverAfterClear(current, id);
  if (!next.changed) return;
  current = next.next;
  notify();
}

export function subscribeParticipantHover(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useParticipantHover(): ParticipantHoverState | null {
  return useSyncExternalStore(subscribeParticipantHover, getParticipantHover, () => null);
}

function notifySelection(): void {
  for (const listener of [...selectionListeners]) listener();
}

export function getParticipantSelection(): string | null {
  return selectedParticipantId;
}

/** Persistent sidebar selection bridge so stage/dock creatures stay highlighted. */
export function setParticipantSelection(id: string | null): void {
  const next = selectionAfterSet(selectedParticipantId, id);
  if (!next.changed) return;
  selectedParticipantId = next.next;
  notifySelection();
}

export function clearParticipantSelection(): void {
  setParticipantSelection(null);
}

export function subscribeParticipantSelection(listener: () => void): () => void {
  selectionListeners.add(listener);
  return () => {
    selectionListeners.delete(listener);
  };
}

export function useParticipantSelection(): string | null {
  return useSyncExternalStore(subscribeParticipantSelection, getParticipantSelection, () => null);
}
