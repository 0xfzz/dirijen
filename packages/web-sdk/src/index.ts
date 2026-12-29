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

export type {
  McpToolNameParts,
  ToolActivity,
  ToolActivityInput,
  ToolCallBlockLike,
  ToolChecklistItem,
  ToolChecklistStatus,
  ToolContent,
  ToolContentInput,
  ToolDiffLike,
  ToolFact,
  ToolFileChange,
  ToolMediaInput,
  ToolMediaRef,
  ToolOperation,
  ToolSubject,
} from '@dirijen/protocol';
export {
  ensureToolActivity,
  errorMessage,
  escapeRegex,
  finalizeToolBlockActivity,
  foldDiffIntoToolBlock,
  formatMcpToolName,
  isMcpToolName,
  isMeaningfulToolValue,
  mergeToolActivity,
  mergeToolCallBlock,
  parseJson,
  parseMcpToolName,
  TOOL_OPERATIONS,
  toError,
} from '@dirijen/protocol';
export * from './adapters/manifest.ts';
export * from './contracts/index.ts';
export * from './display/types.ts';
export * from './plugins/agent-manifest.ts';
export * from './plugins/manifest.ts';
export { grantedCapabilities, isTrustedSource } from './plugins/trust.ts';
export {
  createExtensionPoint,
  createExtensionPointRegistry,
  type ExtensionCapabilityRequirement,
  type ExtensionContributionInput,
  type ExtensionPoint,
  type ExtensionPointCollisionPolicy,
  type ExtensionPointDescriptor,
  type ExtensionPointErrorReporter,
  type ExtensionPointRegistry,
  type ExtensionPointRegistryOptions,
  getExtensionPoint,
  LAYER_RANK,
  listExtensionPoints,
  pluginLayerRank,
  type RegisteredContribution,
} from './shared/extension-registry.ts';
export {
  createEventBus,
  createObservableStore,
  type EventBus,
  type EventBusListener,
  type EventBusOptions,
  type ObservableErrorReporter,
  type ObservableListenerErrorInfo,
  type ObservableStore,
  type ObservableStoreListener,
  type ObservableStoreOptions,
  type Unsubscribe,
} from './shared/observable-store.ts';
export {
  clamp,
  fnv1a32,
  fnv1a32Hex,
  formatIdentifierLabel,
  isRecord,
  sleep,
} from './shared/primitives.ts';
