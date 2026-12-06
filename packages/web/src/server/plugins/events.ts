export interface PluginStreamEvent {
  readonly type: string;
  readonly pluginId: string;
  readonly data: unknown;
  readonly sessionId?: string | null;
  readonly at: number;
}

export interface PluginSettingsUpdatedEvent {
  readonly type: 'plugin.settingsUpdated';
  readonly pluginId: string;
  readonly settings: unknown;
  readonly at: number;
}

const listeners = new Set<(event: PluginStreamEvent) => void>();

export function subscribePluginEvents(listener: (event: PluginStreamEvent) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function publishPluginEvent(
  pluginId: string,
  type: string,
  data: unknown,
  options?: { readonly sessionId?: string | null },
): void {
  const event: PluginStreamEvent = {
    type,
    pluginId,
    data,
    ...(options?.sessionId !== undefined ? { sessionId: options.sessionId } : {}),
    at: Date.now(),
  };
  for (const listener of listeners) {
    try {
      listener(event);
    } catch {
      // A failing subscriber must not block plugin event broadcast.
    }
  }
}

export function publishPluginSettingsUpdated(pluginId: string, settings: unknown): void {
  publishPluginEvent(pluginId, 'plugin.settingsUpdated', settings);
}
