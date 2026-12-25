/**
 * Headless per-runtime display rendering state: the translator adapter,
 * markdown/code/diff enhancers, node-renderer registry, and error reporting
 * hook. React rendering lives in `display-renderer.tsx` and reads the owning
 * runtime via context.
 */

import {
  createDisplayAdapter,
  createDisplayNodeRendererRegistry,
  type DisplayAdapter,
  isDisplayNodeRendererRegistry,
} from '../../display/registry.ts';
import type {
  DisplayErrorEvent,
  DisplayErrorHandler,
  DisplayNodeRenderer,
  DisplayNodeRendererRegistrationOptions,
  DisplayNodeRendererRegistry,
  DisplayNodeRenderersInitial,
  DisplayRenderEnhancers,
} from '../../display/types.ts';

export type {
  DisplayErrorEvent,
  DisplayErrorHandler,
  DisplayNodeRenderer,
  DisplayNodeRendererEntry,
  DisplayNodeRendererProps,
  DisplayNodeRendererRegisterRequest,
  DisplayNodeRendererRegistration,
  DisplayNodeRendererRegistrationOptions,
  DisplayNodeRendererRegistry,
  DisplayNodeRenderersInitial,
  DisplayNodeRenderersSource,
  DisplayRenderEnhancers,
} from '../../display/types.ts';

export interface DisplayRuntime {
  readonly adapter: DisplayAdapter;
  readonly nodeRenderers: DisplayNodeRendererRegistry;
  setAdapter(adapter: DisplayAdapter): void;
  getEnhancers(): DisplayRenderEnhancers;
  setEnhancers(enhancers: DisplayRenderEnhancers): void;
  getNodeRenderers(): DisplayNodeRendererRegistry;
  registerNodeRenderer(
    type: string,
    renderer: DisplayNodeRenderer,
    options?: DisplayNodeRendererRegistrationOptions,
  ): () => void;
  subscribe(listener: () => void): () => void;
  getSnapshot(): number;
  reportError(event: DisplayErrorEvent): void;
  dispose(): void;
}

export function createDisplayRuntime(
  options: {
    readonly adapter?: DisplayAdapter;
    readonly enhancers?: DisplayRenderEnhancers;
    readonly nodeRenderers?: DisplayNodeRenderersInitial;
    readonly onError?: DisplayErrorHandler;
  } = {},
): DisplayRuntime {
  let enhancers: DisplayRenderEnhancers = { ...(options.enhancers ?? {}) };
  const nodeRenderers: DisplayNodeRendererRegistry =
    options.nodeRenderers !== undefined && isDisplayNodeRendererRegistry(options.nodeRenderers)
      ? options.nodeRenderers
      : createDisplayNodeRendererRegistry(options.nodeRenderers);
  let version = 0;
  const listeners = new Set<() => void>();

  const notify = (): void => {
    version += 1;
    for (const listener of listeners) listener();
  };

  const reportError = (event: DisplayErrorEvent): void => {
    options.onError?.(event);
  };

  const bindAdapter = (next: DisplayAdapter): (() => void) => {
    if (typeof next.addErrorListener !== 'function') {
      return () => {};
    }
    return next.addErrorListener(reportError);
  };

  let adapter = options.adapter ?? createDisplayAdapter();
  let detachAdapter = bindAdapter(adapter);
  const unsubscribeNodeRenderers = nodeRenderers.subscribe(() => {
    notify();
  });

  return {
    get adapter() {
      return adapter;
    },
    nodeRenderers,
    setAdapter(next) {
      detachAdapter();
      adapter = next;
      detachAdapter = bindAdapter(adapter);
      notify();
    },
    getEnhancers: () => enhancers,
    setEnhancers(next) {
      enhancers = { ...enhancers, ...next };
      notify();
    },
    getNodeRenderers: () => nodeRenderers,
    registerNodeRenderer(type, renderer, registrationOptions) {
      return nodeRenderers.register(type, renderer, registrationOptions);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => version,
    reportError,
    dispose() {
      detachAdapter();
      detachAdapter = () => {};
      unsubscribeNodeRenderers();
      enhancers = {};
      listeners.clear();
      version += 1;
    },
  };
}
