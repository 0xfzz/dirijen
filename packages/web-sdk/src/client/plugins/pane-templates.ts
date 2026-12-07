import type { PaneTemplateId, PaneTemplateSpec } from '../../contracts/api.ts';

export interface PaneTemplateRegistration extends PaneTemplateSpec {
  readonly pluginId?: string;
  readonly order?: number;
}

const templates: PaneTemplateRegistration[] = [];
const listeners = new Set<() => void>();
let snapshotVersion = 0;

function emitChange(): void {
  snapshotVersion += 1;
  for (const listener of listeners) {
    listener();
  }
}

export function subscribePaneTemplates(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getPaneTemplatesSnapshot(): number {
  return snapshotVersion;
}

/** Register a custom pane layout template; returns an unsubscribe callback for cleanup. */
export function registerPaneTemplate(registration: PaneTemplateRegistration): () => void {
  const idx = templates.findIndex((entry) => entry.id === registration.id);
  if (idx >= 0) {
    templates.splice(idx, 1, registration);
  } else {
    templates.push(registration);
  }
  emitChange();
  return () => {
    const current = templates.indexOf(registration);
    if (current >= 0) {
      templates.splice(current, 1);
      emitChange();
    }
  };
}

export function getRegisteredPaneTemplates(): readonly PaneTemplateRegistration[] {
  return [...templates].sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.id.localeCompare(b.id));
}

export function findRegisteredPaneTemplate(id: PaneTemplateId): PaneTemplateRegistration | undefined {
  return templates.find((entry) => entry.id === id);
}
