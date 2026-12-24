/**
 * Pure PWA service-worker registration and update-reload decisions.
 *
 * Extracted from `pwa/register.ts` so browser availability gating and the
 * controller-change reload policy (adopt first controller, skip while busy or
 * when an editable field holds unsaved text, else reload once) can be modeled.
 */
export interface RegisterGate {
  readonly browser: boolean;
  readonly hasServiceWorker: boolean;
  readonly nodeEnv: string | undefined;
  readonly alreadyRegistered: boolean;
}

export function shouldRegisterServiceWorker(gate: RegisterGate): boolean {
  if (!gate.browser) return false;
  if (!gate.hasServiceWorker) return false;
  if (gate.nodeEnv !== 'production') return false;
  if (gate.alreadyRegistered) return false;
  return true;
}

export type ControllerChangeDecision = 'adopt' | 'skip' | 'reload';

export function controllerChangeDecision(input: {
  readonly controlled: boolean;
  readonly reloading: boolean;
  readonly hasUnsavedInput: boolean;
}): ControllerChangeDecision {
  if (!input.controlled) return 'adopt';
  if (input.reloading || input.hasUnsavedInput) return 'skip';
  return 'reload';
}
