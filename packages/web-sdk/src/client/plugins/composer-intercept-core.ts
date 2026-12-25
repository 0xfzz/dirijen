/**
 * Composer submit interception registry (PRD §4.2).
 *
 * A plugin can rewrite, enrich, validate, or cancel a prompt before it is sent
 * by registering an interceptor. Interceptors chain like the server hook
 * pipeline: higher `priority` runs first (outermost) and may call `next()` to
 * hand control down; returning without calling `next()` cancels the submit.
 * Each client runtime owns its interceptor point and prompt-dispatch listeners.
 */

import type { ExtensionPoint, ExtensionPointRegistry } from '../../shared/extension-registry.ts';
import { createEventBus } from '../../shared/observable-store.ts';

export interface ComposerDraft {
  readonly text: string;
  readonly references?: readonly unknown[];
  readonly attachments?: readonly unknown[];
  readonly [key: string]: unknown;
}

export type ComposerSubmitInterceptor = (
  draft: ComposerDraft,
  next: (nextDraft?: ComposerDraft) => Promise<ComposerDraft | undefined>,
) => Promise<ComposerDraft | undefined> | ComposerDraft | undefined;

export interface ComposerInterceptorRegistration {
  readonly id: string;
  readonly priority: number;
  readonly pluginId: string;
  readonly handler: ComposerSubmitInterceptor;
}

export type ComposerPromptMode = 'replace' | 'append' | 'send';

export interface ComposerPromptDispatch {
  readonly text: string;
  readonly mode: ComposerPromptMode;
  readonly onBusy?: 'queue' | 'steer';
}

type ComposerPromptListener = (request: ComposerPromptDispatch) => void;

export interface ComposerInterceptRuntime {
  readonly point: ExtensionPoint<ComposerInterceptorRegistration>;
  register(registration: ComposerInterceptorRegistration): () => void;
  list(): readonly ComposerInterceptorRegistration[];
  run(initial: ComposerDraft, submit: (draft: ComposerDraft) => Promise<void>): Promise<boolean>;
  subscribePromptDispatch(listener: ComposerPromptListener): () => void;
  dispatchPrompt(request: ComposerPromptDispatch): boolean;
  dispose(): void;
}

export function createComposerInterceptorExtensionPoint(
  registry: ExtensionPointRegistry,
): ExtensionPoint<ComposerInterceptorRegistration> {
  return registry.create<ComposerInterceptorRegistration>({
    id: 'composer.interceptor',
    capability: ['composer:providers', 'ui:contribute'],
    dedupeById: true,
    sort: (a, b) => b.priority - a.priority || a.id.localeCompare(b.id),
  });
}

export function createComposerInterceptRuntime(
  point: ExtensionPoint<ComposerInterceptorRegistration>,
): ComposerInterceptRuntime {
  let promptDispatchBus = createEventBus<ComposerPromptDispatch>({ dedupe: true });

  const runtime: ComposerInterceptRuntime = {
    point,
    register(registration) {
      return point.contribute({
        id: registration.id,
        pluginId: registration.pluginId,
        priority: registration.priority,
        spec: registration,
      });
    },
    list() {
      return point.resolved().map((entry) => entry.spec);
    },
    async run(initial, submit) {
      const list = runtime.list();
      let cancelled = false;

      const dispatch = async (index: number, current: ComposerDraft): Promise<ComposerDraft | undefined> => {
        const entry = list[index];
        if (!entry) {
          await submit(current);
          return current;
        }
        // `next()` is call-once: an interceptor that calls it twice (or in a loop)
        // must not re-enter the chain, which would run `submit` once per call and
        // post the same prompt to the harness repeatedly. Subsequent calls ignore
        // their argument and resolve with the first forwarded result.
        let forwardedResult: Promise<ComposerDraft | undefined> | undefined;
        const next = (nextDraft?: ComposerDraft): Promise<ComposerDraft | undefined> => {
          forwardedResult ??= dispatch(index + 1, nextDraft === undefined ? current : nextDraft);
          return forwardedResult;
        };
        const result = await entry.handler(current, next);
        if (result === undefined) {
          if (forwardedResult === undefined) {
            cancelled = true;
            return undefined;
          }
          return forwardedResult;
        }
        return result;
      };

      await dispatch(0, initial);
      return !cancelled;
    },
    subscribePromptDispatch(listener) {
      return promptDispatchBus.subscribe(listener);
    },
    dispatchPrompt(request) {
      if (request.text.trim() === '' || promptDispatchBus.listenerCount() === 0) return false;
      promptDispatchBus.publish(request);
      return true;
    },
    dispose() {
      promptDispatchBus.dispose();
      promptDispatchBus = createEventBus<ComposerPromptDispatch>({ dedupe: true });
    },
  };
  return runtime;
}
