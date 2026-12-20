/**
 * `@dirijen/web-sdk` — the shared contract surface.
 *
 * Both `@dirijen/web` (the microkernel) and every independent plugin depend on
 * this package and never on each other's internals (dependency inversion). It
 * re-exports the wire contracts, plugin manifest/lifecycle vocabulary, and the
 * Unified Display IR.
 *
 * Subpaths:
 *   `@dirijen/web-sdk`          — contracts + plugin + display types (isomorphic)
 *   `@dirijen/web-sdk/display`  — the Unified Display IR + adapter registry
 *   `@dirijen/web-sdk/ui`       — the Dirijen design system (React components and tokens)
 *   `@dirijen/web-sdk/client`   — browser runtime hooks and wire ports
 *   `@dirijen/web-sdk/server`   — Bun/Hono plugin server context
 */

export { errorMessage, toError } from '@dirijen/protocol';
export * from './adapters/manifest.ts';
export * from './contracts/index.ts';
export * from './display/types.ts';
export * from './plugins/manifest.ts';
export { grantedCapabilities, isTrustedSource } from './plugins/trust.ts';
export {
  createExtensionPoint,
  type ExtensionCapabilityRequirement,
  type ExtensionContributionInput,
  type ExtensionPoint,
  type ExtensionPointDescriptor,
  type ExtensionPointErrorReporter,
  getExtensionPoint,
  listExtensionPoints,
  type RegisteredContribution,
} from './shared/extension-registry.ts';
export { clamp, formatIdentifierLabel, isRecord, sleep } from './shared/primitives.ts';
