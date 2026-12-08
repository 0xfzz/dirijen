import type { Workspace } from '@dirijen/web-sdk';

export interface WorkspaceTone {
  index: number;
  accent: string;
  bg: string;
  border: string;
  active: string;
}

const WORKSPACE_TONE_COUNT = 6;

function hashWorkspaceId(id: string): number {
  let hash = 2166136261;
  for (let i = 0; i < id.length; i += 1) {
    hash ^= id.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

export function workspaceToneByIndex(index: number): WorkspaceTone {
  const slot = ((index % WORKSPACE_TONE_COUNT) + WORKSPACE_TONE_COUNT) % WORKSPACE_TONE_COUNT;
  return {
    index: slot,
    accent: `var(--ws-${slot}-accent)`,
    bg: `var(--ws-${slot}-bg)`,
    border: `var(--ws-${slot}-border)`,
    active: `var(--ws-${slot}-active)`,
  };
}

/**
 * Assign a stable, harmonious surface tint to every workspace in the list,
 * shifting collisions onto the next free tone so adjacent workspaces stay
 * visually distinct.
 */
export function assignWorkspaceTones(workspaces: readonly Workspace[]): Map<string, WorkspaceTone> {
  const result = new Map<string, WorkspaceTone>();
  const used = new Set<number>();

  for (const ws of workspaces) {
    let slot = hashWorkspaceId(ws.id) % WORKSPACE_TONE_COUNT;
    if (used.size < WORKSPACE_TONE_COUNT) {
      while (used.has(slot)) {
        slot = (slot + 1) % WORKSPACE_TONE_COUNT;
      }
      used.add(slot);
    }
    result.set(ws.id, workspaceToneByIndex(slot));
  }

  return result;
}
