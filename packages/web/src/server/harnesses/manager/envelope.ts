/**
 * Pure harness-manager settings validation and toggle response envelope.
 *
 * Kept free of discovery/loader/platform imports so formal models can import
 * manager submodules directly.
 */

import type { AdapterToggleResponse, DirijenAdapterManifest, ManagedAdapterSnapshot } from '@dirijen/web-sdk';
import { HttpError, validatePluginSettings } from '@dirijen/web-sdk/server';

export function validateHarnessSettings(
  manifest: DirijenAdapterManifest | null,
  raw: Record<string, unknown> | undefined,
): Record<string, unknown> {
  const schema = manifest?.settingsSchema ?? null;
  const validated = validatePluginSettings(schema ?? undefined, raw ?? {});
  if (!validated.ok) throw new HttpError(400, 'INVALID_BODY', validated.problems.join('; '));
  return validated.value;
}

export type HarnessToggleAfterPayload = {
  readonly adapter: ManagedAdapterSnapshot;
  readonly restartRequired: false;
};

/** Shared hooked-operation result/after-payload envelope for harness toggles. */
export function toggleResult(snapshot: ManagedAdapterSnapshot): {
  readonly result: ManagedAdapterSnapshot;
  readonly afterPayload: HarnessToggleAfterPayload;
} {
  return { result: snapshot, afterPayload: { adapter: snapshot, restartRequired: false } };
}

/** Collapse a post-hook toggle payload into the HTTP response shape. */
export function adapterToggleResponse(after: {
  readonly adapter: ManagedAdapterSnapshot;
  readonly restartRequired: boolean;
}): AdapterToggleResponse {
  return { adapter: after.adapter, restartRequired: after.restartRequired };
}
