/**
 * Temporary legacy composition root.
 *
 * During the client-runtime migration, module-level functions and constants in
 * `packages/web-sdk/src/client/plugins/**` delegate to one lazily created default
 * runtime. The web host composition root creates its own runtime explicitly and
 * installs it here once so non-migrated host modules keep observing the same
 * host instance. Tests and SSR callers pass explicit runtimes/providers; a final
 * migration batch removes this allowlisted default.
 */

import { type ClientRuntime, createClientRuntime } from './runtime.ts';

let defaultRuntime: ClientRuntime | null = null;

export function getDefaultClientRuntime(): ClientRuntime {
  if (defaultRuntime === null) {
    defaultRuntime = createClientRuntime();
  }
  return defaultRuntime;
}

/**
 * Install the host's runtime as the legacy default. Intended to be called once
 * from the host composition root (`packages/web/src/client/main.tsx`).
 */
export function installDefaultClientRuntime(runtime: ClientRuntime): void {
  if (defaultRuntime !== null && defaultRuntime !== runtime) {
    defaultRuntime.dispose();
  }
  defaultRuntime = runtime;
}

/** Internal helper for tests/models that need to know whether a default exists. */
export function hasDefaultClientRuntime(): boolean {
  return defaultRuntime !== null;
}
