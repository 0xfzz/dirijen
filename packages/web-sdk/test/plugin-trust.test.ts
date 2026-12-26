import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DiscoveredPlugin, PluginCapability, PluginLayer, PluginSourceType } from '../src/index.ts';
import { resolvePluginOrder } from '../src/plugins/resolver.ts';
import { grantedCapabilities, isTrustedSource } from '../src/plugins/trust.ts';

function discovered(
  id: string,
  source: PluginSourceType,
  layer: PluginLayer,
  capabilities: readonly PluginCapability[],
): DiscoveredPlugin {
  return {
    manifest: { id, displayName: id, apiVersion: '*', capabilities },
    layer,
    root: `/plugins/${id}`,
    source,
  };
}

test('untrusted sources cannot self-grant privilege-bearing capabilities', () => {
  const all: readonly PluginCapability[] = [
    'display:translate',
    'ui:slots',
    'wire:override',
    'hooks:core',
    'harness:provider',
    'host:process',
    'host:fs',
    'host:net',
    'agent:tools',
  ];
  assert.deepEqual(grantedCapabilities(discovered('p', 'user', 'user', all)), [
    'display:translate',
    'ui:slots',
    'agent:tools',
  ]);
  assert.deepEqual(grantedCapabilities(discovered('p', 'npm', 'user', all)), [
    'display:translate',
    'ui:slots',
    'agent:tools',
  ]);
  assert.deepEqual(
    grantedCapabilities(discovered('p', 'workspace', 'user', all)),
    all,
    'host-configured workspace sources are trusted',
  );
  assert.deepEqual(
    grantedCapabilities(discovered('p', 'builtin', 'builtin', all)),
    all,
    'builtin plugins are trusted',
  );
});

test('persisted grants are re-filtered when a source becomes untrusted', () => {
  const plugin = discovered('p', 'user', 'user', []);
  assert.deepEqual(grantedCapabilities(plugin, ['wire:override', 'display:translate']), [
    'display:translate',
  ]);
});

test('trusted sources are the host-controlled tiers only', () => {
  assert.equal(isTrustedSource('builtin'), true);
  assert.equal(isTrustedSource('cli'), true);
  assert.equal(isTrustedSource('workspace'), true);
  assert.equal(isTrustedSource('user'), false);
  assert.equal(isTrustedSource('npm'), false);
});

test('resolvePluginOrder dedupes by source rank regardless of input order', () => {
  const user = discovered('same', 'user', 'user', []);
  const builtin = discovered('same', 'builtin', 'builtin', []);
  const first = resolvePluginOrder([user, builtin]);
  const second = resolvePluginOrder([builtin, user]);
  assert.equal(first.order.length, 1);
  assert.equal(first.order[0]?.source, 'builtin');
  assert.equal(second.order[0]?.source, 'builtin');
});
