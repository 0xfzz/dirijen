import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PluginWireClientSlices } from '../src/client/plugins/context.ts';
import {
  avatarPackExtensionPoint,
  coordinationEventFormatterExtensionPoint,
  crewBadgeExtensionPoint,
  crewWorldExtensionPoint,
  ExtensionPoints,
} from '../src/client/plugins/extension-points.ts';
import { channelSlug, isChannelAddress } from '../src/contracts/coordination.ts';
import { renderCoordinationMentionBlock } from '../src/contracts/coordination-mentions.ts';
import { listAgentAvatarSpecs, resolveAgentAvatar } from '../src/ui/components/ui/agent-avatar.tsx';

test('crewWorld extension point registers plugin stage skins in declared order', () => {
  assert.equal(ExtensionPoints.crewWorld, crewWorldExtensionPoint);
  const dispose = crewWorldExtensionPoint.contribute({
    id: 'test-aurora',
    pluginId: 'test-plugin',
    layer: 'user',
    priority: 0,
    order: 12,
    spec: {
      id: 'test-aurora',
      label: 'Aurora',
      shortLabel: 'Aurora',
      arcStyle: 'sparkle',
      layout: () => ({ p_1: { x: 40, y: 60 } }),
      order: 12,
    },
  });
  try {
    const resolved = crewWorldExtensionPoint.resolved();
    const found = resolved.find((entry) => entry.id === 'test-aurora');
    assert.ok(found);
    assert.equal(found.spec.label, 'Aurora');
    assert.equal(found.spec.arcStyle, 'sparkle');
    assert.equal(typeof found.spec.layout, 'function');
  } finally {
    dispose();
  }
  assert.equal(
    crewWorldExtensionPoint.resolved().some((entry) => entry.id === 'test-aurora'),
    false,
  );
});

test('ExtensionPoints exposes coordinationEventFormatter, crewBadge, avatarPack and PluginWireClientSlices includes coordination', () => {
  assert.equal(ExtensionPoints.coordinationEventFormatter, coordinationEventFormatterExtensionPoint);
  assert.equal(ExtensionPoints.crewBadge, crewBadgeExtensionPoint);
  assert.equal(ExtensionPoints.avatarPack, avatarPackExtensionPoint);

  const disposeBadge = crewBadgeExtensionPoint.contribute({
    id: 'council-ballot',
    pluginId: 'test-plugin',
    layer: 'user',
    priority: 0,
    order: 10,
    spec: {
      id: 'council-ballot',
      render: () => 'ballot',
      order: 10,
    },
  });
  const disposeAvatar = avatarPackExtensionPoint.contribute({
    id: 'custom-pack',
    pluginId: 'test-plugin',
    layer: 'user',
    priority: 0,
    order: 5,
    spec: {
      id: 'custom-pack',
      bodies: [{ id: 'custom-star', label: 'Custom Star', path: 'M 12 2 L 20 20 L 4 20 Z', eyeOffsetY: 1 }],
      palettes: [{ id: 'obsidian', label: 'Obsidian', bodyColor: '#222222', eyeColor: '#ffffff' }],
    },
  });
  try {
    assert.ok(crewBadgeExtensionPoint.resolved().some((e) => e.id === 'council-ballot'));
    const specs = listAgentAvatarSpecs();
    assert.ok(specs.bodies.some((b) => b.id === 'custom-star'));
    assert.ok(specs.palettes.some((p) => p.id === 'obsidian'));
    const resolvedAvatar = resolveAgentAvatar('p_custom', {
      body: 'custom-star',
      palette: 'obsidian',
    });
    assert.equal(resolvedAvatar.body.id, 'custom-star');
    assert.equal(resolvedAvatar.bodyColor, '#222222');
  } finally {
    disposeBadge();
    disposeAvatar();
  }

  assert.equal(isChannelAddress('channel:council'), true);
  assert.equal(channelSlug('channel:council'), 'council');
  const mentionXml = renderCoordinationMentionBlock([
    {
      kind: 'spawn',
      profile: 'reviewer',
      workspace: 'readonly',
      fromParticipantId: 'p_coder',
      dependsOn: ['p_coder'],
    },
  ]);
  assert.match(mentionXml, /workspace="readonly"/);
  assert.match(mentionXml, /from-participant="p_coder"/);
  assert.match(mentionXml, /depends-on="p_coder"/);

  // Compile-time check that PluginWireClientSlices includes coordination.
  type HasCoordinationSlice = PluginWireClientSlices['coordination'] extends object ? true : false;
  const hasSlice: HasCoordinationSlice = true;
  assert.equal(hasSlice, true);
});
