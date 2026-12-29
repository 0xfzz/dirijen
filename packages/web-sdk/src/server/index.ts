/**
 * `@dirijen/web-sdk/server` — everything a plugin needs on Bun/Hono.
 *
 * The host (`@dirijen/web`) injects a `PluginServerContext` built from these
 * contracts, and every plugin-facing server primitive is re-exported here so a
 * plugin never imports the kernel's internals (dependency inversion). The kernel
 * re-exports the same helpers from its own modules, so there is exactly one
 * implementation of each.
 */

export type {
  SqlDatabase,
  SqlDriver,
  SqlOpenOptions,
  SqlRunResult,
  SqlStatement,
} from '@dirijen/platform';
// Valibot is a declared dependency of this package, re-exported as `v` for
// plugins that validate their own settings (PRD §5.2).
export * as v from 'valibot';
export type {
  PromptReferenceContextGroupSpec,
  PromptReferenceFormatContext,
  PromptReferenceKindRegistrationOptions,
  PromptReferenceKindSpec,
} from '../contracts/prompt-reference-kinds.ts';
export {
  formatPromptReferencesContext,
  getPromptReferenceKind,
  listPromptReferenceKinds,
  parsePromptReferenceWire,
  promptReferenceKindLabel,
  registerPromptReferenceKind,
} from '../contracts/prompt-reference-kinds.ts';
export type {
  LifecycleManagerOptions,
  PluginLifecycleStore,
  PluginServerModule,
  PluginServerModuleLoader,
  PluginSnapshot,
  PluginStateRecord,
} from '../plugins/lifecycle.ts';
export { assertPluginCapability, canTransition, PluginLifecycleManager } from '../plugins/lifecycle.ts';
export {
  activationExclusion,
  assertActivatable,
  assertPluginActivatable,
  isPluginRunning,
  isRunning,
} from '../plugins/lifecycle-types.ts';
export {
  ADAPTER_MANIFEST_FILE,
  ADAPTER_MANIFEST_PACKAGE_KEY,
  ADAPTER_MANIFEST_PACKAGE_KEYS,
  type AdapterManifestReadResult,
  type ManifestDiagnostic,
  type ManifestDiagnosticKind,
  type PackageJsonReadResult,
  PLUGIN_MANIFEST_FILE,
  PLUGIN_MANIFEST_PACKAGE_KEY,
  type PluginManifestReadResult,
  readAdapterManifestResult,
  readPackageJsonResult,
  readPluginManifestResult,
} from '../plugins/manifest-reader.ts';
export {
  PLUGIN_API_PREFIX,
  PLUGIN_DIST_DIR,
  pluginApiBase,
  pluginAssetUrl,
  pluginDistAssetPath,
  pluginDistAssetPathFromUrl,
} from '../plugins/plugin-paths.ts';
export {
  isProtectedApiPath,
  isProtectedPath,
  PROTECTED_API_PREFIXES,
} from '../plugins/protected-routes.ts';
export type {
  PluginResolution,
  ResolvedPlugin,
  ResolvedPluginStatus,
  ResolveOptions,
} from '../plugins/resolver.ts';
// Resolution + lifecycle are server-side concerns: expose them here (they are
// not part of the isomorphic root surface, which stays free of server/Hono types).
export { resolvePluginOrder } from '../plugins/resolver.ts';
export { grantedCapabilities, isTrustedSource } from '../plugins/trust.ts';
export type {
  AgentSessionContext,
  AgentSessionContributor,
  AgentSessionMcpServer,
  PluginAgentSessionAccess,
} from './agent-session.ts';
export {
  AGENT_SESSION_MAX_ENV_VALUE_CHARS,
  AGENT_SESSION_MAX_ENV_VARS,
  AGENT_SESSION_MAX_MCP_SERVERS,
  AGENT_SESSION_RESERVED_ENV_PREFIX,
} from './agent-session.ts';
export type {
  AgentToolDescriptor,
  AgentToolGuide,
  AgentToolGuideMetadata,
  AgentToolHandler,
  AgentToolHandlerContext,
  AgentToolJsonSchema,
  AgentToolJsonType,
  AgentToolPluginSnapshot,
  AgentToolRegistry,
  AgentToolSchemaCheck,
  AgentToolState,
  AgentToolStateBackend,
  AgentToolStateOptions,
  AgentToolStateScope,
  AgentToolStateScopeName,
  AgentToolValidationResult,
  PluginAgentToolSpec,
  PluginAgentToolsAccess,
  RegisteredAgentGuide,
  RegisteredAgentTool,
} from './agent-tools.ts';
export {
  AGENT_TOOL_DEFAULT_TIMEOUT_MS,
  AGENT_TOOL_MAX_GUIDE_BYTES,
  AGENT_TOOL_MAX_QUEUED_PER_PLUGIN,
  AGENT_TOOL_MAX_RESULT_BYTES,
  AGENT_TOOL_MAX_SCHEMA_DEPTH,
  AGENT_TOOL_MAX_SCHEMA_NODES,
  AGENT_TOOL_MAX_TIMEOUT_MS,
  AGENT_TOOL_MAX_VALUE_DEPTH,
  AGENT_TOOL_MAX_VALUE_NODES,
  AGENT_TOOL_NAME_RE,
  AGENT_TOOL_STATE_SCOPES,
  createAgentToolRegistry,
  createAgentToolState,
  validateAgentToolArgs,
  validateAgentToolSchema,
} from './agent-tools.ts';
export type {
  CoordinationRecipeDto,
  PluginAuthService,
  PluginChildProcess,
  PluginClientState,
  PluginClockPort,
  PluginCoordinationDrive,
  PluginCoordinationView,
  PluginDatabase,
  PluginEventsAccess,
  PluginFilesService,
  PluginGitService,
  PluginHarnessAccess,
  PluginHarnessAdapterSpec,
  PluginHarnessProvider,
  PluginHostEnvPort,
  PluginHostFileStat,
  PluginHostFsPort,
  PluginHostPorts,
  PluginHostServices,
  PluginIdGenerator,
  PluginKvDecoder,
  PluginKvSchema,
  PluginKvScope,
  PluginLogBuffer,
  PluginLoopbackListener,
  PluginNetworkPort,
  PluginNetworkSocket,
  PluginProcessPort,
  PluginProcessSpawnOptions,
  PluginPromptReferenceRegistry,
  PluginRecipeDefinition,
  PluginRecipeProvider,
  PluginRecipesAccess,
  PluginRouteMount,
  PluginScheduledTask,
  PluginSchedulerPort,
  PluginScopedDb,
  PluginScopedLogger,
  PluginServerContext,
  PluginTranscriptMarkdown,
  PluginWebSocket,
  PluginWireServices,
} from './context.ts';
export { definePluginServerContext } from './context.ts';
export type * from './hook-specs.ts';
export type {
  HookedOperationResult,
  HookHandler,
  HookRegistrationOptions,
  HookVeto,
  OperationPipelineOptions,
  RunBeforeOptions,
  ServerHookPipeline,
  TypedHookRunner,
} from './hooks.ts';
export {
  createHookVetoError,
  createServerHookPipeline,
  executeHookedOperation,
  HOOK_SPECS,
  HookVetoError,
  isHookVeto,
  runAfter,
  runBefore,
  runNotify,
} from './hooks.ts';
export {
  DEFAULT_MAX_JSON_BYTES,
  HttpError,
  parseJsonBody,
  parseOptionalIntQuery,
  parseQuery,
  readBoundedRequestBytes,
  statusForErrorCode,
  toWireErrorResponse,
  WIRE_INTERNAL_ERROR_MESSAGE,
  type WireErrorBody,
  type WireErrorResponse,
  wireErrorBody,
} from './http.ts';
export type { MountPluginRoutesOptions, PluginAppOptions } from './plugin-app.ts';
export { createPluginApp, guardPluginRoute, mountPluginRoutes } from './plugin-app.ts';
export type { SettingsValidation } from './settings.ts';
export { validatePluginSettings } from './settings.ts';
export { createSseResponse } from './sse.ts';
