/**
 * Headless per-runtime plugin UI error handling. React error boundaries,
 * recovery cards, and display rendering read the owning runtime via context;
 * legacy `setPluginUiHandlers` delegates to the installed default runtime.
 */

export type DisablePluginHandler = (pluginId: string) => Promise<void> | void;
export type PluginUiErrorHandler = (event: { readonly pluginId?: string; readonly error: Error }) => void;

export interface PluginUiHandlers {
  readonly onDisablePlugin?: DisablePluginHandler | null;
  readonly onPluginError?: PluginUiErrorHandler | null;
}

export interface PluginUiErrorRuntime {
  setHandlers(handlers: PluginUiHandlers): void;
  report(event: { readonly pluginId?: string; readonly error: Error }): void;
  getDisableHandler(): DisablePluginHandler | null;
  getErrorHandler(): PluginUiErrorHandler | null;
  dispose(): void;
}

export function createPluginUiErrorRuntime(initial: PluginUiHandlers = {}): PluginUiErrorRuntime {
  let disableHandler: DisablePluginHandler | null = initial.onDisablePlugin ?? null;
  let errorHandler: PluginUiErrorHandler | null = initial.onPluginError ?? null;
  return {
    setHandlers(handlers) {
      if (handlers.onDisablePlugin !== undefined) disableHandler = handlers.onDisablePlugin;
      if (handlers.onPluginError !== undefined) errorHandler = handlers.onPluginError;
    },
    report(event) {
      errorHandler?.(event);
    },
    getDisableHandler: () => disableHandler,
    getErrorHandler: () => errorHandler,
    dispose() {
      disableHandler = null;
      errorHandler = null;
    },
  };
}
