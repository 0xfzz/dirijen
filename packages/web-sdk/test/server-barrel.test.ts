import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as server from '../src/server/index.ts';

/**
 * The `/server` entrypoint is the plugin-facing contract. Adding a runtime
 * export must be an explicit decision, not an accident of an `export *`.
 */
const ALLOWED_EXPORTS = [
  'DEFAULT_MAX_JSON_BYTES',
  'HttpError',
  'PluginLifecycleManager',
  'assertPluginCapability',
  'canTransition',
  'createServerHookPipeline',
  'createSseResponse',
  'definePluginServerContext',
  'executeHookedOperation',
  'grantedCapabilities',
  'isTrustedSource',
  'parseJsonBody',
  'parseOptionalIntQuery',
  'parseQuery',
  'readBoundedRequestBytes',
  'resolvePluginOrder',
  'statusForErrorCode',
  'v',
  'validatePluginSettings',
];

test('/server exposes only the reviewed runtime surface', () => {
  assert.deepEqual(Object.keys(server).sort(), [...ALLOWED_EXPORTS].sort());
});
