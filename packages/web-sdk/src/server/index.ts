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
  PluginAuthService,
  PluginClientState,
  PluginCoordinationView,
  PluginDatabase,
  PluginEventsAccess,
  PluginFilesService,
  PluginGitService,
  PluginHarnessAccess,
  PluginHarnessProvider,
  PluginHostServices,
  PluginKvDecoder,
  PluginKvSchema,
  PluginKvScope,
  PluginLogBuffer,
  PluginPromptReferenceRegistry,
  PluginRouteMount,
  PluginScopedDb,
  PluginScopedLogger,
  PluginServerContext,
  PluginTranscriptMarkdown,
  PluginWireServices,
} from './context.ts';
export { definePluginServerContext } from './context.ts';
export type {
  HookHandler,
  HookName,
  HookPayloadFor,
  HookPayloadMap,
  HookRegistrationOptions,
  OperationPipelineOptions,
  ServerHookPipeline,
} from './hooks.ts';
export { createServerHookPipeline, executeHookedOperation } from './hooks.ts';
export {
  DEFAULT_MAX_JSON_BYTES,
  HttpError,
  parseJsonBody,
  parseOptionalIntQuery,
  parseQuery,
  readBoundedRequestBytes,
  statusForErrorCode,
} from './http.ts';
export type { MountPluginRoutesOptions, PluginAppOptions } from './plugin-app.ts';
export { createPluginApp, guardPluginRoute, mountPluginRoutes } from './plugin-app.ts';
export type { SettingsValidation } from './settings.ts';
export { validatePluginSettings } from './settings.ts';
export { createSseResponse } from './sse.ts';
