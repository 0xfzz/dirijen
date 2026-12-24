/**
 * DIRECT contract guard for the host SDK module resolver in
 * `packages/web/src/server/plugins/sdk-resolver.ts`.
 *
 * `registerHostSdkModuleResolver` installs an idempotent Bun runtime resolver
 * that points `@dirijen/web-sdk` imports from plugin server bundles at the
 * host's own SDK instance before any plugin entry is imported. TLA-ts runs in a
 * Node realm where `Bun` is absent, so the only reachable path is the guarded
 * no-op: the call returns undefined, throws nothing, leaves `globalThis`
 * untouched, and the module-level `registered` flag makes later calls no-ops.
 *
 * State: `calls` 0..1 (the action registers at most once).
 * Bounds: one registration action.
 * Properties: outside Bun the call is a no-throw no-op that leaves `globalThis`
 * untouched; the action runs at most once (idempotence guard); the return value
 * is undefined.
 * Exclusions: the Bun plugin callback and `import.meta.resolve` specifier
 * mapping (only reachable inside a Bun runtime).
 * @covers packages/web/src/server/plugins/sdk-resolver.ts
 */
import { registerHostSdkModuleResolver } from '../src/server/plugins/sdk-resolver.ts';

const globalKeysBefore = new Set(Object.keys(globalThis));

let calls: 0 | 1 = 0;
let returned: undefined;
let threw = false;

export const registerOnce = () => {
  if (calls !== 0) return;
  try {
    returned = registerHostSdkModuleResolver() as undefined;
  } catch {
    threw = true;
  }
  calls = 1;
};

export const resolverIsSafeNoOpOutsideBun = () =>
  typeof (globalThis as { Bun?: unknown }).Bun === 'undefined' &&
  !threw &&
  returned === undefined &&
  Object.keys(globalThis).every((key) => globalKeysBefore.has(key));

export const resolverRunsAtMostOnce = () => calls <= 1;
