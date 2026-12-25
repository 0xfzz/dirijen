import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as server from '../src/server/index.ts';

/**
 * The `/server` entrypoint is the plugin-facing contract. Adding a runtime
 * export must be an explicit decision, not an accident of an `export *`.
 */
const ALLOWED_EXPORTS = [
  'ADAPTER_MANIFEST_FILE',
  'ADAPTER_MANIFEST_PACKAGE_KEY',
  'ADAPTER_MANIFEST_PACKAGE_KEYS',
  'DEFAULT_MAX_JSON_BYTES',
  'HOOK_SPECS',
  'HttpError',
  'HookVetoError',
  'PLUGIN_API_PREFIX',
  'PLUGIN_DIST_DIR',
  'PLUGIN_MANIFEST_FILE',
  'PLUGIN_MANIFEST_PACKAGE_KEY',
  'PROTECTED_API_PREFIXES',
  'PluginLifecycleManager',
  'WIRE_INTERNAL_ERROR_MESSAGE',
  'activationExclusion',
  'assertActivatable',
  'assertPluginActivatable',
  'assertPluginCapability',
  'canTransition',
  'createHookVetoError',
  'createPluginApp',
  'createServerHookPipeline',
  'createSseResponse',
  'definePluginServerContext',
  'executeHookedOperation',
  'formatPromptReferencesContext',
  'getPromptReferenceKind',
  'grantedCapabilities',
  'guardPluginRoute',
  'isHookVeto',
  'isPluginRunning',
  'isProtectedApiPath',
  'isProtectedPath',
  'isRunning',
  'isTrustedSource',
  'listPromptReferenceKinds',
  'mountPluginRoutes',
  'parseJsonBody',
  'parseOptionalIntQuery',
  'parsePromptReferenceWire',
  'parseQuery',
  'pluginApiBase',
  'pluginAssetUrl',
  'pluginDistAssetPath',
  'pluginDistAssetPathFromUrl',
  'promptReferenceKindLabel',
  'readAdapterManifestResult',
  'readBoundedRequestBytes',
  'readPackageJsonResult',
  'readPluginManifestResult',
  'registerPromptReferenceKind',
  'resolvePluginOrder',
  'runAfter',
  'runBefore',
  'runNotify',
  'statusForErrorCode',
  'toWireErrorResponse',
  'v',
  'validatePluginSettings',
  'wireErrorBody',
];

test('/server exposes only the reviewed runtime surface', () => {
  assert.deepEqual(Object.keys(server).sort(), [...ALLOWED_EXPORTS].sort());
});
