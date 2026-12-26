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
      capabilities: ['ui:slots', 'wire:override', 'agent:tools'],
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

test('validatePluginManifest requires client/styles assets to resolve inside dist', () => {
  assert.deepEqual(
    validatePluginManifest({
      id: 'assets',
      displayName: 'Assets',
      apiVersion: '*',
      client: './dist/client.js',
      styles: 'dist/styles.css',
    }),
    [],
  );
  assert.deepEqual(
    validatePluginManifest({
      id: 'assets',
      displayName: 'Assets',
      apiVersion: '*',
      client: './build/client.js',
      styles: './dist/../outside.css',
    }),
    ['client must be a relative path inside dist/', 'styles must be a relative path inside dist/'],
  );
});

test('validatePluginManifest validates description, server, assets, and settingsSchema fields', () => {
  assert.deepEqual(
    validatePluginManifest({
      id: 'complete',
      displayName: 'Complete',
      description: 'A complete plugin manifest.',
      apiVersion: '*',
      server: './dist/server.js',
      client: './dist/client.js',
      styles: './dist/styles.css',
      settingsSchema: {
        type: 'object',
        properties: { enabled: { type: 'boolean', default: true } },
      },
    }),
    [],
  );

  assert.ok(
    validatePluginManifest({ id: 'ok', displayName: 'Ok', apiVersion: '*', description: 42 }).some(
      (problem) => problem.includes('description'),
    ),
  );
  for (const server of ['/abs/server.js', '../escape.js', '', 42]) {
    assert.ok(
      validatePluginManifest({ id: 'ok', displayName: 'Ok', apiVersion: '*', server }).some((problem) =>
        problem.includes('server'),
      ),
      `server should reject ${JSON.stringify(server)}`,
    );
  }
  assert.ok(
    validatePluginManifest({
      id: 'ok',
      displayName: 'Ok',
      apiVersion: '*',
      settingsSchema: { type: 'array' },
    }).some((problem) => problem.includes('settingsSchema')),
  );
});

test('validatePluginManifest requires requires/after/before arrays of non-empty strings', () => {
  assert.deepEqual(
    validatePluginManifest({
      id: 'ok',
      displayName: 'Ok',
      apiVersion: '*',
      requires: ['dep-a'],
      after: ['dep-b'],
      before: ['dep-c'],
    }),
    [],
  );

  for (const field of ['requires', 'after', 'before'] as const) {
    assert.deepEqual(
      validatePluginManifest({ id: 'ok', displayName: 'Ok', apiVersion: '*', [field]: 'dep' }),
      [`${field} must be an array`],
    );
    for (const bad of [123, {}, null, '', '   ']) {
      assert.deepEqual(
        validatePluginManifest({ id: 'ok', displayName: 'Ok', apiVersion: '*', [field]: [bad] }),
        [`${field} must contain only non-empty strings`],
        `${field} should reject ${JSON.stringify(bad)}`,
      );
    }
  }
});
