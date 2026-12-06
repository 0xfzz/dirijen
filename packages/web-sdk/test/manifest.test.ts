/**
 * SDK contract tests — the manifest validator is the one piece of real runtime
 * logic in Phase 1a, so it gets direct coverage rather than relying on a consumer.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { defineDirijenPlugin, validatePluginManifest } from '../src/plugins/manifest.ts';

test('validatePluginManifest accepts a complete manifest and rejects malformed ones', () => {
  const good = defineDirijenPlugin({
    id: 'sql-inspector',
    displayName: 'SQL Inspector',
    apiVersion: '^1.0.0',
    capabilities: ['display:translate', 'ui:slots'],
  });
  assert.deepEqual(validatePluginManifest(good), []);

  assert.ok(validatePluginManifest(null).length > 0);
  assert.deepEqual(validatePluginManifest({ id: 'Bad Id', displayName: '' }), [
    'id must match ^[a-z0-9][a-z0-9-]*$',
    'displayName is required',
    'apiVersion is required',
  ]);
  assert.deepEqual(validatePluginManifest({ id: 'ok', displayName: 'Ok', apiVersion: '*', after: 'x' }), [
    'after must be an array',
  ]);
});

test('validatePluginManifest checks version, tier, priority, and capability vocabulary', () => {
  assert.deepEqual(
    validatePluginManifest({
      id: 'ok',
      displayName: 'Ok',
      apiVersion: '*',
      version: '1.2.3',
      layer: 'builtin',
      priority: 2,
      capabilities: ['ui:slots', 'wire:override'],
    }),
    [],
  );
  assert.deepEqual(
    validatePluginManifest({
      id: 'ok',
      displayName: 'Ok',
      apiVersion: '*',
      version: 3,
      layer: 'root',
      priority: 'high',
      capabilities: ['unknown:cap'],
    }),
    [
      'version must be a non-empty string',
      'layer must be one of kernel, builtin, harness, user, override',
      'priority must be a finite number',
      'unknown capabilities: unknown:cap',
    ],
  );
});
