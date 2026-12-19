/**
 * Shared hover bridge between the Agents sidebar roster and the living crew
 * stage. Whichever surface is hovered publishes its participant id; the other
 * surface reacts (highlight/wave) without prop drilling across the shell.
 */

import { useSyncExternalStore } from 'react';

export type ParticipantHoverSource = 'sidebar' | 'stage' | 'story';

export interface ParticipantHoverState {
  readonly id: string;
  readonly source: ParticipantHoverSource;
}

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
  if (current?.id === id && current.source === source) return;
  current = { id, source };
  notify();
}

export function clearParticipantHover(id?: string): void {
  if (current === null) return;
  if (id !== undefined && current.id !== id) return;
  current = null;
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
  const next = id === null || id === '' ? null : id;
  if (selectedParticipantId === next) return;
  selectedParticipantId = next;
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
