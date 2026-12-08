/**
 * Composer submit interception registry (PRD §4.2).
 *
 * A plugin can rewrite, enrich, validate, or cancel a prompt before it is sent
 * by registering an interceptor. Interceptors chain like the server hook
 * pipeline: higher `priority` runs first (outermost) and may call `next()` to
 * hand control down; returning without calling `next()` cancels the submit.
 */

import { createExtensionPoint } from '../../shared/extension-registry.ts';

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

export const composerInterceptorExtensionPoint = createExtensionPoint<ComposerInterceptorRegistration>({
  id: 'composer.interceptor',
  capability: ['composer:providers', 'ui:contribute'],
  dedupeById: true,
  sort: (a, b) => b.priority - a.priority || a.id.localeCompare(b.id),
});

export function registerComposerInterceptor(registration: ComposerInterceptorRegistration): () => void {
  return composerInterceptorExtensionPoint.contribute({
    id: registration.id,
    pluginId: registration.pluginId,
    priority: registration.priority,
    spec: registration,
  });
}

export function getComposerInterceptors(): readonly ComposerInterceptorRegistration[] {
  return composerInterceptorExtensionPoint.resolved().map((entry) => entry.spec);
}

export async function runComposerInterceptors(
  initial: ComposerDraft,
  submit: (draft: ComposerDraft) => Promise<void>,
): Promise<boolean> {
  const list = getComposerInterceptors();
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
}

export type ComposerPromptMode = 'replace' | 'append' | 'send';

export interface ComposerPromptDispatch {
  readonly text: string;
  readonly mode: ComposerPromptMode;
  readonly onBusy?: 'queue' | 'steer';
}

type ComposerPromptListener = (request: ComposerPromptDispatch) => void;
const promptDispatchListeners = new Set<ComposerPromptListener>();

export function subscribeComposerPromptDispatch(listener: ComposerPromptListener): () => void {
  promptDispatchListeners.add(listener);
  return () => {
    promptDispatchListeners.delete(listener);
  };
}

export function dispatchComposerPrompt(request: ComposerPromptDispatch): boolean {
  if (request.text.trim() === '' || promptDispatchListeners.size === 0) return false;
  for (const listener of promptDispatchListeners) {
    listener(request);
  }
  return true;
}
