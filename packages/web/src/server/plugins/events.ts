import { createEventBus } from '@dirijen/web-sdk';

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

export interface PluginEventBus {
  subscribe(listener: (event: PluginStreamEvent) => void): () => void;
  publish(
    pluginId: string,
    type: string,
    data: unknown,
    options?: { readonly sessionId?: string | null },
  ): void;
  publishSettingsUpdated(pluginId: string, settings: unknown): void;
}

/** Create an isolated plugin-event bus scoped to one `PluginManager` / `WireServices` instance. */
export function createPluginEventBus(): PluginEventBus {
  const bus = createEventBus<PluginStreamEvent>({ dedupe: true });

  const publish: PluginEventBus['publish'] = (pluginId, type, data, options) => {
    const event: PluginStreamEvent = {
      type,
      pluginId,
      data,
      ...(options?.sessionId !== undefined ? { sessionId: options.sessionId } : {}),
      at: Date.now(),
    };
    bus.publish(event);
  };

  return {
    subscribe(listener) {
      return bus.subscribe(listener);
    },
    publish,
    publishSettingsUpdated(pluginId, settings) {
      publish(pluginId, 'plugin.settingsUpdated', settings);
    },
  };
}
