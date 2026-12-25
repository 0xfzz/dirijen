import type {
  ComposerDraft,
  ComposerInterceptorRegistration,
  ComposerPromptDispatch,
} from './composer-intercept-core.ts';
import { createLegacyExtensionPoint } from './legacy-point.ts';
import { getDefaultClientRuntime } from './legacy-runtime.ts';

export * from './composer-intercept-core.ts';

export const composerInterceptorExtensionPoint = createLegacyExtensionPoint(
  () => getDefaultClientRuntime().extensions.points.composerInterceptor,
);

export function registerComposerInterceptor(registration: ComposerInterceptorRegistration): () => void {
  return getDefaultClientRuntime().composer.registerInterceptor(registration);
}

export function getComposerInterceptors(): readonly ComposerInterceptorRegistration[] {
  return getDefaultClientRuntime().composer.getInterceptors();
}

export async function runComposerInterceptors(
  initial: ComposerDraft,
  submit: (draft: ComposerDraft) => Promise<void>,
): Promise<boolean> {
  return getDefaultClientRuntime().composer.runInterceptors(initial, submit);
}

export function subscribeComposerPromptDispatch(
  listener: (request: ComposerPromptDispatch) => void,
): () => void {
  return getDefaultClientRuntime().composer.subscribePromptDispatch(listener);
}

export function dispatchComposerPrompt(request: ComposerPromptDispatch): boolean {
  return getDefaultClientRuntime().composer.dispatchPrompt(request);
}
